import { createHash, generateKeyPairSync, sign, verify } from 'node:crypto';
import JSZip from 'jszip';
import type { PortionPart } from './docx.ts';
import { arrayField, field, stringField, stringsOf } from './json.ts';

const MANIFEST = '0.manifest.json';
const PAYLOAD = '0.payload';
// The assertion that binds a portion's label to its envelope; a sealed
// copy's document label has its own.
const LABEL_ASSERTION_ID = 'portion-label';
export const DOCUMENT_LABEL_ASSERTION_ID = 'document-label';
// Each segment of an encrypted payload holds an AES-GCM nonce of 12 bytes and
// a tag of 16 around the bytes it seals.
const SEGMENT_OVERHEAD_BYTES = 12 + 16;

export interface EnvelopeAssertion {
  id: string | null;
  type: string | null;
  // The syntax of the label.
  statementFormat: string | null;
  // The label, as text in that syntax.
  statementValue: string | null;
}

// Where the envelope's key is, and how it is wrapped.
export interface KeyAccessObject {
  type: string | null;
  url: string | null;
  // The KAS key the envelope's key is wrapped for.
  kid: string | null;
}

export interface EnvelopeManifest {
  keyAccess: KeyAccessObject[];
  // How many bytes of the sealed content one segment of the payload holds.
  segmentSize: number | null;
  // The FQNs of the attribute values the envelope's policy names.
  dataAttributes: string[];
  assertions: EnvelopeAssertion[];
}

// What the binding of an envelope's label assertion holds, checked apart from
// the SDK: its JWS header, whether the key of a certificate, or of one of the
// public keys given, signed it, and whether its payload holds the hash of the
// assertion as it stands, after the envelope's aggregate hash (OpenTDF 4.3.0).
export interface LabelBinding {
  header: unknown;
  signedWith: boolean;
  coversAssertion: boolean;
}

// Reads the manifest of the ZTDF archive that a portion part holds.
export async function envelopeManifest(part: PortionPart): Promise<EnvelopeManifest> {
  return envelopeManifestOf(part.content);
}

// Reads the manifest of an envelope, as base64 ZTDF.
export async function envelopeManifestOf(envelope: string): Promise<EnvelopeManifest> {
  const manifest = await manifestOf(await JSZip.loadAsync(Buffer.from(envelope, 'base64')));
  const information = field(manifest, 'encryptionInformation');
  // The envelope's own access policy, base64-encoded JSON.
  const encodedZtdfPolicy = stringField(information, 'policy');
  const ztdfPolicy: unknown = encodedZtdfPolicy === null ? null : JSON.parse(Buffer.from(encodedZtdfPolicy, 'base64').toString('utf8'));
  const segmentSize = field(field(information, 'integrityInformation'), 'segmentSizeDefault');
  return {
    keyAccess: arrayField(information, 'keyAccess').map((keyAccess) => ({
      type: stringField(keyAccess, 'type'),
      url: stringField(keyAccess, 'url'),
      kid: stringField(keyAccess, 'kid'),
    })),
    segmentSize: typeof segmentSize === 'number' ? segmentSize : null,
    dataAttributes: stringsOf(arrayField(field(ztdfPolicy, 'body'), 'dataAttributes'), 'attribute'),
    assertions: arrayField(manifest, 'assertions').map((assertion) => {
      const statement = field(assertion, 'statement');
      return { id: stringField(assertion, 'id'), type: stringField(assertion, 'type'), statementFormat: stringField(statement, 'format'), statementValue: stringField(statement, 'value') };
    }),
  };
}

// The length of the encrypted payload of a ZTDF archive, and the entries it
// holds.
export async function sealedContentOf(archive: Uint8Array): Promise<{ entries: string[]; payloadLength: number }> {
  const zip = await JSZip.loadAsync(archive);
  return { entries: Object.keys(zip.files).sort(), payloadLength: (await zip.file(PAYLOAD)?.async('uint8array'))?.length ?? 0 };
}

// The length of the encrypted payload that sealing `plainLength` bytes gives,
// in segments of `segmentSize` bytes.
export function sealedPayloadLength(plainLength: number, segmentSize: number): number {
  return plainLength + Math.max(1, Math.ceil(plainLength / segmentSize)) * SEGMENT_OVERHEAD_BYTES;
}

// The binding of the label assertion in an envelope, as base64 ZTDF, checked
// with the key of a certificate given as base64-encoded PEM, as the
// deployment's settings hold it; of the assertion with that id, the portion's
// label assertion unless told another.
export async function labelBindingOf(envelope: string, certificate: string, assertionId: string = LABEL_ASSERTION_ID): Promise<LabelBinding> {
  const pem = Buffer.from(certificate, 'base64').toString('utf8');
  return checkedLabelBinding(envelope, assertionId, (input, signature) => signedBy(input, signature, pem));
}

