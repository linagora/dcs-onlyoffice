import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { policyServer, relayHeaders } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';
import { listableDemoSpifs } from './demo-policy.ts';
import { type Asked, type Choices, offeredLabels, stepOf } from './label-step.ts';
import { ALICE, BOB, folderWithLargeSpif, largePolicyServer, LARGE_SETTINGS, withThreeNations } from './large-policy.ts';
import { imported, missionFixtures, type MissionFixtures } from './missions.ts';
import { folderWithPactSpif, pactPolicyServer } from './pact-policy.ts';

// Under a policy whose labels can be listed, the steps offer what the list
// of its labels does, once the rules on whole labels have kept those offered
// for the same question: from any part of a listed label, the values that
// another listed label holds beside it, and the same labels once complete.
// The demo policy is listed without the nations its version 3 added.

interface Listed {
  code: string;
  classification: string;
  // Each "<tag set>:<category>".
  categories: string[];
}

// The labels of the policy that the rules on whole labels offer for the same
// question.
async function listed(server: FastifyInstance, asked: Asked): Promise<Listed[]> {
  const headers = { ...relayHeaders(asked.person), ...(asked.administrator === true ? { 'x-user-groups': 'dcs-maquette-admin' } : {}) };
  const labels = await offeredLabels(server, asked.policy, { role: asked.role, current: asked.current ?? null, ...(asked.mission === undefined ? {} : { mission: asked.mission }) }, headers);
  return labels.map(({ code, classification, categories }) => ({ code, classification, categories: categories.flatMap(({ tagSet, values }) => values.map((value) => `${tagSet}:${value}`)) }));
}

// The parts of listed labels to choose from: each whole, and without each of
// its categories, once.
function partsToTry(labels: Listed[]): Listed[] {
  const parts = labels.flatMap((label) => [label, ...label.categories.map((left) => ({ ...label, categories: label.categories.filter((category) => category !== left) }))]);
  return [...new Map(parts.map((part) => [`${part.classification}/${part.categories.join('/')}`, part])).values()];
}

function choicesOf({ classification, categories }: Listed): Choices {
  return { classification, categories: categories.map((category) => ({ tagSet: category.slice(0, category.indexOf(':')), values: [category.slice(category.indexOf(':') + 1)] })) };
}

// Checks each step against the list; returns how many were checked.
async function agreement(server: FastifyInstance, asked: Asked): Promise<number> {
  const labels = await listed(server, asked);
  const holding = (classification: string, categories: string[]): Listed[] =>
    labels.filter((label) => label.classification === classification && categories.every((category) => label.categories.includes(category)));
  const offered = (await stepOf(server, asked, { classification: null, categories: [] })).classifications.filter(({ refusal }) => refusal === null).map(({ name }) => name);
  assert.deepEqual(offered.sort(), [...new Set(labels.map(({ classification }) => classification))].sort());

  const parts = partsToTry(labels);
  for (const part of parts) {
    const step = await stepOf(server, asked, choicesOf(part));
    const categories = step.tagSets.flatMap((tagSet) => tagSet.categories.map((category) => ({ ...category, tagSet, id: `${tagSet.name}:${category.name}` })));
    const chosen = categories.filter((category) => category.chosen).map(({ id }) => id);
    const possible = categories.filter((category) => !category.chosen && category.refusal === null).map(({ id }) => id);

    const inEvery = holding(part.classification, part.categories).map((label) => label.categories);
    assert.deepEqual(chosen, (inEvery[0] ?? []).filter((category) => inEvery.every((held) => held.includes(category)) || part.categories.includes(category)), part.code);
    const everywhere = [...new Set(labels.flatMap((label) => label.categories))];
    const expected = everywhere.filter((category) => {
      const single = step.tagSets.some((tagSet) => tagSet.single && category.startsWith(`${tagSet.name}:`));
      const beside = single ? part.categories.filter((other) => other.split(':')[0] !== category.split(':')[0]) : part.categories;
      return !chosen.includes(category) && holding(part.classification, [...beside, category]).length > 0;
    });
    assert.deepEqual(possible.sort(), expected.sort(), part.code);
    const whole = labels.find((label) => label.classification === part.classification && label.categories.length === chosen.length && chosen.every((category) => label.categories.includes(category)));
    assert.equal(step.label?.code ?? null, whole?.code ?? null);
  }
  return parts.length;
}

