import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { type Person, relayHeaders } from './client.ts';
import { equivalencesPolicyServer, folderWithEquivalences } from './equivalence-policies.ts';
import { ALICE, BOB, DAN } from './large-policy.ts';

// Labels of the league, by code: LEAGUE UNCLASSIFIED (1), LEAGUE RESTRICTED
// (2) or LEAGUE CONFIDENTIAL (3), released to the league (Releasable To, arc
// 2), with CRYPTO or EYES ONLY (Special Handling, arc 1).
const UNCLASSIFIED = 'LEAGUE:1';
const RESTRICTED_TO_LEAGUE = 'LEAGUE:2/2.1';
const RESTRICTED_CRYPTO = 'LEAGUE:2/1.1/2.1';
const RESTRICTED_EYES_ONLY = 'LEAGUE:2/1.2/2.1';
const CONFIDENTIAL_TO_LEAGUE = 'LEAGUE:3/2.1';

describe('the decisions on the labels of a policy a person holds no clearance under', () => {
  let server: FastifyInstance;

  before(async () => {
    server = await equivalencesPolicyServer(await folderWithEquivalences());
  });

  after(async () => {
    await server.close();
  });

  const granted = async (person: Person, codes: string[]): Promise<boolean[]> => {
    const response = await server.inject({ method: 'POST', url: '/labels/decisions', headers: relayHeaders(person), payload: { codes } });
    assert.equal(response.statusCode, 200);
    return response.json<{ decisions: { granted: boolean }[] }>().decisions.map(({ granted: one }) => one);
  };

  it('open to someone cleared under the nation alone the labels that their clearance derived allows', async () => {
    assert.deepEqual(await granted(ALICE, [UNCLASSIFIED, RESTRICTED_TO_LEAGUE, RESTRICTED_CRYPTO, RESTRICTED_EYES_ONLY, CONFIDENTIAL_TO_LEAGUE]), [
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it('keep to the clearance someone holds under the label policy, even below the one they would derive', async () => {
    assert.deepEqual(await granted(BOB, [UNCLASSIFIED, RESTRICTED_TO_LEAGUE]), [true, false]);
  });

  it('keep to the clearance someone holds under the label policy alone', async () => {
    assert.deepEqual(await granted(DAN, [RESTRICTED_TO_LEAGUE, RESTRICTED_EYES_ONLY, CONFIDENTIAL_TO_LEAGUE]), [true, true, false]);
  });

  // Outside missions, a file keeps the label it carries, of another policy
  // than the one that governs there, when the uploader's clearance allows it.
  const keptAtUpload = async (person: Person, code: string): Promise<unknown> => {
    const response = await server.inject({
      method: 'POST',
      url: '/policies/LEAGUE/labels/offered',
      headers: relayHeaders(person),
      payload: { role: 'upload', current: code, codes: [code] },
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.json<{ offered: boolean[] }>().offered;
  };

  it("let a file outside missions keep a label of the league that the uploader's clearance, held or derived, allows", async () => {
    assert.deepEqual(await keptAtUpload(ALICE, RESTRICTED_CRYPTO), [true]);
    assert.deepEqual(await keptAtUpload(ALICE, RESTRICTED_EYES_ONLY), [false]);
    assert.deepEqual(await keptAtUpload(DAN, RESTRICTED_EYES_ONLY), [true]);
    assert.deepEqual(await keptAtUpload(BOB, RESTRICTED_TO_LEAGUE), [false]);
  });
});
