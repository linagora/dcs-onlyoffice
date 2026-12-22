import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { choosing, stepOf } from './label-step.ts';
import { ALICE } from './large-policy.ts';
import { folderWithPactSpif, type LabelRequest, pactPolicyServer, validatedUnderPact } from './pact-policy.ts';

// A markingData with the replacePolicy code replaces the policy's name in a
// marking (SPIF schema 2.1). The classification's replacement phrase wins,
// then that of the first category in the SPIF's order that the label holds,
// then the SPIF's own, then the policy's name; at each level, a phrase in the
// marking's language, else one without a language, never one in another
// language. spiffing puts the SPIF's own first: a phrase that a value of the
// label carries says more of that label than the one the whole policy does.

// The SPIF's own replacement phrases, put after the tag sets: none in French,
// PACT ORG in English, none in any other language.
const SPIF_PHRASES = `
  <spif:markingData xml:lang="fr" phrase="">
    <spif:code>replacePolicy</spif:code>
  </spif:markingData>
  <spif:markingData xml:lang="en" phrase="PACT ORG">
    <spif:code>replacePolicy</spif:code>
  </spif:markingData>
</spif:SPIF>`;

function withSpifPhrases(spif: string): string {
  return spif.replace('</spif:SPIF>', SPIF_PHRASES);
}

// A label of the classification given, for the nations XAA and XBB, with the
// context values given.
function label(classification: string, ...context: string[]): LabelRequest {
  return { classification, categories: [{ tagSet: 'Context', values: context }, { tagSet: 'Releasable To', values: ['XAA', 'XBB'] }] };
}

async function markingOf(server: FastifyInstance, request: LabelRequest, language: string): Promise<string> {
  const answer = await validatedUnderPact(server, request, language);
  assert.equal(answer.valid, true, JSON.stringify(answer));
  return answer.label?.marking.text ?? '';
}

describe('the markings of a policy whose classifications and categories replace its name', () => {
  let server: FastifyInstance;

  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif());
  });

  after(async () => {
    await server.close();
  });

  it("puts the classification's replacement phrase, without a language, before a category's, in every language", async () => {
    assert.equal(await markingOf(server, label('TOP SECRET', 'PARTNERS'), 'en'), 'APEX TOP SECRET REL TO XAA, XBB');
    assert.equal(await markingOf(server, label('TOP SECRET', 'PARTNERS'), 'fr'), 'APEX TOP SECRET COMMUNICABLE À XAA, XBB');
  });

  it("puts the phrase of the first category in the SPIF's order that carries one, whose value the marking does not show", async () => {
    assert.equal(await markingOf(server, label('SECRET', 'PARTNERS'), 'en'), 'PACT/PARTNERS SECRET REL TO XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'MISSION', 'PARTNERS'), 'en'), 'PACT/PARTNERS SECRET REL TO XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'MISSION', 'PARTNERS'), 'fr'), 'PACT/PARTNERS SECRET COMMUNICABLE À XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'PACT', 'MISSION'), 'en'), 'PACT/MISSION SECRET REL TO XAA, XBB');
  });

  it("keeps the policy's name in a language that no replacement phrase of the label is in, nor without a language", async () => {
    assert.equal(await markingOf(server, label('SECRET', 'MISSION'), 'fr'), 'PACT SECRET COMMUNICABLE À XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'PACT'), 'en'), 'PACT SECRET REL TO XAA, XBB');
  });

  it('offers the classifications and values under their own phrases, and words the resulting label with the replacement', async () => {
    const step = await stepOf(server, { person: ALICE, policy: 'PACT', role: 'portion' }, choosing('TOP SECRET', 'Context:PARTNERS', 'Releasable To:XAA', 'Releasable To:XBB'));

    assert.equal(step.classifications.find(({ name }) => name === 'TOP SECRET')?.marking, 'TOP SECRET');
    assert.deepEqual(
      step.tagSets.find(({ name }) => name === 'Context')?.categories.map(({ marking }) => marking),
      ['PACT', 'PARTNERS', 'MISSION'],
    );
    assert.equal(step.label?.marking.text, 'APEX TOP SECRET REL TO XAA, XBB');
  });
});

describe("the SPIF's own replacement phrases, after those of a label", () => {
  let server: FastifyInstance;

  before(async () => {
    server = await pactPolicyServer(await folderWithPactSpif(withSpifPhrases));
  });

  after(async () => {
    await server.close();
  });

  it("put the SPIF's phrase in the marking's language, or none, for a label that carries no replacement phrase", async () => {
    assert.equal(await markingOf(server, label('SECRET', 'PACT'), 'en'), 'PACT ORG SECRET REL TO XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'PACT'), 'fr'), 'SECRET COMMUNICABLE À XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'PACT'), 'de'), 'PACT SECRET REL TO XAA, XBB');
  });

  it("put a category's replacement phrase before the SPIF's, and the SPIF's when the category's is in another language", async () => {
    assert.equal(await markingOf(server, label('SECRET', 'PARTNERS'), 'fr'), 'PACT/PARTNERS SECRET COMMUNICABLE À XAA, XBB');
    assert.equal(await markingOf(server, label('SECRET', 'MISSION'), 'fr'), 'SECRET COMMUNICABLE À XAA, XBB');
  });
});

describe('an empty or absent replacement phrase', () => {
  it("removes the policy part when it is empty, and puts the element's name when it is absent, as the schema says", async () => {
    const empty = await pactPolicyServer(await folderWithPactSpif((spif) => spif.replace('phrase="PACT/PARTNERS"', 'phrase=""')));
    const absent = await pactPolicyServer(await folderWithPactSpif((spif) => spif.replace(' phrase="PACT/PARTNERS"', '')));
    try {
      assert.equal(await markingOf(empty, label('SECRET', 'PARTNERS'), 'en'), 'SECRET REL TO XAA, XBB');
      assert.equal(await markingOf(absent, label('SECRET', 'PARTNERS'), 'en'), 'PARTNERS SECRET REL TO XAA, XBB');
    } finally {
      await Promise.all([empty.close(), absent.close()]);
    }
  });
});
