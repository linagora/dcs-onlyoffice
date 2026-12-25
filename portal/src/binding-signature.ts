import type { FastifyBaseLogger } from 'fastify';
import JSZip from 'jszip';
import type { UserIdentity } from './auth/sessions.ts';
import { signedBindingLabelOf } from './binding.ts';
import { DOCUMENT_FORMATS, type DocumentFormat, formatOfContentType, type StoredDocument } from './documents.ts';
import { type Journal, journalPerson } from './journal.ts';

const SIGNATURE_TIMEOUT_MS = 30_000;
const STORED_CUSTOM_PROPERTIES_HEADER = 'x-stored-custom-properties';
const STORED_DOCUMENT_LABEL_HEADER = 'x-stored-document-label';
// The document a file is stored or served as, and the latest signature the
// portal stored for that document.
export const DOCUMENT_ID_HEADER = 'x-document-id';
export const LATEST_SIGNATURE_HEADER = 'x-latest-signature';
// The mission whose space a document belongs to, URI-encoded.
const DOCUMENT_MISSION_HEADER = 'x-document-mission';
// The policies a document is released under, URI-encoded and separated by
// commas: a save gets alternative labels under each (ADR 0026), and a stored
// file whose alternative labels stand for another release is altered.
export const DOCUMENT_RELEASES_HEADER = 'x-document-releases';
// Beyond these, once encoded, the headers could together exceed what the
// policy service accepts, 16 KiB.
const STORED_CUSTOM_PROPERTIES_LIMIT = 8 * 1024;
const STORED_DOCUMENT_LABEL_LIMIT = 4 * 1024;
// The portal stores what ONLYOFFICE saves, which keeps the custom properties
// in this part.
const CUSTOM_PROPERTIES_PART = 'docProps/custom.xml';

interface WrittenPart {
  part: string;
  xml: string;
}

// The signed binding, and its signature's value.
interface SignedPart extends WrittenPart {
  signatureValue: string;
}

// What the policy service answers when asked to sign a package's binding:
// the binding signed, none for a package without labels, or, when its token
// could not sign, the binding written again unsigned, with why.
interface SignatureAnswer {
  signed: SignedPart | null;
  unsigned: { binding: WrittenPart; reason: string } | null;
  // The other parts the policy service wrote, such as the custom properties
  // that hold the sensitivity label (ADR 0005).
  parts: WrittenPart[];
  replacement: { before: string | null; after: string } | null;
  alternatives: AlternativeOutcome[];
}

// What became of a file's alternative labels under a policy, once signed
// (ADR 0026): those of a release of the document, or those under the policy
// that governs its place, issued, or not, with the policy service's
// refusal, which the journal keeps as it is.
export type AlternativeOutcome =
  | { policy: string; kind: AlternativeKind; issued: true }
  | { policy: string; kind: AlternativeKind; issued: false; refusal: Record<string, unknown> };

export type AlternativeKind = 'release' | 'governing';

// The certificate whose status the policy service could not learn, by its
// names.
interface CertificateName {
  subject: string;
  issuer: string;
  serialNumber: string;
}

// What the policy service finds in a stored file: a binding whose signature
// holds, one that no longer matches it, one that a certificate it does not
// trust or a revoked one signed, one it could not verify for lack of a
// certificate's status, one that another tool signed with a construct it does
// not support, which it did not validate, one without a signature, or no
// labels.
type BindingVerification = (
  | { status: 'valid' }
  | { status: 'altered'; reason: string; changedParts: string[] }
  | { status: 'untrusted' | 'revoked' | 'signed-by-another-tool'; reason: string }
  | { status: 'certificate-status-unknown'; reason: string; certificate: CertificateName }
  | { status: 'unsigned' }
  | { status: 'unlabelled' }
) & {
  // A Sensitivity Label Information part, which the signature does not cover.
  labelInformationPart: string | null;
};

// Where the portal serves a stored file.
export type ServedTo = 'document-server' | 'download';

// The stored document a package is, as the policy service needs to know it:
// the mission whose space it belongs to holds its labels to the mission's
// terms (ADR 0022), and it gets alternative labels under the policies it is
// released under (ADR 0026).
type DocumentRef = Pick<StoredDocument, 'id' | 'format' | 'mission' | 'releases'>;

