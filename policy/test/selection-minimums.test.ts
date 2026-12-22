import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { asClient, relayHeaders } from './client.ts';
import { type Asked, categoriesOf, choosing, classificationsOf, missingOf, stepOf } from './label-step.ts';
import { ALICE, BOB } from './large-policy.ts';
import { folderWithPactSpif, pactPolicyServer, validatedUnderPact } from './pact-policy.ts';

// A tag set's minSelection is the least number of its values that every label
// of the policy holds, at every classification (SPIF schema 2.1: "the minimum
// number of tagCategories that must be selected").

describe('the selection minimums of a policy', () => {
  let server: FastifyInstance;

  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif());
  });

  after(async () => {
    await server.close();
  });

  it('refuses a label that holds fewer values of a tag set than its minimum, with a reason that names the tag set', async () => {
    assert.deepEqual(await validatedUnderPact(server, { classification: 'SECRET', categories: [{ tagSet: 'Releasable To', values: ['XAA'] }] }), {
      valid: false,
      errors: ['Context requires at least 1 value', 'Releasable To requires at least 2 values'],
    });
  });

  it('accepts a label that holds as many values of each tag set as its minimum', async () => {
    const answer = await validatedUnderPact(server, {
      classification: 'SECRET',
      categories: [
        { tagSet: 'Context', values: ['PACT'] },
        { tagSet: 'Releasable To', values: ['XAA', 'XBB'] },
      ],
    });
    assert.equal(answer.valid, true);
    assert.equal(answer.label?.code, 'PACT:3/1.1/2.1+2');
  });

  it('refuses at the signing of a save a base label or a portion label below a minimum, as any label its policy does not allow', async () => {
    const signing = async (base: string, portions: string[]): Promise<{ status: number; error: string | null }> => {
      const response = await server.inject({ method: 'POST', url: '/policies/PACT/document-label', headers: relayHeaders(ALICE), payload: { base, portions } });
      return { status: response.statusCode, error: response.json<{ error?: string }>().error ?? null };
    };
    const refusal = { status: 422, error: 'Every label code must designate a valid label' };

    assert.deepEqual(await signing('PACT:3/2.1+2', []), refusal);
    assert.deepEqual(await signing('PACT:3/1.1/2.1+2', ['PACT:4/1.2/2.3']), refusal);
    assert.deepEqual(await signing('PACT:3/1.1/2.1+2', ['PACT:4/1.2/2.1+3']), { status: 200, error: null });
  });
});

describe('a label chosen step by step under a policy with selection minimums', () => {
  let server: FastifyInstance;
  const portion: Asked = { person: ALICE, policy: 'PACT', role: 'portion' };

  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif());
  });

  after(async () => {
    await server.close();
  });

  it('tells how many values of each tag set the label holds at least, and which may count, so that none stays empty, and forms no label before', async () => {
    const step = await stepOf(server, portion, choosing('SECRET'));

    assert.deepEqual(missingOf(step), ['at-least 1 by Context: PACT or PARTNERS or MISSION', 'at-least 2 by Releasable To: XAA or XBB or XCC']);
    assert.deepEqual(
      step.tagSets.map(({ name, mayBeEmpty }) => ({ name, mayBeEmpty })),
      [
        { name: 'Context', mayBeEmpty: false },
        { name: 'Releasable To', mayBeEmpty: false },
      ],
    );
    assert.equal(step.label, null);

    const once = await stepOf(server, portion, choosing('SECRET', 'Context:PARTNERS', 'Releasable To:XCC'));
    assert.deepEqual(missingOf(once), ['at-least 2 by Releasable To: XAA or XBB or XCC']);
    assert.equal(once.label, null);

    const complete = await stepOf(server, portion, choosing('SECRET', 'Context:PARTNERS', 'Releasable To:XCC', 'Releasable To:XAA'));
    assert.deepEqual(complete.missing, []);
    assert.equal(complete.label?.code, 'PACT:3/1.2/2.1+3');
  });

  it('leaves clearances out: one that holds a single nation reads the labels released to it and others', async () => {
    const step = await stepOf(server, { person: BOB, policy: 'PACT', role: 'portion' }, choosing('SECRET', 'Context:PACT', 'Releasable To:XAA', 'Releasable To:XBB'));

    assert.equal(step.label?.code, 'PACT:3/1.1/2.1+2');
    assert.equal(step.readable, true);
  });

  it('chooses the values that a minimum leaves no choice about, which stay for that reason', async () => {
    const restricted = await pactPolicyServer(
      await folderWithPactSpif((spif) => spif.replace('<spif:tagCategory name="XCC" lacv="3"/>', '<spif:tagCategory name="XCC" lacv="3"><spif:excludedClass>RESTRICTED</spif:excludedClass></spif:tagCategory>')),
    );
    try {
      const step = await stepOf(restricted, portion, choosing('RESTRICTED', 'Context:PACT'));

      assert.deepEqual(categoriesOf(step)['Releasable To'], ['[XAA] at-least 2 by Releasable To', '[XBB] at-least 2 by Releasable To', 'XCC, not-at RESTRICTED']);
      assert.deepEqual(step.missing, []);
      assert.equal(step.label?.code, 'PACT:2/1.1/2.1+2');
    } finally {
      await restricted.close();
    }
  });

  it('offers no classification at which a minimum cannot be reached, nor lists any label at it', async () => {
    const excluded = (nation: string): string => `<spif:tagCategory name="${nation}" lacv="${nation === 'XBB' ? 2 : 3}"><spif:excludedClass>UNCLASSIFIED</spif:excludedClass></spif:tagCategory>`;
    const unreachable = await pactPolicyServer(
      await folderWithPactSpif((spif) => spif.replace('<spif:tagCategory name="XBB" lacv="2"/>', excluded('XBB')).replace('<spif:tagCategory name="XCC" lacv="3"/>', excluded('XCC'))),
    );
    try {
      assert.deepEqual(classificationsOf(await stepOf(unreachable, portion, choosing(null))), ['RESTRICTED', 'SECRET', 'TOP SECRET']);

      const listed = await unreachable.inject({ headers: asClient, method: 'GET', url: '/policies/PACT/labels' });
      const classifications = listed.json<{ classification: string }[]>().map(({ classification }) => classification);
      assert.deepEqual([...new Set(classifications)], ['RESTRICTED', 'SECRET', 'TOP SECRET']);

      const policies = await unreachable.inject({ headers: asClient, method: 'GET', url: '/policies' });
      assert.equal(policies.json<{ defaultLabel: { code: string } }[]>()[0]?.defaultLabel.code, 'PACT:2/1.1/2.1+2');
    } finally {
      await unreachable.close();
    }
  });
});

