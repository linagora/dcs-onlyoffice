import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { type Person, relayHeaders } from './client.ts';
import { ALICE, imported, missionFixtures, type MissionFixtures, missionsOf } from './missions.ts';

// The missions open to a person, and the context values of missions in their
// clearances, come from the clearances they hold alone (ADR 0025).
// DEMO-PARTNER reads DEMO-NATION's RESTRICTED and the context value of the
// Northwind exercise, NORTHWIND 26, as its own: carol, who holds them under
// DEMO-PARTNER alone, derives RESTRICTED under DEMO-NATION, but not
// NORTHWIND 26, a value of the tag set of DEMO-NATION's national context
// other than the national context, which missions alone hold (ADR 0022).
// A label code gives the classification's lacv, then the tag set by the last
// arc of its OID: Context is 1, where NORTHWIND 26 is 2.
const PARTNER_SPIF = path.join(import.meta.dirname, 'fixtures', 'missions', 'partner.spif.xml');
// A policy that names a national context rolls labels up by clear parts, for
// which each policy names its rollup indicator.
const ROLLUP_INDICATOR = { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' };
const SETTINGS = {
  'national.spif.json': JSON.stringify({
    policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' },
    rollupIndicator: ROLLUP_INDICATOR,
    nationalContext: { tagSet: 'Context', category: 'NATIONAL' },
  }),
  'alliance.spif.json': JSON.stringify({ policy: { name: 'DEMO-ALLIANCE', oid: '2.25.262009453715340211736487108547298361412' }, rollupIndicator: ROLLUP_INDICATOR }),
  'partner.spif.json': JSON.stringify({ policy: { name: 'DEMO-PARTNER', oid: '2.25.171428296488238627539900955250773203434' }, rollupIndicator: ROLLUP_INDICATOR }),
};
const CAROL = { id: 'carol', name: 'Carol Petit', email: ALICE.email.replace('alice.martin', 'carol.petit') };
const CLEARANCES = [
  { person: ALICE, categories: ['Context:NORTHWIND 26'] },
  { person: CAROL, policy: 'DEMO-PARTNER', classification: 'PARTNER RESTRICTED', categories: ['Context:NORTHWIND 26'] },
];
const RESTRICTED_LABEL = 'DEMO-NATION:2';
const NORTHWIND_LABEL = 'DEMO-NATION:2/1.2';

describe('a clearance derived under the policy that governs a mission', () => {
  let fixtures: MissionFixtures;
  let server: FastifyInstance;

  before(async () => {
    fixtures = await missionFixtures(CLEARANCES);
    server = await fixtures.service(
      { ...fixtures.issuedSpifs(), ...SETTINGS, 'partner.spif.xml': await readFile(PARTNER_SPIF) },
      undefined,
      undefined,
      undefined,
      { rollupRule: 'clear-parts' },
    );
    const { status, body } = await imported(server, fixtures.profile());
    assert.equal(status, 201, JSON.stringify(body));
  });

  after(async () => {
    await fixtures.close();
  });

  const granted = async (person: Person, codes: string[]): Promise<boolean[]> => {
    const response = await server.inject({ method: 'POST', url: '/labels/decisions', headers: relayHeaders(person), payload: { codes } });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<{ decisions: { granted: boolean }[] }>().decisions.map(({ granted: one }) => one);
  };

  it("reads the policy's labels, but not the mission's: it never carries a mission's context value", async () => {
    assert.deepEqual(await granted(CAROL, [RESTRICTED_LABEL, NORTHWIND_LABEL]), [true, false]);
    assert.deepEqual(await granted(ALICE, [RESTRICTED_LABEL, NORTHWIND_LABEL]), [true, true]);
  });

  it('opens neither the mission nor its space', async () => {
    const offered = await server.inject({
      method: 'POST',
      url: '/policies/DEMO-NATION/labels/offered?mission=northwind',
      headers: relayHeaders(CAROL),
      payload: { role: 'base', current: null, codes: [] },
    });

    assert.deepEqual(await missionsOf(server, CAROL), { missions: [] });
    assert.deepEqual([offered.statusCode, offered.json()], [403, { error: 'The mission northwind is not open to you' }]);
    assert.deepEqual(
      ((await missionsOf(server, ALICE)) as { missions: { id: string }[] }).missions.map(({ id }) => id), // SAFETY: GET /missions' answer
      ['northwind'],
    );
  });
});