// A save or an upload that the policy service refuses to sign, with the
// reason: its labels take the document out of its mission's space, or into
// one when it is outside any mission (ADR 0022). The portal does not store
// it.
export interface RefusedSigning {
  refused: string;
}

// A stored document whose file is being served, with the latest signature
// the portal stored for it and the policies it releases it under, when it
// looked the document up, before it read the file.
export type CheckedDocument = Pick<StoredDocument, 'id' | 'format' | 'latestSignature' | 'releases'>;

// The reason the policy service gives a file whose signature is not the
// latest the portal sent it.
export const NOT_THE_LATEST = 'Not the latest signed version';

// The reason it gives a file that holds the alternative labels of a release
// the portal did not send it.
const NO_LONGER_RELEASED = 'Released under a policy the document is no longer released under';

// Whether a file found altered for `reason` was stored after the portal
// looked its document up, as the document as it is now shows: by a save,
// when its latest signature moved on since; by a release or the end of one,
// when its releases changed. A release is recorded before its alternative
// labels are stored, and the alternative labels of a release that ends are
// removed before it is (Releases), so that a file read after the lookup never
// holds the alternative labels of a release that neither the lookup nor the
// document as it is now has.
export function supersededSince(reason: string, looked: CheckedDocument, now: CheckedDocument | null): boolean {
  switch (reason) {
    case NOT_THE_LATEST:
      return (now?.latestSignature ?? null) !== looked.latestSignature;
    case NO_LONGER_RELEASED:
      return releasesHeader(now?.releases ?? []) !== releasesHeader(looked.releases);
    default:
      return false;
  }
}

// A file to store, the value of its signature, null when the policy service
// could not sign it, and what became of its alternative labels, none then.
export interface SignedFile {
  content: Uint8Array;
  signatureValue: string | null;
  alternatives: AlternativeOutcome[];
}

// What becomes of a save: the file to store; or why the portal does not
// store it, when the policy service refused its labels, or could not check
// those of a document of a mission's space (ADR 0022).
export type SaveSigning = { ok: true; file: SignedFile } | { ok: false; refused: string };

// Why a save of a document of a mission's space is not stored when the
// policy service could not check its labels.
export const UNCHECKED_LABELS = 'The policy service could not check the labels of a document of a mission space';

// What the policy service did with a file's binding: wrote it, signed, or
// unsigned when its token could not sign; wrote none, for a package without
// labels; refused labels that leave the document's place; or could not
// answer, the failure then logged.
type WrittenBinding = { outcome: 'written'; file: SignedFile } | { outcome: 'none' } | { outcome: 'refused'; reason: string } | { outcome: 'failed' };

// Where the label an uploaded file carries comes from: the platform's base
// label part, an ADatP-4778 binding, or a sensitivity label that the label
// mapping knows.
const LABEL_SOURCES = ['base-label', 'binding', 'sensitivity-label'] as const;

// The label an uploaded file carries, and where it comes from.
export interface CarriedLabel {
  code: string;
  source: (typeof LABEL_SOURCES)[number];
}

// What the policy service reads in an uploaded file: the label it carries,
// null for none; the document label its binding holds, with the informative
// categories that the label it carries leaves out, null when it holds none;
// and whether its binding signature matched the platform's certificate, or
// was made by another tool with a construct the policy service does not
// support, so that it could not be validated.
export interface UploadReading {
  label: CarriedLabel | null;
  documentLabel: string | null;
  signature: 'matched' | 'not-matched' | 'signed-by-another-tool' | 'absent';
}

// An uploaded file once the policy service wrote the platform's parts into
// it, in the format its main part gives.
export interface PreparedUpload {
  file: Uint8Array;
  format: DocumentFormat;
}

// Why the policy service refuses an uploaded file (422), or could not handle
// it (503), as a message for the person.
export interface UploadRefusal {
  ok: false;
  status: 422 | 503;
  message: string;
}

