import {
  type CreateTDFOptions,
  DecryptError,
  IntegrityError,
  InvalidFileError,
  OpenTDF,
  type OpenTDFOptions,
  PermissionDeniedError,
  type ReadOptions,
} from '@opentdf/sdk';
import { field } from './json.ts';
import { describeError } from './log.ts';
import { messages } from './messages.ts';
import type { PluginInfo } from './onlyoffice.ts';
import { base64urlBytes, fetchLabelAssertionKeys, signLabelAssertion } from './policy.ts';
import { withTimeout } from './time.ts';

type Interceptor = NonNullable<OpenTDFOptions['interceptors']>[number];
type AssertionConfig = NonNullable<CreateTDFOptions['assertionConfigs']>[number];
type CryptoService = OpenTDF['cryptoService'];
type SigningKey = Parameters<CryptoService['sign']>[1];
type Manifest = Awaited<ReturnType<ReturnType<OpenTDF['open']>['manifest']>>;
type EnvelopeAssertion = NonNullable<Manifest['assertions']>[number];

// How a label was bound to its envelope: by the label authority, with the key
// it publishes; under the envelope's own key, as the envelopes sealed before
// were; or with an ES256 key the label authority does not publish, which
// leaves the label unverified.
export type LabelBinding = 'label-authority' | 'envelope-key' | 'unverified';

// The label bound to an opened envelope: its ADatP-4774 XML, and how it was
// bound.
export interface BoundLabel {
  xml: string;
  binding: LabelBinding;
}

// An opened envelope gives the text, its envelope attributes, on which the KAS
// has just released its key, and the label bound to it, if any. A failure is
// worth retrying (an unreachable service) or not (a damaged envelope).
export type OpenedEnvelope =
  | { status: 'opened'; text: string; attributes: string[]; boundLabel: BoundLabel | null }
  | { status: 'denied' }
  | { status: 'failed'; reason: string; retry: boolean };

// An opened sealed copy gives the file it holds, its envelope attributes, on
// which the KAS has just released its key, and the document label bound to it,
// which every copy carries: a copy that holds none is refused. A failure is
// worth retrying or not, as an envelope's.
export type OpenedSealedCopy =
  | { status: 'opened'; file: Uint8Array<ArrayBuffer>; attributes: string[]; boundLabel: BoundLabel }
  | Exclude<OpenedEnvelope, { status: 'opened' }>;

export type SealedEnvelope = { status: 'sealed'; envelope: Uint8Array } | { status: 'failed'; reason: string };

// A portion label as its envelope carries it: its ADatP-4774 XML, and the
// attribute values from which the KAS decides who may read the portion.
export interface EnvelopeLabel {
  xml: string;
  attributes: string[];
}

// What opens the envelopes of a document.
export interface EnvelopeOpener {
  open(envelope: Uint8Array): Promise<OpenedEnvelope>;
}

// What opens the sealed copies that people bring into the platform.
export interface SealedCopyOpener {
  openCopy(copy: Uint8Array): Promise<OpenedSealedCopy>;
}

const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';
const PORTION_LABEL_ASSERTION_ID = 'portion-label';
const DOCUMENT_LABEL_ASSERTION_ID = 'document-label';

// The JWS headers of a label assertion's binding the panel accepts: an ES256
// signature that names no key, as the label authority writes it, so that the
// reader checks it with the label authority's keys alone; and the HMAC under
// the envelope's own key, of the envelopes sealed before, which anyone able to
// read the portion could compute again for another label. Any other header,
// one that names a key above all, makes a damaged envelope: the SDK would
// check the binding with the key the header names (DSPX-1561).
const ES256_HEADER = '{"alg":"ES256"}';
const HS256_HEADER = '{"alg":"HS256"}';

type BindingHeader = 'ES256' | 'HS256' | 'unaccepted';

// A key request that never answers must not hold a portion forever.
const OPEN_TIMEOUT_MS = 30_000;
// Nor a request for the label authority's keys, which the panel holds for the
// next openings: it fails before the opening that made it, so that the next
// one asks again.
const LABEL_AUTHORITY_KEYS_TIMEOUT_MS = 20_000;

// The SDK's calls that need a token go to the portal's relay, which adds the
// access token the portal keeps (ADR 0001); the others, the KAS public key and
// the platform's well-known configuration, go straight to OpenTDF.
const relayThroughPortal: Interceptor = (next) => async (request) =>
  next({ ...request, url: `${window.location.origin}/api/opentdf${new URL(request.url).pathname}` });