// The same check with public keys given as PEM, as the policy service
// publishes the label authority's: the binding counts as signed when one of
// them made the signature. Nothing of the deployment's settings goes into it,
// so that it holds on a hosted stack, whose keys deploy/.env does not hold.
export async function labelBindingByKeys(envelope: string, publicKeys: readonly string[], assertionId: string = LABEL_ASSERTION_ID): Promise<LabelBinding> {
  return checkedLabelBinding(envelope, assertionId, (input, signature) => publicKeys.some((key) => signedBy(input, signature, key)));
}

// The label that a sealed copy binds to its document, as text, in XML or in
// JSON: the statement of its document label assertion.
export async function boundLabelText(copy: Buffer): Promise<string> {
  const { assertions } = await envelopeManifestOf(copy.toString('base64'));
  const text = assertions.find((assertion) => assertion.id === DOCUMENT_LABEL_ASSERTION_ID)?.statementValue ?? null;
  if (text === null) {
    throw new Error('The sealed copy binds no label to its document');
  }
  return text;
}

// The envelope, as base64 ZTDF, whose label assertion holds another label,
// bound again as anyone able to edit the file could: with an ES256 key of
// their own, which the label authority does not publish, under a JWS header
// that names that key, or that names no key, as the label authority's does.
// The assertion is a portion's, unless told the id of another, such as a
// sealed copy's.
export async function envelopeWithLabelBoundByOwnKey(
  envelope: string,
  labelXml: string,
  header: 'naming the key' | 'naming no key',
  { assertionId = LABEL_ASSERTION_ID }: { assertionId?: string } = {},
): Promise<string> {
  return relabelledEnvelope(
    envelope,
    labelXml,
    async (_assertion, payload) => {
      const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const encodedHeader = base64urlJson(header === 'naming the key' ? { alg: 'ES256', jwk: publicKey.export({ format: 'jwk' }) } : { alg: 'ES256' });
      const signature = sign('sha256', Buffer.from(`${encodedHeader}.${payload}`), { key: privateKey, dsaEncoding: 'ieee-p1363' }).toString('base64url');
      return `${encodedHeader}.${payload}.${signature}`;
    },
    { assertionId },
  );
}

// The envelope, as base64 ZTDF, whose key access objects name the KAS at
// `url`, as anyone able to edit the file could write them: the label's
// binding does not cover them.
export async function envelopeNamingKas(envelope: string, url: string): Promise<string> {
  const zip = await JSZip.loadAsync(Buffer.from(envelope, 'base64'));
  const manifest = await manifestOf(zip);
  for (const keyAccess of arrayField(field(manifest, 'encryptionInformation'), 'keyAccess')) {
    if (typeof keyAccess === 'object' && keyAccess !== null) {
      Object.assign(keyAccess, { url });
    }
  }
  zip.file(MANIFEST, JSON.stringify(manifest));
  return zip.generateAsync({ type: 'base64' });
}

// Has the label authority sign the binding of a label assertion, given all
// but its binding, for a JWS signing input: gives the signature, base64url.
export type LabelAuthoritySigner = (assertion: object, signingInput: string) => Promise<string>;

// The envelope, as base64 ZTDF, whose label assertion holds another label,
// whose binding the label authority signed, as it does for anyone the label
// names as originator and whose clearance allows it: the label authority never
// sees the envelope, so that this person need not be able to open it. The
// statement keeps its format unless told another, such as the xml format
// panels wrote before xml-structured.
export async function envelopeWithLabelBoundByAuthority(
  envelope: string,
  labelXml: string,
  labelAuthoritySignature: LabelAuthoritySigner,
  { format = null }: { format?: string | null } = {},
): Promise<string> {
  return relabelledEnvelope(
    envelope,
    labelXml,
    async (assertion, payload) => {
      const signingInput = `${base64urlJson({ alg: 'ES256' })}.${payload}`;
      const fields = Object.fromEntries(Object.entries(assertion).filter(([name]) => name !== 'binding'));
      return `${signingInput}.${await labelAuthoritySignature(fields, signingInput)}`;
    },
    { format },
  );
}

// The envelope, as base64 ZTDF, without its label assertion, as anyone able
// to edit the file could remove it: no label is bound to it any more.
export async function envelopeWithoutLabelAssertion(envelope: string): Promise<string> {
  const zip = await JSZip.loadAsync(Buffer.from(envelope, 'base64'));
  const manifest = await manifestOf(zip);
  const kept = arrayField(manifest, 'assertions').filter((assertion) => stringField(assertion, 'id') !== LABEL_ASSERTION_ID);
  Object.assign(manifest, { assertions: kept });
  zip.file(MANIFEST, JSON.stringify(manifest));
  return zip.generateAsync({ type: 'base64' });
}

