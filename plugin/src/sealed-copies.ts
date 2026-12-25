import type { OpenedSealedCopy, SealedCopyOpener } from './envelopes.ts';
import { logProblem } from './log.ts';
import { messages } from './messages.ts';
import type { LabelView, PolicyService } from './policy.ts';
import { givesEnvelopeAttributes, PolicyAnswers } from './policy-answers.ts';

// What the portal's upload page can do with a sealed copy a person chose. An
// opened copy gives the file it holds, and the document label bound to it,
// checked against the copy's envelope attributes, with whether the label
// authority signed that binding. A person whose clearance does not allow the
// label is denied: the KAS gave no key, so nothing in clear reached their
// browser. A copy whose bound label does not give its envelope attributes is
// refused.
export type SealedCopyReading =
  | { status: 'opened'; file: Uint8Array<ArrayBuffer>; label: LabelView; labelSigned: boolean }
  | Exclude<OpenedSealedCopy, { status: 'opened' }>
  | { status: 'mislabelled' };

type Opened = Extract<OpenedSealedCopy, { status: 'opened' }>;

// Opens a sealed copy as the panel opens a portion's envelope, with the same
// checks on its label (ADR 0010): the label bound to the copy must designate a
// label of the security policy, and give the copy's envelope attributes, on
// which the KAS decided; a binding that the label authority did not sign is
// reported with the reading, not refused. The reader keeps no copy, only the
// policy service's answers about labels, which the page's next reading does
// not ask again. When the policy service cannot be asked, the reading is a
// failure worth retrying.
export class SealedCopyReader {
  #opener: SealedCopyOpener;
  #labels: PolicyAnswers<LabelView | null>;
  #attributes: PolicyAnswers<string[] | null>;

  constructor(opener: SealedCopyOpener, policyService: PolicyService) {
    this.#opener = opener;
    this.#labels = new PolicyAnswers((text) => policyService.readLabel(text));
    this.#attributes = new PolicyAnswers((code) => policyService.attributesOf(code));
  }

  async read(copy: Uint8Array): Promise<SealedCopyReading> {
    const opened = await this.#opener.openCopy(copy);
    if (opened.status !== 'opened') {
      return opened;
    }
    try {
      return await this.#checked(opened);
    } catch (error: unknown) {
      logProblem('Checking a sealed copy label', error);
      return { status: 'failed', reason: messages.labelUnchecked, retry: true };
    }
  }

  async #checked({ file, attributes, boundLabel }: Opened): Promise<SealedCopyReading> {
    const label = await this.#labels.of(boundLabel.text);
    if (label === null) {
      return { status: 'failed', reason: messages.copyLabelUnreadable, retry: false };
    }
    if (!givesEnvelopeAttributes(await this.#attributes.of(label.code), attributes)) {
      return { status: 'mislabelled' };
    }
    return { status: 'opened', file, label, labelSigned: boundLabel.binding === 'label-authority' };
  }
}