// The KAS refuses a key with "forbidden", and answers "forbidden: pdp-denied"
// when it could not make the decision, for instance when entity resolution
// cannot read the clearance directory. OpenTDF 0.27 also gives that answer to
// evaluation errors it does not classify, which the panel then keeps
// retrying. The web SDK turns both answers into one PermissionDeniedError, so
// each reading records the KAS's own answers.
const KAS_UNDECIDED = 'pdp-denied';

interface RewrapRecord {
  undecided: boolean;
}

function recordRewrapAnswers(record: RewrapRecord): Interceptor {
  return (next) => async (request) => {
    const response = await next(request);
    if (request.method.name === 'Rewrap' && !response.stream && rewrapErrors(response.message).some((error) => error.includes(KAS_UNDECIDED))) {
      record.undecided = true;
    }
    return response;
  };
}

// The errors of a RewrapResponse's results, each held in the result oneof.
function rewrapErrors(message: unknown): string[] {
  return listField(message, 'responses').flatMap((response) =>
    listField(response, 'results').flatMap((result) => {
      const error = errorOf(field(result, 'result'));
      return error === null ? [] : [error];
    }),
  );
}

function errorOf(outcome: unknown): string | null {
  const value = field(outcome, 'value');
  return field(outcome, 'case') === 'error' && typeof value === 'string' ? value : null;
}

function listField(value: unknown, name: string): unknown[] {
  const found = field(value, name);
  return Array.isArray(found) ? found : [];
}

// What a reading of an object that carries a label gives, before its content
// is turned into what the caller wants.
type Opening<Content> =
  | { status: 'opened'; content: Content; attributes: string[]; boundLabel: BoundLabel | null }
  | Exclude<OpenedEnvelope, { status: 'opened' }>;

// What tells a portion's envelope from a sealed copy, both ZTDF objects that
// carry a label as a handling assertion: the assertion's id, what a reader
// requires of the manifest before asking the KAS for any key, and how it
// calls the object when it finds it damaged.
interface LabelledObject {
  assertionId: string;
  // Why the manifest is refused, in the person's language; null when the
  // reader takes it.
  refusal: (manifest: Manifest, kasUrl: string) => string | null;
  damaged: string;
}

const PORTION_ENVELOPE: LabelledObject = { assertionId: PORTION_LABEL_ASSERTION_ID, refusal: () => null, damaged: messages.envelopeDamaged };
const SEALED_COPY: LabelledObject = { assertionId: DOCUMENT_LABEL_ASSERTION_ID, refusal: sealedCopyRefusal, damaged: messages.copyDamaged };

// Seals portion texts into envelopes and opens them, and opens the sealed
// copies of documents, with the OpenTDF platform the host named in the editor
// configuration.
export class EnvelopeClient implements EnvelopeOpener, SealedCopyOpener {
  #webCrypto: CryptoService;
  #platformUrl: string;
  #kasUrl: string;
  #labelAuthorityKeys: Promise<string[]> | null = null;

  constructor(platformUrl: string) {
    this.#platformUrl = platformUrl;
    this.#kasUrl = `${platformUrl}/kas`;
    this.#webCrypto = this.#newClient([relayThroughPortal], null).cryptoService;
  }