// Has the policy service sign the document label's binding of each file the
// portal is about to store (ADR 0004), and check it whenever the portal
// serves a stored file. The policy service first computes the document label
// again from the labels in clear, and replaces a different one, which the
// portal logs. A save whose binding cannot be signed is stored unsigned, and
// the failure logged: a save is never lost. Its binding is the one that the
// policy service wrote all the same, unsigned, when its token could not sign,
// and the one the save held otherwise: when the policy service could not be
// reached, or refused to sign, as it does labels in clear that name no valid
// label. An uploaded file, which the policy service prepares first, is
// refused instead: its uploader still has it. A save or an upload whose
// labels take the document out of its mission's space, or into one when it
// is outside any mission, is refused too, as the policy service refuses to
// sign it, and so is a save of a document of a mission's space whose labels
// the policy service could not check: the Document Server keeps it (ADR
// 0022).
export class BindingSignatures {
  #policyUrl: string;
  #secret: string;
  #journal: Journal;
  #log: FastifyBaseLogger;
  #currentDocumentOf: (documentId: string) => Promise<CheckedDocument | null>;

  constructor(
    policyInternalUrl: string,
    secret: string,
    journal: Journal,
    log: FastifyBaseLogger,
    currentDocumentOf: (documentId: string) => Promise<CheckedDocument | null>,
  ) {
    this.#policyUrl = policyInternalUrl;
    this.#secret = secret;
    this.#journal = journal;
    this.#log = log;
    this.#currentDocumentOf = currentDocumentOf;
  }

  // `stored` is the file as stored before this save. The editor never sees
  // the sensitivity label the policy service writes, so the label's date and
  // action id come from the stored file's custom properties; and the panel
  // dates each binding it writes, so the document label keeps the dates of
  // the label the stored file's binding holds while it stays the same.
  async signed(file: Uint8Array, document: DocumentRef, stored: Uint8Array | null): Promise<SaveSigning> {
    const headers = stored === null ? {} : await this.#storedFileHeaders(stored, document.id);
    const written = await this.#withWrittenBinding(file, document, headers, 'The binding of a save could not be signed');
    switch (written.outcome) {
      case 'written':
        return { ok: true, file: written.file };
      case 'refused':
        return { ok: false, refused: written.reason };
      case 'failed':
        if (document.mission !== null) {
          this.#log.error({ documentId: document.id, mission: document.mission }, 'A save is not stored: the policy service could not check its labels');
          return { ok: false, refused: UNCHECKED_LABELS };
        }
        return { ok: true, file: { content: file, signatureValue: null, alternatives: [] } };
      case 'none':
        return { ok: true, file: { content: file, signatureValue: null, alternatives: [] } };
    }
  }

  // The label an uploaded file carries, where it comes from, and whether its
  // binding signature matched, or why the policy service refuses the file,
  // sent as the format its name gives, into the mission's space or outside
  // any mission when it is null.
  async readUpload(file: Uint8Array, format: DocumentFormat, mission: string | null): Promise<{ ok: true; value: UploadReading } | UploadRefusal> {
    const route = mission === null ? '/uploads/read' : `/uploads/read?mission=${encodeURIComponent(mission)}`;
    return this.#uploadStep(route, file, format, async (response) => readUploadReading(await response.json()));
  }

