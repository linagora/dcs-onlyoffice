import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BoundLabel, EnvelopeOpener, LabelBinding, OpenedEnvelope } from '../src/envelopes.ts';
import type { LabelView, PolicyService } from '../src/policy.ts';
import type { StoredPortion } from '../src/portions.ts';
import {
  currentReadings,
  type KnownLabels,
  labelsAgree,
  type PortionReading,
  PortionReader,
  type ReadingWithContent,
  type ShownLabel,
  shownLabelOf,
  withReading,
} from '../src/readings.ts';

// A label of the demo policy, as the policy service describes it, with the
// attribute values an envelope carries for it and a stand-in for its
// ADatP-4774 XML, which only the fake policy service below reads.
interface DemoLabel {
  view: LabelView;
  attributes: string[];
  xml: string;
}

const DEMO_ATTRIBUTES = 'https://demo-fr.dcs.linagora.com/attr';

const DIFFUSION_RESTREINTE: DemoLabel = {
  view: {
    code: 'DEMO-FR:2',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [],
    marking: { text: 'DIFFUSION RESTREINTE', color: '#E8590C' },
  },
  attributes: [`${DEMO_ATTRIBUTES}/classification/value/diffusion-restreinte`],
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
  attributes: [`${DEMO_ATTRIBUTES}/classification/value/diffusion-restreinte`, `${DEMO_ATTRIBUTES}/special-handling/value/special-france`],
  xml: '<originatorConfidentialityLabel>SPECIAL FRANCE</originatorConfidentialityLabel>',
};
const DEMO_LABELS = [DIFFUSION_RESTREINTE, SPECIAL_FRANCE];
// DEMO-FR has no classification of lacv 9.
const NO_LABEL_CODE = 'DEMO-FR:9';
// What the policy service said of the codes the panel asked about.
const KNOWN_LABELS: KnownLabels = new Map<string, LabelView | null>([...DEMO_LABELS.map(({ view }): [string, LabelView] => [view.code, view]), [NO_LABEL_CODE, null]]);

// A stand-in for ADatP-4774 XML that designates no label of the policy.
const NO_LABEL_XML = '<originatorConfidentialityLabel>UNKNOWN</originatorConfidentialityLabel>';

const TEXT = 'The text of the portion';

// A portion's envelope as the document stores it, in base64, and the one
// that replaces it when the portion changes.
const ENVELOPE = Buffer.from('an envelope').toString('base64');
const CHANGED_ENVELOPE = Buffer.from('the envelope of the changed portion').toString('base64');

const LABEL_MISMATCH = "The label in clear does not match the label bound to this portion's envelope, shown above.";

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

// The policy service as the panel asks it about labels: it knows the labels
// of the demo policy above, keeps the questions it is asked, and may refuse
// to answer or never answer.
class FakePolicyService implements PolicyService {
  answering = true;
  stalling = false;
  readonly questions: string[] = [];
  readonly #held = new Map<string, Promise<void>>();

  // Holds back the answer to a question until the function it returns is
  // called.
  hold(question: string): () => void {
    let release = (): void => {};
    this.#held.set(
      question,
      new Promise<void>((resolve) => {
        release = resolve;
      }),
    );
    return () => {
      release();
    };
  }

  async readLabel(xml: string): Promise<LabelView | null> {
    await this.#answer(`the label of ${xml}`);
    return DEMO_LABELS.find((label) => label.xml === xml)?.view ?? null;
  }

  async attributesOf(code: string): Promise<string[] | null> {
    await this.#answer(`the attribute values of ${code}`);
    return DEMO_LABELS.find((label) => label.view.code === code)?.attributes ?? null;
  }

  async #answer(question: string): Promise<void> {
    this.questions.push(question);
    if (this.stalling) {
      await new Promise<never>(() => {});
    }
    await this.#held.get(question);
    if (!this.answering) {
      throw new Error('The policy service did not answer');
    }
  }
}