  // The envelope names the stack's KAS, carries the label's attribute values
  // and the label itself as a handling assertion, whose binding to the
  // envelope the label authority signs.
  async seal(text: string, label: EnvelopeLabel): Promise<SealedEnvelope> {
    // Without attribute values, the KAS would hand the key to anyone signed in.
    if (label.attributes.length === 0) {
      return { status: 'failed', reason: 'the label gives no attribute value to restrict its readers' };
    }
    const assertion: AssertionConfig = {
      id: PORTION_LABEL_ASSERTION_ID,
      type: 'handling',
      scope: 'tdo',
      appliesToState: 'unencrypted',
      // A format the OpenTDF manifest schema lists for an XML statement.
      statement: { format: 'xml-structured', schema: LABEL_NAMESPACE, value: label.xml },
    };
    // The SDK signs the binding with this key, which stands for the label
    // authority's: the policy service signs in its place.
    const authorityKey: SigningKey = { _brand: 'PrivateKey', algorithm: 'ec:secp256r1' };
    const webCrypto = this.#webCrypto;
    const client = this.#newClient([relayThroughPortal], {
      ...webCrypto,
      sign: async (data, key, algorithm) =>
        key === authorityKey && algorithm === 'ES256' ? signLabelAssertion(assertion, new TextDecoder().decode(data)) : webCrypto.sign(data, key, algorithm),
    });
    try {
      const stream = await client.createTDF({
        source: { type: 'buffer', location: new TextEncoder().encode(text) },
        defaultKASEndpoint: this.#kasUrl,
        attributes: label.attributes,
        assertionConfigs: [{ ...assertion, signingKey: { alg: 'ES256', key: authorityKey } }],
      });
      return { status: 'sealed', envelope: new Uint8Array(await new Response(stream).arrayBuffer()) };
    } catch (error: unknown) {
      return { status: 'failed', reason: describeError(error) };
    }
  }

  async open(envelope: Uint8Array): Promise<OpenedEnvelope> {
    const opened = await this.#open(envelope, PORTION_ENVELOPE, async (stream) => new Response(stream).text());
    return opened.status === 'opened' ? { status: 'opened', text: opened.content, attributes: opened.attributes, boundLabel: opened.boundLabel } : opened;
  }

  // A sealed copy opens as an envelope does, for the platform's KAS only, and
  // gives the file it holds as bytes, which the caller uploads as any file: the
  // portal receives that file in clear, its protected portions still in their
  // own envelopes, and never the copy nor its key.
  async openCopy(copy: Uint8Array): Promise<OpenedSealedCopy> {
    const opened = await this.#open(copy, SEALED_COPY, async (stream) => new Uint8Array(await new Response(stream).arrayBuffer()));
    if (opened.status !== 'opened') {
      return opened;
    }
    // The check of the manifest, before the key request, refused a copy that
    // does not hold exactly one label assertion: a reading without a bound
    // label cannot reach this point, and the branch only narrows the type.
    return opened.boundLabel === null
      ? { status: 'failed', reason: messages.copyLabelAssertions, retry: false }
      : { status: 'opened', file: opened.content, attributes: opened.attributes, boundLabel: opened.boundLabel };
  }

  async #open<Content>(object: Uint8Array, kind: LabelledObject, content: (stream: ReadableStream<Uint8Array>) => Promise<Content>): Promise<Opening<Content>> {
    const record: RewrapRecord = { undecided: false };
    try {
      return await withTimeout(this.#read(object, kind, content, record), OPEN_TIMEOUT_MS, 'The key service did not answer');
    } catch (error: unknown) {
      if (error instanceof PermissionDeniedError) {
        return record.undecided ? { status: 'failed', reason: messages.accessUndecided, retry: true } : { status: 'denied' };
      }
      const damaged = error instanceof IntegrityError || error instanceof InvalidFileError || error instanceof DecryptError;
      return { status: 'failed', reason: describeError(error), retry: !damaged };
    }
  }

  // Before asking the KAS for the key, the panel tells the label's binding from
  // its JWS header, and checks an ES256 binding with the label authority's
  // keys, so that an opening asks the KAS once. The SDK then checks every
  // assertion's binding while it decrypts: the label's with the label
  // authority's key that verified it, so that only the label authority can
  // have bound that label to the envelope, and with the envelope's key for
  // the envelopes sealed before. An ES256 binding that none of the label
  // authority's keys verifies is not checked: its label stands unverified,
  // and the reader decides on it against the envelope attributes.
  // Each reading has a client of its own, whose interceptor records only its
  // KAS answers; with DPoP off, the SDK then generates a request-signing key
  // per reading.
  async #read<Content>(
    object: Uint8Array,
    kind: LabelledObject,
    content: (stream: ReadableStream<Uint8Array>) => Promise<Content>,
    record: RewrapRecord,
  ): Promise<Opening<Content>> {
    const client = this.#newClient([relayThroughPortal, recordRewrapAnswers(record)], authorityCheckingCrypto(this.#webCrypto));
    const reading = { source: { type: 'buffer', location: object }, allowedKASEndpoints: [this.#kasUrl] } satisfies ReadOptions;
    const fileManifest = await client.open(reading).manifest();
    const refusal = kind.refusal(fileManifest, this.#kasUrl);
    if (refusal !== null) {
      return { status: 'failed', reason: refusal, retry: false };
    }
    const label = labelAssertionOf(fileManifest, kind.assertionId);
    const header = label === null ? null : bindingHeaderOf(label);
    if (header === 'unaccepted') {
      return { status: 'failed', reason: kind.damaged, retry: false };
    }
    const labelAuthorityKey = label !== null && header === 'ES256' ? await this.#labelAuthorityKeyVerifying(label) : null;
    const binding: LabelBinding = labelAuthorityKey !== null ? 'label-authority' : header === 'ES256' ? 'unverified' : 'envelope-key';
    const stream = await client.read(
      labelAuthorityKey === null
        ? { ...reading, noVerify: binding === 'unverified' }
        : { ...reading, assertionVerificationKeys: { Keys: { [kind.assertionId]: { alg: 'ES256', key: labelAuthorityKey } } } },
    );
    const opened = await content(stream);
    const manifest = (await stream.manifest) ?? null;
    const attributes = manifest === null ? null : envelopeAttributesOf(manifest);
    if (attributes === null) {
      return { status: 'failed', reason: kind.damaged, retry: false };
    }
    const bound = labelAssertionOf(manifest, kind.assertionId);
    return { status: 'opened', content: opened, attributes, boundLabel: bound === null ? null : { xml: bound.statement.value, binding } };
  }

  // The label authority's key that verifies the ES256 binding of a label
  // assertion, null when none does. When none of the keys the panel already
  // held verifies, it asks for them again, once, unless another opening has
  // since: the label authority may have changed key, and the portions sealed
  // after the change must open in a panel opened before it as in any other.
  async #labelAuthorityKeyVerifying(assertion: EnvelopeAssertion): Promise<string | null> {
    const held = this.#labelAuthorityKeys;
    const key = await keyVerifying(assertion.binding.signature, await (held ?? this.#askLabelAuthorityKeys()));
    if (key !== null || held === null) {
      return key;
    }
    const askedSince = this.#labelAuthorityKeys === held ? null : this.#labelAuthorityKeys;
    return keyVerifying(assertion.binding.signature, await (askedSince ?? this.#askLabelAuthorityKeys()));
  }

  // The label authority's keys, asked of the policy service and held for the
  // next openings.
  #askLabelAuthorityKeys(): Promise<string[]> {
    const asked = withTimeout(fetchLabelAssertionKeys(), LABEL_AUTHORITY_KEYS_TIMEOUT_MS, 'The policy service gave no key of the label authority in time');
    this.#labelAuthorityKeys = asked;
    // The opening that asked receives the failure; the panel only forgets the
    // keys, so that the next opening asks again.
    asked.catch(() => {
      if (this.#labelAuthorityKeys === asked) {
        this.#labelAuthorityKeys = null;
      }
    });
    return asked;
  }

  // A client of the platform, with the SDK's web crypto service unless told
  // otherwise.
  #newClient(interceptors: Interceptor[], cryptoService: CryptoService | null): OpenTDF {
    return new OpenTDF({ platformUrl: this.#platformUrl, interceptors, disableDPoP: true, ...(cryptoService === null ? {} : { cryptoService }) });
  }
}

// The envelope's label assertion, the one with this id, null when it has
// none. Anyone able to edit the file can write the manifest: an assertion may
// lack a statement.
function labelAssertionOf(manifest: Manifest | null, assertionId: string): EnvelopeAssertion | null {
  return manifest?.assertions?.find((assertion) => assertion.id === assertionId && assertion.statement?.schema === LABEL_NAMESPACE) ?? null;
}

// Why a sealed copy's manifest is refused before any key request. Every key
// access object names the platform's KAS at exactly its address, so that the
// copy names no other KAS: the SDK's allow list only compares origins, which
// lets another path of the platform's origin through, and it leaves out the
// key access objects of the KASes it does not allow instead of refusing them.
// The copy holds exactly one document label assertion, whose statement is an
// ADatP-4774 label. Anyone able to edit the file can write the manifest, so
// each field is read as unknown.
function sealedCopyRefusal(manifest: Manifest, kasUrl: string): string | null {
  const keyAccess = listField(field(manifest, 'encryptionInformation'), 'keyAccess');
  if (keyAccess.length === 0 || keyAccess.some((access) => field(access, 'url') !== kasUrl)) {
    return messages.copyNamesAnotherKas;
  }
  const labels = listField(manifest, 'assertions').filter((assertion) => field(assertion, 'id') === DOCUMENT_LABEL_ASSERTION_ID);
  return labels.length === 1 && field(field(labels[0], 'statement'), 'schema') === LABEL_NAMESPACE ? null : messages.copyLabelAssertions;
}

// The envelope attributes, from the policy the manifest embeds in base64 JSON,
// which the KAS checks against its binding before releasing the key; null
// when the policy cannot be read.
function envelopeAttributesOf(manifest: Manifest): string[] | null {
  try {
    const policy: unknown = JSON.parse(atob(manifest.encryptionInformation.policy));
    const values = listField(field(policy, 'body'), 'dataAttributes').map((value) => field(value, 'attribute'));
    return values.every((value): value is string => typeof value === 'string') ? values : null;
  } catch {
    return null;
  }
}

// How the label assertion's binding is signed, as its JWS header says. A
// binding without a signature is no more accepted than one that a header
// names a key for: the envelope is damaged.
function bindingHeaderOf(assertion: EnvelopeAssertion): BindingHeader {
  const signature: unknown = assertion.binding?.signature;
  if (typeof signature !== 'string') {
    return 'unaccepted';
  }
  const [encodedHeader] = signature.split('.');
  const header = base64urlBytes(encodedHeader ?? '');
  const text = header === null ? null : new TextDecoder().decode(header);
  if (text === ES256_HEADER) {
    return 'ES256';
  }
  return text === HS256_HEADER ? 'HS256' : 'unaccepted';
}

// The first of these PEM public keys whose key made an ES256 binding, null
// when none did.
async function keyVerifying(jws: string, publicKeys: readonly string[]): Promise<string | null> {
  for (const publicKey of publicKeys) {
    if (await signedWith(jws, publicKey)) {
      return publicKey;
    }
  }
  return null;
}

// Whether the key of a PEM public key made an ES256 binding, a JWS whose
// signature is R || S (RFC 7518, section 3.4).
async function signedWith(jws: string, publicKey: string): Promise<boolean> {
  const [header = '', payload = '', encodedSignature = ''] = jws.split('.');
  const signature = base64urlBytes(encodedSignature);
  if (signature === null || signature.length !== 64) {
    return false;
  }
  const key = await crypto.subtle.importKey('spki', derOfPem(publicKey), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
  return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, key, signature, new TextEncoder().encode(`${header}.${payload}`));
}

// The DER bytes that a PEM block holds.
function derOfPem(pem: string): Uint8Array<ArrayBuffer> {
  const binary = atob(pem.replace(/-----[A-Z ]+-----/g, '').replace(/\s/g, ''));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

// The web crypto service, checking ES256 signatures given as JWS carries them,
// R || S (RFC 7518, section 3.4), as the policy service writes them. The
// vendored SDK expects DER there; OpenTDF's web SDK takes R || S from 0.22.0
// (web-sdk#987), which makes this conversion unnecessary.
function authorityCheckingCrypto(webCrypto: CryptoService): CryptoService {
  return {
    ...webCrypto,
    verify: async (data, signature, publicKey, algorithm) =>
      algorithm === 'ES256' ? signature.length === 64 && webCrypto.verify(data, derOfP256Signature(signature), publicKey, algorithm) : webCrypto.verify(data, signature, publicKey, algorithm),
  };
}

// The DER form of a P-256 ECDSA signature given as R || S.
function derOfP256Signature(signature: Uint8Array): Uint8Array {
  const integer = (half: Uint8Array): number[] => {
    const bytes = [...half];
    while (bytes.length > 1 && bytes[0] === 0 && ((bytes[1] ?? 0) & 0x80) === 0) {
      bytes.shift();
    }
    return ((bytes[0] ?? 0) & 0x80) === 0 ? bytes : [0, ...bytes];
  };
  const r = integer(signature.subarray(0, 32));
  const s = integer(signature.subarray(32, 64));
  const sequence = [0x02, r.length, ...r, 0x02, s.length, ...s];
  return Uint8Array.from([0x30, sequence.length, ...sequence]);
}

// The host names the OpenTDF platform in the plugin's options.
export function envelopeClientFor(info: PluginInfo): EnvelopeClient {
  const options = info.options;
  if (typeof options !== 'object' || options === null || !('opentdfUrl' in options) || typeof options.opentdfUrl !== 'string') {
    throw new Error(messages.noOpentdfPlatform);
  }
  return new EnvelopeClient(options.opentdfUrl);
}

// Stands in for the client when there is none: every envelope fails to open,
// for the reason the client could not be made.
export function unavailableOpener(reason: string): EnvelopeOpener {
  return {
    open: async (): Promise<OpenedEnvelope> => ({ status: 'failed', reason, retry: false }),
  };
}
