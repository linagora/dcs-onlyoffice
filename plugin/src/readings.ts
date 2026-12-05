import type { EnvelopeOpener, OpenedEnvelope } from './envelopes.ts';
import { logProblem } from './log.ts';
import { messages } from './messages.ts';
import type { LabelView, Marking, PolicyService } from './policy.ts';
import { envelopeBytes, type StoredPortion } from './portions.ts';
import { withTimeout } from './time.ts';

// What the panel knows of an ADatP-4774 label once the policy service has read
// it: the label it designates, or none when it designates no valid label.
export type LabelReading = { status: 'read'; label: LabelView } | { status: 'invalid' };

// What the panel can show of a portion. An opened portion comes with the label
// bound to its envelope, whether the label authority signed that binding, the
// label in clear in its part, and the code of the label checked against its
// envelope attributes. A portion whose label does not give its envelope
// attributes is refused.
export type PortionReading =
  | { status: 'opened'; text: string; boundLabel: LabelReading; labelSigned: boolean; partLabel: LabelReading; checkedLabelCode: string }
  | Exclude<OpenedEnvelope, { status: 'opened' }>
  | { status: 'mislabelled' }
  | { status: 'unencrypted'; text: string | null }
  | { status: 'unavailable' };

type Opened = Extract<OpenedEnvelope, { status: 'opened' }>;

// What the reader keeps of an envelope: how it opened, or the refusal of the
// label it was shown under.
type KeptReading = OpenedEnvelope | { status: 'mislabelled' };

// Opens each envelope once while the panel is open. What cannot change is
// kept, keyed by the envelope itself so that a changed envelope is opened
// again: a text, a refusal, a damaged envelope. A failure worth retrying is
// not kept, so a later reading retries it.
// Before a text is shown, the label shown with it is checked against its
// envelope attributes: the bound label when it designates a valid label, the
// label in clear otherwise. A label that gives other attribute values refuses
// the portion until its envelope changes. Labels are read once, by their XML,
// and their attribute values asked once, by their code, even for portions
// read at the same time. When the policy service cannot be asked, the reading
// is a failure worth retrying: a later reading asks again, without opening
// the envelope again.
export class PortionReader {
  #opener: EnvelopeOpener;
  #kept = new Map<string, KeptReading>();
  #opening = new Map<string, Promise<OpenedEnvelope>>();
  #labels: PolicyAnswers<LabelReading>;
  #attributes: PolicyAnswers<string[] | null>;
  #unreadable: ReadonlySet<string> = new Set();