describe('the selection limits of a SPIF that the policy service loads', () => {
  const contradictions: { what: string; altered: (spif: string) => string; settings?: Record<string, unknown>; reason: RegExp }[] = [
    {
      what: 'a minimum that is no number',
      altered: (spif) => spif.replace('minSelection="1"', 'minSelection="unbounded"'),
      reason: /minSelection on securityCategoryTag must be a non-negative integer, not "unbounded"/,
    },
    {
      what: 'an empty minimum',
      altered: (spif) => spif.replace('minSelection="1"', 'minSelection=""'),
      reason: /minSelection on securityCategoryTag must be a non-negative integer, not ""/,
    },
    {
      what: 'a negative minimum',
      altered: (spif) => spif.replace('minSelection="1"', 'minSelection="-1"'),
      reason: /minSelection on securityCategoryTag must be a non-negative integer, not "-1"/,
    },
    {
      what: "a minimum on the tag set of the national context, of which no label outside a mission's space holds any value",
      altered: (spif) => spif,
      settings: { nationalContext: { tagSet: 'Context', category: 'PACT' } },
      reason: /the national context .+ is a category of Context, which requires at least 1 value: no label outside a mission's space may hold one/,
    },
    {
      what: 'a minimum above the maximum',
      altered: (spif) => spif.replace('minSelection="1" maxSelection="2"', 'minSelection="3" maxSelection="2"'),
      reason: /tag set Context requires at least 3 values but allows at most 2/,
    },
    {
      what: 'a minimum above one for a single value',
      altered: (spif) => spif.replace('minSelection="2"', 'minSelection="2" singleSelection="true"'),
      reason: /tag set Releasable To requires at least 2 values but allows a single one/,
    },
    {
      what: 'a minimum above the values a label may hold',
      altered: (spif) => spif.replace('minSelection="2"', 'minSelection="4"'),
      reason: /tag set Releasable To requires at least 4 values but a label may hold 3 of them/,
    },
    {
      what: 'a minimum that only obsolete values would reach',
      altered: (spif) => spif.replace('minSelection="2"', 'minSelection="3"').replace('<spif:tagCategory name="XCC" lacv="3"/>', '<spif:tagCategory name="XCC" lacv="3" obsolete="true"/>'),
      reason: /tag set Releasable To requires at least 3 values but a label may hold 2 of them/,
    },
    {
      what: 'a minimum that only the rollup indicator, which only a document label holds, would reach',
      altered: (spif) => spif.replace('tagType="tagType7" tag7Encoding="bitSetAttributes"', 'tagType="tagType7" tag7Encoding="bitSetAttributes" minSelection="1"'),
      reason: /tag set Composition requires at least 1 value but a label may hold 0 of them/,
    },
  ];
  for (const { what, altered, settings, reason } of contradictions) {
    it(`stops at its start on ${what}`, async () => {
      await assert.rejects(pactPolicyServer(await folderWithPactSpif(altered, settings)), reason);
    });
  }

  it('loads a national context whose tag set sets no minimum', async () => {
    const server = await pactPolicyServer(await folderWithPactSpif((spif) => spif.replace(' minSelection="1"', ''), { nationalContext: { tagSet: 'Context', category: 'PACT' } }));
    await server.close();
  });

  it('reads a maximum of "unbounded", which the schema allows, as no maximum', async () => {
    const server = await pactPolicyServer(await folderWithPactSpif((spif) => spif.replace('maxSelection="2"', 'maxSelection="unbounded"')));
    try {
      const answer = await validatedUnderPact(server, {
        classification: 'SECRET',
        categories: [
          { tagSet: 'Context', values: ['PACT', 'PARTNERS', 'MISSION'] },
          { tagSet: 'Releasable To', values: ['XAA', 'XBB'] },
        ],
      });
      assert.equal(answer.valid, true);
    } finally {
      await server.close();
    }
  });
});