  // An uploaded file with the platform's parts, which the policy service
  // writes as the panel does, and its format, which the policy service reads
  // from its main part, whatever the file's name said; or why it refuses the
  // file.
  async preparedUpload(file: Uint8Array, format: DocumentFormat, base: string): Promise<{ ok: true; value: PreparedUpload } | UploadRefusal> {
    return this.#uploadStep(`/uploads/prepare?base=${encodeURIComponent(base)}`, file, format, async (response) => {
      const read = formatOfContentType(response.headers.get('content-type'));
      return read === null ? null : { file: new Uint8Array(await response.arrayBuffer()), format: read };
    });
  }

  // A step of an upload: the policy service's answer, or its refusal, which
  // it explains; a failure is logged.
  async #uploadStep<T>(
    route: string,
    file: Uint8Array,
    format: DocumentFormat,
    answerOf: (response: Response) => Promise<T | null>,
  ): Promise<{ ok: true; value: T } | UploadRefusal> {
    try {
      const response = await this.#post(route, file, format);
      if (response.ok) {
        const value = await answerOf(response);
        if (value === null) {
          throw new Error('The policy service gave an unexpected answer');
        }
        return { ok: true, value };
      }
      const body: unknown = await response.json();
      const message: unknown = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
      if (response.status === 422 && typeof message === 'string') {
        return { ok: false, status: 422, message: `${message}.` };
      }
      throw new Error(`The policy service answered ${response.status}`);
    } catch (error: unknown) {
      this.#log.error({ route: route.split('?', 1)[0], err: error }, 'An uploaded file could not be read or prepared');
      return { ok: false, status: 503, message: 'The policy service could not handle the document. Try again later.' };
    }
  }

  // A prepared upload with its binding signed, for a document of the
  // mission's space or outside any mission when it is null; null when the
  // policy service could not sign it.
  async signedUpload(prepared: PreparedUpload, documentId: string, mission: string | null): Promise<SignedFile | RefusedSigning | null> {
    const written = await this.#withWrittenBinding(prepared.file, { id: documentId, format: prepared.format, mission, releases: [] }, {}, 'The binding of an upload could not be signed');
    if (written.outcome === 'refused') {
      return { refused: written.reason };
    }
    return written.outcome === 'written' && written.file.signatureValue !== null ? written.file : null;
  }

  // Asks the policy service to write and sign the file's binding, and gives
  // the file with the parts it wrote, its binding among them: signed for the
  // document, or unsigned when its token could not sign, the failure then
  // logged; or what else it did.
  async #withWrittenBinding(file: Uint8Array, document: DocumentRef, headers: Record<string, string>, failure: string): Promise<WrittenBinding> {
    let answer: SignatureAnswer | RefusedSigning;
    try {
      answer = await this.#ask<SignatureAnswer | RefusedSigning>(
        '/bindings/sign',
        file,
        document.format,
        readSignatureAnswer,
        { ...headers, [DOCUMENT_ID_HEADER]: document.id, [DOCUMENT_RELEASES_HEADER]: releasesHeader(document.releases), ...missionHeader(document.mission) },
        readFailedSigning,
      );
    } catch (error: unknown) {
      this.#log.error({ documentId: document.id, err: error }, failure);
      return { outcome: 'failed' };
    }
    if ('refused' in answer) {
      this.#log.warn({ documentId: document.id, mission: document.mission, reason: answer.refused }, 'The policy service refused labels that leave the place of the document');
      return { outcome: 'refused', reason: answer.refused };
    }
    if (answer.replacement !== null) {
      this.#log.warn({ documentId: document.id, ...answer.replacement }, 'Document label replaced at save');
    }
    if (answer.unsigned !== null) {
      this.#log.error({ documentId: document.id, err: new Error(`The policy service answered ${SIGNER_UNAVAILABLE}: ${answer.unsigned.reason}`) }, failure);
    }
    const binding = answer.signed ?? answer.unsigned?.binding ?? null;
    if (binding === null) {
      return { outcome: 'none' };
    }
    const zip = await JSZip.loadAsync(file);
    for (const written of [...answer.parts, binding]) {
      zip.file(written.part, written.xml);
    }
    return {
      outcome: 'written',
      file: {
        content: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }),
        signatureValue: answer.signed?.signatureValue ?? null,
        alternatives: answer.alternatives,
      },
    };
  }

  // Checks a stored file being served, aside: it is served all the same. A
  // file that no longer matches its binding's signature, or whose signature
  // is not the latest the portal stored for the document, goes into the
  // journal, and so does one that a certificate the platform does not trust
  // or a revoked one signed, one whose signature it could not verify for lack
  // of a certificate's status, one that another tool signed with a construct
  // the policy service does not support, and one that holds none, until its
  // next save signs it, with who downloaded it, if anyone did.
  checkAside(file: Uint8Array, document: CheckedDocument, servedTo: ServedTo, downloader: UserIdentity | null): void {
    this.#check(file, document, servedTo, downloader).catch((error: unknown) => {
      this.#log.error({ documentId: document.id, servedTo, err: error }, 'The signature of a stored file could not be checked');
    });
  }

  async #check(file: Uint8Array, document: CheckedDocument, servedTo: ServedTo, downloader: UserIdentity | null): Promise<void> {
    const documentId = document.id;
    const served = servedHeaders(document);
    const verification = await this.#ask('/bindings/verify', file, document.format, readVerification, served);
    // A save, a release or the end of one that came between the lookup and
    // the reading of the file: the file served was the newer one.
    const superseded = verification.status === 'altered' && supersededSince(verification.reason, document, await this.#currentDocumentOf(documentId));
    const people = downloader === null ? [] : [journalPerson('downloader', downloader)];
    const alert = (level: 'info' | 'warn', message: string, fields: Record<string, unknown>): void => {
      this.#journal.record({ category: 'stored-file', level, message, documentId, fields: { servedTo, ...fields }, people });
    };
    switch (verification.status) {
      case 'altered':
        if (!superseded) {
          alert('warn', 'Stored file no longer matches its signature', { reason: verification.reason, changedParts: verification.changedParts });
        }
        break;
      case 'untrusted':
        alert('warn', 'Stored file signature not trusted', { reason: verification.reason });
        break;
      case 'revoked':
        alert('warn', 'Stored file signed with a revoked certificate', { reason: verification.reason });
        break;
      case 'certificate-status-unknown':
        alert('warn', 'Stored file signature not verified for lack of certificate status', { reason: verification.reason, certificate: verification.certificate });
        break;
      case 'signed-by-another-tool':
        alert('warn', 'Stored file signed by another tool, not validated', { reason: verification.reason });
        break;
      case 'unsigned':
        alert('info', 'Stored file unsigned', {});
        break;
      case 'valid':
      case 'unlabelled':
        break;
    }
    // The platform never writes one (ADR 0005): it came from outside, and Word
    // could show its label instead of the signed one.
    if (verification.labelInformationPart !== null) {
      alert('warn', 'Stored file holds a Sensitivity Label Information part', { part: verification.labelInformationPart });
    }
  }

  // The headers that carry what the policy service keeps of the stored file:
  // its custom properties and its document label. None when the stored file
  // cannot be read.
  async #storedFileHeaders(stored: Uint8Array, documentId: string): Promise<Record<string, string>> {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(stored);
    } catch (error: unknown) {
      this.#log.warn({ documentId, err: error }, 'A stored file could not be read');
      return {};
    }
    return { ...(await this.#storedPropertiesHeader(zip, documentId)), ...(await this.#storedLabelHeader(zip, documentId)) };
  }

  // The header that carries the stored file's custom properties, empty when
  // it has none; no header when they cannot be read or are too large, and the
  // policy service then goes by the saved file.
  async #storedPropertiesHeader(stored: JSZip, documentId: string): Promise<Record<string, string>> {
    let properties: Uint8Array | null;
    try {
      properties = (await stored.file(CUSTOM_PROPERTIES_PART)?.async('uint8array')) ?? null;
    } catch (error: unknown) {
      this.#log.warn({ documentId, err: error }, 'The custom properties of a stored file could not be read');
      return {};
    }
    const encoded = properties === null ? '' : Buffer.from(properties).toString('base64');
    if (encoded.length > STORED_CUSTOM_PROPERTIES_LIMIT) {
      this.#log.warn({ documentId, bytes: properties?.length }, 'The custom properties of a stored file are too large to send');
      return {};
    }
    return { [STORED_CUSTOM_PROPERTIES_HEADER]: encoded };
  }

  // The header that carries the document label the stored file's signed
  // binding holds; no header when it holds none, when it cannot be read or is
  // too large, and the policy service then dates the label anew.
  async #storedLabelHeader(stored: JSZip, documentId: string): Promise<Record<string, string>> {
    let label: string | null;
    try {
      label = await signedBindingLabelOf(stored);
    } catch (error: unknown) {
      this.#log.warn({ documentId, err: error }, 'The document label of a stored file could not be read');
      return {};
    }
    if (label === null) {
      return {};
    }
    const encoded = Buffer.from(label).toString('base64');
    if (encoded.length > STORED_DOCUMENT_LABEL_LIMIT) {
      this.#log.warn({ documentId, bytes: label.length }, 'The document label of a stored file is too large to send');
      return {};
    }
    return { [STORED_DOCUMENT_LABEL_HEADER]: encoded };
  }

  // The policy service's answer to a route, as `read` reads it, or, for an
  // answer that says it failed, as `readFailure` does; it throws on any
  // answer they cannot read.
  async #ask<T>(
    route: string,
    file: Uint8Array,
    format: DocumentFormat,
    read: (body: unknown) => T | null,
    headers: Record<string, string> = {},
    readFailure: (status: number, body: unknown) => T | null = () => null,
  ): Promise<T> {
    const response = await this.#post(route, file, format, headers);
    const body: unknown = await response.json();
    const answer = response.ok ? read(body) : readFailure(response.status, body);
    if (answer === null) {
      const reason = typeof body === 'object' && body !== null && 'error' in body && typeof body.error === 'string' ? body.error : 'an unexpected answer';
      throw new Error(`The policy service answered ${response.status}: ${reason}`);
    }
    return answer;
  }

  // Sends a package, with its format's media type, to a route of the policy
  // service that only the portal may call.
  async #post(route: string, file: Uint8Array, format: DocumentFormat, headers: Record<string, string> = {}): Promise<Response> {
    return fetch(new URL(route, this.#policyUrl), {
      method: 'POST',
      headers: { ...headers, authorization: `Bearer ${this.#secret}`, 'content-type': DOCUMENT_FORMATS[format].contentType },
      body: file,
      signal: AbortSignal.timeout(SIGNATURE_TIMEOUT_MS),
    });
  }
}