  constructor(opener: EnvelopeOpener, policyService: PolicyService) {
    this.#opener = opener;
    this.#labels = new PolicyAnswers<LabelReading>(async (xml) => {
      const label = await policyService.readLabel(xml);
      return label === null ? { status: 'invalid' } : { status: 'read', label };
    });
    this.#attributes = new PolicyAnswers((code) => policyService.attributesOf(code));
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
    const kept = this.#kept.get(key) ?? (await (this.#opening.get(key) ?? this.#open(key, content.envelope)));
    if (kept.status !== 'opened') {
      return kept;
    }
    try {
      return await this.#checked(key, portion, kept);
    } catch (error: unknown) {
      logProblem('Checking a portion label', error);
      return { status: 'failed', reason: messages.labelUnchecked, retry: true };
    }
  }

  // Forgets the texts of portions whose bound labels are among `unreadable`,
  // which the person may no longer read, those read so far and those read
  // from now on: they count as refused until the panel opens again, as
  // OpenTDF would refuse them now.
  forget(unreadable: ReadonlySet<string>): void {
    this.#unreadable = unreadable;
    for (const [key, kept] of this.#kept) {
      const bound = this.#boundLabelOf(kept);
      if (bound?.status === 'read' && unreadable.has(bound.label.code)) {
        this.#kept.set(key, { status: 'denied' });
      }
    }
  }

  // The codes of the labels bound to the texts the panel read.
  boundLabelCodes(): string[] {
    return [...this.#kept.values()].flatMap((kept) => {
      const bound = this.#boundLabelOf(kept);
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

  // The reading of an opened envelope, once the label it would be shown under
  // is checked against its envelope attributes.
  async #checked(key: string, portion: StoredPortion, opened: Opened): Promise<PortionReading> {
    const [boundLabel, partLabel] = await Promise.all([this.#labelOf(opened.boundLabel?.xml ?? null), this.#labelOf(portion.partLabelXml)]);
    const shownCode = boundLabel.status === 'read' ? boundLabel.label.code : portion.labelCode;
    if (!givesEnvelopeAttributes(await this.#attributes.of(shownCode), opened.attributes)) {
      this.#kept.set(key, { status: 'mislabelled' });
      return { status: 'mislabelled' };
    }
    // A reading of the same envelope may have refused it meanwhile, under a
    // label in clear that a co-author lowered as this check ran, or a
    // revocation denied it: that stands until the envelope changes.
    const kept = this.#kept.get(key);
    if (kept !== undefined && kept.status !== 'opened') {
      return kept;
    }
    // Opened as a revocation came, or before its bound label could be read.
    if (boundLabel.status === 'read' && this.#unreadable.has(boundLabel.label.code)) {
      this.#kept.set(key, { status: 'denied' });
      return { status: 'denied' };
    }
    return {
      status: 'opened',
      text: opened.text,
      boundLabel,
      labelSigned: opened.boundLabel?.binding === 'label-authority',
      partLabel,
      checkedLabelCode: shownCode,
    };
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
  #boundLabelOf(kept: KeptReading): LabelReading | null {
    return kept.status === 'opened' && kept.boundLabel !== null ? (this.#labels.given(kept.boundLabel.xml) ?? null) : null;
  }

  async #labelOf(xml: string | null): Promise<LabelReading> {
    return xml === null ? { status: 'invalid' } : this.#labels.of(xml);
  }
}

// How long a reading waits for the policy service's answer to a question.
const POLICY_ANSWER_TIMEOUT_MS = 20_000;

// The policy service's answers, by question, kept once given. A question is
// asked once, however many readings need its answer meanwhile, and asked
// again when the policy service could not answer it, or not in time.
class PolicyAnswers<Answer> {
  #ask: (question: string) => Promise<Answer>;
  #given = new Map<string, Answer>();
  #asked = new Map<string, Promise<Answer>>();

  constructor(ask: (question: string) => Promise<Answer>) {
    this.#ask = ask;
  }

  // The answer given so far, undefined until the policy service gives it.
  given(question: string): Answer | undefined {
    return this.#given.get(question);
  }

  async of(question: string): Promise<Answer> {
    const given = this.#given.get(question);
    return given === undefined ? (this.#asked.get(question) ?? this.#askOnce(question)) : given;
  }

  async #askOnce(question: string): Promise<Answer> {
    const asked = withTimeout(this.#ask(question), POLICY_ANSWER_TIMEOUT_MS, 'The policy service did not answer in time');
    this.#asked.set(question, asked);
    try {
      const answer = await asked;
      this.#given.set(question, answer);
      return answer;
    } finally {
      this.#asked.delete(question);
    }
  }
}

// Whether a label's attribute values are the envelope attributes, in any
// order.
function givesEnvelopeAttributes(labelAttributes: string[] | null, envelopeAttributes: string[]): boolean {
  if (labelAttributes === null) {
    return false;
  }
  const given = new Set(labelAttributes);
  const expected = new Set(envelopeAttributes);
  return given.size === expected.size && [...given].every((attribute) => expected.has(attribute));
}

// What a portion shows of its label, next to it in the panel, in the bubble at
// the cursor and on its own page: the label whose marking it shows, null when
// the policy does not know it, and the warning that goes with it.
export interface ShownLabel {
  label: LabelView | null;
  marking: Marking;
  warning: string | null;
}

// For a reader who opened the envelope, the label bound to it prevails over
// the label in clear, in the tag and in the part, which a co-author could have
// changed. A binding the label authority did not sign is pointed out: anyone
// able to read the portion, or with a key of their own anyone able to edit the
// file, could have bound another label with the same attribute values. A
// refused portion shows no label: the one it was refused for gives other
// access rules than its envelope, and may be a lower one that someone set.
export function shownLabelOf(portion: StoredPortion, reading: PortionReading | null, labels: LabelView[]): ShownLabel {
  if (reading?.status === 'mislabelled') {
    return { label: null, marking: { text: messages.refusedLabel, color: null }, warning: null };
  }
  const clearLabel = labels.find((candidate) => candidate.code === portion.labelCode) ?? null;
  if (reading?.status !== 'opened') {
    return { label: clearLabel, marking: markingOf(clearLabel, portion.labelCode), warning: null };
  }
  // Without a readable bound label, the label in clear that the text was
  // checked under: a co-author may have changed it since, and the next
  // reading checks the new one.
  if (reading.boundLabel.status === 'invalid') {
    const checked = labels.find((candidate) => candidate.code === reading.checkedLabelCode) ?? null;
    return { label: checked, marking: markingOf(checked, reading.checkedLabelCode), warning: messages.boundLabelUnreadable };
  }
  const bound = reading.boundLabel.label;
  const matching = labelsAgree(portion, reading);
  const warnings = [matching ? null : messages.labelMismatch, reading.labelSigned ? null : messages.boundLabelUnsigned].filter((warning) => warning !== null);
  const label = matching ? clearLabel : bound;
  return { label, marking: markingOf(label, portion.labelCode), warning: warnings.length === 0 ? null : warnings.join(' ') };
}

// Whether the labels of an opened portion agree: its bound label can be read,
// and its label in clear, in its tag and in its part, is the same label. Only
// then may its author change or delete it, so as not to carry over a label in
// doubt. A binding that the label authority did not sign, such as the HMAC of
// a portion sealed before it signed bindings, does not stand in the way: a
// change seals the portion again, under its signature.
export function labelsAgree(portion: StoredPortion, reading: PortionReading): boolean {
  if (reading.status !== 'opened' || reading.boundLabel.status !== 'read') {
    return false;
  }
  const bound = reading.boundLabel.label.code;
  const clearCodes = [portion.labelCode, portion.partLabelCode, reading.partLabel.status === 'read' ? reading.partLabel.label.code : null];
  return clearCodes.every((code) => code === bound);
}

// The marking of a label, or its code alone when the policy has no such label.
function markingOf(label: LabelView | null, labelCode: string): Marking {
  return label?.marking ?? { text: labelCode, color: null };
}

function keyOf(portionId: string, envelope: string): string {
  return `${portionId}:${envelope}`;
}
