import type { EnvelopeOpener, OpenedEnvelope } from './envelopes.ts';
import { logProblem } from './log.ts';
import { messages } from './messages.ts';
import type { LabelView } from './policy.ts';
import { envelopeBytes, type StoredPortion } from './portions.ts';

// What the panel knows of an ADatP-4774 label once the policy service has read
// it: the label it designates, none when it designates no valid label, or
// nothing yet when the service could not be asked.
export type LabelReading = { status: 'read'; label: LabelView } | { status: 'invalid' } | { status: 'unchecked' };

// What the panel can show of a portion. An opened portion comes with the label
// bound to its envelope, whether the label authority signed that binding, and
// the label in clear in its part.
export type PortionReading =
  | { status: 'opened'; text: string; boundLabel: LabelReading; labelSigned: boolean; partLabel: LabelReading }
  | Exclude<OpenedEnvelope, { status: 'opened' }>
  | { status: 'unencrypted'; text: string | null }
  | { status: 'unavailable' };

// Reads the label an ADatP-4774 label designates, null when it designates no
// valid label; fails when the policy service cannot be asked.
export type LabelReader = (xml: string) => Promise<LabelView | null>;

// Opens each envelope once while the panel is open. What cannot change is
// kept, keyed by the envelope itself so that a changed envelope is opened
// again: a text, a refusal, a damaged envelope. A failure worth retrying is
// not kept, so a later reading retries it. Labels are read once too, by their
// XML, except when the policy service could not be asked: a later reading
// asks again, without opening the envelope again.
export class PortionReader {
  #opener: EnvelopeOpener;
  #readLabel: LabelReader;
  #kept = new Map<string, OpenedEnvelope>();
  #opening = new Map<string, Promise<OpenedEnvelope>>();
  #labels = new Map<string, LabelReading>();
  #unreadable: ReadonlySet<string> = new Set();

  constructor(opener: EnvelopeOpener, readLabel: LabelReader) {
    this.#opener = opener;
    this.#readLabel = readLabel;
  }

  async read(portion: StoredPortion): Promise<PortionReading> {
    const { content } = portion;
    if (content === null) {
      return { status: 'unavailable' };
    }
    if (content.encoding === 'base64') {
      return { status: 'unencrypted', text: content.text };
    }
    const key = keyOf(portion.id, content.envelope);
    const opened = this.#kept.get(key) ?? (await (this.#opening.get(key) ?? this.#open(key, content.envelope)));
    if (opened.status !== 'opened') {
      return opened;
    }
    const [boundLabel, partLabel] = await Promise.all([this.#labelOf(opened.boundLabelXml), this.#labelOf(portion.partLabelXml)]);
    // Opened as a revocation came, or before its bound label could be read.
    if (boundLabel.status === 'read' && this.#unreadable.has(boundLabel.label.code)) {
      this.#kept.set(key, { status: 'denied' });
      return { status: 'denied' };
    }
    return { status: 'opened', text: opened.text, boundLabel, labelSigned: opened.labelSigned, partLabel };
  }

  // Forgets the texts of portions whose bound labels are among `unreadable`,
  // which the person may no longer read, those read so far and those read
  // from now on: they count as refused until the panel opens again, as
  // OpenTDF would refuse them now.
  forget(unreadable: ReadonlySet<string>): void {
    this.#unreadable = unreadable;
    for (const [key, opened] of this.#kept) {
      const bound = this.#boundLabelOf(opened);
      if (bound?.status === 'read' && unreadable.has(bound.label.code)) {
        this.#kept.set(key, { status: 'denied' });
      }
    }
  }

  // The codes of the labels bound to the texts the panel read.
  boundLabelCodes(): string[] {
    return [...this.#kept.values()].flatMap((opened) => {
      const bound = this.#boundLabelOf(opened);
      return bound?.status === 'read' ? [bound.label.code] : [];
    });
  }

  // Forgets the texts of portions the document no longer holds.
  retain(portions: StoredPortion[]): void {
    const current = new Set(portions.flatMap((portion) => (portion.content?.encoding === 'ztdf' ? [keyOf(portion.id, portion.content.envelope)] : [])));
    for (const key of this.#kept.keys()) {
      if (!current.has(key)) {
        this.#kept.delete(key);
      }
    }
  }

  async #open(key: string, envelope: string): Promise<OpenedEnvelope> {
    const opening = this.#openStored(envelope);
    this.#opening.set(key, opening);
    try {
      const opened = await opening;
      if (opened.status !== 'failed' || !opened.retry) {
        this.#kept.set(key, opened);
      }
      return opened;
    } finally {
      this.#opening.delete(key);
    }
  }

  async #openStored(envelope: string): Promise<OpenedEnvelope> {
    const bytes = envelopeBytes(envelope);
    return bytes === null ? { status: 'failed', reason: messages.envelopeDamaged, retry: false } : this.#opener.open(bytes);
  }

  // The reading of the label bound to an opened envelope, null until read.
  #boundLabelOf(opened: OpenedEnvelope): LabelReading | null {
    return opened.status === 'opened' && opened.boundLabelXml !== null ? (this.#labels.get(opened.boundLabelXml) ?? null) : null;
  }

  async #labelOf(xml: string | null): Promise<LabelReading> {
    if (xml === null) {
      return { status: 'invalid' };
    }
    const known = this.#labels.get(xml);
    if (known !== undefined) {
      return known;
    }
    try {
      const label = await this.#readLabel(xml);
      const reading: LabelReading = label === null ? { status: 'invalid' } : { status: 'read', label };
      this.#labels.set(xml, reading);
      return reading;
    } catch (error: unknown) {
      logProblem('Reading a label', error);
      return { status: 'unchecked' };
    }
  }
}

export interface LabelCheck {
  // The label whose marking the portion shows.
  shown: LabelView | null;
  warning: string | null;
}

// The label whose marking a portion shows, next to it in the panel, in the
// bubble at the cursor and on its own page, and the warning that goes with it.
export function shownLabelOf(portion: StoredPortion, reading: PortionReading | null, labels: LabelView[]): LabelCheck {
  const clearLabel = labels.find((candidate) => candidate.code === portion.labelCode) ?? null;
  return labelCheck(portion, clearLabel, reading);
}

// For a reader who opened the envelope, the label bound to it prevails over
// the label in clear, in the tag and in the part, which a co-author could have
// changed. A binding the label authority did not sign is pointed out: anyone
// able to read the portion could have bound another label. Labels not read yet
// are checked at a later reading.
function labelCheck(portion: StoredPortion, clearLabel: LabelView | null, reading: PortionReading | null): LabelCheck {
  if (reading?.status !== 'opened' || reading.boundLabel.status === 'unchecked' || reading.partLabel.status === 'unchecked') {
    return { shown: clearLabel, warning: null };
  }
  if (reading.boundLabel.status === 'invalid') {
    return { shown: clearLabel, warning: messages.boundLabelUnreadable };
  }
  const bound = reading.boundLabel.label;
  const clearCodes = [portion.labelCode, portion.partLabelCode, reading.partLabel.status === 'read' ? reading.partLabel.label.code : null];
  const matching = clearCodes.every((code) => code === bound.code);
  const warnings = [matching ? null : messages.labelMismatch, reading.labelSigned ? null : messages.boundLabelUnsigned].filter((warning) => warning !== null);
  return { shown: matching ? clearLabel : bound, warning: warnings.length === 0 ? null : warnings.join(' ') };
}

function keyOf(portionId: string, envelope: string): string {
  return `${portionId}:${envelope}`;
}