// The headers that say which document the portal serves a stored file as:
// its identifier, the latest signature it stored for it, and the policies
// it releases it under, none included, so that the alternative labels of an
// ended release make the file altered.
export function servedHeaders(document: CheckedDocument): Record<string, string> {
  return {
    [DOCUMENT_ID_HEADER]: document.id,
    ...(document.latestSignature === null ? {} : { [LATEST_SIGNATURE_HEADER]: document.latestSignature }),
    [DOCUMENT_RELEASES_HEADER]: releasesHeader(document.releases),
  };
}

// The header that says which mission's space a document belongs to; none for a
// document outside any mission.
export function missionHeader(mission: string | null): Record<string, string> {
  return mission === null ? {} : { [DOCUMENT_MISSION_HEADER]: encodeURIComponent(mission) };
}

export function releasesHeader(releases: readonly string[]): string {
  return releases.map(encodeURIComponent).join(',');
}

function readVerification(body: unknown): BindingVerification | null {
  if (typeof body !== 'object' || body === null || !('status' in body) || !('labelInformationPart' in body)) {
    return null;
  }
  const { labelInformationPart } = body;
  if (labelInformationPart !== null && typeof labelInformationPart !== 'string') {
    return null;
  }
  if (body.status === 'valid' || body.status === 'unsigned' || body.status === 'unlabelled') {
    return { status: body.status, labelInformationPart };
  }
  if (!('reason' in body) || typeof body.reason !== 'string') {
    return null;
  }
  const { reason } = body;
  if (body.status === 'untrusted' || body.status === 'revoked' || body.status === 'signed-by-another-tool') {
    return { status: body.status, reason, labelInformationPart };
  }
  if (body.status === 'certificate-status-unknown') {
    const certificate = 'certificate' in body ? readCertificateName(body.certificate) : null;
    return certificate === null ? null : { status: body.status, reason, certificate, labelInformationPart };
  }
  if (body.status !== 'altered' || !('changedParts' in body) || !Array.isArray(body.changedParts)) {
    return null;
  }
  const changedParts: unknown[] = body.changedParts;
  return changedParts.every((changed): changed is string => typeof changed === 'string') ? { status: 'altered', reason, changedParts, labelInformationPart } : null;
}

