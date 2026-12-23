import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { asClient, type Person, policyServer } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';
import { DEMO_SPIFS } from './demo-policy.ts';
import { type Asked, askedOffer, askedStep, categoriesOf, choosing, classificationsOf, missingOf, offeredAmong, stepOf } from './label-step.ts';
import { ALICE, BOB, DAN, folderWithLargeSpif, LARGE_NATIONS, LARGE_SETTINGS, largePolicyServer } from './large-policy.ts';
import { designationOf, imported, missionFixtures, type MissionFixtures } from './missions.ts';

// A label chosen step by step (ADR 0023): given the choices so far, the
// policy service answers the classifications and the categories that can
// still complete a valid label, and whether the choices already form one,
// under a policy whose labels are too many to list.

const EVERY_VALUE = {
  'Special Handling': ['ALPHA', 'BRAVO', 'FORMER CAVEAT, obsolete'],
  'Releasable To': LARGE_NATIONS,
  Custody: ['NATIONAL CUSTODY', 'JOINT CUSTODY', 'CENTRAL REGISTRY, only-at CONFIDENTIAL'],
  Administrative: ['STAFF', 'MEDICAL', 'LEGAL'],
};

describe('a label chosen step by step under a policy too large to list its labels', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await largePolicyServer(await folderWithLargeSpif());
  });
  after(async () => {
    await server.close();
  });

  // The base label of a document that has none: any label of the policy.
  const base: Asked = { person: ALICE, policy: 'DEMO-LARGE', role: 'base' };

  describe('the rules of the policy', () => {
    it('offers every classification but the obsolete one, whose rule it gives', async () => {
      const step = await stepOf(server, base, choosing(null));

      assert.deepEqual(classificationsOf(step), ['OPEN', 'RESTRICTED', 'CONFIDENTIAL', 'FORMER SECRET, obsolete']);
      assert.deepEqual(step.tagSets, []);
      assert.equal(step.label, null);
    });

    it('offers the categories that a classification allows, and already forms a label without any', async () => {
      const step = await stepOf(server, base, choosing('RESTRICTED'));

      assert.deepEqual(categoriesOf(step), EVERY_VALUE);
      assert.equal(step.label?.code, 'DEMO-LARGE:2');
    });

    it('refuses the categories that the classification excludes', async () => {
      const step = await stepOf(server, base, choosing('OPEN'));

      assert.deepEqual(categoriesOf(step), {
        'Special Handling': ['ALPHA, not-at OPEN', 'BRAVO, not-at OPEN', 'FORMER CAVEAT, obsolete'],
        'Releasable To': LARGE_NATIONS.map((nation) => `${nation}, not-at OPEN`),
        Custody: ['NATIONAL CUSTODY, not-at OPEN', 'JOINT CUSTODY, not-at OPEN', 'CENTRAL REGISTRY, only-at CONFIDENTIAL'],
        Administrative: ['STAFF', 'MEDICAL', 'LEGAL'],
      });
      assert.equal(step.label?.code, 'DEMO-LARGE:1');
    });

    // BRAVO excludes every release, and JOINT CUSTODY requires one.
    it('refuses the categories that a chosen one excludes, or whose requirement it excludes', async () => {
      const step = await stepOf(server, base, choosing('RESTRICTED', 'Special Handling:BRAVO'));

      assert.deepEqual(categoriesOf(step), {
        ...EVERY_VALUE,
        'Special Handling': ['ALPHA', '[BRAVO]', 'FORMER CAVEAT, obsolete'],
        'Releasable To': LARGE_NATIONS.map((nation) => `${nation}, not-with BRAVO`),
        Custody: ['NATIONAL CUSTODY', 'JOINT CUSTODY, not-with BRAVO', 'CENTRAL REGISTRY, only-at CONFIDENTIAL'],
      });
      assert.equal(step.label?.code, 'DEMO-LARGE:2/1.2');
    });

    it('chooses the category that a chosen one requires, which stays while the other does', async () => {
      const step = await stepOf(server, base, choosing('RESTRICTED', 'Releasable To:XBB'));

      assert.deepEqual(categoriesOf(step)['Releasable To'], ['[XAA] required by XBB', '[XBB]', ...LARGE_NATIONS.slice(2)]);
      assert.equal(step.label?.code, 'DEMO-LARGE:2/2.1+2');
      assert.deepEqual(step.choices, choosing('RESTRICTED', 'Releasable To:XBB'));
    });

    it('tells among which values a requirement still asks for one, and forms no label before', async () => {
      const step = await stepOf(server, base, choosing('RESTRICTED', 'Custody:JOINT CUSTODY'));

      assert.deepEqual(missingOf(step), [`required by JOINT CUSTODY: ${LARGE_NATIONS.join(' or ')}`]);
      assert.deepEqual(step.missing.map(({ tagSet }) => tagSet), ['Releasable To']);
      assert.equal(step.label, null);
      assert.deepEqual(categoriesOf(step)['Special Handling'], ['ALPHA', 'BRAVO, not-with JOINT CUSTODY', 'FORMER CAVEAT, obsolete']);

      const completed = await stepOf(server, base, choosing('RESTRICTED', 'Custody:JOINT CUSTODY', 'Releasable To:XNN'));
      assert.deepEqual(completed.missing, []);
      assert.equal(completed.label?.code, 'DEMO-LARGE:2/2.14/3.2');
    });

    it('offers another value in place of the chosen one in a tag set that takes a single value', async () => {
      const step = await stepOf(server, base, choosing('RESTRICTED', 'Custody:NATIONAL CUSTODY'));

      assert.deepEqual(categoriesOf(step).Custody, ['[NATIONAL CUSTODY]', 'JOINT CUSTODY', 'CENTRAL REGISTRY, only-at CONFIDENTIAL']);
      const singles = step.tagSets.filter(({ single }) => single).map(({ name, mayBeEmpty }) => ({ name, mayBeEmpty }));
      assert.deepEqual(singles, [{ name: 'Custody', mayBeEmpty: true }]);
    });

    it('asks for the category that the classification requires', async () => {
      const step = await stepOf(server, base, choosing('CONFIDENTIAL'));

      assert.deepEqual(missingOf(step), ['required by CONFIDENTIAL: NATIONAL CUSTODY or JOINT CUSTODY or CENTRAL REGISTRY']);
      assert.equal(step.label, null);
      assert.equal(step.tagSets.find(({ name }) => name === 'Custody')?.mayBeEmpty, false);
    });

    it('refuses one value more than a tag set takes', async () => {
      const step = await stepOf(server, base, choosing('OPEN', 'Administrative:STAFF', 'Administrative:LEGAL'));

      assert.deepEqual(categoriesOf(step).Administrative, ['[STAFF]', 'MEDICAL, at-most 2', '[LEGAL]']);
      assert.equal(step.label?.code, 'DEMO-LARGE:1/4.1+3');
    });

    it('removes the choices that another classification forbids, names them, and keeps the others', async () => {
      const step = await stepOf(server, base, choosing('OPEN', 'Special Handling:ALPHA', 'Releasable To:XCC', 'Administrative:STAFF'));

      assert.deepEqual(step.dropped, ['ALPHA', 'XCC']);
      assert.deepEqual(step.choices, choosing('OPEN', 'Administrative:STAFF'));
      assert.equal(step.label?.code, 'DEMO-LARGE:1/4.1');
    });

    it('reads names whatever their case, and gives markings in the language asked for', async () => {
      const step = await stepOf(server, { ...base, lang: 'fr' }, choosing('restricted', 'special handling:alpha'));

      assert.deepEqual(step.choices, choosing('RESTRICTED', 'Special Handling:ALPHA'));
      assert.deepEqual(
        step.classifications.map(({ marking }) => marking),
        ['OUVERT', 'RESTREINT', 'CONFIDENTIEL', 'FORMER SECRET'],
      );
      assert.equal(step.label?.marking.text, 'DEMO-LARGE RESTREINT ALPHA');
    });
  });

  // Alice's clearance holds ALPHA, XAA, XCC and NATIONAL CUSTODY, up to
  // CONFIDENTIAL; Bob's holds XCC, up to RESTRICTED.
  describe("the caller's clearance", () => {
    const portion = (person: Person): Asked => ({ person, policy: 'DEMO-LARGE', role: 'portion' });

    it('leaves out of the choices for a portion the classifications above it', async () => {
      assert.deepEqual(classificationsOf(await stepOf(server, portion(ALICE), null)), ['OPEN', 'RESTRICTED', 'CONFIDENTIAL']);
      assert.deepEqual(classificationsOf(await stepOf(server, portion(BOB), null)), ['OPEN', 'RESTRICTED']);
      assert.deepEqual(classificationsOf(await stepOf(server, portion(DAN), null)), []);
    });

    it('starts a new portion with nothing chosen', async () => {
      const step = await stepOf(server, portion(ALICE), null);

      assert.deepEqual(step.choices, choosing(null));
      assert.deepEqual(step.tagSets, []);
      assert.equal(step.label, null);
    });

    // A label released to nations, one of which the clearance holds, is
    // readable whatever the others.
    it('leaves out the categories it does not hold, but the releases beside one it holds', async () => {
      assert.deepEqual(categoriesOf(await stepOf(server, portion(ALICE), choosing('RESTRICTED'))), {
        'Special Handling': ['ALPHA'],
        'Releasable To': LARGE_NATIONS,
        Custody: ['NATIONAL CUSTODY'],
        Administrative: ['STAFF', 'MEDICAL', 'LEGAL'],
      });
      assert.deepEqual(categoriesOf(await stepOf(server, portion(BOB), choosing('RESTRICTED'))), {
        'Releasable To': LARGE_NATIONS,
        Administrative: ['STAFF', 'MEDICAL', 'LEGAL'],
      });
    });

    it('asks for a release that it holds beside the others', async () => {
      const step = await stepOf(server, portion(ALICE), choosing('RESTRICTED', 'Releasable To:XDD', 'Releasable To:XEE'));

      assert.deepEqual(missingOf(step), ['clearance: XAA or XCC']);
      assert.equal(step.label, null);
      const completed = await stepOf(server, portion(ALICE), choosing('RESTRICTED', 'Releasable To:XCC', 'Releasable To:XDD', 'Releasable To:XEE'));
      assert.equal(completed.label?.code, 'DEMO-LARGE:2/2.3+4+5');
      assert.equal(completed.readable, true);
    });

    it('chooses the only custody it holds, at a classification that requires one', async () => {
      const step = await stepOf(server, portion(ALICE), choosing('CONFIDENTIAL'));

      assert.deepEqual(categoriesOf(step).Custody, ['[NATIONAL CUSTODY] required by CONFIDENTIAL']);
      assert.equal(step.label?.code, 'DEMO-LARGE:3/3.1');
      assert.deepEqual(step.choices, choosing('CONFIDENTIAL'));
    });

    it('leaves every label to a base label, and tells when it does not allow the one formed', async () => {
      const step = await stepOf(server, { ...base, person: BOB }, choosing('RESTRICTED', 'Special Handling:ALPHA'));

      assert.deepEqual(classificationsOf(step), ['OPEN', 'RESTRICTED', 'CONFIDENTIAL', 'FORMER SECRET, obsolete']);
      assert.equal(step.label?.code, 'DEMO-LARGE:2/1.1');
      assert.equal(step.readable, false);
      assert.equal((await stepOf(server, { ...base, person: BOB }, choosing('RESTRICTED'))).readable, true);
    });
  });

  // RESTRICTED, ALPHA, released to XAA and XCC.
  describe('a label in force', () => {
    const current = 'DEMO-LARGE:2/1.1/2.1+3';

    it('starts from the label in force', async () => {
      const step = await stepOf(server, { ...base, administrator: true, current }, null);

      assert.equal(step.label?.code, current);
      assert.deepEqual(step.choices, choosing('RESTRICTED', 'Special Handling:ALPHA', 'Releasable To:XAA', 'Releasable To:XCC'));
    });

    it('is the default label for a document without a base label', async () => {
      const step = await stepOf(server, base, null);

      assert.equal(step.label?.code, 'DEMO-LARGE:1');
    });

    it('is not said to be raised only when no other label lowers it', async () => {
      assert.equal((await stepOf(server, { ...base, current: 'DEMO-LARGE:1' }, null)).raisingOnly, false);
    });

    for (const role of ['base', 'portion'] as const) {
      it(`may only be raised, for a ${role} label: what would lower it is left out, and what keeps it stays chosen`, async () => {
        const step = await stepOf(server, { ...base, role, current }, null);

        assert.equal(step.raisingOnly, true);
        assert.deepEqual(classificationsOf(step).slice(0, 2), ['RESTRICTED', 'CONFIDENTIAL']);
        assert.deepEqual(categoriesOf(step)['Special Handling']?.[0], '[ALPHA] kept');
        assert.deepEqual(categoriesOf(step)['Releasable To'], ['[XAA]', '[XCC]']);
      });
    }

    it('asks to keep one of its releases when it may only be raised', async () => {
      const narrowed = await stepOf(server, { ...base, current }, choosing('RESTRICTED', 'Special Handling:ALPHA', 'Releasable To:XAA'));
      assert.equal(narrowed.label?.code, 'DEMO-LARGE:2/1.1/2.1');

      const step = await stepOf(server, { ...base, current }, choosing('RESTRICTED', 'Special Handling:ALPHA'));
      assert.deepEqual(missingOf(step), ['kept: XAA or XCC']);
      assert.equal(step.label, null);
    });

    it('refuses beside it what the policy does not allow with a value to keep', async () => {
      const step = await stepOf(server, { ...base, current }, null);

      assert.deepEqual(categoriesOf(step)['Special Handling'], ['[ALPHA] kept', 'BRAVO, not-with XAA and XCC', 'FORMER CAVEAT, obsolete']);
    });

    it('may be lowered by an administrator whose clearance allows it, and by no other', async () => {
      const lowered = await stepOf(server, { ...base, administrator: true, current }, choosing('OPEN'));
      assert.equal(lowered.raisingOnly, false);
      assert.equal(lowered.label?.code, 'DEMO-LARGE:1');

      const refused = await stepOf(server, { ...base, person: BOB, administrator: true, current }, choosing('OPEN'));
      assert.equal(refused.raisingOnly, true);
      assert.equal(refused.label, null);
      assert.deepEqual(refused.dropped, ['OPEN']);
    });
  });

  // RESTRICTED, where the policy also allows OPEN.
  describe('a default label that is not the least restrictive', () => {
    let restricted: FastifyInstance;
    before(async () => {
      restricted = await largePolicyServer(await folderWithLargeSpif({ ...LARGE_SETTINGS, defaultLabel: { classification: 'RESTRICTED' } }));
    });
    after(async () => {
      await restricted.close();
    });

    it('may only be raised in a document without a base label, as a base label may', async () => {
      const step = await stepOf(restricted, base, null);

      assert.equal(step.label?.code, 'DEMO-LARGE:2');
      assert.equal(step.raisingOnly, true);
      assert.deepEqual(classificationsOf(step), ['RESTRICTED', 'CONFIDENTIAL', 'FORMER SECRET, obsolete']);
    });

    it('may be lowered by an administrator whose clearance allows it', async () => {
      const step = await stepOf(restricted, { ...base, administrator: true }, choosing('OPEN'));

      assert.equal(step.raisingOnly, false);
      assert.equal(step.label?.code, 'DEMO-LARGE:1');
    });
  });

  // The base label of an uploaded file: one that the uploader's clearance
  // allows, as a portion's label is, instead of the label the file carries,
  // or of the default label for a file that carries none.
  describe('the base label of an uploaded file', () => {
    const upload = (person: Person, current: string | null = null): Asked => ({ person, policy: 'DEMO-LARGE', role: 'upload', current });
    let restricted: FastifyInstance;
    before(async () => {
      restricted = await largePolicyServer(await folderWithLargeSpif({ ...LARGE_SETTINGS, defaultLabel: { classification: 'RESTRICTED' } }));
    });
    after(async () => {
      await restricted.close();
    });

    it('starts with nothing chosen for a file that carries no label, and leaves out what the clearance does not allow', async () => {
      const step = await stepOf(server, upload(BOB), null);

      assert.deepEqual(step.choices, choosing(null));
      assert.deepEqual(classificationsOf(step), ['OPEN', 'RESTRICTED']);
      assert.equal(step.label, null);
      assert.deepEqual(categoriesOf(await stepOf(server, upload(BOB), choosing('RESTRICTED'))), {
        'Releasable To': LARGE_NATIONS,
        Administrative: ['STAFF', 'MEDICAL', 'LEGAL'],
      });
    });

    it('may not go below the default label for a file that carries none, but for an administrator whose clearance allows it', async () => {
      const step = await stepOf(restricted, upload(BOB), null);
      assert.deepEqual(step.choices, choosing(null));
      assert.equal(step.raisingOnly, true);
      assert.deepEqual(classificationsOf(step), ['RESTRICTED']);

      const lowered = await stepOf(restricted, { ...upload(ALICE), administrator: true }, choosing('OPEN'));
      assert.equal(lowered.raisingOnly, false);
      assert.equal(lowered.label?.code, 'DEMO-LARGE:1');
    });

    it('starts from the label the file carries, which it only raises, within the clearance', async () => {
      const current = 'DEMO-LARGE:2/1.1/2.1+3';
      const step = await stepOf(server, upload(ALICE, current), null);

      assert.equal(step.label?.code, current);
      assert.equal(step.raisingOnly, true);
      assert.deepEqual(classificationsOf(step), ['RESTRICTED', 'CONFIDENTIAL']);
    });

    it('tells which whole labels the uploader may give, and that a base label may go beyond the clearance', async () => {
      const codes = ['DEMO-LARGE:1', 'DEMO-LARGE:2', 'DEMO-LARGE:2/2.3', 'DEMO-LARGE:3/3.1'];
      assert.deepEqual(await offeredAmong(server, upload(BOB), codes), ['DEMO-LARGE:1', 'DEMO-LARGE:2', 'DEMO-LARGE:2/2.3']);
      assert.deepEqual(await offeredAmong(server, { ...base, person: BOB }, codes), codes);
      assert.deepEqual(await offeredAmong(restricted, upload(BOB), codes), ['DEMO-LARGE:2', 'DEMO-LARGE:2/2.3']);
      assert.deepEqual(await offeredAmong(restricted, { ...upload(ALICE), administrator: true }, codes), codes);
      assert.deepEqual(await offeredAmong(server, upload(ALICE, 'DEMO-LARGE:2/1.1/2.1+3'), ['DEMO-LARGE:2/1.1/2.1+3', 'DEMO-LARGE:2/1.1/2.1', 'DEMO-LARGE:2']), [
        'DEMO-LARGE:2/1.1/2.1+3',
        'DEMO-LARGE:2/1.1/2.1',
      ]);
    });

    // MORE RESTRICTIVE PORTIONS, lacv 4 of Administrative, beside STAFF.
    it('never offers, on whole labels, the rollup indicator, which only a document label holds', async () => {
      const codes = ['DEMO-LARGE:1/4.1', 'DEMO-LARGE:1/4.1+4'];
      assert.deepEqual(await offeredAmong(server, upload(BOB), codes), ['DEMO-LARGE:1/4.1']);
      assert.deepEqual(await offeredAmong(server, { ...base, person: BOB }, codes), ['DEMO-LARGE:1/4.1']);
    });

    const refusals: [string, Asked, unknown, number, string][] = [
      ['an unknown policy', { ...upload(BOB), policy: 'OTHER' }, ['DEMO-LARGE:1'], 404, 'Unknown policy OTHER'],
      ['a code that designates no valid label', upload(BOB), ['DEMO-LARGE:1/1.1'], 422, 'DEMO-LARGE:1/1.1 is not a valid label of DEMO-LARGE'],
    ];
    for (const [what, asked, codes, expected, error] of refusals) {
      it(`is refused, on whole labels, for ${what}`, async () => {
        const { status, body } = await askedOffer(server, asked, codes);
        assert.equal(status, expected);
        assert.deepEqual(body, { error });
      });
    }

    it('is refused, on whole labels, for codes that are no list', async () => {
      assert.equal((await askedOffer(server, upload(BOB), 'DEMO-LARGE:1')).status, 400);
    });
  });

  describe('a step asked for wrongly', () => {
    const refusals: [string, Asked, unknown, number, string][] = [
      ['an unknown policy', { ...base, policy: 'OTHER' }, null, 404, 'Unknown policy OTHER'],
      ['a classification the policy does not have', base, choosing('SECRET'), 422, 'Unknown classification SECRET'],
      ['a category the policy does not have', base, choosing('OPEN', 'Releasable To:XZZ'), 422, 'Unknown category XZZ in Releasable To'],
      ['a label in force that the policy does not allow', { ...base, current: 'DEMO-LARGE:1/1.1' }, null, 422, 'DEMO-LARGE:1/1.1 is not a valid label of DEMO-LARGE'],
    ];
    for (const [what, asked, choices, expected, error] of refusals) {
      it(`is refused for ${what}`, async () => {
        const { status, body } = await askedStep(server, asked, choices);
        assert.equal(status, expected);
        assert.deepEqual(body, { error });
      });
    }

    for (const [what, choices] of [
      ['choices that name no list of values', { classification: 'OPEN', categories: [{ tagSet: 'Administrative', values: 'STAFF' }] }],
      ['a classification that is no name', { classification: 3, categories: [] }],
    ] as const) {
      it(`is refused for ${what}`, async () => {
        assert.equal((await askedStep(server, base, choices)).status, 400);
      });
    }
  });
});

