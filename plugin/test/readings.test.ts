import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EnvelopeOpener, OpenedEnvelope } from '../src/envelopes.ts';
import type { LabelView } from '../src/policy.ts';
import type { StoredPortion } from '../src/portions.ts';
import { PortionReader, type ShownLabel, shownLabelOf } from '../src/readings.ts';

// A label of the demo policy, as the policy service describes it, with a
// stand-in for its ADatP-4774 XML, which only the fake policy service below
// reads.
interface DemoLabel {
  view: LabelView;
  xml: string;
}

const DIFFUSION_RESTREINTE: DemoLabel = {
  view: {
    code: 'DEMO-FR:2',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [],
    marking: { text: 'DIFFUSION RESTREINTE', color: '#E8590C' },
  },
  xml: '<originatorConfidentialityLabel>DIFFUSION RESTREINTE</originatorConfidentialityLabel>',
};
const SPECIAL_FRANCE: DemoLabel = {
  view: {
    code: 'DEMO-FR:2/1.1',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [{ tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['SPECIAL FRANCE'] }],
    marking: { text: 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE', color: '#E8590C' },
  },
  xml: '<originatorConfidentialityLabel>SPECIAL FRANCE</originatorConfidentialityLabel>',
};
const POLICY_LABELS = [DIFFUSION_RESTREINTE.view, SPECIAL_FRANCE.view];

// A stand-in for ADatP-4774 XML that designates no label of the policy.
const NO_LABEL_XML = '<originatorConfidentialityLabel>UNKNOWN</originatorConfidentialityLabel>';

const TEXT = 'The text of the portion';

// A portion's envelope as the document stores it, in base64, and the one
// that replaces it when the portion changes.
const ENVELOPE = Buffer.from('an envelope').toString('base64');
const CHANGED_ENVELOPE = Buffer.from('the envelope of the changed portion').toString('base64');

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

// The policy service as it reads ADatP-4774 labels: it knows the labels of
// the demo policy above, and may not answer.
class FakePolicyService {
  answering = true;

  readLabel = async (xml: string): Promise<LabelView | null> => {
    if (!this.answering) {
      throw new Error('The policy service did not answer');
    }
    return [DIFFUSION_RESTREINTE, SPECIAL_FRANCE].find((label) => label.xml === xml)?.view ?? null;
  };
}

// The panel's portion reader, with the fakes of the systems it reaches.
function newReader(): { reader: PortionReader; openTdf: FakeOpenTdf; policyService: FakePolicyService } {
  const openTdf = new FakeOpenTdf();
  const policyService = new FakePolicyService();
  return { reader: new PortionReader(openTdf, policyService.readLabel), openTdf, policyService };
}

// An opened envelope, with the label bound to it, if any, and whether the
// label authority signed that binding.
function opened(boundLabelXml: string | null, labelSigned: boolean): OpenedEnvelope {
  return { status: 'opened', text: TEXT, boundLabelXml, labelSigned };
}

// A protected portion, whose label in clear is the same in its tag and in its
// part.
function storedPortion(clearLabel: DemoLabel, envelope: string = ENVELOPE): StoredPortion {
  return {
    id: 'portion-1',
    labelCode: clearLabel.view.code,
    partLabelCode: clearLabel.view.code,
    partLabelXml: clearLabel.xml,
    version: 1,
    content: { encoding: 'ztdf', envelope },
    internalId: 'control-1',
  };
}

// What the panel shows of the label of a portion stored in ENVELOPE, once
// OpenTDF opened the envelope.
async function shownOnceOpened(portion: StoredPortion, opening: OpenedEnvelope): Promise<ShownLabel> {
  const { reader, openTdf } = newReader();
  openTdf.answer(ENVELOPE, opening);
  return shownLabelOf(portion, await reader.read(portion), POLICY_LABELS);
}

describe("the panel's reading of portions", () => {
  it('refuses a portion whose envelope the person may not open', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'denied' });

    assert.deepEqual(await reader.read(storedPortion(SPECIAL_FRANCE)), { status: 'denied' });
  });

  it('shows the label bound to an envelope, when it is the label in clear, without a warning', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE.xml, true)), {
      label: SPECIAL_FRANCE.view,
      warning: null,
    });
  });

  // A co-author can change the label in clear in each place that holds it.
  const changesInClear: [string, StoredPortion][] = [
    ['the tag', { ...storedPortion(SPECIAL_FRANCE), labelCode: DIFFUSION_RESTREINTE.view.code }],
    ["the part's code", { ...storedPortion(SPECIAL_FRANCE), partLabelCode: DIFFUSION_RESTREINTE.view.code }],
    ["the part's ADatP-4774 XML", { ...storedPortion(SPECIAL_FRANCE), partLabelXml: DIFFUSION_RESTREINTE.xml }],
  ];
  for (const [place, portion] of changesInClear) {
    it(`shows the label bound to an envelope, with a warning, when the label in clear differs in ${place}`, async () => {
      assert.deepEqual(await shownOnceOpened(portion, opened(SPECIAL_FRANCE.xml, true)), {
        label: SPECIAL_FRANCE.view,
        warning: "The label in clear does not match the label bound to this portion's envelope, shown above.",
      });
    });
  }

  it('shows the label in clear, with a warning, when no label is bound to the envelope', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(null, false)), {
      label: SPECIAL_FRANCE.view,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('shows the label in clear, with a warning, when the label bound to the envelope designates no valid label', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(NO_LABEL_XML, true)), {
      label: SPECIAL_FRANCE.view,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('points out a label bound to the envelope that the label authority did not sign', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE.xml, false)), {
      label: SPECIAL_FRANCE.view,
      warning: "The label authority did not sign the label bound to this portion's envelope: anyone able to read the portion could have changed it.",
    });
  });

  it('checks the labels at a later reading when the policy service could not read them', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE.xml, true));
    const portion = storedPortion(DIFFUSION_RESTREINTE);

    policyService.answering = false;
    const unchecked = shownLabelOf(portion, await reader.read(portion), POLICY_LABELS);
    policyService.answering = true;
    const checked = shownLabelOf(portion, await reader.read(portion), POLICY_LABELS);

    assert.deepEqual(
      [unchecked, checked],
      [
        { label: DIFFUSION_RESTREINTE.view, warning: null },
        { label: SPECIAL_FRANCE.view, warning: "The label in clear does not match the label bound to this portion's envelope, shown above." },
      ],
    );
  });

  it('opens an envelope again at the next reading when its opening is worth retrying', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'failed', reason: 'The key service did not answer', retry: true }, opened(SPECIAL_FRANCE.xml, true));
    const portion = storedPortion(SPECIAL_FRANCE);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'opened']);
  });

  it('keeps a failure that a new opening would not change', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'failed', reason: 'the stored envelope is damaged', retry: false }, opened(SPECIAL_FRANCE.xml, true));
    const portion = storedPortion(SPECIAL_FRANCE);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'failed']);
  });

  it('keeps a refusal until the envelope changes', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'denied' }, opened(SPECIAL_FRANCE.xml, true));
    openTdf.answer(CHANGED_ENVELOPE, opened(SPECIAL_FRANCE.xml, true));

    const first = await reader.read(storedPortion(SPECIAL_FRANCE));
    const second = await reader.read(storedPortion(SPECIAL_FRANCE));
    const changed = await reader.read(storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE));

    assert.deepEqual([first.status, second.status, changed.status], ['denied', 'denied', 'opened']);
  });

  it('keeps a text it opened until the envelope changes', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE.xml, true), { status: 'denied' });
    openTdf.answer(CHANGED_ENVELOPE, { status: 'denied' });

    const first = await reader.read(storedPortion(SPECIAL_FRANCE));
    const second = await reader.read(storedPortion(SPECIAL_FRANCE));
    const changed = await reader.read(storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE));

    assert.deepEqual([first.status, second.status, changed.status], ['opened', 'opened', 'denied']);
  });
});
