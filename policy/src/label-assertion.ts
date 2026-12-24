import { createHash, X509Certificate } from 'node:crypto';
import type { KeySigner } from '@dcs/pkcs11';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { xmlLabelCodec } from './adatp4774.ts';
import { hasExactly, readField, readTextField } from './guards.ts';
import type { DesignatedLabel, LabelCodec } from './label-codec.ts';
import { isP256Key } from './signature-trust.ts';

// Why the service will not bind a label to an envelope: the label is not one
// it signs (422), or the caller may not bind it (403).
export interface AssertionRefusal {
  status: 403 | 422;
  error: string;
}

export interface LabelAssertionOptions {
  signer: KeySigner;
  // The certificates of the keys that sign bound labels with which readers
  // may check bindings now: the signer's first, then the previous ones that
  // the deployment's trust keeps, in their order, each while its
  // certification path holds and its certificate status is known.
  vouchedCertificates: () => Promise<readonly X509Certificate[]>;
  // Why the caller may not have the label of a statement bound to an envelope,
  // null when they may; the label is null when the statement holds no
  // originator label.
  refusalOf: (request: FastifyRequest, label: DesignatedLabel | null) => Promise<AssertionRefusal | null>;
}

// The id of the assertion that binds a portion's label to its envelope.
const PORTION_LABEL_ASSERTION_ID = 'portion-label';

// The signing input of the JWS that binds a label assertion to its envelope:
// the JWS header and payload the OpenTDF SDK writes, base64url encoded. With
// it, the label that the assertion's statement holds, the codec of its syntax,
// and the format by which the statement names that syntax.
export interface SignatureRequest {
  codec: LabelCodec;
  format: string;
  label: string;
  signingInput: string;
}

// The syntaxes that a bound label may be written in: the label authority signs
// labels in each of them, and readBoundLabel reads each.
const BOUND_LABEL_CODECS: readonly LabelCodec[] = [xmlLabelCodec];

// The header the OpenTDF SDK writes for an ES256 assertion binding. Any other
// header, one naming a key above all, is refused: the reader checks the
// binding with the key it trusts, never with one the envelope brings.
const ES256_HEADER = '{"alg":"ES256"}';
const SHA256_HEX = /^[0-9a-f]{64}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;
const HASH_BYTES = 32;

// Signs, as the label authority, the binding of a portion's label to its
// envelope, with its P-256 key that signs bound labels, in place of the HMAC
// under the envelope's own key, which anyone able to read the portion could
// compute. The signature covers the label and the envelope's aggregate
// hash, which the SDK puts in the JWS payload: the service never sees the
// text, only the hash of the assertion and the aggregate hash after it.
export function registerLabelAssertions(app: FastifyInstance, options: LabelAssertionOptions): void {
  const signer = es256Signer(options.signer);

  // The keys with which a reader checks the label assertions the service
  // signs: its signing certificate's first, then those of the previous
  // signing certificates it keeps, with which it signed the bindings of
  // portions sealed before a change of key; none whose certificate status is
  // unknown, so that readers warn about what it signed, and possibly no key
  // at all.
  app.get('/labels/assertion-keys', async () => ({
    keys: (await options.vouchedCertificates()).map((certificate) => ({ alg: 'ES256', publicKey: certificate.publicKey.export({ type: 'spki', format: 'pem' }).toString() })),
  }));

  app.post('/labels/assertion-signature', async (request, reply) => {
    const body = readSignatureRequest(request.body);
    if (body === null) {
      return reply.code(400).send({
        error: `Expected { assertion: { id: "portion-label", type: "handling", scope: "tdo", appliesToState: "unencrypted", statement: ${BOUND_LABEL_CODECS.map(describedStatement).join(' or ')} }, signingInput }`,
      });
    }
    const refusal = signingInputRefusal(PORTION_LABEL_ASSERTION_ID, body) ?? (await options.refusalOf(request, body.codec.read('originator', body.label)));
    if (refusal !== null) {
      return reply.code(refusal.status).send({ error: refusal.error });
    }
    return { signature: es256Signature(signer, body.signingInput) };
  });
}

// The label that a bound label designates, whatever syntax it is written in;
// null for a text that is an originator label in none of them.
export function readBoundLabel(text: string): DesignatedLabel | null {
  for (const codec of BOUND_LABEL_CODECS) {
    const label = codec.read('originator', text);
    if (label !== null) {
      return label;
    }
  }
  return null;
}

// The signer of bound labels, which ES256 can use only if its key is an EC
// P-256 key.
export function es256Signer(signer: KeySigner): KeySigner {
  if (!isP256Key(new X509Certificate(signer.certificate).publicKey)) {
    throw new Error('Signing bound labels with ES256 needs an EC P-256 key');
  }
  return signer;
}

// The ES256 signature of a JWS signing input, base64url encoded: JWS carries
// ECDSA signatures as R || S (RFC 7518, section 3.4), as the signer gives them.
export function es256Signature(signer: KeySigner, signingInput: string): string {
  return Buffer.from(signer.sign(Buffer.from(signingInput, 'ascii'))).toString('base64url');
}