// Lets the reader's pending promises go as far as they can without time
// passing.
async function settled(): Promise<void> {
  for (let turn = 0; turn < 20; turn += 1) {
    await new Promise((resolve) => {
      setImmediate(resolve);
    });
  }
}

// The panel's portion reader, with the fakes of the systems it reaches.
function newReader(): { reader: PortionReader; openTdf: FakeOpenTdf; policyService: FakePolicyService } {
  const openTdf = new FakeOpenTdf();
  const policyService = new FakePolicyService();
  return { reader: new PortionReader(openTdf, policyService), openTdf, policyService };
}

// An envelope sealed for a label, whose attribute values it carries, as
// OpenTDF opens it, with the label bound to it, if any.
function opened(sealedFor: DemoLabel, boundLabel: BoundLabel | null): Extract<OpenedEnvelope, { status: 'opened' }> {
  return { status: 'opened', text: TEXT, attributes: sealedFor.attributes, boundLabel };
}

// A label, given by its ADatP-4774 XML, bound to an envelope: by the label
// authority, under the envelope's own key, or with a key the label authority
// does not publish.
function boundBy(binding: LabelBinding, xml: string): BoundLabel {
  return { text: xml, binding };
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
// OpenTDF opened the envelope and the panel showed its text.
async function shownOnceOpened(portion: StoredPortion, opening: OpenedEnvelope): Promise<ShownLabel> {
  const { reader, openTdf } = newReader();
  openTdf.answer(ENVELOPE, opening);
  const reading = await reader.read(portion);
  assert.equal(reading.status === 'opened' ? reading.text : reading.status, TEXT);
  return shownLabelOf(portion, reading, KNOWN_LABELS);
}

describe("the panel's reading of portions", () => {
  it('refuses a portion whose envelope the person may not open', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'denied' });

    assert.deepEqual(await reader.read(storedPortion(SPECIAL_FRANCE)), { status: 'denied' });
  });

  it('shows the label in clear of a portion the person may not open once the policy service has given it, and its code when it designates no label', () => {
    const portion = storedPortion(SPECIAL_FRANCE);
    const shownWith = (labelCode: string, labels: KnownLabels): ShownLabel => shownLabelOf({ ...portion, labelCode }, { status: 'denied' }, labels);

    assert.deepEqual(shownWith(portion.labelCode, new Map()), { label: null, marking: { text: '…', color: null }, warning: null });
    assert.deepEqual(shownWith(portion.labelCode, KNOWN_LABELS), { label: SPECIAL_FRANCE.view, marking: SPECIAL_FRANCE.view.marking, warning: null });
    assert.deepEqual(shownWith(NO_LABEL_CODE, KNOWN_LABELS), { label: null, marking: { text: NO_LABEL_CODE, color: null }, warning: null });
  });

  it('shows the label bound to an envelope, when it is the label in clear, without a warning', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml))), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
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
      assert.deepEqual(await shownOnceOpened(portion, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml))), {
        label: SPECIAL_FRANCE.view,
        marking: SPECIAL_FRANCE.view.marking,
        warning: LABEL_MISMATCH,
      });
    });
  }

  it('shows the label in clear, with a warning, when no label is bound to the envelope', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, null)), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('shows the label in clear, with a warning, when the label bound to the envelope designates no valid label', async () => {
    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, boundBy('label-authority', NO_LABEL_XML))), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  // Bindings that the label authority did not sign: the HMAC of the envelopes
  // sealed before, and an ES256 signature no key it publishes verifies.
  const unsignedBindings: [string, LabelBinding][] = [
    ["under the envelope's own key", 'envelope-key'],
    ['with a key the label authority does not publish', 'unverified'],
  ];
  for (const [how, binding] of unsignedBindings) {
    it(`points out a label bound to the envelope ${how}, which the label authority did not sign`, async () => {
      assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, boundBy(binding, SPECIAL_FRANCE.xml))), {
        label: SPECIAL_FRANCE.view,
        marking: SPECIAL_FRANCE.view.marking,
        warning: "The label authority did not sign the label bound to this portion's envelope.",
      });
    });

    // A change seals the portion again, its label bound by the label
    // authority: the author of a portion sealed before, under the envelope's
    // own key, can still change it.
    it(`lets an author change a portion whose label is bound to the envelope ${how}, its labels agreeing`, async () => {
      const { reader, openTdf } = newReader();
      openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy(binding, SPECIAL_FRANCE.xml)));
      const portion = storedPortion(SPECIAL_FRANCE);

      assert.equal(labelsAgree(portion, await reader.read(portion)), true);
    });
  }

  // Labels in doubt, which the author would carry over into a change.
  const labelsInDoubt: [string, StoredPortion, OpenedEnvelope][] = [
    [
      'whose label in clear differs from its bound label',
      { ...storedPortion(SPECIAL_FRANCE), labelCode: DIFFUSION_RESTREINTE.view.code },
      opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)),
    ],
    ['whose bound label cannot be read', storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, null)],
  ];
  for (const [which, portion, opening] of labelsInDoubt) {
    it(`does not let an author change a portion ${which}`, async () => {
      const { reader, openTdf } = newReader();
      openTdf.answer(ENVELOPE, opening);
      const reading: PortionReading = await reader.read(portion);

      assert.deepEqual([reading.status, labelsAgree(portion, reading)], ['opened', false]);
    });
  }

  it('opens a portion whose envelope carries the attribute values of its label in another order', async () => {
    const reordered: OpenedEnvelope = { ...opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)), attributes: [...SPECIAL_FRANCE.attributes].reverse() };

    assert.deepEqual(await shownOnceOpened(storedPortion(SPECIAL_FRANCE), reordered), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
      warning: null,
    });
  });

  // A label lower than the one the envelope was sealed for, which someone
  // unable to open the envelope may have bound to it, or put in clear.
  const lowerLabels: [string, OpenedEnvelope][] = [
    ['the label the label authority bound to its envelope', opened(SPECIAL_FRANCE, boundBy('label-authority', DIFFUSION_RESTREINTE.xml))],
    ["the label bound to its envelope under the envelope's own key", opened(SPECIAL_FRANCE, boundBy('envelope-key', DIFFUSION_RESTREINTE.xml))],
    ['the label bound to its envelope with a key the label authority does not publish', opened(SPECIAL_FRANCE, boundBy('unverified', DIFFUSION_RESTREINTE.xml))],
    ['its label in clear, with no label bound to its envelope', opened(SPECIAL_FRANCE, null)],
  ];
  for (const [label, opening] of lowerLabels) {
    it(`refuses a portion when ${label} gives other attribute values than the envelope's`, async () => {
      const { reader, openTdf } = newReader();
      openTdf.answer(ENVELOPE, opening);

      assert.deepEqual(await reader.read(storedPortion(DIFFUSION_RESTREINTE)), { status: 'mislabelled' });
    });
  }

  it('refuses a portion whose label in clear designates no valid label, when no label is bound to its envelope', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, null));

    assert.deepEqual(await reader.read({ ...storedPortion(SPECIAL_FRANCE), labelCode: NO_LABEL_CODE }), { status: 'mislabelled' });
  });

  it('shows a refused portion as refused, without the label it was refused for', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', DIFFUSION_RESTREINTE.xml)));
    const portion = storedPortion(DIFFUSION_RESTREINTE);

    assert.deepEqual(shownLabelOf(portion, await reader.read(portion), KNOWN_LABELS), {
      label: null,
      marking: { text: 'Refused label', color: null },
      warning: null,
    });
  });

  // The panel shows a portion's last reading until the next one is done: its
  // text never shows under a label in clear that a co-author changed since.
  it('shows the label in clear that a text was checked under, with no label bound to its envelope, until the next reading', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, null));
    const reading = await reader.read(storedPortion(SPECIAL_FRANCE));
    const lowered: StoredPortion = { ...storedPortion(SPECIAL_FRANCE), labelCode: DIFFUSION_RESTREINTE.view.code };

    assert.deepEqual(shownLabelOf(lowered, reading, KNOWN_LABELS), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
      warning: "The label bound to this portion's envelope cannot be read.",
    });
  });

  it('hides the text until the policy service can check its label', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const portion = storedPortion(DIFFUSION_RESTREINTE);

    policyService.answering = false;
    const unchecked = await reader.read(portion);
    policyService.answering = true;
    const checked = shownLabelOf(portion, await reader.read(portion), KNOWN_LABELS);

    assert.deepEqual(
      [unchecked, checked],
      [
        { status: 'failed', reason: 'the policy service could not check its label', retry: true },
        { label: SPECIAL_FRANCE.view, marking: SPECIAL_FRANCE.view.marking, warning: LABEL_MISMATCH },
      ],
    );
  });

  // A question that the policy service leaves unanswered does not hold the
  // portion, nor the later readings that need the same answer.
  it('asks the policy service again about a label it did not answer in time', async (context) => {
    context.mock.timers.enable({ apis: ['setTimeout'] });
    const { reader, openTdf, policyService } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const portion = storedPortion(SPECIAL_FRANCE);

    policyService.stalling = true;
    const unanswered = reader.read(portion);
    await settled();
    context.mock.timers.tick(120_000);
    const first = await unanswered;
    policyService.stalling = false;
    const second = await reader.read(portion);

    assert.deepEqual([first, second.status], [{ status: 'failed', reason: 'the policy service could not check its label', retry: true }, 'opened']);
  });

  it('asks the policy service about a label once, for portions read at the same time', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const portions = ['portion-1', 'portion-2', 'portion-3'].map((id) => ({ ...storedPortion(SPECIAL_FRANCE), id }));

    const readings = await Promise.all(portions.map((portion) => reader.read(portion)));

    assert.deepEqual(
      readings.map((reading) => reading.status),
      ['opened', 'opened', 'opened'],
    );
    assert.deepEqual(policyService.questions, [`the label of ${SPECIAL_FRANCE.xml}`, `the attribute values of ${SPECIAL_FRANCE.view.code}`]);
  });

  it('opens an envelope again at the next reading when its opening is worth retrying', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'failed', reason: 'The key service did not answer', retry: true }, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const portion = storedPortion(SPECIAL_FRANCE);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'opened']);
  });

  it('keeps a failure that a new opening would not change', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'failed', reason: 'the stored envelope is damaged', retry: false }, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const portion = storedPortion(SPECIAL_FRANCE);

    const first = await reader.read(portion);
    const second = await reader.read(portion);

    assert.deepEqual([first.status, second.status], ['failed', 'failed']);
  });

  it('keeps a refusal until the envelope changes', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, { status: 'denied' }, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    openTdf.answer(CHANGED_ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));

    const first = await reader.read(storedPortion(SPECIAL_FRANCE));
    const second = await reader.read(storedPortion(SPECIAL_FRANCE));
    const changed = await reader.read(storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE));

    assert.deepEqual([first.status, second.status, changed.status], ['denied', 'denied', 'opened']);
  });

  it('keeps a text it opened until the envelope changes', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)), { status: 'denied' });
    openTdf.answer(CHANGED_ENVELOPE, { status: 'denied' });

    const first = await reader.read(storedPortion(SPECIAL_FRANCE));
    const second = await reader.read(storedPortion(SPECIAL_FRANCE));
    const changed = await reader.read(storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE));

    assert.deepEqual([first.status, second.status, changed.status], ['opened', 'opened', 'denied']);
  });

  it('keeps the refusal of a label that does not give the envelope attributes until the envelope changes', async () => {
    const { reader, openTdf } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, null), opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    openTdf.answer(CHANGED_ENVELOPE, opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));

    const lowered = await reader.read(storedPortion(DIFFUSION_RESTREINTE));
    const restored = await reader.read(storedPortion(SPECIAL_FRANCE));
    const changed = await reader.read(storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE));

    assert.deepEqual([lowered.status, restored.status, changed.status], ['mislabelled', 'mislabelled', 'opened']);
  });

  // A co-author lowers the label in clear, then sets it back, while the
  // policy service has yet to answer about the label it had.
  it('keeps the refusal of a lower label given while the same envelope was being checked under its own', async () => {
    const { reader, openTdf, policyService } = newReader();
    openTdf.answer(ENVELOPE, opened(SPECIAL_FRANCE, null));
    const release = policyService.hold(`the attribute values of ${SPECIAL_FRANCE.view.code}`);

    const restored = reader.read(storedPortion(SPECIAL_FRANCE));
    await settled();
    const lowered = await reader.read(storedPortion(DIFFUSION_RESTREINTE));
    release();

    assert.deepEqual([lowered.status, (await restored).status], ['mislabelled', 'mislabelled']);
  });
});