// Under DEMO-NATION with ten nations more, too large to list its labels: the
// Northwind exercise's context value is NORTHWIND 26, its documents may be
// released to XFR and XDE, and the national context is NATIONAL. Context is
// arc 1 (NATIONAL 1, NORTHWIND 26 2), Releasable To 2 (XFR 1, XDE 2).
describe('a label chosen step by step in the space of a mission', () => {
  const XES = '<spif:tagCategory name="XES" lacv="4"/>';
  let fixtures: MissionFixtures;
  let server: FastifyInstance;

  before(async () => {
    // Alice holds both contexts, Bob the mission's only, Dan none.
    fixtures = await missionFixtures([
      { person: ALICE, categories: ['Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:XFR'] },
      { person: BOB, categories: ['Context:NORTHWIND 26', 'Releasable To:XDE'] },
      { person: DAN, categories: [] },
    ]);
    const spif = fixtures.nationalBytes.toString();
    assert.ok(spif.includes(XES));
    const large = Buffer.from(spif.replace(XES, `${XES}${LARGE_NATIONS.slice(0, 10).map((nation, index) => `<spif:tagCategory name="${nation}" lacv="${5 + index}"/>`).join('')}`));
    server = await fixtures.service(
      {
        'national.spif.xml': large,
        'national.spif.json': JSON.stringify({
          policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' },
          rollupIndicator: { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' },
          nationalContext: { tagSet: 'Context', category: 'NATIONAL' },
          defaultLabel: { classification: 'RESTRICTED' },
        }),
      },
      undefined,
      {},
      null,
      { rollupRule: 'clear-parts' },
    );
    assert.equal((await imported(server, fixtures.profile({}, [designationOf(large, true)], large))).status, 201);
  });
  after(async () => {
    await fixtures.close();
  });

  const inSpace = (person: Person, role: Asked['role']): Asked => ({ person, policy: 'DEMO-NATION', role, mission: 'northwind' });
  const outside = (person: Person, role: Asked['role']): Asked => ({ person, policy: 'DEMO-NATION', role });

  it("starts a base label from the least restrictive of the space, which holds the mission's context value", async () => {
    const step = await stepOf(server, inSpace(BOB, 'base'), null);

    assert.equal(step.label?.code, 'DEMO-NATION:1/1.2');
    assert.deepEqual(categoriesOf(step), { Context: ['[NORTHWIND 26] mission'], 'Releasable To': ['XFR', 'XDE'] });
  });

  it("chooses the mission's context value for a base label, and leaves out the nations that the profile does not list", async () => {
    const step = await stepOf(server, inSpace(ALICE, 'base'), choosing('RESTRICTED', 'Releasable To:XDE'));

    assert.deepEqual(categoriesOf(step), { Context: ['[NORTHWIND 26] mission'], 'Releasable To': ['XFR', '[XDE]'] });
    assert.equal(step.label?.code, 'DEMO-NATION:2/1.2/2.2');
  });

  it("asks for a new portion's context, the mission's or the national one, and chooses neither", async () => {
    const step = await stepOf(server, inSpace(ALICE, 'portion'), choosing('RESTRICTED'));

    assert.deepEqual(categoriesOf(step).Context, ['NATIONAL', 'NORTHWIND 26']);
    const [context] = step.tagSets;
    assert.deepEqual([context?.single, context?.mayBeEmpty], [true, false]);
    assert.deepEqual(missingOf(step), ['mission: NATIONAL or NORTHWIND 26']);
    assert.equal(step.label, null);
    assert.equal((await stepOf(server, inSpace(ALICE, 'portion'), choosing('RESTRICTED', 'Context:NATIONAL'))).label?.code, 'DEMO-NATION:2/1.1');
  });

  it("chooses the mission's context value for a portion of someone who does not hold the national context", async () => {
    const step = await stepOf(server, inSpace(BOB, 'portion'), choosing('UNPROTECTED'));

    assert.deepEqual(categoriesOf(step).Context, ['[NORTHWIND 26] mission']);
    assert.equal(step.label?.code, 'DEMO-NATION:1/1.2');
  });

  it("is refused to someone whose clearance does not hold the mission's context value", async () => {
    const { status, body } = await askedStep(server, inSpace(DAN, 'portion'), null);

    assert.equal(status, 403);
    assert.deepEqual(body, { error: 'The mission northwind is not open to you' });
  });

  it('offers no context outside any mission, where a base label starts from the default label', async () => {
    const step = await stepOf(server, outside(ALICE, 'base'), null);

    assert.equal(step.label?.code, 'DEMO-NATION:2');
    assert.deepEqual(Object.keys(categoriesOf(step)), ['Releasable To']);
  });

  // A document that left its space keeps the labels it had.
  it('keeps, outside any mission, a label in force that holds the national context as it is only', async () => {
    const asked = { ...outside(ALICE, 'portion'), administrator: true, current: 'DEMO-NATION:1/1.1/2.1' };
    const step = await stepOf(server, asked, null);

    assert.equal(step.label?.code, 'DEMO-NATION:1/1.1/2.1');
    assert.deepEqual(categoriesOf(step).Context, ['[NATIONAL]']);
    assert.deepEqual(categoriesOf(step)['Releasable To']?.slice(0, 2), ['[XFR] as-it-is by NATIONAL', 'XDE, not-with NATIONAL']);

    const freed = await stepOf(server, asked, choosing('UNPROTECTED', 'Releasable To:XFR'));
    assert.equal(freed.label?.code, 'DEMO-NATION:1/2.1');
    assert.deepEqual(categoriesOf(freed)['Releasable To']?.slice(0, 2), ['[XFR]', 'XDE']);

    // Beside another nation, the national context is no longer the label's as
    // it was.
    const other = await stepOf(server, asked, choosing('UNPROTECTED', 'Releasable To:XDE'));
    assert.deepEqual(categoriesOf(other).Context, ['NATIONAL, as-it-is']);
  });
});

// The demo policy, whose version 3 releases to NATO and ten nations: fifteen
// categories that a label may choose, too many to list its labels. Bob holds
// DIFFUSION RESTREINTE, released to NATO and GBR.
describe('a label chosen step by step under the demo policy', () => {
  const upload: Asked = { person: BOB, policy: 'DEMO-FR', role: 'upload', current: null };
  let demo: FastifyInstance;
  before(async () => {
    demo = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', clearanceDirectory: await demoClearanceDirectory() });
  });
  after(async () => {
    await demo.close();
  });

  it('starts, too large to list its labels, with the default label its settings give', async () => {
    const policies = await demo.inject({ method: 'GET', url: '/policies', headers: asClient });
    assert.deepEqual(
      policies
        .json<{ name: string; defaultLabel: { code: string } | null }[]>()
        .filter(({ name }) => name === 'DEMO-FR')
        .map(({ name, defaultLabel }) => [name, defaultLabel?.code ?? null]),
      [['DEMO-FR', 'DEMO-FR:1']],
    );
    assert.equal((await demo.inject({ method: 'GET', url: '/policies/DEMO-FR/labels', headers: asClient })).statusCode, 422);
  });

  it("builds an uploaded file's base label step by step, from every nation of Releasable To", async () => {
    const step = await stepOf(demo, upload, null);
    assert.deepEqual(step.choices, choosing(null));
    assert.deepEqual(classificationsOf(step), ['NON PROTEGE', 'DIFFUSION RESTREINTE']);

    const restricted = await stepOf(demo, upload, choosing('DIFFUSION RESTREINTE'));
    assert.deepEqual(categoriesOf(restricted)['Releasable To'], ['NATO', 'FRA', 'GBR', 'DEU', 'ITA', 'ESP', 'POL', 'NLD', 'BEL', 'CAN', 'USA']);

    const released = await stepOf(demo, upload, choosing('DIFFUSION RESTREINTE', 'Releasable To:GBR', 'Releasable To:USA'));
    assert.equal(released.label?.code, 'DEMO-FR:2/2.3+11');
  });
});
