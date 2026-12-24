import type { FastifyBaseLogger } from 'fastify';
import type { UserIdentity } from './auth/sessions.ts';
import type { AlternativeOutcome, CarriedLabel, UploadReading } from './binding-signature.ts';
import type { FileLabels } from './document-labels.ts';
import { type Journal, type JournalCategory, type JournalPerson, journalPerson } from './journal.ts';
import type { PolicyService } from './policy-service.ts';

const LOWERING_TIMEOUT_MS = 10_000;

// A change of a document's base label, from `before` to `after`, null when
// the document has none.
export interface BaseLabelChange {
  documentId: string;
  before: string | null;
  after: string | null;
}

// A portion's label and version, as the portion's part in the file holds
// them; the version is null in a part older than versions.
export interface PortionState {
  label: string;
  version: number | null;
}

// A change of a protected portion the panel made: of its text, its label or
// both. The journal never holds a portion's text.
export interface PortionChange {
  documentId: string;
  portion: string;
  before: PortionState;
  after: PortionState;
}

// A protected portion the panel deleted, with its last label and version.
export interface PortionDeletion {
  documentId: string;
  portion: string;
  before: PortionState;
}

// Content already in a document that the panel protected as a new portion,
// with its label and version: that content went through the Document
// Server in clear before, as its author was warned.
export interface ExistingContentProtection {
  documentId: string;
  portion: string;
  after: PortionState;
}

// Where a copy in clear stands, by an identifier that names the place and
// says nothing of its content: the editor's identifier of the paragraph of a
// text document that holds it, or the row of a workbook's sheet that does,
// by the position of the sheet in the workbook and the row's own number, both
// counted from 1, such as 2:14. A sheet's name is a text its author chose,
// which the journal never holds.
export type CopyPlace = { paragraph: string } | { row: string };

// The text of a protected portion that a panel found in clear in the
// document's own content, where anyone who may open the document reads it:
// the portion and the label it shows, and where the copy stands. The journal
// never holds the text.
export type CopyInClear = { documentId: string; portion: string; label: string } & CopyPlace;

// A DOCX a person brought into the portal as a new document: the base label
// it got, the label the file carried, as a base label, and where that came
// from, null for none, and whether the file's binding signature matched.
export interface DocumentUpload {
  documentId: string;
  base: string;
  read: CarriedLabel | null;
  signature: UploadReading['signature'];
  // The mission whose space the file was uploaded into, null for none.
  mission: string | null;
  // What became of its alternative labels under the policy that governs its
  // place, when its labels are under another (ADR 0026); null otherwise.
  alternative: AlternativeOutcome | null;
}

// A document created from a template in a mission's space, with the base
// label the portal gave it: the least restrictive the space offers.
export interface DocumentCreation {
  documentId: string;
  template: string;
  base: string;
  mission: string;
}

// The label changes of the journal. Any editor can change a label in the
// file, and the panel offers lower ones only to administrators: the portal
// records every lowering. The panel reports its own changes, deletions and
// protections of existing content, with the person who made them; a save
// that lowers a label or removes a portion is recorded too, with the people
// of its editing session, whatever made the change. Removing the base label
// counts as lowering it, and a first base label lowers the default label
// when it is less restrictive. The panel also reports each copy in clear it
// finds, with the person whose panel found it: it is a finding, not a
// change, kept beside the changes for the people who read them.
export class LabelJournal {
  #policyService: PolicyService;
  #journal: Journal;
  #log: FastifyBaseLogger;

  constructor(policyService: PolicyService, journal: Journal, log: FastifyBaseLogger) {
    this.#policyService = policyService;
    this.#journal = journal;
    this.#log = log;
  }

  async recordBaseLabelReport(change: BaseLabelChange, author: UserIdentity): Promise<void> {
    const lowering = await this.#lowering(change.before, change.after);
    this.#recordReport('label', change, author, lowering, { changed: 'Base label changed in the panel', lowered: 'Base label lowered in the panel' });
  }

  async recordPortionReport(change: PortionChange, author: UserIdentity): Promise<void> {
    const lowering = await this.#lowering(change.before.label, change.after.label);
    this.#recordReport('label', change, author, lowering, { changed: 'Portion changed in the panel', lowered: 'Portion label lowered in the panel' });
  }

  recordPortionDeletion({ documentId, ...deletion }: PortionDeletion, author: UserIdentity): void {
    this.#recordAuthored('label', 'info', 'Portion deleted in the panel', documentId, { ...deletion, user: author.id }, author);
  }

  recordExistingContentProtection({ documentId, ...protection }: ExistingContentProtection, author: UserIdentity): void {
    this.#recordAuthored('label', 'info', 'Existing content protected in the panel', documentId, { ...protection, user: author.id }, author);
  }

  // A warning: whoever may open the document reads the copy, whatever the
  // clearance that the portion's label asks for.
  recordCopyInClear({ documentId, ...copy }: CopyInClear, author: UserIdentity): void {
    this.#recordAuthored('label', 'warn', 'Copy in clear found by the panel', documentId, { ...copy, user: author.id }, author);
  }

