import type { KeySigner } from '@dcs/pkcs11';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import type JSZip from 'jszip';
import { xmlLabelCodec } from './adatp4774.ts';
import type { BindingTrust, ServedDocument } from './binding-signature.ts';
import { hasExactly, readField, readTextField } from './guards.ts';
import { decodedBase64url, es256Signature, es256Signer, parsedJson, signingInputRefusal } from './label-assertion.ts';
import { bindingLabelXml, bindingVerdict, packageOf, readPackageLabels, servedDocumentOf } from './package-signing.ts';
import { labelInformationPartOf } from './sensitivity-label.ts';

// The id of the handling assertion that binds a sealed copy's document label
// to it, where a portion's envelope has "portion-label".
const DOCUMENT_LABEL_ASSERTION_ID = 'document-label';

// Where the portal sends the assertion it has signed and the signing input of
// its binding, as base64url-encoded JSON: both are small beside the package,
// which is the body.
const SIGNING_REQUEST_HEADER = 'x-label-assertion-request';

// The document label of a stored file, as a sealed copy carries it: its code,
// its ADatP-4774 originator label element as the file's binding holds it, and
// the attribute values it gives, informative categories aside.
export interface SealedCopyLabel {
  code: string;
  xml: string;
  attributes: string[];
}

export interface SealedCopyOptions {
  secret: string;
  signer: KeySigner;
  // What a binding signature is trusted by.
  trust: BindingTrust;
  // The valid label an ADatP-4774 originator label element designates, with
  // its attribute values; or why it designates none.
  labelOf: (xml: string) => { ok: true; code: string; attributes: string[] } | { ok: false; error: string };
}

// Why the label authority will not vouch for a stored file's label: what the
// portal tells the person, and the parts that changed since signing, if any.
interface Refusal {
  error: string;
  changedParts: string[];
}

type VerifiedLabel = { ok: true; label: SealedCopyLabel } | { ok: false; refusal: Refusal };

// Why a file whose binding is not altered is still not verified.
const UNVERIFIED_REASONS = { unsigned: 'The binding holds no signature', unlabelled: 'The package holds no label' } as const;

// The portal seals a stored document whole for the people who may download it
// (ADR 0011), and has the policy service, as label authority, vouch for the
// document label the copy carries. The label authority never takes a label on
// the portal's word: both routes read the label from the document label
// binding of the stored file they receive, after verifying its signature as a
// download does, with a refusal for any failure of that check. The first
// gives the label and its attribute values, from which the portal seals the
// copy. The second signs the binding of the label assertion to the copy, for
// the stored file again: it checks the file anew, so that a change made
// between the two calls cannot get a label signed, and that the assertion is
// the document label assertion of exactly that label, and the signing input
// the one that binds it. Only the portal holds the secret: no browser has a
// label signed this way. The body parser comes from acceptPackages.
export function registerSealedCopies(app: FastifyInstance, options: SealedCopyOptions): void {
  const signer = es256Signer(options.signer);

  app.post('/sealed-copies/label', async (request, reply) => {
    const received = await storedFileOf(request, options.secret);
    if (!received.ok) {
      return reply.code(received.status).send({ error: received.error });
    }
    const verified = await verifiedLabel(received.zip, received.served, options);
    return verified.ok ? { label: verified.label } : reply.code(422).send(verified.refusal);
  });

  app.post('/sealed-copies/assertion-signature', async (request, reply) => {
    const received = await storedFileOf(request, options.secret);
    if (!received.ok) {
      return reply.code(received.status).send({ error: received.error });
    }
    const signing = readSigningRequest(request);
    if (signing === null) {
      return reply.code(400).send({ error: `Expected { assertion, signingInput } in the ${SIGNING_REQUEST_HEADER} header, as base64url-encoded JSON` });
    }
    const verified = await verifiedLabel(received.zip, received.served, options);
    if (!verified.ok) {
      return reply.code(422).send(verified.refusal);
    }
    if (!isDocumentLabelAssertion(signing.assertion, verified.label.xml)) {
      return reply.code(422).send({ error: 'The assertion is not the document label assertion of the stored file' });
    }
    const refusal = signingInputRefusal(DOCUMENT_LABEL_ASSERTION_ID, { codec: xmlLabelCodec, format: xmlLabelCodec.statement.format, label: verified.label.xml, signingInput: signing.signingInput });
    if (refusal !== null) {
      return reply.code(refusal.status).send({ error: refusal.error });
    }
    return { signature: es256Signature(signer, signing.signingInput) };
  });
}

