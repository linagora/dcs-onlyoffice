import { readFile } from 'node:fs/promises';
import { type CreateTDFOptions, OpenTDF, type OpenTDFOptions } from '@opentdf/sdk';
import type { FastifyBaseLogger } from 'fastify';
import type { UserIdentity } from './auth/sessions.ts';
import { type CheckedDocument, missionHeader, servedHeaders, supersededSince } from './binding-signature.ts';
import { DOCUMENT_FORMATS, type StoredDocument } from './documents.ts';
import { type Journal, journalPerson, KAS_KEY_FIELD, PORTION_KAS_KEYS_FIELD, SEALED_COPY_EXPORTED } from './journal.ts';
import { kasKeysOf, portionEnvelopesIn } from './portion-envelopes.ts';

type Interceptor = NonNullable<OpenTDFOptions['interceptors']>[number];
type AssertionConfig = NonNullable<CreateTDFOptions['assertionConfigs']>[number];
type CryptoService = OpenTDF['cryptoService'];
type SigningKey = Parameters<CryptoService['sign']>[1];

// The handling assertion that binds a sealed copy's document label to it,
// where an envelope's has "portion-label".
const DOCUMENT_LABEL_ASSERTION_ID = 'document-label';
// Where the assertion the SDK is given, and the signing input it computes for
// its binding, go to the label authority, as base64url-encoded JSON.
const SIGNING_REQUEST_HEADER = 'x-label-assertion-request';
// Beyond this, once encoded, a header could exceed what the policy service
// accepts.
const SIGNING_REQUEST_LIMIT = 12 * 1024;
const POLICY_TIMEOUT_MS = 30_000;
// A platform that never answers must not hold an export forever.
const SEALING_TIMEOUT_MS = 60_000;

// The document label of a stored file, as the label authority vouches for it:
// its code, the statement that binds it to the copy, in the syntax that the
// label authority chose for the document's mission (ADR 0028), and the
// attribute values that decide who the KAS gives the key to, informative
// categories aside.
interface SealedCopyLabel {
  code: string;
  statement: AssertionConfig['statement'];
  attributes: string[];
}

// Why the label authority will not vouch for a stored file's label, and the
// parts that changed since the file was signed, if that is why.
interface Refusal {
  status: 'refused';
  reason: string;
  changedParts: string[];
}

// With the KAS key the copy is sealed for, which the journal records, so
// that the report of that key's compromise finds the copy
// (protected-by-kas-key.ts), and those of the portions the copy holds, in
// their own envelopes, which whoever opens the copy holds.
type Sealing = { status: 'sealed'; content: Uint8Array; label: SealedCopyLabel; kasKeyId: string; portionKasKeyIds: string[] } | Refusal;

// What the person who asked for a sealed copy gets: the copy, a refusal with
// its reason for them, or nothing yet, because a service could not answer.
export type SealedCopyOutcome = { status: 'sealed'; content: Uint8Array } | { status: 'refused'; message: string } | { status: 'unavailable' };

export interface SealedCopySettings {
  policyInternalUrl: string;
  opentdfInternalUrl: string;
  // The platform as browsers reach it, whose KAS a sealed copy must name, as
  // the envelopes the panel seals do.
  opentdfPublicUrl: string;
  // Held to have the label authority, the policy service, vouch for a stored
  // file's label and sign its binding to the copy.
  secret: string;
}

// The SDK asks for an interceptor, and nothing here needs a token: sealing
// reads the platform's well-known configuration, which is public.
const withoutToken: Interceptor = (next) => async (request) => next(request);

// Seals a stored document whole in one ZTDF object, for exchange outside the
// platform (ADR 0011). The portal seals it, with the OpenTDF SDK, as the
// labelling panel seals a portion: one key access object for the platform's
// KAS and base key, the document label's attribute values as the policy, and
// the document label as the one handling assertion. The label authority, the
// policy service, vouches for that label, which it reads from the stored
// file's own binding after verifying its signature as a download does, and
// signs the assertion's binding to the copy in the SDK's place; it never signs
// a label that it did not verify. A stored file it cannot verify is refused
// with its reason, which goes into the journal as each export does.
export class SealedCopies {
  #policyUrl: string;
  #opentdfUrl: string;
  #publicKasUrl: string;
  #secret: string;
  #journal: Journal;
  #log: FastifyBaseLogger;
  #currentDocumentOf: (documentId: string) => Promise<StoredDocument | null>;
  #webCrypto: CryptoService;