  // An upload is recorded as a change of the label the file carried, which
  // `lowering` tells whether the base label lowers. A file that came in a
  // sealed copy says so, with the document label bound to the copy.
  recordUpload(upload: DocumentUpload, lowering: boolean | null, author: UserIdentity, sealedCopyLabel: string | null = null): void {
    const entry = sealedCopyLabel === null ? upload : { ...upload, sealedCopyLabel };
    const uploaded = sealedCopyLabel === null ? 'Document uploaded' : 'Document uploaded from a sealed copy';
    this.#recordReport('upload', entry, author, lowering, { changed: uploaded, lowered: `${uploaded}, its label lowered` });
  }

  // What a save changed in the labels in clear of a stored file: its base
  // label, and the portions it already held, one of which is removed with
  // its placeholder, whatever becomes of its part.
  async recordSave(documentId: string, before: FileLabels, after: FileLabels, session: JournalPerson[]): Promise<void> {
    const sessionUsers = session.map((person) => person.id);
    const baseLowering = await this.#lowering(before.base, after.base);
    this.#recordSaved(documentId, { before: before.base, after: after.base, sessionUsers }, session, baseLowering, 'Base label');
    for (const [portion, previous] of before.portions) {
      const labels = after.portions.get(portion) ?? { part: null, tag: null };
      if (previous.tag !== null && labels.tag === null) {
        this.#journal.record({
          category: 'save',
          level: 'warn',
          message: 'Portion removed',
          documentId,
          fields: { portion, before: previous, after: labels, sessionUsers },
          people: session,
        });
      } else if (after.portions.has(portion)) {
        const lowerings = await Promise.all([this.#portionLowering(previous.part, labels.part), this.#portionLowering(previous.tag, labels.tag)]);
        const lowering = lowerings.includes(true) ? true : lowerings.includes(null) ? null : false;
        this.#recordSaved(documentId, { portion, before: previous, after: labels, sessionUsers }, session, lowering, 'Portion label');
      }
    }
  }

  recordCreationInSpace({ documentId, ...creation }: DocumentCreation, author: UserIdentity): void {
    this.#recordAuthored('label', 'info', 'Document created in a mission space', documentId, { ...creation, user: author.id }, author);
  }

  // A save that the policy service refused to sign, since its labels take the
  // document out of its mission's space, or into one when it is outside any
  // mission, or whose labels it could not check, for a document of a
  // mission's space (ADR 0022): the portal did not store it.
  recordRefusedSave(documentId: string, mission: string | null, reason: string, session: JournalPerson[]): void {
    const sessionUsers = session.map((person) => person.id);
    this.#journal.record({ category: 'save', level: 'warn', message: 'Save refused for its labels', documentId, fields: { mission, reason, sessionUsers }, people: session });
  }

  // Every change the panel reports is recorded.
  #recordReport(
    category: JournalCategory,
    { documentId, ...change }: { documentId: string },
    author: UserIdentity,
    lowering: boolean | null,
    messages: { changed: string; lowered: string },
  ): void {
    const message = lowering === null ? `${messages.changed}, and whether it was lowered is unknown` : lowering ? messages.lowered : messages.changed;
    this.#recordAuthored(category, lowering === null ? 'warn' : 'info', message, documentId, { ...change, user: author.id, lowering }, author);
  }

  // An entry that names the person who acted.
  #recordAuthored(
    category: JournalCategory,
    level: 'info' | 'warn',
    message: string,
    documentId: string,
    fields: Record<string, unknown>,
    author: UserIdentity,
  ): void {
    this.#journal.record({ category, level, message, documentId, fields, people: [journalPerson('author', author)] });
  }

  // Only lowerings, and labels that may be lowered, are recorded.
  #recordSaved(
    documentId: string,
    fields: Record<string, unknown>,
    session: JournalPerson[],
    lowering: boolean | null,
    subject: 'Base label' | 'Portion label',
  ): void {
    if (lowering !== false) {
      const message = lowering === true ? `${subject} lowered` : `${subject} changed, and whether it was lowered is unknown`;
      this.#journal.record({ category: 'save', level: 'warn', message, documentId, fields, people: session });
    }
  }

  async #lowering(before: string | null, after: string | null): Promise<boolean | null> {
    return isLowering(this.#policyService, before, after, this.#log);
  }

  // A portion without a label had none to lower.
  async #portionLowering(before: string | null, after: string | null): Promise<boolean | null> {
    return before === null ? false : this.#lowering(before, after);
  }
}

// Whether a label replaces a more restrictive one, by the rules of its
// security policy; removing a label lowers it. The former label is null for
// a document that had no base label, and counted as the default label. Null
// when the policy service cannot tell.
export async function isLowering(policyService: PolicyService, before: string | null, after: string | null, log: FastifyBaseLogger): Promise<boolean | null> {
  if (before === after) {
    return false;
  }
  if (after === null) {
    return true;
  }
  try {
    const body = await policyService.json('/labels/lowering', { method: 'POST', body: { from: before, to: after }, timeoutMs: LOWERING_TIMEOUT_MS });
    if (typeof body !== 'object' || body === null || !('lowering' in body) || typeof body.lowering !== 'boolean') {
      throw new Error('the policy service answered no lowering');
    }
    return body.lowering;
  } catch (error: unknown) {
    log.error({ before, after, err: error }, 'The policy service could not tell whether a label is lowered');
    return null;
  }
}
