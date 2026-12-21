import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { type Person, relayHeaders } from './client.ts';
import { ALICE, BOB, imported, missionFixtures, type MissionFixtures } from './missions.ts';

// A mission's space (ADR 0022): a document of the space holds the mission's
// context value as its base label, its portions that value or the national
// context, and is released to no nation that the mission's profile does not
// list. Under DEMO-NATION, the Northwind exercise's context value is
// NORTHWIND 26 and its documents may be released to XFR and XDE; the national
// context is NATIONAL. Label codes give the classification's lacv, then the
// tag sets by the last arc of their OID: Context is 1 (NATIONAL 1,
// NORTHWIND 26 2, SOUTHERN CROSS 27 3), Releasable To 2 (XFR 1, XDE 2, XIT 3,
// XES 4).

const CHLOE = { id: 'chloe', name: 'Chloe Bernard', email: 'chloe.bernard@dcs.test' };
// alice and bob are members of the exercise; alice holds the national
// context too; chloe holds neither.
const CLEARANCES = [
  { person: ALICE, categories: ['Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:XFR'] },
  { person: BOB, categories: ['Context:NORTHWIND 26', 'Releasable To:XDE'] },
  { person: CHLOE, categories: [] },
];
const NATIONAL_SETTINGS = JSON.stringify({
  policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' },
  nationalContext: { tagSet: 'Context', category: 'NATIONAL' },
});

describe('mission spaces', () => {
  let fixtures: MissionFixtures;
  let server: FastifyInstance;

  before(async () => {
    fixtures = await missionFixtures(CLEARANCES);
    server = await fixtures.service({ ...fixtures.issuedSpifs(), 'national.spif.json': NATIONAL_SETTINGS });
    assert.equal((await imported(server, fixtures.profile())).status, 201);
  });

  after(async () => {
    await fixtures.close();
  });

  // The codes of the labels a route gives a person, in the order given.
  async function codesOf(person: Person, url: string): Promise<string[]> {
    const response = await server.inject({ method: 'GET', url, headers: relayHeaders(person) });
    assert.equal(response.statusCode, 200, response.body);
    const labels: unknown = response.json();
    assert.ok(Array.isArray(labels));
    return labels.map((label: unknown) => (typeof label === 'object' && label !== null && 'code' in label ? String(label.code) : ''));
  }

  describe('the base labels offered in a space', () => {
    it("are the labels that hold the mission's context value alone and release to the profile's nations only", async () => {
      assert.deepEqual((await codesOf(ALICE, '/policies/DEMO-NATION/labels/base-choices?mission=northwind')).sort(), [
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:1/1.2/2.2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1',
        'DEMO-NATION:2/1.2/2.1+2',
        'DEMO-NATION:2/1.2/2.2',
      ]);
    });
  });

  describe('the labels offered for a new portion in a space', () => {
    it("hold the mission's context value or the national context, for a member who holds both", async () => {
      assert.deepEqual((await codesOf(ALICE, '/policies/DEMO-NATION/labels/allowed?mission=northwind')).sort(), [
        'DEMO-NATION:1/1.1',
        'DEMO-NATION:1/1.1/2.1',
        'DEMO-NATION:1/1.1/2.1+2',
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:2/1.1',
        'DEMO-NATION:2/1.1/2.1',
        'DEMO-NATION:2/1.1/2.1+2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1',
        'DEMO-NATION:2/1.2/2.1+2',
      ]);
    });

    it("hold the mission's context value only, for a member who does not hold the national context", async () => {
      assert.deepEqual((await codesOf(BOB, '/policies/DEMO-NATION/labels/allowed?mission=northwind')).sort(), [
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:1/1.2/2.2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1+2',
        'DEMO-NATION:2/1.2/2.2',
      ]);
    });
  });

  describe('the choices of a space', () => {
    for (const route of ['labels/allowed', 'labels/base-choices', 'labels/portion-choices?current=DEMO-NATION:1/1.2']) {
      const url = `/policies/DEMO-NATION/${route}${route.includes('?') ? '&' : '?'}`;

      it(`are refused, by ${route}, to a person whose clearance does not hold the mission's context value`, async () => {
        const response = await server.inject({ method: 'GET', url: `${url}mission=northwind`, headers: relayHeaders(CHLOE) });
        assert.equal(response.statusCode, 403);
        assert.deepEqual(response.json(), { error: 'The mission northwind is not open to you' });
      });

      it(`are refused, by ${route}, for a mission that is not open`, async () => {
        const response = await server.inject({ method: 'GET', url: `${url}mission=southern-cross`, headers: relayHeaders(ALICE) });
        assert.equal(response.statusCode, 403);
        assert.deepEqual(response.json(), { error: 'The mission southern-cross is not open to you' });
      });
    }

    it('are refused under a policy that does not govern the mission', async () => {
      const response = await server.inject({ method: 'GET', url: '/policies/DEMO-ALLIANCE/labels/base-choices?mission=northwind', headers: relayHeaders(ALICE) });
      assert.equal(response.statusCode, 422);
      assert.deepEqual(response.json(), { error: 'The mission northwind is governed by DEMO-NATION, not DEMO-ALLIANCE' });
    });
  });

  describe('the choices outside any mission', () => {
    it('offer no value of the tag set of the national context', async () => {
      assert.deepEqual((await codesOf(CHLOE, '/policies/DEMO-NATION/labels/base-choices')).sort(), [
        'DEMO-NATION:1',
        'DEMO-NATION:1/2.1',
        'DEMO-NATION:1/2.1+2',
        'DEMO-NATION:1/2.1+2+3',
        'DEMO-NATION:1/2.1+2+3+4',
        'DEMO-NATION:1/2.1+2+4',
        'DEMO-NATION:1/2.1+3',
        'DEMO-NATION:1/2.1+3+4',
        'DEMO-NATION:1/2.1+4',
        'DEMO-NATION:1/2.2',
        'DEMO-NATION:1/2.2+3',
        'DEMO-NATION:1/2.2+3+4',
        'DEMO-NATION:1/2.2+4',
        'DEMO-NATION:1/2.3',
        'DEMO-NATION:1/2.3+4',
        'DEMO-NATION:1/2.4',
        'DEMO-NATION:2',
        'DEMO-NATION:2/2.1',
        'DEMO-NATION:2/2.1+2',
        'DEMO-NATION:2/2.1+2+3',
        'DEMO-NATION:2/2.1+2+3+4',
        'DEMO-NATION:2/2.1+2+4',
        'DEMO-NATION:2/2.1+3',
        'DEMO-NATION:2/2.1+3+4',
        'DEMO-NATION:2/2.1+4',
        'DEMO-NATION:2/2.2',
        'DEMO-NATION:2/2.2+3',
        'DEMO-NATION:2/2.2+3+4',
        'DEMO-NATION:2/2.2+4',
        'DEMO-NATION:2/2.3',
        'DEMO-NATION:2/2.3+4',
        'DEMO-NATION:2/2.4',
      ]);
      // alice holds XFR, which a label releasable to XFR among others lets
      // her read.
      const releasableToXfr = ['', '/2.1', '/2.1+2', '/2.1+2+3', '/2.1+2+3+4', '/2.1+2+4', '/2.1+3', '/2.1+3+4', '/2.1+4'];
      assert.deepEqual(
        (await codesOf(ALICE, '/policies/DEMO-NATION/labels/allowed')).sort(),
        ['1', '2'].flatMap((classification) => releasableToXfr.map((release) => `DEMO-NATION:${classification}${release}`)),
      );
    });
  });
});