function readCertificateName(value: unknown): CertificateName | null {
  if (typeof value !== 'object' || value === null || !('subject' in value) || !('issuer' in value) || !('serialNumber' in value)) {
    return null;
  }
  const { subject, issuer, serialNumber } = value;
  return typeof subject === 'string' && typeof issuer === 'string' && typeof serialNumber === 'string' ? { subject, issuer, serialNumber } : null;
}

function readSignatureAnswer(body: unknown): SignatureAnswer | null {
  if (typeof body !== 'object' || body === null || !('signed' in body)) {
    return null;
  }
  const { signed } = body;
  const written = writtenPartOf(signed);
  const signatureValue: unknown = typeof signed === 'object' && signed !== null && 'signatureValue' in signed ? signed.signatureValue : null;
  const signedPart = written === null || typeof signatureValue !== 'string' ? null : { ...written, signatureValue };
  const others = readOtherParts(body);
  // An answer without labels has no alternative labels to say anything of.
  const alternatives = 'alternatives' in body ? readAlternativeOutcomes(body.alternatives) : [];
  if ((signed !== null && signedPart === null) || others === null || alternatives === null) {
    return null;
  }
  return { signed: signedPart, unsigned: null, ...others, alternatives };
}

// Null for what does not read as a list of outcomes.
function readAlternativeOutcomes(value: unknown): AlternativeOutcome[] | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const outcomes: AlternativeOutcome[] = [];
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  for (const outcome of value as unknown[]) {
    if (typeof outcome !== 'object' || outcome === null || !('policy' in outcome) || !('kind' in outcome) || !('issued' in outcome)) {
      return null;
    }
    const { policy, kind, issued } = outcome;
    const refusal: unknown = 'refusal' in outcome ? outcome.refusal : null;
    if (typeof policy !== 'string' || (kind !== 'release' && kind !== 'governing')) {
      return null;
    }
    if (issued === true) {
      outcomes.push({ policy, kind, issued });
    } else if (issued === false && typeof refusal === 'object' && refusal !== null) {
      // SAFETY: a non-null object, which the journal keeps as it is.
      outcomes.push({ policy, kind, issued, refusal: refusal as Record<string, unknown> });
    } else {
      return null;
    }
  }
  return outcomes;
}