describe('the steps of a label under a policy whose labels can be listed', () => {
  let fixtures: MissionFixtures;
  let demo: FastifyInstance;
  let three: FastifyInstance;
  let nation: FastifyInstance;
  let pact: FastifyInstance;

  before(async () => {
    demo = await policyServer({ spifDirectory: await listableDemoSpifs(), governingPolicy: 'DEMO-FR', clearanceDirectory: await demoClearanceDirectory() });
    three = await largePolicyServer(await folderWithLargeSpif({ ...LARGE_SETTINGS, defaultLabel: undefined }, withThreeNations));
    pact = await pactPolicyServer(await folderWithPactSpif());
    fixtures = await missionFixtures([
      { person: ALICE, categories: ['Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:XFR'] },
      { person: BOB, categories: ['Context:NORTHWIND 26', 'Releasable To:XDE'] },
    ]);
    const settings = (name: string, oid: string, nationalContext: unknown): string =>
      JSON.stringify({ policy: { name, oid }, rollupIndicator: { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' }, nationalContext });
    nation = await fixtures.service(
      {
        ...fixtures.issuedSpifs(),
        'national.spif.json': settings('DEMO-NATION', '2.25.143208112468129358745121396417640823221', { tagSet: 'Context', category: 'NATIONAL' }),
        'alliance.spif.json': settings('DEMO-ALLIANCE', '2.25.262009453715340211736487108547298361412', null),
      },
      undefined,
      {},
      null,
      { rollupRule: 'clear-parts' },
    );
    assert.equal((await imported(nation, fixtures.profile())).status, 201);
  });
  after(async () => {
    await Promise.all([demo.close(), three.close(), pact.close()]);
    await fixtures.close();
  });

  const serverOf = { 'DEMO-FR': () => demo, 'DEMO-LARGE': () => three, 'DEMO-NATION': () => nation, PACT: () => pact };

  // Who asks, for which part of a document, in place of which label.
  const questions: (Asked & { policy: keyof typeof serverOf })[] = [
    { person: ALICE, policy: 'DEMO-FR', role: 'base' },
    { person: ALICE, policy: 'DEMO-FR', role: 'portion' },
    { person: BOB, policy: 'DEMO-FR', role: 'portion' },
    { person: BOB, policy: 'DEMO-FR', role: 'base', current: 'DEMO-FR:2/2.1+3' },
    { person: ALICE, policy: 'DEMO-FR', role: 'portion', current: 'DEMO-FR:2' },
    { person: ALICE, policy: 'DEMO-FR', role: 'base', current: 'DEMO-FR:2/4.1/2.2' },
    { person: ALICE, administrator: true, policy: 'DEMO-FR', role: 'base', current: 'DEMO-FR:2/4.1/2.2' },
    { person: BOB, policy: 'DEMO-LARGE', role: 'base' },
    { person: ALICE, policy: 'DEMO-LARGE', role: 'portion' },
    { person: ALICE, policy: 'DEMO-LARGE', role: 'base', current: 'DEMO-LARGE:2/1.1/2.1+3' },
    { person: ALICE, policy: 'DEMO-LARGE', role: 'portion', current: 'DEMO-LARGE:2/2.1+2+3/3.1' },
    { person: BOB, policy: 'DEMO-LARGE', role: 'portion', current: 'DEMO-LARGE:1/4.1' },
    { person: ALICE, policy: 'DEMO-NATION', role: 'base' },
    { person: ALICE, policy: 'DEMO-NATION', role: 'base', mission: 'northwind' },
    { person: ALICE, policy: 'DEMO-NATION', role: 'portion', mission: 'northwind' },
    { person: BOB, policy: 'DEMO-NATION', role: 'portion', mission: 'northwind' },
    { person: BOB, policy: 'DEMO-NATION', role: 'base', mission: 'northwind', current: 'DEMO-NATION:1/1.2/2.1+2' },
    { person: ALICE, policy: 'DEMO-NATION', role: 'portion', mission: 'northwind', current: 'DEMO-NATION:1/1.1' },
    { person: BOB, policy: 'DEMO-FR', role: 'upload' },
    { person: BOB, policy: 'DEMO-FR', role: 'upload', current: 'DEMO-FR:2/2.1+3' },
    { person: ALICE, administrator: true, policy: 'DEMO-FR', role: 'upload', current: 'DEMO-FR:2/4.1/2.2' },
    { person: ALICE, policy: 'DEMO-LARGE', role: 'upload' },
    { person: ALICE, policy: 'DEMO-NATION', role: 'upload', mission: 'northwind' },
    { person: BOB, policy: 'DEMO-NATION', role: 'upload', mission: 'northwind', current: 'DEMO-NATION:1/1.2/2.1+2' },
    { person: ALICE, policy: 'PACT', role: 'portion' },
    { person: BOB, policy: 'PACT', role: 'base' },
    { person: BOB, policy: 'PACT', role: 'portion', current: 'PACT:2/1.1/2.1+2' },
    { person: ALICE, policy: 'PACT', role: 'base', current: 'PACT:3/1.2+3/2.1+3' },
    { person: BOB, policy: 'PACT', role: 'upload' },
  ];
  for (const { policy, ...asked } of questions) {
    const who = `${asked.person.id}${asked.administrator === true ? ', an administrator' : ''}`;
    it(`offer ${who} the ${asked.role} labels that the list of ${policy} does${asked.mission === undefined ? '' : `, in the space of ${asked.mission}`}${asked.current === undefined ? '' : `, instead of ${asked.current}`}`, async (test) => {
      const checked = await agreement(serverOf[policy](), { policy, ...asked });
      assert.ok(checked > 0);
      test.diagnostic(`${checked} steps`);
    });
  }
});