  constructor(
    settings: SealedCopySettings,
    journal: Journal,
    log: FastifyBaseLogger,
    currentDocumentOf: (documentId: string) => Promise<StoredDocument | null>,
  ) {
    this.#policyUrl = settings.policyInternalUrl;
    this.#opentdfUrl = settings.opentdfInternalUrl;
    this.#publicKasUrl = `${settings.opentdfPublicUrl}/kas`;
    this.#secret = settings.secret;
    this.#journal = journal;
    this.#log = log;
    this.#currentDocumentOf = currentDocumentOf;
    this.#webCrypto = newClient(null).cryptoService;
  }

  // A sealed copy of the document as stored now, for the person who may
  // download it; the caller decided that.
  async seal(document: StoredDocument, exporter: UserIdentity): Promise<SealedCopyOutcome> {
    let sealing: Sealing;
    try {
      sealing = await this.#sealedWithRetry(document);
    } catch (error: unknown) {
      this.#log.error({ documentId: document.id, err: error }, 'A sealed copy could not be made');
      return { status: 'unavailable' };
    }
    const people = [journalPerson('exporter', exporter)];
    if (sealing.status === 'refused') {
      const { reason, changedParts } = sealing;
      this.#journal.record({ category: 'export', level: 'warn', message: 'Sealed copy refused', documentId: document.id, fields: { reason, changedParts }, people });
      return { status: 'refused', message: refusalMessage(sealing) };
    }
    this.#journal.record({
      category: 'export',
      level: 'info',
      message: SEALED_COPY_EXPORTED,
      documentId: document.id,
      fields: { label: sealing.label.code, [KAS_KEY_FIELD]: sealing.kasKeyId, [PORTION_KAS_KEYS_FIELD]: sealing.portionKasKeyIds },
      people,
    });
    return { status: 'sealed', content: sealing.content };
  }

  // A save, a release or the end of one that came between the lookup of the
  // document and the reading of its file: the file read was the newer one, and
  // the refusal is stale. The copy is then made again for the document as it
  // is now.
  async #sealedWithRetry(document: StoredDocument): Promise<Sealing> {
    const first = await this.#sealedOnce(document);
    if (first.status !== 'refused') {
      return first;
    }
    const current = await this.#currentDocumentOf(document.id);
    return current === null || !supersededSince(first.reason, document, current) ? first : this.#sealedOnce(current);
  }

  async #sealedOnce(document: StoredDocument): Promise<Sealing> {
    const stored = await readFile(document.filePath);
    // The SDK slices the source it is given, which a Buffer would share.
    const file = new Uint8Array(stored.buffer, stored.byteOffset, stored.byteLength);
    const answer = await this.#labelOf(file, document);
    if (answer.status === 'refused') {
      return answer;
    }
    const sealed = await this.#sealed(file, document, answer.label);
    return sealed.status === 'refused' ? sealed : { ...sealed, label: answer.label, portionKasKeyIds: await this.#portionKasKeysOf(stored, document) };
  }

  // The KAS keys of the portions that the sealed file holds, in their own
  // envelopes. An envelope that cannot be read names none, and is logged.
  async #portionKasKeysOf(file: Uint8Array, document: StoredDocument): Promise<string[]> {
    const keys = new Set<string>();
    for (const { portionId, envelope } of await portionEnvelopesIn(file)) {
      try {
        for (const key of await kasKeysOf(envelope)) {
          keys.add(key);
        }
      } catch (error: unknown) {
        this.#log.warn({ documentId: document.id, portionId, err: error }, "A sealed copy's portion envelope names no KAS key that can be read");
      }
    }
    return [...keys].sort();
  }

  // The label authority's answer about the stored file's label: the document's
  // mission decides the syntax it gives the label in.
  async #labelOf(file: Uint8Array, document: StoredDocument): Promise<{ status: 'given'; label: SealedCopyLabel } | Refusal> {
    const response = await this.#post('/sealed-copies/label', file, document, missionHeader(document.mission));
    const body: unknown = await response.json();
    if (response.ok) {
      const label = readLabel(body);
      if (label === null) {
        throw new Error('The policy service gave an unexpected label');
      }
      return { status: 'given', label };
    }
    const refusal = response.status === 422 ? readRefusal(body) : null;
    if (refusal === null) {
      throw new Error(`The policy service answered ${response.status}: ${errorOf(body)}`);
    }
    return refusal;
  }

  // The whole stored file, sealed.
  async #sealed(file: Uint8Array, document: CheckedDocument, label: SealedCopyLabel): Promise<{ status: 'sealed'; content: Uint8Array; kasKeyId: string } | Refusal> {
    const assertion: AssertionConfig = {
      id: DOCUMENT_LABEL_ASSERTION_ID,
      type: 'handling',
      scope: 'tdo',
      appliesToState: 'unencrypted',
      statement: label.statement,
    };
    // The SDK signs the binding with this key, which stands for the label
    // authority's: the policy service signs in its place. The SDK wraps what
    // a signature throws, so a refusal is kept apart.
    const authorityKey: SigningKey = { _brand: 'PrivateKey', algorithm: 'ec:secp256r1' };
    const declined: { refusal: Refusal | null } = { refusal: null };
    const webCrypto = this.#webCrypto;
    const client = newClient({
      ...webCrypto,
      sign: async (data, key, algorithm) => {
        if (key !== authorityKey || algorithm !== 'ES256') {
          return webCrypto.sign(data, key, algorithm);
        }
        const signed = await this.#signedByLabelAuthority(file, document, assertion, new TextDecoder().decode(data));
        if (signed.status === 'refused') {
          declined.refusal = signed;
          throw new Error(signed.reason);
        }
        return signed.signature;
      },
    });
    try {
      // Without a platform URL, the SDK asks for no token, and the KAS and the
      // base key it names come from the well-known configuration of the
      // platform this endpoint belongs to.
      const stream = await withTimeout(
        client.createTDF({
          source: { type: 'buffer', location: file },
          defaultKASEndpoint: `${this.#opentdfUrl}/kas`,
          attributes: label.attributes,
          mimeType: DOCUMENT_FORMATS[document.format].contentType,
          assertionConfigs: [{ ...assertion, signingKey: { alg: 'ES256', key: authorityKey } }],
        }),
        SEALING_TIMEOUT_MS,
        'The platform did not answer',
      );
      const content = new Uint8Array(await new Response(stream).arrayBuffer());
      return { status: 'sealed', content, kasKeyId: await this.#checkedKasKey(client, content) };
    } catch (error: unknown) {
      if (declined.refusal !== null) {
        return declined.refusal;
      }
      throw error;
    }
  }

  // When the platform's well-known configuration gives no base key, the SDK
  // falls back, with nothing but a log line, on the KAS it was given, at the
  // platform's internal address: no reader outside could open that copy, and
  // the upload of a sealed copy refuses any KAS but the platform's. Such a
  // copy is not given, nor recorded as exported. Gives the KAS key the copy is
  // sealed for, which a copy must name too.
  async #checkedKasKey(client: OpenTDF, content: Uint8Array): Promise<string> {
    const manifest = await client.open({ source: { type: 'buffer', location: content } }).manifest();
    const keyAccess = manifest.encryptionInformation.keyAccess.map(({ type, url, kid }) => ({ type, url, kid }));
    const [only] = keyAccess;
    if (keyAccess.length !== 1 || only?.url !== this.#publicKasUrl) {
      throw new Error(`The copy does not name the platform's KAS at its public address: ${JSON.stringify(keyAccess)}`);
    }
    if (typeof only.kid !== 'string' || only.kid === '') {
      throw new Error('The copy names no KAS key');
    }
    return only.kid;
  }

  // The label authority's signature of the binding the SDK computed for the
  // assertion: for the stored file again, so that it checks the file anew.
  async #signedByLabelAuthority(
    file: Uint8Array,
    document: CheckedDocument,
    assertion: AssertionConfig,
    signingInput: string,
  ): Promise<{ status: 'signed'; signature: Uint8Array } | Refusal> {
    const request = Buffer.from(JSON.stringify({ assertion, signingInput })).toString('base64url');
    if (request.length > SIGNING_REQUEST_LIMIT) {
      throw new Error('The label is too large to send to the label authority');
    }
    const response = await this.#post('/sealed-copies/assertion-signature', file, document, { [SIGNING_REQUEST_HEADER]: request });
    const body: unknown = await response.json();
    if (response.ok) {
      const signature = typeof body === 'object' && body !== null && 'signature' in body && typeof body.signature === 'string' ? body.signature : null;
      if (signature === null) {
        throw new Error('The policy service gave an unexpected signature');
      }
      return { status: 'signed', signature: new Uint8Array(Buffer.from(signature, 'base64url')) };
    }
    const refusal = response.status === 422 ? readRefusal(body) : null;
    if (refusal === null) {
      throw new Error(`The policy service answered ${response.status}: ${errorOf(body)}`);
    }
    return refusal;
  }

  // Sends the stored file, with its format's media type, to a route of the
  // policy service that only the portal may call, along with the document it
  // is stored as, the latest signature stored for it and its releases.
  async #post(route: string, file: Uint8Array, document: CheckedDocument, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(new URL(route, this.#policyUrl), {
      method: 'POST',
      headers: {
        ...headers,
        ...servedHeaders(document),
        authorization: `Bearer ${this.#secret}`,
        'content-type': DOCUMENT_FORMATS[document.format].contentType,
      },
      body: file,
      signal: AbortSignal.timeout(POLICY_TIMEOUT_MS),
    });
  }
}