describe('the readings that the panel shows', () => {
  // What the panel keeps once it read a portion, OpenTDF opening the
  // envelope that it holds, if any, as `opening` says.
  async function keptOnceRead(portion: StoredPortion, opening: OpenedEnvelope | null = null): Promise<ReadonlyMap<string, ReadingWithContent>> {
    const { reader, openTdf } = newReader();
    if (opening !== null && portion.content?.encoding === 'ztdf') {
      openTdf.answer(portion.content.envelope, opening);
    }
    return withReading(new Map(), portion, await reader.read(portion));
  }

  // An author raises the portion: its label in clear and its envelope change
  // together, and the panel opens the new envelope.
  it('shows a changed portion as being read, without the text or the label bound to its previous envelope, until its new envelope opens', async () => {
    const kept = await keptOnceRead(storedPortion(DIFFUSION_RESTREINTE), opened(DIFFUSION_RESTREINTE, boundBy('label-authority', DIFFUSION_RESTREINTE.xml)));
    const raised = storedPortion(SPECIAL_FRANCE, CHANGED_ENVELOPE);

    const shown = currentReadings([raised], kept);

    assert.equal(shown.get(raised.id), undefined);
    assert.deepEqual(shownLabelOf(raised, shown.get(raised.id) ?? null, KNOWN_LABELS), {
      label: SPECIAL_FRANCE.view,
      marking: SPECIAL_FRANCE.view.marking,
      warning: null,
    });
  });

  it('keeps the reading of a portion whose label in clear changed without its envelope, and its warning', async () => {
    const kept = await keptOnceRead(storedPortion(SPECIAL_FRANCE), opened(SPECIAL_FRANCE, boundBy('label-authority', SPECIAL_FRANCE.xml)));
    const relabelled = { ...storedPortion(SPECIAL_FRANCE), labelCode: DIFFUSION_RESTREINTE.view.code };

    const reading = currentReadings([relabelled], kept).get(relabelled.id) ?? null;

    assert.equal(reading?.status === 'opened' ? reading.text : reading?.status, TEXT);
    assert.equal(shownLabelOf(relabelled, reading, KNOWN_LABELS).warning, LABEL_MISMATCH);
  });

  it('shows a text written before encryption as read only while the portion holds it', async () => {
    const written = { ...storedPortion(DIFFUSION_RESTREINTE), content: { encoding: 'base64', text: TEXT } as const };
    const kept = await keptOnceRead(written);
    const rewritten = { ...written, content: { encoding: 'base64', text: 'Another text' } as const };

    assert.deepEqual(currentReadings([written], kept).get(written.id), { status: 'unencrypted', text: TEXT });
    assert.equal(currentReadings([rewritten], kept).get(rewritten.id), undefined);
  });
});