// The stored file a request from the portal carries, with the document the
// portal serves it as: the label authority never vouches for a file without
// knowing which document it is.
async function storedFileOf(
  request: FastifyRequest,
  secret: string,
): Promise<{ ok: true; zip: JSZip; served: ServedDocument & { documentId: string } } | { ok: false; status: 400 | 403 | 415 | 422; error: string }> {
  const received = await packageOf(request, secret);
  if (!received.ok) {
    return received;
  }
  const served = servedDocumentOf(request);
  const { documentId } = served;
  if (documentId === null) {
    return { ok: false, status: 400, error: 'Expected the x-document-id header, which names the document the package is stored as' };
  }
  return { ok: true, zip: received.zip, served: { ...served, documentId } };
}

// The document label of a stored file, if its binding's signature holds, over
// parts unchanged since signing, with a certificate the platform trusts, for
// this document and as its latest signed version, and no Sensitivity Label
// Information part, which no signature covers, could make Word show another
// label; else why the label authority will not vouch for it.
async function verifiedLabel(zip: JSZip, served: ServedDocument, options: SealedCopyOptions): Promise<VerifiedLabel> {
  const labels = await readPackageLabels(zip);
  const verdict = await bindingVerdict(zip, labels, options.trust, served);
  // Anything but a valid signature stops the export, a status added later
  // included.
  switch (verdict.status) {
    case 'valid':
      break;
    case 'altered':
      return refused(verdict.reason, verdict.changedParts);
    case 'untrusted':
    case 'revoked':
    case 'signed-by-another-tool':
      return refused(verdict.reason);
    case 'certificate-status-unknown': {
      const { subject, serialNumber } = verdict.certificate;
      return refused(`${verdict.reason}, for ${subject} (serial number ${serialNumber})`);
    }
    default:
      return refused(UNVERIFIED_REASONS[verdict.status]);
  }
  if ((await labelInformationPartOf(zip)) !== null) {
    return refused('The package holds a Sensitivity Label Information part, which no signature covers');
  }
  const [binding] = labels.bindings;
  const xml = binding === undefined ? null : bindingLabelXml(binding);
  if (xml === null) {
    return refused('The binding holds no document label');
  }
  const read = options.labelOf(xml);
  if (!read.ok) {
    return refused(`The signed label is no valid label of the security policy: ${read.error}`);
  }
  if (read.attributes.length === 0) {
    // The KAS would hand the key to anyone signed in.
    return refused('The signed label gives no attribute value to restrict the readers of a sealed copy');
  }
  return { ok: true, label: { code: read.code, xml, attributes: read.attributes } };
}

function refused(error: string, changedParts: string[] = []): VerifiedLabel {
  return { ok: false, refusal: { error, changedParts } };
}

// What the portal has signed: the assertion it gave the OpenTDF SDK, which
// adds the binding, and the JWS signing input the SDK computed for it.
function readSigningRequest(request: FastifyRequest): { assertion: unknown; signingInput: string } | null {
  const header = request.headers[SIGNING_REQUEST_HEADER];
  const json = typeof header === 'string' ? decodedBase64url(header) : null;
  const body = json === null ? null : parsedJson(json);
  const signingInput = readTextField(body, 'signingInput');
  return signingInput !== null && hasExactly(body, ['assertion', 'signingInput']) ? { assertion: readField(body, 'assertion'), signingInput } : null;
}

// The document label assertion of a label, exactly as the portal seals it,
// and nothing else: its scope the whole object, in the unencrypted state, its
// statement the label's XML in a format the OpenTDF manifest schema lists.
function isDocumentLabelAssertion(assertion: unknown, labelXml: string): boolean {
  const statement = readField(assertion, 'statement');
  return (
    hasExactly(assertion, ['id', 'type', 'scope', 'appliesToState', 'statement']) &&
    hasExactly(statement, ['format', 'schema', 'value']) &&
    readField(assertion, 'id') === DOCUMENT_LABEL_ASSERTION_ID &&
    readField(assertion, 'type') === 'handling' &&
    readField(assertion, 'scope') === 'tdo' &&
    readField(assertion, 'appliesToState') === 'unencrypted' &&
    readField(statement, 'format') === xmlLabelCodec.statement.format &&
    readField(statement, 'schema') === xmlLabelCodec.statement.schema &&
    readField(statement, 'value') === labelXml
  );
}