// The label assertion, exactly as the panel writes it, and nothing else.
function readSignatureRequest(body: unknown): SignatureRequest | null {
  const assertion = readField(body, 'assertion');
  const statement = readField(assertion, 'statement');
  const signingInput = readTextField(body, 'signingInput');
  const label = readTextField(statement, 'value');
  const format = readTextField(statement, 'format');
  const codec = BOUND_LABEL_CODECS.find((candidate) => candidate.statement.schema === readField(statement, 'schema') && format !== null && formatsOf(candidate).includes(format));
  const isLabelAssertion =
    hasExactly(body, ['assertion', 'signingInput']) &&
    hasExactly(assertion, ['id', 'type', 'scope', 'appliesToState', 'statement']) &&
    hasExactly(statement, ['format', 'schema', 'value']) &&
    readField(assertion, 'id') === PORTION_LABEL_ASSERTION_ID &&
    readField(assertion, 'type') === 'handling' &&
    readField(assertion, 'scope') === 'tdo' &&
    readField(assertion, 'appliesToState') === 'unencrypted';
  return isLabelAssertion && codec !== undefined && format !== null && signingInput !== null && label !== null ? { codec, format, label, signingInput } : null;
}

// The statement of a label in a syntax, as an error describes it.
function describedStatement(codec: LabelCodec): string {
  const formats = formatsOf(codec).map((format) => `"${format}"`);
  return `{ format: ${formats.join(' or ')}, schema: "${codec.statement.schema}", value }`;
}

// The statement formats that name a syntax, the one the platform writes first.
function formatsOf({ statement }: LabelCodec): string[] {
  return [statement.format, ...statement.formerFormats];
}

// Why the signing input is not that of the binding of the label assertion with
// that id, null when it is. The payload must hold the assertion's hash, and an
// assertionSig that ends with it, after the envelope's aggregate hash (OpenTDF
// 4.3.0).
export function signingInputRefusal(assertionId: string, request: SignatureRequest): AssertionRefusal | null {
  const payload = es256PayloadOf(request.signingInput);
  if (payload === null) {
    return { status: 422, error: 'Expected the signing input of an ES256 JWS whose payload holds assertionHash and assertionSig only' };
  }
  const assertionHash = labelAssertionHash(assertionId, request);
  if (payload.assertionHash !== assertionHash) {
    return { status: 422, error: 'The payload does not hold the hash of the assertion' };
  }
  const assertionSig = canonicalBase64(payload.assertionSig);
  if (assertionSig === null || assertionSig.length <= HASH_BYTES || !assertionSig.subarray(-HASH_BYTES).equals(Buffer.from(assertionHash, 'hex'))) {
    return { status: 422, error: "The payload's assertionSig must end with the hash of the assertion, after the envelope's aggregate hash" };
  }
  return null;
}

// The SHA-256 of the assertion in its JCS form (RFC 8785), as the SDK hashes
// it before signing: its members ordered by name, its strings as JSON writes
// them. The binding itself is left out. The label enters it in its canonical
// form: the SDK hashes a label in any other as it stands, to another hash.
function labelAssertionHash(assertionId: string, { codec, format, label }: SignatureRequest): string {
  const canonical =
    `{"appliesToState":"unencrypted","id":${JSON.stringify(assertionId)},"scope":"tdo",` +
    `"statement":{"format":${JSON.stringify(format)},"schema":${JSON.stringify(codec.statement.schema)},"value":${JSON.stringify(codec.canonicalForm(label))}},"type":"handling"}`;
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}

// The payload of a JWS signing input whose header is the SDK's ES256 header,
// written as the SDK writes it; null otherwise.
function es256PayloadOf(signingInput: string): { assertionHash: string; assertionSig: string } | null {
  const [header, payload, ...rest] = signingInput.split('.');
  const json = header === undefined || payload === undefined || rest.length > 0 || decodedBase64url(header) !== ES256_HEADER ? null : decodedBase64url(payload);
  const parsed = json === null ? null : parsedJson(json);
  const assertionHash = readTextField(parsed, 'assertionHash');
  const assertionSig = readTextField(parsed, 'assertionSig');
  if (assertionHash === null || assertionSig === null || !SHA256_HEX.test(assertionHash)) {
    return null;
  }
  return JSON.stringify({ assertionHash, assertionSig }) === json ? { assertionHash, assertionSig } : null;
}

// The text of a base64url segment without padding, in its only encoding.
export function decodedBase64url(segment: string): string | null {
  if (!BASE64URL.test(segment)) {
    return null;
  }
  const bytes = Buffer.from(segment, 'base64url');
  return bytes.toString('base64url') === segment ? bytes.toString('utf8') : null;
}

// The bytes of padded base64 in its only encoding, null for any other text.
function canonicalBase64(text: string): Buffer | null {
  const bytes = Buffer.from(text, 'base64');
  return bytes.toString('base64') === text ? bytes : null;
}

export function parsedJson(json: string): unknown {
  try {
    return JSON.parse(json);
  } catch {
    return null;
  }
}
