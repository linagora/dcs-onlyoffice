import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { after, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { MemoryClearanceStore } from './clearance-store.ts';
import { DEMO_ISSUER, type Person, relayHeaders } from './client.ts';
import { equivalencesPolicyServer, folderWithEquivalences, LEAGUE_CLEARANCES } from './equivalence-policies.ts';
import { ALICE, BOB, DAN } from './large-policy.ts';

// The administration of a directory whose people hold clearances under more
// than one policy, and of the clearances derived for them (ADR 0025). Under
// the seed of the equivalence fixtures, alice derives LEAGUE RESTRICTED from
// her clearance under HOMELAND; bob holds one under each policy, and so
// derives none; dan holds one under LEAGUE alone, which derives nothing.

const SECRET = 'fictional-administration-secret';
const ADMIN = { authorization: `Bearer ${SECRET}` };
const PERIOD = { validFrom: '2026-01-01T00:00:00.000Z', validUntil: '2036-01-01T00:00:00.000Z' };
const ALICE_DERIVED_TERMS = {
  policy: 'LEAGUE',
  derivedFrom: 'HOMELAND',
  classification: 'LEAGUE RESTRICTED',
  categories: ['Special Handling:CRYPTO', 'Releasable To:LEAGUE'],
  ...PERIOD,
};
const ALICE_DERIVED = { issuer: DEMO_ISSUER, subject: ALICE.id, ...ALICE_DERIVED_TERMS };

interface Answer {
  status: number;
  body: unknown;
}

type Entry = Record<string, unknown>;

describe('the administration of clearances under several policies', () => {
  const servers: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  const administered = async (options: Parameters<typeof equivalencesPolicyServer>[1] = {}, league: 'loaded' | 'not loaded' = 'loaded'): Promise<FastifyInstance> => {
    const folder = await folderWithEquivalences(league === 'loaded' ? {} : { league: null });
    const server = await equivalencesPolicyServer(folder, { directoryAdministrationSecret: SECRET, ...options });
    servers.push(server);
    return server;
  };

  const call = async (server: FastifyInstance, method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, payload?: object): Promise<Answer> => {
    const response = await server.inject({ method, url, headers: ADMIN, ...(payload === undefined ? {} : { payload }) });
    return { status: response.statusCode, body: response.body === '' ? null : response.json() };
  };

  const fieldOf = (value: unknown, field: string): unknown => (typeof value === 'object' && value !== null && field in value ? (value as Entry)[field] : undefined); // SAFETY: object checked
  const listOf = (value: unknown, field: string): Entry[] => {
    const list = fieldOf(value, field);
    assert.ok(Array.isArray(list), `expected a list in ${field}`);
    return list.map((item: unknown) => {
      assert.ok(typeof item === 'object' && item !== null, `expected records in ${field}`);
      return { ...item };
    });
  };

  // The entries and the derived clearances that the directory lists, of the
  // people whose name or address holds the text searched when given.
  const listed = async (server: FastifyInstance, search: string | null = null): Promise<{ clearances: Entry[]; derived: Entry[] }> => {
    const { status, body } = await call(server, 'GET', search === null ? '/directory/clearances' : `/directory/clearances?search=${encodeURIComponent(search)}`);
    assert.equal(status, 200);
    return { clearances: listOf(body, 'clearances'), derived: listOf(body, 'derived') };
  };

  const entryOf = async (server: FastifyInstance, person: Person, policy: string): Promise<Entry | undefined> =>
    (await listed(server)).clearances.find((entry) => entry.subject === person.id && entry.policy === policy);

  const idOf = async (server: FastifyInstance, person: Person, policy: string): Promise<string> => {
    const id = (await entryOf(server, person, policy))?.id;
    assert.ok(typeof id === 'string', `${person.id} holds an entry under ${policy}`);
    return id;
  };

  const granted = async (server: FastifyInstance, person: Person, codes: string[]): Promise<boolean[]> => {
    const response = await server.inject({ method: 'POST', url: '/labels/decisions', headers: relayHeaders(person), payload: { codes } });
    assert.equal(response.statusCode, 200);
    return response.json<{ decisions: { granted: boolean }[] }>().decisions.map(({ granted: one }) => one);
  };

  const changesOf = async (server: FastifyInstance): Promise<Entry[]> => {
    const { status, body } = await call(server, 'GET', '/directory/derived-changes');
    assert.equal(status, 200);
    return listOf(body, 'changes');
  };

  it('lists with its entries the clearances derived for their people, each with the policy of the clearance it derives from', async () => {
    const server = await administered();

    assert.deepEqual((await listed(server)).derived, [ALICE_DERIVED]);
    assert.deepEqual((await listed(server, 'alice')).derived, [ALICE_DERIVED]);
    assert.deepEqual((await listed(server, 'walker')).derived, []);
  });

  it('adds a clearance under another policy it loads for a person it knows, which then prevails over the one derived, and answers with the entry added', async () => {
    const server = await administered();
    const terms = { policy: 'LEAGUE', classification: 'LEAGUE UNCLASSIFIED', categories: ['Releasable To:LEAGUE'], validFrom: '2026-01-01T00:00:00Z', validUntil: '2030-01-01T00:00:00Z' };

    const { status, body } = await call(server, 'POST', '/directory/clearances', { entry: await idOf(server, ALICE, 'HOMELAND'), ...terms });

    assert.equal(status, 201, JSON.stringify(body));
    const added = fieldOf(body, 'added');
    assert.deepEqual(added, {
      id: fieldOf(added, 'id'),
      issuer: DEMO_ISSUER,
      subject: ALICE.id,
      email: ALICE.email,
      name: ALICE.name,
      nationality: null,
      policy: 'LEAGUE',
      classification: 'LEAGUE UNCLASSIFIED',
      categories: ['Releasable To:LEAGUE'],
      validFrom: '2026-01-01T00:00:00.000Z',
      validUntil: '2030-01-01T00:00:00.000Z',
      source: 'administrator',
    });
    assert.deepEqual(await entryOf(server, ALICE, 'LEAGUE'), added);
    assert.deepEqual((await listed(server)).derived, []);
    assert.deepEqual(await granted(server, ALICE, ['LEAGUE:1', 'LEAGUE:2/2.1']), [true, false]);
  });

  it('refuses to add a clearance under a policy the person holds one under, or does not load, for an entry it does not hold, or a malformed one', async () => {
    const server = await administered();
    const terms = { classification: 'LEAGUE UNCLASSIFIED', categories: [], validFrom: '2026-01-01T00:00:00Z', validUntil: '2030-01-01T00:00:00Z' };
    const bob = await idOf(server, BOB, 'HOMELAND');
    const unknown = randomUUID();

    assert.deepEqual(await call(server, 'POST', '/directory/clearances', { entry: bob, policy: 'LEAGUE', ...terms }), {
      status: 409,
      body: { error: `${BOB.email} already holds a clearance under LEAGUE` },
    });
    assert.deepEqual(await call(server, 'POST', '/directory/clearances', { entry: bob, policy: 'ENTENTE', ...terms }), {
      status: 422,
      body: { error: `${BOB.email}: unknown security policy ENTENTE` },
    });
    assert.deepEqual(await call(server, 'POST', '/directory/clearances', { entry: unknown, policy: 'LEAGUE', ...terms }), {
      status: 404,
      body: { error: `The directory holds no entry ${unknown}` },
    });
    assert.equal((await call(server, 'POST', '/directory/clearances', { entry: bob, ...terms })).status, 400);
  });

  it('removes a clearance, derives anew the clearances of its person, and answers with the entry removed, which the seed then no longer adds', async () => {
    const store = new MemoryClearanceStore();
    const server = await administered({ store });
    const bob = await entryOf(server, BOB, 'LEAGUE');

    const removal = await call(server, 'DELETE', `/directory/clearances/${String(bob?.id)}`);

    assert.deepEqual(removal, { status: 200, body: { removed: bob } });
    assert.deepEqual((await listed(server, 'walker')).derived, [
      { issuer: DEMO_ISSUER, subject: BOB.id, policy: 'LEAGUE', derivedFrom: 'HOMELAND', classification: 'LEAGUE SECRET', categories: ['Releasable To:LEAGUE'], ...PERIOD },
    ]);
    assert.equal(await entryOf(await administered({ store }), BOB, 'LEAGUE'), undefined);
  });

  it("refuses to remove a person's last clearance, by which the directory knows them, or an entry it does not hold", async () => {
    const server = await administered();
    const unknown = randomUUID();

    assert.deepEqual(await call(server, 'DELETE', `/directory/clearances/${await idOf(server, DAN, 'LEAGUE')}`), {
      status: 409,
      body: { error: `${DAN.email} holds no other clearance, by which the directory knows them` },
    });
    assert.deepEqual(await call(server, 'DELETE', `/directory/clearances/${unknown}`), { status: 404, body: { error: `The directory holds no entry ${unknown}` } });
  });

  it('keeps each change of the clearances derived for a person, with its cause, until the portal has journaled it', async () => {
    const server = await administered();
    const lowered = { classification: 'OPEN', categories: [], ...PERIOD };
    const [seeded] = await changesOf(server);

    assert.deepEqual(seeded, {
      id: fieldOf(seeded, 'id'),
      issuer: DEMO_ISSUER,
      subject: ALICE.id,
      email: ALICE.email,
      name: ALICE.name,
      policy: 'LEAGUE',
      cause: 'held-clearance',
      before: [],
      after: [ALICE_DERIVED_TERMS],
    });
    assert.equal((await call(server, 'PUT', `/directory/clearances/${await idOf(server, ALICE, 'HOMELAND')}`, lowered)).status, 200);
    assert.deepEqual(await call(server, 'DELETE', `/directory/derived-changes?ids=${String(fieldOf(seeded, 'id'))}`), { status: 204, body: null });
    assert.deepEqual(
      (await changesOf(server)).map(({ cause, before, after: then }) => ({ cause, before, after: then })),
      [{ cause: 'held-clearance', before: [ALICE_DERIVED_TERMS], after: [{ ...ALICE_DERIVED_TERMS, classification: 'LEAGUE UNCLASSIFIED', categories: [] }] }],
    );
  });

  it('keeps as caused by the policies it loads the changes of derived clearances at the start of a service that loads a new one', async () => {
    const store = new MemoryClearanceStore();
    const clearances = LEAGUE_CLEARANCES.filter(({ policy }) => policy === 'HOMELAND');
    assert.deepEqual(await changesOf(await administered({ store, clearances }, 'not loaded')), []);

    const restarted = await administered({ store, clearances });

    assert.deepEqual(
      (await changesOf(restarted)).map(({ subject, policy, cause }) => [subject, policy, cause]),
      [
        [ALICE.id, 'LEAGUE', 'policies'],
        [BOB.id, 'LEAGUE', 'policies'],
      ],
    );
  });
});