// The status of the policy service's answer when its token could not sign.
const SIGNER_UNAVAILABLE = 503;
// The status of its answer to labels that leave the place of the document.
const MISPLACED_LABELS = 409;

// The policy service's answer when it did not sign: its refusal of labels
// that leave the place of the document, or the binding written again
// unsigned when its token could not sign; null for any other failure.
function readFailedSigning(status: number, body: unknown): SignatureAnswer | RefusedSigning | null {
  if (status === MISPLACED_LABELS) {
    const reason: unknown = typeof body === 'object' && body !== null && 'error' in body ? body.error : null;
    return typeof reason === 'string' ? { refused: reason } : null;
  }
  return readUnsignedAnswer(status, body);
}

// The policy service's answer when its token could not sign: the binding
// written again unsigned, and why; null for any other failure.
function readUnsignedAnswer(status: number, body: unknown): SignatureAnswer | null {
  if (status !== SIGNER_UNAVAILABLE || typeof body !== 'object' || body === null || !('unsigned' in body) || !('error' in body) || typeof body.error !== 'string') {
    return null;
  }
  const binding = writtenPartOf(body.unsigned);
  const others = readOtherParts(body);
  if (binding === null || others === null) {
    return null;
  }
  return { signed: null, unsigned: { binding, reason: body.error }, ...others, alternatives: [] };
}

// The parts other than the binding that a signing answer gives, and the label
// it replaced; null when they do not read as such.
function readOtherParts(body: object): Pick<SignatureAnswer, 'parts' | 'replacement'> | null {
  if (!('parts' in body) || !('replacement' in body) || !Array.isArray(body.parts)) {
    return null;
  }
  const { parts, replacement } = body;
  const writtenParts: WrittenPart[] = [];
  // SAFETY: Array.isArray found an array; its elements are read as unknown.
  for (const part of parts as unknown[]) {
    const written = writtenPartOf(part);
    if (written === null) {
      return null;
    }
    writtenParts.push(written);
  }
  const replaced =
    typeof replacement === 'object' &&
    replacement !== null &&
    'before' in replacement &&
    (replacement.before === null || typeof replacement.before === 'string') &&
    'after' in replacement &&
    typeof replacement.after === 'string'
      ? { before: replacement.before, after: replacement.after }
      : null;
  if (replacement !== null && replaced === null) {
    return null;
  }
  return { parts: writtenParts, replacement: replaced };
}

function writtenPartOf(value: unknown): WrittenPart | null {
  return typeof value === 'object' && value !== null && 'part' in value && typeof value.part === 'string' && 'xml' in value && typeof value.xml === 'string'
    ? { part: value.part, xml: value.xml }
    : null;
}

function readUploadReading(body: unknown): UploadReading | null {
  if (typeof body !== 'object' || body === null || !('label' in body) || !('documentLabel' in body) || !('signature' in body)) {
    return null;
  }
  const { label, documentLabel, signature } = body;
  if (signature !== 'matched' && signature !== 'not-matched' && signature !== 'signed-by-another-tool' && signature !== 'absent') {
    return null;
  }
  if (documentLabel !== null && typeof documentLabel !== 'string') {
    return null;
  }
  if (label === null) {
    return { label: null, documentLabel, signature };
  }
  const code: unknown = typeof label === 'object' && 'code' in label ? label.code : null;
  const source: unknown = typeof label === 'object' && label !== null && 'source' in label ? label.source : null;
  const known = LABEL_SOURCES.find((candidate) => candidate === source);
  return typeof code === 'string' && known !== undefined ? { label: { code, source: known }, documentLabel, signature } : null;
}