// The envelope, as base64 ZTDF, whose label assertion holds another label, in
// another statement format when given one, bound again with the JWS that
// `bind` gives for the assertion and the binding's payload, base64url. The
// assertion is a portion's unless told another's id.
async function relabelledEnvelope(
  envelope: string,
  labelXml: string,
  bind: (assertion: object, payload: string) => Promise<string>,
  { format = null, assertionId = LABEL_ASSERTION_ID }: { format?: string | null; assertionId?: string } = {},
): Promise<string> {
  const zip = await JSZip.loadAsync(Buffer.from(envelope, 'base64'));
  const manifest = await manifestOf(zip);
  const assertion = labelAssertionOf(manifest, assertionId);
  const statement = field(assertion, 'statement');
  if (typeof assertion !== 'object' || assertion === null || typeof statement !== 'object' || statement === null) {
    throw new Error('The envelope holds no label assertion');
  }
  Object.assign(statement, { value: labelXml, ...(format === null ? {} : { format }) });
  const payload = base64urlJson(bindingPayload(assertion, aggregateHashOf(manifest)));
  Object.assign(assertion, { binding: { method: 'jws', signature: await bind(assertion, payload) } });
  zip.file(MANIFEST, JSON.stringify(manifest));
  return zip.generateAsync({ type: 'base64' });
}

function base64urlJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

async function manifestOf(zip: JSZip): Promise<object> {
  const manifest: unknown = JSON.parse((await zip.file(MANIFEST)?.async('string')) ?? 'null');
  if (typeof manifest !== 'object' || manifest === null) {
    throw new Error('The envelope holds no manifest');
  }
  return manifest;
}

function labelAssertionOf(manifest: object, assertionId: string = LABEL_ASSERTION_ID): unknown {
  return arrayField(manifest, 'assertions').find((assertion) => stringField(assertion, 'id') === assertionId) ?? null;
}

// The segments' hashes one after the other.
function aggregateHashOf(manifest: object): Buffer {
  const segments = arrayField(field(field(manifest, 'encryptionInformation'), 'integrityInformation'), 'segments');
  return Buffer.concat(segments.map((segment) => Buffer.from(stringField(segment, 'hash') ?? '', 'base64')));
}

// The JWS payload that binds an assertion to an envelope: the SHA-256 of the
// assertion in its RFC 8785 form, its binding left out, and the aggregate
// hash followed by that hash.
function bindingPayload(assertion: unknown, aggregateHash: Buffer): { assertionHash: string; assertionSig: string } {
  const assertionHash = createHash('sha256').update(canonicalJson(assertion, ['binding'])).digest('hex');
  return { assertionHash, assertionSig: Buffer.concat([aggregateHash, Buffer.from(assertionHash, 'hex')]).toString('base64') };
}

// RFC 8785 for objects and strings: members in the order of their names'
// UTF-16 code units, those `excluded` names left out.
function canonicalJson(value: unknown, excluded: readonly string[] = []): string {
  if (typeof value === 'string') {
    return JSON.stringify(value);
  }
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error('An assertion holds objects and strings only');
  }
  const members = Object.entries(value)
    .filter(([name]) => !excluded.includes(name))
    .sort(([first], [second]) => (first < second ? -1 : first > second ? 1 : 0));
  return `{${members.map(([name, item]) => `${JSON.stringify(name)}:${canonicalJson(item)}`).join(',')}}`;
}

// The binding of the label assertion with that id in an envelope, as base64
// ZTDF, where `madeByTrustedKey` tells whether the JWS signature of its input,
// the header and the payload, was made by a key the caller trusts.
async function checkedLabelBinding(
  envelope: string,
  assertionId: string,
  madeByTrustedKey: (input: string, signature: string) => boolean,
): Promise<LabelBinding> {
  const manifest = await manifestOf(await JSZip.loadAsync(Buffer.from(envelope, 'base64')));
  const assertion = labelAssertionOf(manifest, assertionId);
  const [header = '', payload = '', signature = ''] = (stringField(field(assertion, 'binding'), 'signature') ?? '').split('.');
  const expected = bindingPayload(assertion, aggregateHashOf(manifest));
  return {
    header: parsedJson(Buffer.from(header, 'base64url').toString('utf8')),
    signedWith: madeByTrustedKey(`${header}.${payload}`, signature),
    coversAssertion: Buffer.from(payload, 'base64url').toString('utf8') === JSON.stringify(expected),
  };
}

// Whether the key of a certificate or of a public key, given as PEM, made an
// ES256 signature, R || S, of the input. A key that cannot be read throws
// rather than answer false.
function signedBy(input: string, signature: string, key: string): boolean {
  return verify('sha256', Buffer.from(input), { key, dsaEncoding: 'ieee-p1363' }, Buffer.from(signature, 'base64url'));
}

function parsedJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
