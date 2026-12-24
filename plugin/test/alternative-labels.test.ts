import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { type GoverningAlternatives, shownCodeOf, shownInPlace } from '../src/alternative-labels.ts';
import type { LabelView } from '../src/policy.ts';
import type { ShownLabel } from '../src/readings.ts';

// A document of the fictional alliance's policy, in a place that DEMO-FR
// governs, whose stored file holds the alternative label of its last saved
// label under DEMO-FR.
const ALLIANCE_RESTRICTED = 'DEMO-ALLIANCE:2/2.1';
const RESTRICTED_TO_NATO = 'DEMO-FR:2/2.1';
const STORED: GoverningAlternatives = { policy: 'DEMO-FR', labels: [{ from: ALLIANCE_RESTRICTED, code: RESTRICTED_TO_NATO }] };

const RESTRICTED_TO_NATO_VIEW: LabelView = {
  code: RESTRICTED_TO_NATO,
  policy: 'DEMO-FR',
  classification: 'DIFFUSION RESTREINTE',
  categories: [],
  marking: { text: 'DIFFUSION RESTREINTE – DIFFUSION OTAN', color: '#E8590C' },
};
const ALLIANCE_RESTRICTED_VIEW: LabelView = {
  code: ALLIANCE_RESTRICTED,
  policy: 'DEMO-ALLIANCE',
  classification: 'ALLIANCE RESTRICTED',
  categories: [],
  marking: { text: 'ALLIANCE RESTRICTED – RELEASABLE TO ALLIANCE', color: null },
};

describe('the label a reader sees in the place of a document', () => {
  it('is the alternative label the stored file holds under the policy that governs the place, for a label under another policy', () => {
    assert.equal(shownCodeOf(ALLIANCE_RESTRICTED, STORED), RESTRICTED_TO_NATO);
  });

  it('is the label itself under the policy that governs the place', () => {
    assert.equal(shownCodeOf('DEMO-FR:2', STORED), 'DEMO-FR:2');
  });

  it('is the label itself once it is no longer the one the alternative label was generated from, until a save gives one again', () => {
    assert.equal(shownCodeOf('DEMO-ALLIANCE:1', STORED), 'DEMO-ALLIANCE:1');
  });

  it('is the label itself when the stored file holds no alternative label under the policy that governs the place', () => {
    assert.equal(shownCodeOf(ALLIANCE_RESTRICTED, null), ALLIANCE_RESTRICTED);
  });

  it("shows the alternative label's marking with the warning that goes with the label, and leaves a refused label as it is", () => {
    const place = { alternatives: STORED, labels: new Map([[RESTRICTED_TO_NATO, RESTRICTED_TO_NATO_VIEW]]) };
    const shown: ShownLabel = { label: ALLIANCE_RESTRICTED_VIEW, marking: ALLIANCE_RESTRICTED_VIEW.marking, warning: 'Unsigned binding.' };

    assert.deepEqual(shownInPlace(shown, place), { label: RESTRICTED_TO_NATO_VIEW, marking: RESTRICTED_TO_NATO_VIEW.marking, warning: 'Unsigned binding.' });
    const refused: ShownLabel = { label: null, marking: { text: 'Refused label', color: null }, warning: null };
    assert.deepEqual(shownInPlace(refused, place), refused);
  });
});
