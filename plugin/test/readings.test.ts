import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EnvelopeOpener, OpenedEnvelope } from '../src/envelopes.ts';
import type { LabelView } from '../src/policy.ts';
import type { StoredPortion } from '../src/portions.ts';
import { PortionReader, shownLabelOf } from '../src/readings.ts';

// Two labels of the demo policy, as the policy service describes them. Their
// categories play no part in a reading.
const DIFFUSION_RESTREINTE: LabelView = {
  code: 'DEMO-FR:2',
  policy: 'DEMO-FR',
  classification: 'DIFFUSION RESTREINTE',
  categories: [],
  marking: { text: 'DIFFUSION RESTREINTE', color: null },
};
const SPECIAL_FRANCE: LabelView = {
  code: 'DEMO-FR:2/1.1',
  policy: 'DEMO-FR',
  classification: 'DIFFUSION RESTREINTE',
  categories: [],
  marking: { text: 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE', color: null },
};
const POLICY_LABELS = [DIFFUSION_RESTREINTE, SPECIAL_FRANCE];

// The same labels as ADatP-4774 XML, as a portion's part or envelope carries
// them, which only the fake policy service below reads.
const DIFFUSION_RESTREINTE_XML = '<originatorConfidentialityLabel>DIFFUSION RESTREINTE</originatorConfidentialityLabel>';
const SPECIAL_FRANCE_XML = '<originatorConfidentialityLabel>SPÉCIAL FRANCE</originatorConfidentialityLabel>';

const TEXT = 'The text of the portion';

// An envelope as the document stores it, in base64. The fake OpenTDF below
// tells envelopes apart by their name.
function envelopeNamed(name: string): string {
  return Buffer.from(name).toString('base64');
}

// OpenTDF as the panel reaches it: for each envelope, the outcomes of its
// successive openings, the last one repeating.
class FakeOpenTdf implements EnvelopeOpener {
  #outcomes = new Map<string, OpenedEnvelope[]>();

  answer(envelope: string, ...outcomes: OpenedEnvelope[]): void {
    this.#outcomes.set(envelope, outcomes);
  }

  async open(envelope: Uint8Array): Promise<OpenedEnvelope> {
    const outcomes = this.#outcomes.get(Buffer.from(envelope).toString('base64')) ?? [];
    const next = outcomes.length > 1 ? outcomes.shift() : outcomes[0];
    if (next === undefined) {
      throw new Error('The fake OpenTDF knows no such envelope');
    }
    return next;
  }
}

// The policy service as it reads ADatP-4774 labels: it knows the two labels
// above, and may not answer.
class FakePolicyService {
  answering = true;

  readLabel = async (xml: string): Promise<LabelView | null> => {
    if (!this.answering) {
      throw new Error('The policy service did not answer');
    }
    return xml === DIFFUSION_RESTREINTE_XML ? DIFFUSION_RESTREINTE : xml === SPECIAL_FRANCE_XML ? SPECIAL_FRANCE : null;
  };
}

// An opened envelope, with the label bound to it, if any, and whether the
// label authority signed that binding.
function opened(boundLabelXml: string | null, labelSigned: boolean): OpenedEnvelope {
  return { status: 'opened', text: TEXT, boundLabelXml, labelSigned };
}

// A protected portion, whose label in clear is the same in its tag and in its
// part.
function storedPortion(envelope: string, clearLabel: LabelView, clearLabelXml: string): StoredPortion {
  return {
    id: 'portion-1',
    labelCode: clearLabel.code,
    partLabelCode: clearLabel.code,
    partLabelXml: clearLabelXml,
    version: 1,
    content: { encoding: 'ztdf', envelope },
    internalId: 'control-1',
  };
}

describe("the panel's reading of portions", () => {
  it('refuses a portion whose envelope the person may not open', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, { status: 'denied' });
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);

    assert.deepEqual(await reader.read(storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML)), { status: 'denied' });
  });

  it('shows the label bound to an envelope, when it is the label in clear, without a warning', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened(SPECIAL_FRANCE_XML, true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const reading = await reader.read(portion);

    assert.deepEqual(shownLabelOf(portion, reading, POLICY_LABELS), { shown: SPECIAL_FRANCE, warning: null });
  });

  it('shows the label bound to an envelope over a label in clear that differs, with a warning', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened(SPECIAL_FRANCE_XML, true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE_XML);

    const reading = await reader.read(portion);

    assert.deepEqual(shownLabelOf(portion, reading, POLICY_LABELS), {
      shown: SPECIAL_FRANCE,
      warning: "The label in clear does not match the label bound to this portion's envelope, shown above.",
    });
  });

  it('shows the label in clear, with a warning, when no label is bound to the envelope', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened(null, false));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const reading = await reader.read(portion);

    assert.deepEqual(shownLabelOf(portion, reading, POLICY_LABELS), {
      shown: SPECIAL_FRANCE,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('shows the label in clear, with a warning, when the label bound to the envelope designates no valid label', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened('<originatorConfidentialityLabel>UNKNOWN</originatorConfidentialityLabel>', true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const reading = await reader.read(portion);

    assert.deepEqual(shownLabelOf(portion, reading, POLICY_LABELS), {
      shown: SPECIAL_FRANCE,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('points out a label bound to the envelope that the label authority did not sign', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened(SPECIAL_FRANCE_XML, false));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const reading = await reader.read(portion);

    assert.deepEqual(shownLabelOf(portion, reading, POLICY_LABELS), {
      shown: SPECIAL_FRANCE,
      warning: "The label authority did not sign the label bound to this portion's envelope: anyone able to read the portion could have changed it.",
    });
  });

  it('checks the labels at a later reading when the policy service could not read them', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, opened(SPECIAL_FRANCE_XML, true));
    const policyService = new FakePolicyService();
    const reader = new PortionReader(openTdf, policyService.readLabel);
    const portion = storedPortion(envelope, DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE_XML);

    policyService.answering = false;
    const unchecked = shownLabelOf(portion, await reader.read(portion), POLICY_LABELS);
    policyService.answering = true;
    const checked = shownLabelOf(portion, await reader.read(portion), POLICY_LABELS);

    assert.deepEqual(
      [unchecked, checked],
      [
        { shown: DIFFUSION_RESTREINTE, warning: null },
        { shown: SPECIAL_FRANCE, warning: "The label in clear does not match the label bound to this portion's envelope, shown above." },
      ],
    );
  });

  it('opens an envelope again at the next reading when its opening is worth retrying', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, { status: 'failed', reason: 'The key service did not answer', retry: true }, opened(SPECIAL_FRANCE_XML, true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'opened']);
  });

  it('keeps a failure that a new opening would not change', async () => {
    const envelope = envelopeNamed('special-france');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, { status: 'failed', reason: 'the stored envelope is damaged', retry: false }, opened(SPECIAL_FRANCE_XML, true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);
    const portion = storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'failed']);
  });

  it('keeps what an opening gave until the envelope changes', async () => {
    const envelope = envelopeNamed('special-france');
    const changedEnvelope = envelopeNamed('special-france, changed');
    const openTdf = new FakeOpenTdf();
    openTdf.answer(envelope, { status: 'denied' }, opened(SPECIAL_FRANCE_XML, true));
    openTdf.answer(changedEnvelope, opened(SPECIAL_FRANCE_XML, true));
    const reader = new PortionReader(openTdf, new FakePolicyService().readLabel);

    const first = await reader.read(storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML));
    const second = await reader.read(storedPortion(envelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML));
    const changed = await reader.read(storedPortion(changedEnvelope, SPECIAL_FRANCE, SPECIAL_FRANCE_XML));

    assert.deepEqual([first.status, second.status, changed.status], ['denied', 'denied', 'opened']);
  });
});