// A client of the OpenTDF SDK, new for each sealing: it keeps what it reads of
// the platform, a base key that was rotated since included.
function newClient(cryptoService: CryptoService | null): OpenTDF {
  return new OpenTDF({ interceptors: [withoutToken], disableDPoP: true, ...(cryptoService === null ? {} : { cryptoService }) });
}

// What the person is told of a refusal.
function refusalMessage({ reason, changedParts }: Refusal): string {
  const parts = changedParts.length === 0 ? '' : ` (${changedParts.join(', ')})`;
  return `No sealed copy was made: the platform could not verify the stored file. Reason: ${reason}${parts}.`;
}

function readLabel(body: unknown): SealedCopyLabel | null {
  const label: unknown = typeof body === 'object' && body !== null && 'label' in body ? body.label : null;
  if (typeof label !== 'object' || label === null || !('code' in label) || !('statement' in label) || !('attributes' in label)) {
    return null;
  }
  const { code } = label;
  const statement = readStatement(label.statement);
  const attributes: unknown = label.attributes;
  if (typeof code !== 'string' || statement === null || !Array.isArray(attributes)) {
    return null;
  }
  const values: unknown[] = attributes;
  return values.every((value): value is string => typeof value === 'string') ? { code, statement, attributes: values } : null;
}

// The three members of an assertion's statement, and nothing else: the label
// authority refuses to sign any other.
function readStatement(statement: unknown): AssertionConfig['statement'] | null {
  if (typeof statement !== 'object' || statement === null || !('format' in statement) || !('schema' in statement) || !('value' in statement)) {
    return null;
  }
  const { format, schema, value } = statement;
  return typeof format === 'string' && typeof schema === 'string' && typeof value === 'string' ? { format, schema, value } : null;
}

// The reason the label authority gives, with the parts that changed when the
// refusal is about a stored file's signature.
function readRefusal(body: unknown): Refusal | null {
  const reason = errorOf(body);
  if (reason === null) {
    return null;
  }
  const changed: unknown = typeof body === 'object' && body !== null && 'changedParts' in body ? body.changedParts : [];
  if (!Array.isArray(changed)) {
    return null;
  }
  const changedParts: unknown[] = changed;
  return changedParts.every((part): part is string => typeof part === 'string') ? { status: 'refused', reason, changedParts } : null;
}

function errorOf(body: unknown): string | null {
  return typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' ? body.error : null;
}

async function withTimeout<T>(work: Promise<T>, milliseconds: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      reject(new Error(message));
    }, milliseconds);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}
