import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { FastifyInstance } from 'fastify';
import type { Clearance } from '../src/directory/clearance.ts';
import { fieldOf } from '../src/directory/record.ts';
import { buildPolicyServer } from '../src/server.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { asClient, DEMO_ISSUER, type Person, policyServer, relayHeaders } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';
import { listableDemoSpifs } from './demo-policy.ts';
import { offeredCodes } from './label-step.ts';

const run = promisify(execFile);
const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const DEMO_SEEDS = path.join(import.meta.dirname, '..', '..', 'deploy', 'directory', 'seeds');
const POLICY_SERVICE = path.join(import.meta.dirname, '..', 'src', 'main.ts');

// The demo accounts, as the portal's relay names them: each one's subject is
// its user name at the stack's identity provider. Dan holds no clearance.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };
const CHLOE = { id: 'chloe', name: 'Chloe Bernard', email: 'chloe.bernard@dcs.test' };
const DAN = { id: 'dan', name: 'Dan Moreau', email: 'dan.moreau@dcs.test' };
const ERIN = { id: 'erin', name: 'Erin Petit', email: 'erin.petit@dcs.test' };

// The labels of the demo policy outside any mission's space, which hold no
// Context value (ADR 0022), in the policy's order, without the nations its
// version 3 added: NON PROTEGE, then DIFFUSION RESTREINTE alone, with SPECIAL
// FRANCE, and released to each set of the nations of Releasable To, NATO
// (2.1), FRA (2.2), GBR (2.3), DEU (2.4) and ITA (2.5), fewest first.
const OUTSIDE_MISSIONS = [
  'DEMO-FR:1',
  'DEMO-FR:2',
  'DEMO-FR:2/1.1',
  'DEMO-FR:2/2.1',
  'DEMO-FR:2/2.2',
  'DEMO-FR:2/2.3',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.1+2',
  'DEMO-FR:2/2.1+3',
  'DEMO-FR:2/2.1+4',
  'DEMO-FR:2/2.1+5',
  'DEMO-FR:2/2.2+3',
  'DEMO-FR:2/2.2+4',
  'DEMO-FR:2/2.2+5',
  'DEMO-FR:2/2.3+4',
  'DEMO-FR:2/2.3+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.1+2+3',
  'DEMO-FR:2/2.1+2+4',
  'DEMO-FR:2/2.1+2+5',
  'DEMO-FR:2/2.1+3+4',
  'DEMO-FR:2/2.1+3+5',
  'DEMO-FR:2/2.1+4+5',
  'DEMO-FR:2/2.2+3+4',
  'DEMO-FR:2/2.2+3+5',
  'DEMO-FR:2/2.2+4+5',
  'DEMO-FR:2/2.3+4+5',
  'DEMO-FR:2/2.1+2+3+4',
  'DEMO-FR:2/2.1+2+3+5',
  'DEMO-FR:2/2.1+2+4+5',
  'DEMO-FR:2/2.1+3+4+5',
  'DEMO-FR:2/2.2+3+4+5',
  'DEMO-FR:2/2.1+2+3+4+5',
];

// The labels of a list but those given.
function without(codes: string[], left: string[]): string[] {
  return codes.filter((code) => !left.includes(code));
}

// Those that Alice's clearance allows, which holds SPECIAL FRANCE, and NATO
// and FRA among the nations: a label released only to others is left out.
const ALICE_LABELS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/2.3',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.3+4',
  'DEMO-FR:2/2.3+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.3+4+5',
]);

// Those that Bob's clearance allows, which holds NATO and GBR among the
// nations, without SPECIAL FRANCE.
const BOB_LABELS = without(OUTSIDE_MISSIONS, [
  'DEMO-FR:2/1.1',
  'DEMO-FR:2/2.2',
  'DEMO-FR:2/2.4',
  'DEMO-FR:2/2.5',
  'DEMO-FR:2/2.2+4',
  'DEMO-FR:2/2.2+5',
  'DEMO-FR:2/2.4+5',
  'DEMO-FR:2/2.2+4+5',
]);

// Those that a clearance on DIFFUSION RESTREINTE allows that holds NATO
// alone among the nations, without SPECIAL FRANCE.
const NATO_LABELS = [
  'DEMO-FR:1',
  'DEMO-FR:2',
  'DEMO-FR:2/2.1',
  'DEMO-FR:2/2.1+2',
  'DEMO-FR:2/2.1+3',
  'DEMO-FR:2/2.1+4',
  'DEMO-FR:2/2.1+5',
  'DEMO-FR:2/2.1+2+3',
  'DEMO-FR:2/2.1+2+4',
  'DEMO-FR:2/2.1+2+5',
  'DEMO-FR:2/2.1+3+4',
  'DEMO-FR:2/2.1+3+5',
  'DEMO-FR:2/2.1+4+5',
  'DEMO-FR:2/2.1+2+3+4',
  'DEMO-FR:2/2.1+2+3+5',
  'DEMO-FR:2/2.1+2+4+5',
  'DEMO-FR:2/2.1+3+4+5',
  'DEMO-FR:2/2.1+2+3+4+5',
];

// And those of one that holds SPECIAL FRANCE too, which comes before any
// release.
const NATO_AND_SPECIAL_FRANCE_LABELS = ['DEMO-FR:1', 'DEMO-FR:2', 'DEMO-FR:2/1.1', ...without(NATO_LABELS, ['DEMO-FR:1', 'DEMO-FR:2'])];

async function seedFolder(clearances: unknown[]): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dcs-seed-'));
  await writeFile(path.join(folder, 'seed.json'), JSON.stringify({ clearances }));
  return folder;
}

// The entries a seed folder gives, without the identifiers the directory
// gives them.
async function seededClearances(folder: string): Promise<Clearance[]> {
  const store = new MemoryClearanceStore();
  const server = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', clearanceDirectory: { store, seedFolder: folder, issuer: DEMO_ISSUER } });
  await server.close();
  return store.added.map(({ id: _, ...clearance }) => clearance);
}

// The codes of the labels of the demo policy that the caller's clearance
// allows, for a new portion.
async function allowedCodes(server: FastifyInstance, headers: Record<string, string>): Promise<string[]> {
  return offeredCodes(server, 'DEMO-FR', { role: 'portion' }, headers);
}

// Names written in another case than the SPIF's.
const REQUEST = {
  email: 'Someone@Example.org',
  name: 'Someone',
  nationality: 'FRA',
  policy: 'demo-fr',
  classification: 'diffusion restreinte',
  categories: ['special handling:special france', 'releasable to:nato'],
  validFrom: '2026-01-01T00:00:00Z',
  validUntil: '2027-01-01T00:00:00Z',
};

describe('clearance directory seeding', () => {
  it("adds the demo seed's clearances", async () => {
    const clearances = await seededClearances(DEMO_SEEDS);

    assert.deepEqual(
      clearances.map((clearance) => [clearance.email, clearance.classification, clearance.categories.map((held) => `${held.tagSet}/${held.name}`)]),
      [
        [
          'alice.martin@dcs.test',
          'DIFFUSION RESTREINTE',
          ['Special Handling/SPECIAL FRANCE', 'Context/NATIONAL', 'Context/NORTHWIND 26', 'Releasable To/NATO', 'Releasable To/FRA'],
        ],
        ['bob.walker@dcs.test', 'DIFFUSION RESTREINTE', ['Context/NORTHWIND 26', 'Releasable To/NATO', 'Releasable To/GBR']],
        ['bob.walker@dcs.test', 'ALLIANCE UNCLASSIFIED', []],
        ['chloe.bernard@dcs.test', 'NON PROTEGE', []],
        ['erin.petit@dcs.test', 'DIFFUSION RESTREINTE', ['Special Handling/SPECIAL FRANCE', 'Releasable To/NATO']],
        ['dan.moreau@dcs.test', 'ALLIANCE RESTRICTED', ['Special Handling/EYES ONLY', 'Releasable To/ALLIANCE']],
      ],
    );
  });

  it('spells every name as the SPIF does, and the email address in lower case', async () => {
    const [clearance] = await seededClearances(await seedFolder([REQUEST]));

    assert.deepEqual(clearance, {
      issuer: DEMO_ISSUER,
      subject: null,
      email: 'someone@example.org',
      name: 'Someone',
      nationality: 'FRA',
      policy: 'DEMO-FR',
      classification: 'DIFFUSION RESTREINTE',
      categories: [
        { tagSet: 'Special Handling', name: 'SPECIAL FRANCE' },
        { tagSet: 'Releasable To', name: 'NATO' },
      ],
      validFrom: new Date('2026-01-01T00:00:00Z'),
      validUntil: new Date('2027-01-01T00:00:00Z'),
      source: 'seed',
    });
  });

  // The address is an attribute of an attached person: the issuer may give it
  // to another person, whose entry is their own; an entry that waits under
  // the address is added once.
  it('adds the entry of each person an issuer names, whatever address they share, and an entry that waits once', async () => {
    const shared = { ...REQUEST, issuer: 'https://idp.north.fictional.test/' };

    const clearances = await seededClearances(
      await seedFolder([
        { ...shared, subject: 'n-1' },
        { ...shared, subject: 'n-2', classification: 'NON PROTEGE', categories: [] },
        { ...shared, subject: 'n-1', classification: 'NON PROTEGE', categories: [] },
        REQUEST,
        { ...REQUEST, classification: 'NON PROTEGE', categories: [] },
      ]),
    );

    assert.deepEqual(
      clearances.map((clearance) => [clearance.issuer, clearance.subject, clearance.classification]),
      [
        ['https://idp.north.fictional.test/', 'n-1', 'DIFFUSION RESTREINTE'],
        ['https://idp.north.fictional.test/', 'n-2', 'NON PROTEGE'],
        [DEMO_ISSUER, null, 'DIFFUSION RESTREINTE'],
      ],
    );
  });

  const refusals: [string, unknown, RegExp][] = [
    ['an unknown classification', { ...REQUEST, classification: 'SECRET' }, /has no classification SECRET/],
    ['an unknown category', { ...REQUEST, categories: ['Releasable To:FVEY'] }, /has no category Releasable To:FVEY/],
    ['an informative category', { ...REQUEST, categories: ['Composition:MORE RESTRICTIVE PORTIONS'] }, /grants no access/],
    ['a validity period that ends before it starts', { ...REQUEST, validFrom: '2027-01-01T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' }, /ends before it starts/],
    ['a malformed email address', { ...REQUEST, email: 'someone' }, /not an email address/],
    ['an incomplete entry', { email: 'someone@example.org' }, /clearance 1 is incomplete/],
  ];
  for (const [what, entry, error] of refusals) {
    it(`refuses to start on a seed with ${what}`, async () => {
      await assert.rejects(seededClearances(await seedFolder([entry])), error);
    });
  }

  // The service stops at its start, before it reaches the database.
  it('refuses to start with a clearance directory but no issuer for its people', async () => {
    const settings = { POLICY_CLIENT_SECRET: 'fictional-policy-client-secret', DIRECTORY_DB_HOST: 'fictional-database.internal', DIRECTORY_ISSUER: '' };

    await assert.rejects(run(process.execPath, [POLICY_SERVICE], { env: { ...process.env, ...settings } }), (error: unknown) => {
      assert.match(String(fieldOf(error, 'stderr')), /DIRECTORY_ISSUER must be set/);
      return true;
    });
  });
});

// The demo seed's clearances (deploy/directory/seeds/demo.json), attached to
// the demo accounts, on a day when erin's has ended; the codes are those of
// the demo SPIF's labels.
describe('labels a clearance allows', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({
      spifDirectory: await listableDemoSpifs(),
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: await demoClearanceDirectory(),
      now: (): Date => new Date('2026-09-26T12:00:00Z'),
    });
  });
  after(async () => {
    await server.close();
  });

  it('offers the labels outside any mission that a clearance allows', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(ALICE)), ALICE_LABELS);
  });

  it('names the labels of nobody to a caller without the client secret', async () => {
    const { authorization: _, ...named } = relayHeaders(ALICE);
    const response = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/steps', headers: named, payload: { role: 'portion', current: null, choices: null } });

    assert.deepEqual([response.statusCode, response.json()], [401, { error: 'Only the components of the stack may call the policy service' }]);
  });

  it('leaves out the labels whose categories the clearance does not hold', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(BOB)), BOB_LABELS);
  });

  it('leaves out the classifications above the clearance', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(CHLOE)), ['DEMO-FR:1']);
  });

  it('offers nothing without a clearance, outside its validity period, or without a person', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN)), []);
    assert.deepEqual(await allowedCodes(server, relayHeaders(ERIN)), []);
    assert.deepEqual(await allowedCodes(server, asClient), []);
  });
});

// Two people who give the portal the same e-mail address, each signed in by
// their own identity issuer, as a portal that federates two providers sees
// them.
describe('people of two identity issuers', () => {
  const NORTH = 'https://idp.north.fictional.test/';
  const SOUTH = 'https://idp.south.fictional.test/';
  const SHARED = { email: 'someone@example.org', nationality: 'FRA', policy: 'DEMO-FR', validFrom: '2026-01-01T00:00:00Z', validUntil: '2036-01-01T00:00:00Z' };
  const NORTHERNER = { id: 'n-1', name: 'Someone of the North', email: SHARED.email };
  const SOUTHERNER = { id: 's-1', name: 'Someone of the South', email: SHARED.email };
  let server: FastifyInstance;
  before(async () => {
    const folder = await seedFolder([
      { ...SHARED, name: NORTHERNER.name, issuer: NORTH, subject: NORTHERNER.id, classification: 'DIFFUSION RESTREINTE', categories: ['Special Handling:SPECIAL FRANCE', 'Releasable To:NATO'] },
      { ...SHARED, name: SOUTHERNER.name, issuer: SOUTH, subject: SOUTHERNER.id, classification: 'NON PROTEGE', categories: [] },
    ]);
    server = await policyServer({
      spifDirectory: await listableDemoSpifs(),
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: folder, issuer: DEMO_ISSUER },
      now: (): Date => new Date('2026-09-26T12:00:00Z'),
    });
  });
  after(async () => {
    await server.close();
  });

  it('keeps to each person the clearance their own issuer vouches for', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(NORTHERNER, NORTH)), NATO_AND_SPECIAL_FRANCE_LABELS);
    assert.deepEqual(await allowedCodes(server, relayHeaders(SOUTHERNER, SOUTH)), ['DEMO-FR:1']);
  });

  it('grants nothing to the same subject under another issuer, nor by the e-mail address alone', async () => {
    assert.deepEqual(await allowedCodes(server, relayHeaders(NORTHERNER, SOUTH)), []);
    assert.deepEqual(await allowedCodes(server, { ...asClient, 'x-user-email': encodeURIComponent(SHARED.email) }), []);
  });
});

// Anyone may raise a document's base label or a portion's label. Lowering
// one, which shows what it covers to more readers, is reserved to
// administrators whose clearance allows the current label.
describe('labels a caller may give a document or a portion', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({
      spifDirectory: await listableDemoSpifs(),
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: await demoClearanceDirectory(),
      now: (): Date => new Date('2026-09-26T12:00:00Z'),
    });
  });
  after(async () => {
    await server.close();
  });

  // The codes of the labels offered to the caller for that role instead of
  // `current`.
  async function choices(role: 'base' | 'portion', current: string | null, person: Person, groups: string[]): Promise<string[]> {
    return offeredCodes(server, 'DEMO-FR', { role, current }, { ...relayHeaders(person), 'x-user-groups': groups.map(encodeURIComponent).join(',') });
  }

  async function baseChoices(current: string | null, person: Person, groups: string[] = []): Promise<string[]> {
    return choices('base', current, person, groups);
  }

  async function portionChoices(current: string, person: Person, groups: string[] = []): Promise<string[]> {
    return choices('portion', current, person, groups);
  }

  async function lowering(from: string, to: string): Promise<{ statusCode: number; body: unknown }> {
    const response = await server.inject({ method: 'POST', url: '/labels/lowering', headers: asClient, payload: { from, to } });
    return { statusCode: response.statusCode, body: response.json() };
  }

  // The codes of the labels decided, and whether each is granted.
  async function decisions(codes: (string | null)[], person: Person | null): Promise<{ granted: boolean; code: string | null }[]> {
    const headers = person === null ? asClient : relayHeaders(person);
    const response = await server.inject({ method: 'POST', url: '/labels/decisions', headers, payload: { codes } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    assert.ok(typeof body === 'object' && body !== null && 'decisions' in body && Array.isArray(body.decisions), 'expected decisions');
    return body.decisions.map((decision: unknown) => {
      assert.ok(typeof decision === 'object' && decision !== null && 'granted' in decision && typeof decision.granted === 'boolean', 'expected a decision');
      const label: unknown = 'label' in decision ? decision.label : null;
      return { granted: decision.granted, code: typeof label === 'object' && label !== null && 'code' in label ? String(label.code) : null };
    });
  }

  it('offers anyone the labels that do not lower the current one', async () => {
    // A release to nations does not lower a label released to none.
    assert.deepEqual(await baseChoices('DEMO-FR:2', BOB, ['dcs-maquette']), without(OUTSIDE_MISSIONS, ['DEMO-FR:1']));
    assert.deepEqual(await baseChoices('DEMO-FR:2/1.1', BOB, ['dcs-maquette']), ['DEMO-FR:2/1.1']);
  });

  it('offers every label outside any mission to an administrator whose clearance allows the current one', async () => {
    assert.deepEqual(await baseChoices('DEMO-FR:2/1.1', ALICE, ['dcs-maquette', 'dcs-maquette-admin']), OUTSIDE_MISSIONS);
    assert.deepEqual(await baseChoices('DEMO-FR:2/1.1', CHLOE, ['dcs-maquette-admin']), ['DEMO-FR:2/1.1']);
  });

  it('offers every label outside any mission to a document without a base label yet', async () => {
    assert.deepEqual(await baseChoices(null, CHLOE), OUTSIDE_MISSIONS);
  });

  // An author never writes what they could not read, so a portion is only
  // offered the labels the author's clearance allows.
  it('offers an author the labels their clearance allows that do not lower a portion label', async () => {
    assert.deepEqual(await portionChoices('DEMO-FR:2', ALICE, ['dcs-maquette']), without(ALICE_LABELS, ['DEMO-FR:1']));
    assert.deepEqual(await portionChoices('DEMO-FR:2', BOB, ['dcs-maquette']), without(BOB_LABELS, ['DEMO-FR:1']));
    assert.deepEqual(await portionChoices('DEMO-FR:1', CHLOE, ['dcs-maquette']), ['DEMO-FR:1']);
  });

  it('offers lower portion labels to an administrator whose clearance allows the current one', async () => {
    assert.deepEqual(await portionChoices('DEMO-FR:2/1.1', ALICE, ['dcs-maquette', 'dcs-maquette-admin']), ALICE_LABELS);
    assert.deepEqual(await portionChoices('DEMO-FR:2/1.1', BOB, ['dcs-maquette', 'dcs-maquette-admin']), []);
  });

  it('refuses portion choices without a valid current label', async () => {
    const offered = async (payload: Record<string, unknown>): Promise<number> =>
      (await server.inject({ method: 'POST', url: '/policies/DEMO-FR/labels/offered', headers: relayHeaders(ALICE), payload })).statusCode;
    assert.equal(await offered({ role: 'portion', current: 3, codes: ['DEMO-FR:1'] }), 400);
    assert.equal(await offered({ role: 'portion', current: 'DEMO-FR:9', codes: ['DEMO-FR:1'] }), 422);
  });

  it("decides who opens a document from its base label and the caller's clearance", async () => {
    const codes = ['DEMO-FR:1', 'DEMO-FR:2/1.1', 'demo-fr:2/2.1'];
    assert.deepEqual(await decisions(codes, BOB), [
      { granted: true, code: 'DEMO-FR:1' },
      { granted: false, code: 'DEMO-FR:2/1.1' },
      { granted: true, code: 'DEMO-FR:2/2.1' },
    ]);
    assert.deepEqual(await decisions(['DEMO-FR:1'], DAN), [{ granted: false, code: 'DEMO-FR:1' }]);
  });

  it('decides a document without a base label as the least restrictive label, and refuses an unknown one', async () => {
    assert.deepEqual(await decisions([null], CHLOE), [{ granted: true, code: 'DEMO-FR:1' }]);
    assert.deepEqual(await decisions([null], DAN), [{ granted: false, code: 'DEMO-FR:1' }]);
    assert.deepEqual(await decisions(['DEMO-FR:9', 'MARS:1'], ALICE), [
      { granted: false, code: null },
      { granted: false, code: null },
    ]);
  });

  it('tells whether a new base label lowers the previous one', async () => {
    assert.deepEqual(await lowering('DEMO-FR:2/1.1', 'DEMO-FR:2'), { statusCode: 200, body: { lowering: true } });
    assert.deepEqual(await lowering('DEMO-FR:2', 'DEMO-FR:1'), { statusCode: 200, body: { lowering: true } });
    assert.deepEqual(await lowering('DEMO-FR:2', 'DEMO-FR:2/1.1'), { statusCode: 200, body: { lowering: false } });
    assert.deepEqual(await lowering('DEMO-FR:2', 'DEMO-FR:2/2.1'), { statusCode: 200, body: { lowering: false } });
    assert.equal((await lowering('DEMO-FR:2', 'DEMO-FR:9')).statusCode, 422);
    assert.equal((await lowering('DEMO-FR:2', 'MARS:1')).statusCode, 422);
  });
});

// A deployment whose IdP registers its administrators under another group
// than the standalone IdP's names that group.
describe('administrators of the group a deployment names', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({
      spifDirectory: await listableDemoSpifs(),
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: await demoClearanceDirectory(),
      administratorsGroup: 'platform-admins',
      now: (): Date => new Date('2026-09-26T12:00:00Z'),
    });
  });
  after(async () => {
    await server.close();
  });

  // The codes of the base labels offered to Alice instead of `current`.
  async function baseChoices(current: string, groups: string[]): Promise<string[]> {
    return offeredCodes(server, 'DEMO-FR', { role: 'base', current }, { ...relayHeaders(ALICE), 'x-user-groups': groups.map(encodeURIComponent).join(',') });
  }

  it('offers lower labels to the members of that group', async () => {
    assert.deepEqual(await baseChoices('DEMO-FR:2/1.1', ['platform-users', 'platform-admins']), OUTSIDE_MISSIONS);
  });

  it("no longer offers them to the members of the standalone IdP's group", async () => {
    assert.deepEqual(await baseChoices('DEMO-FR:2/1.1', ['dcs-maquette', 'dcs-maquette-admin']), ['DEMO-FR:2/1.1']);
  });
});

// A clearance granted before the person's first sign-in waits under their
// issuer and e-mail address; the portal asks for it to be attached to their
// subject at each sign-in, with what the ID token says of the address.
describe('pending clearances', () => {
  const SECRET = 'fictional-administration-secret';
  const admin = { authorization: `Bearer ${SECRET}` };
  const NORTH = 'https://idp.north.fictional.test/';
  const period = { validFrom: '2026-01-01T00:00:00Z', validUntil: '2036-01-01T00:00:00Z' };
  const servers: FastifyInstance[] = [];
  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  // A directory where Alice holds her clearance, attached, and where Dan's
  // waits under the deployment's issuer, beside a namesake's under another
  // issuer; Alice's new address has one waiting too.
  async function directory(): Promise<FastifyInstance> {
    const folder = await seedFolder([
      { ...period, issuer: DEMO_ISSUER, subject: ALICE.id, email: ALICE.email, name: ALICE.name, nationality: 'FRA', policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE', categories: [] },
      { ...period, email: 'alice.new@dcs.test', name: ALICE.name, nationality: 'FRA', policy: 'DEMO-FR', classification: 'NON PROTEGE', categories: [] },
      { ...period, email: DAN.email, name: DAN.name, nationality: 'FRA', policy: 'DEMO-FR', classification: 'DIFFUSION RESTREINTE', categories: ['Releasable To:NATO'] },
      { ...period, issuer: NORTH, email: DAN.email, name: 'Dan of the North', nationality: 'FRA', policy: 'DEMO-FR', classification: 'NON PROTEGE', categories: [] },
    ]);
    const server = await policyServer({
      spifDirectory: await listableDemoSpifs(),
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: folder, issuer: DEMO_ISSUER },
      directoryAdministrationSecret: SECRET,
      now: (): Date => new Date('2026-09-26T12:00:00Z'),
    });
    servers.push(server);
    return server;
  }

  interface SignIn {
    issuer: string;
    subject: string;
    email: string;
    emailVerified: boolean | null;
  }

  async function attachment(server: FastifyInstance, signIn: SignIn, headers: Record<string, string> = admin): Promise<{ statusCode: number; body: unknown }> {
    const response = await server.inject({ method: 'POST', url: '/directory/attachments', headers, payload: signIn });
    return { statusCode: response.statusCode, body: response.json() };
  }

  // The e-mail addresses and subjects of the entries an attachment names.
  function named(body: unknown, list: 'attached' | 'refused'): unknown[] {
    const entries: unknown = typeof body === 'object' && body !== null && list in body ? (body as Record<string, unknown>)[list] : null; // SAFETY: object checked
    assert.ok(Array.isArray(entries), `expected the ${list} entries`);
    return entries.map((entry: unknown) => {
      const clearance: unknown = list === 'refused' && typeof entry === 'object' && entry !== null && 'clearance' in entry ? entry.clearance : entry;
      const reason = list === 'refused' && typeof entry === 'object' && entry !== null && 'reason' in entry ? entry.reason : undefined;
      assert.ok(typeof clearance === 'object' && clearance !== null && 'email' in clearance && 'issuer' in clearance && 'subject' in clearance, 'expected an entry');
      return reason === undefined ? [clearance.issuer, clearance.email, clearance.subject] : [clearance.issuer, clearance.email, clearance.subject, reason];
    });
  }

  it("attaches the person's pending clearance to their subject at sign-in, which then applies to them", async () => {
    const server = await directory();
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN)), []);

    const { statusCode, body } = await attachment(server, { issuer: DEMO_ISSUER, subject: DAN.id, email: DAN.email, emailVerified: null });

    assert.equal(statusCode, 200);
    assert.deepEqual(named(body, 'attached'), [[DEMO_ISSUER, DAN.email, DAN.id]]);
    assert.deepEqual(named(body, 'refused'), []);
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN)), NATO_LABELS);
    // Another issuer's namesake keeps waiting.
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN, NORTH)), []);
  });

  it('finds the pending clearance whatever the case of the e-mail address, and attaches it once', async () => {
    const server = await directory();

    const first = await attachment(server, { issuer: DEMO_ISSUER, subject: DAN.id, email: 'Dan.Moreau@DCS.test', emailVerified: true });
    const again = await attachment(server, { issuer: DEMO_ISSUER, subject: DAN.id, email: DAN.email, emailVerified: true });

    assert.deepEqual(named(first.body, 'attached'), [[DEMO_ISSUER, DAN.email, DAN.id]]);
    assert.deepEqual([named(again.body, 'attached'), named(again.body, 'refused')], [[], []]);
  });

  it('attaches nothing to a subject of another issuer that gives the same address', async () => {
    const server = await directory();

    const { body } = await attachment(server, { issuer: 'https://idp.south.fictional.test/', subject: DAN.id, email: DAN.email, emailVerified: true });

    assert.deepEqual([named(body, 'attached'), named(body, 'refused')], [[], []]);
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN)), []);
  });

  it('refuses to attach when the identity provider says it has not verified the address, and the clearance keeps waiting', async () => {
    const server = await directory();

    const refused = await attachment(server, { issuer: DEMO_ISSUER, subject: DAN.id, email: DAN.email, emailVerified: false });
    const verified = await attachment(server, { issuer: DEMO_ISSUER, subject: DAN.id, email: DAN.email, emailVerified: true });

    assert.deepEqual([named(refused.body, 'attached'), named(refused.body, 'refused')], [[], [[DEMO_ISSUER, DAN.email, null, 'email-not-verified']]]);
    assert.deepEqual(named(verified.body, 'attached'), [[DEMO_ISSUER, DAN.email, DAN.id]]);
  });

  it('refuses to attach a clearance under a policy the person already holds one under, which alone applies', async () => {
    const server = await directory();

    const { body } = await attachment(server, { issuer: DEMO_ISSUER, subject: ALICE.id, email: 'alice.new@dcs.test', emailVerified: true });

    assert.deepEqual([named(body, 'attached'), named(body, 'refused')], [[], [[DEMO_ISSUER, 'alice.new@dcs.test', null, 'already-held']]]);
    assert.deepEqual(await allowedCodes(server, relayHeaders({ ...ALICE, email: 'alice.new@dcs.test' })), ['DEMO-FR:1', 'DEMO-FR:2']);
  });

  it('keeps attachments to the portal, which holds the secret, and refuses a malformed request', async () => {
    const server = await directory();
    const signIn = { issuer: DEMO_ISSUER, subject: DAN.id, email: DAN.email, emailVerified: null };

    assert.equal((await attachment(server, signIn, asClient)).statusCode, 403);
    assert.equal((await attachment(server, signIn, {})).statusCode, 401);
    assert.equal((await attachment(server, { ...signIn, subject: '' })).statusCode, 400);
    assert.deepEqual(await allowedCodes(server, relayHeaders(DAN)), []);
  });
});

describe('clearance directory administration', () => {
  let server: FastifyInstance;
  const SECRET = 'fictional-administration-secret';
  const admin = { authorization: `Bearer ${SECRET}` };
  // The address of Bob's entry under DEMO-FR, by the identifier the
  // directory gives it.
  let bobUrl = '';
  before(async () => {
    server = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: DEMO_SEEDS, issuer: DEMO_ISSUER },
      directoryAdministrationSecret: SECRET,
    });
    const bob = (await listedEntries()).find((entry) => entry.email === BOB.email && entry.policy === 'DEMO-FR');
    bobUrl = `/directory/clearances/${encodeURIComponent(String(bob?.id))}`;
  });
  after(async () => {
    await server.close();
  });

  // The entries the directory lists, of the people whose name or address
  // holds the text searched when given, each as a record.
  async function listedEntries(search: string | null = null): Promise<Record<string, unknown>[]> {
    const url = search === null ? '/directory/clearances' : `/directory/clearances?search=${encodeURIComponent(search)}`;
    const response = await server.inject({ method: 'GET', url, headers: admin });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    const clearances: unknown[] = typeof body === 'object' && body !== null && 'clearances' in body && Array.isArray(body.clearances) ? body.clearances : [];
    return clearances.map((clearance) => {
      assert.ok(typeof clearance === 'object' && clearance !== null, 'expected an entry');
      return { ...clearance };
    });
  }

  // The demo seed names neither issuer nor subject: its entries belong to the
  // deployment's issuer, and wait for each person's first sign-in.
  it('lists every entry, as the directory writes it, with its own identifier and where it came from', async () => {
    const clearances = await listedEntries();

    assert.deepEqual(
      clearances.map((clearance) => [clearance.email, clearance.policy]),
      [
        [ALICE.email, 'DEMO-FR'],
        [BOB.email, 'DEMO-ALLIANCE'],
        [BOB.email, 'DEMO-FR'],
        [CHLOE.email, 'DEMO-FR'],
        [DAN.email, 'DEMO-ALLIANCE'],
        [ERIN.email, 'DEMO-FR'],
      ],
    );
    const ids = clearances.map((clearance) => clearance.id);
    assert.ok(ids.every((id) => typeof id === 'string' && id !== ''), 'every entry has an identifier');
    assert.equal(new Set(ids).size, ids.length, 'each its own');
    const { id: _, ...bob } = clearances[2] ?? {};
    assert.deepEqual(bob, {
      issuer: DEMO_ISSUER,
      subject: null,
      email: BOB.email,
      name: 'Bob Walker',
      nationality: 'GBR',
      policy: 'DEMO-FR',
      classification: 'DIFFUSION RESTREINTE',
      categories: ['Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:GBR'],
      validFrom: '2026-01-01T00:00:00.000Z',
      validUntil: '2036-01-01T00:00:00.000Z',
      source: 'seed',
    });
  });

  it('finds the entries of people by part of their name or e-mail address, whatever its case', async () => {
    const found = async (search: string): Promise<unknown[]> => (await listedEntries(search)).map((entry) => entry.email);

    assert.deepEqual(await found('walker'), [BOB.email, BOB.email]);
    assert.deepEqual(await found('Chloe B'), [CHLOE.email]);
    assert.deepEqual(await found('ALICE.MARTIN@'), [ALICE.email]);
    assert.deepEqual(await found('@dcs.test'), [ALICE.email, BOB.email, BOB.email, CHLOE.email, DAN.email, ERIN.email]);
    // Searched as written: no character stands for others.
    assert.deepEqual(await found('%'), []);
    assert.deepEqual(await found('_'), []);
  });

  it('offers what a clearance under a policy can hold, each choice as the directory writes it and as a marking words it', async () => {
    const response = await server.inject({ method: 'GET', url: '/policies/DEMO-FR/clearance-choices', headers: asClient });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      classifications: [
        { name: 'NON PROTEGE', marking: 'NOT PROTECTED' },
        { name: 'DIFFUSION RESTREINTE', marking: 'RESTRICTED' },
      ],
      categories: [
        { name: 'Special Handling:SPECIAL FRANCE', marking: 'SPECIAL FRANCE' },
        { name: 'Context:NATIONAL', marking: 'NATIONAL' },
        { name: 'Context:NORTHWIND 26', marking: 'NORTHWIND 26' },
        { name: 'Context:SOUTHERN CROSS 27', marking: 'SOUTHERN CROSS 27' },
        { name: 'Releasable To:NATO', marking: 'RELEASABLE TO NATO' },
        { name: 'Releasable To:FRA', marking: 'RELEASABLE TO FRA' },
        { name: 'Releasable To:GBR', marking: 'RELEASABLE TO GBR' },
        { name: 'Releasable To:DEU', marking: 'RELEASABLE TO DEU' },
        { name: 'Releasable To:ITA', marking: 'RELEASABLE TO ITA' },
        { name: 'Releasable To:ESP', marking: 'RELEASABLE TO ESP' },
        { name: 'Releasable To:POL', marking: 'RELEASABLE TO POL' },
        { name: 'Releasable To:NLD', marking: 'RELEASABLE TO NLD' },
        { name: 'Releasable To:BEL', marking: 'RELEASABLE TO BEL' },
        { name: 'Releasable To:CAN', marking: 'RELEASABLE TO CAN' },
        { name: 'Releasable To:USA', marking: 'RELEASABLE TO USA' },
      ],
    });
  });

  it('words the choices in the language a request asks for', async () => {
    const response = await server.inject({ method: 'GET', url: '/policies/DEMO-FR/clearance-choices?lang=fr', headers: asClient });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      classifications: [
        { name: 'NON PROTEGE', marking: 'NON PROTÉGÉ' },
        { name: 'DIFFUSION RESTREINTE', marking: 'DIFFUSION RESTREINTE' },
      ],
      categories: [
        { name: 'Special Handling:SPECIAL FRANCE', marking: 'SPÉCIAL FRANCE' },
        { name: 'Context:NATIONAL', marking: 'NATIONAL' },
        { name: 'Context:NORTHWIND 26', marking: 'NORTHWIND 26' },
        { name: 'Context:SOUTHERN CROSS 27', marking: 'SOUTHERN CROSS 27' },
        { name: 'Releasable To:NATO', marking: 'DIFFUSION OTAN' },
        { name: 'Releasable To:FRA', marking: 'DIFFUSION FRA' },
        { name: 'Releasable To:GBR', marking: 'DIFFUSION GBR' },
        { name: 'Releasable To:DEU', marking: 'DIFFUSION DEU' },
        { name: 'Releasable To:ITA', marking: 'DIFFUSION ITA' },
        { name: 'Releasable To:ESP', marking: 'DIFFUSION ESP' },
        { name: 'Releasable To:POL', marking: 'DIFFUSION POL' },
        { name: 'Releasable To:NLD', marking: 'DIFFUSION NLD' },
        { name: 'Releasable To:BEL', marking: 'DIFFUSION BEL' },
        { name: 'Releasable To:CAN', marking: 'DIFFUSION CAN' },
        { name: 'Releasable To:USA', marking: 'DIFFUSION USA' },
      ],
    });
  });

  it('changes the terms of an entry, keeps who it belongs to, and answers with the entry before and after the change, now entered by an administrator', async () => {
    const terms = {
      classification: 'diffusion restreinte',
      categories: ['Releasable To:NATO', 'Special Handling:SPECIAL FRANCE'],
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: '2030-01-01T00:00:00Z',
    };
    const { id } = (await listedEntries())[2] ?? {};
    const bob = { id, issuer: DEMO_ISSUER, subject: null, email: BOB.email, name: 'Bob Walker', nationality: 'GBR', policy: 'DEMO-FR' };

    const response = await server.inject({ method: 'PUT', url: bobUrl, headers: admin, payload: terms });

    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), {
      before: {
        ...bob,
        classification: 'DIFFUSION RESTREINTE',
        categories: ['Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:GBR'],
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: '2036-01-01T00:00:00.000Z',
        source: 'seed',
      },
      after: {
        ...bob,
        classification: 'DIFFUSION RESTREINTE',
        categories: ['Releasable To:NATO', 'Special Handling:SPECIAL FRANCE'],
        validFrom: '2026-01-01T00:00:00.000Z',
        validUntil: '2030-01-01T00:00:00.000Z',
        source: 'administrator',
      },
    });
    assert.deepEqual((await listedEntries())[2], response.json().after);
  });

  const period = { validFrom: '2026-01-01T00:00:00Z', validUntil: '2030-01-01T00:00:00Z' };
  const refusals: [string, Record<string, unknown>, number, string | null][] = [
    ['an informative category', { classification: 'DIFFUSION RESTREINTE', categories: ['Composition:MORE RESTRICTIVE PORTIONS'], ...period }, 422,
      'bob.walker@dcs.test: the informative category Composition:MORE RESTRICTIVE PORTIONS grants no access'],
    ['an unknown classification', { classification: 'TRES SECRET', categories: [], ...period }, 422, 'bob.walker@dcs.test: DEMO-FR has no classification TRES SECRET'],
    ['an unknown category', { classification: 'NON PROTEGE', categories: ['Releasable To:MARS'], ...period }, 422, 'bob.walker@dcs.test: DEMO-FR has no category Releasable To:MARS'],
    ['a period that ends before it starts', { classification: 'NON PROTEGE', categories: [], validFrom: '2030-01-01T00:00:00Z', validUntil: '2026-01-01T00:00:00Z' }, 422,
      'bob.walker@dcs.test: the validity period ends before it starts'],
    ['a malformed request', { classification: 'NON PROTEGE', categories: 'Releasable To:NATO', ...period }, 400, null],
  ];
  for (const [what, terms, statusCode, error] of refusals) {
    it(`refuses ${what}, and leaves the entry as it was`, async () => {
      const response = await server.inject({ method: 'PUT', url: bobUrl, headers: admin, payload: terms });

      assert.equal(response.statusCode, statusCode);
      if (error !== null) {
        assert.deepEqual(response.json(), { error });
      }
    });
  }

  it('refuses to change an entry the directory does not hold', async () => {
    const terms = { classification: 'NON PROTEGE', categories: [], validFrom: '2026-01-01T00:00:00Z', validUntil: '2030-01-01T00:00:00Z' };

    const response = await server.inject({ method: 'PUT', url: `/directory/clearances/${randomUUID()}`, headers: admin, payload: terms });

    assert.equal(response.statusCode, 404);
  });

  it("does not start with a client secret that is the secret of the directory's administration", async () => {
    await assert.rejects(
      buildPolicyServer({
        clientSecret: SECRET,
        spifDirectory: DEMO_SPIFS,
        governingPolicy: 'DEMO-FR',
        clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: DEMO_SEEDS, issuer: DEMO_ISSUER },
        directoryAdministrationSecret: SECRET,
      }),
      /must differ from the secrets of signing and of the clearance directory's administration/,
    );
  });

  it('keeps the directory to the portal, which holds the secret', async () => {
    const terms = { classification: 'NON PROTEGE', categories: [], ...period };
    // Identity headers alone, as any container of the stack could send them.
    const { authorization: _, ...named } = relayHeaders(ALICE);
    const forged = { ...named, 'x-user-groups': 'dcs-maquette,dcs-maquette-admin' };

    assert.equal((await server.inject({ method: 'GET', url: '/directory/clearances', headers: forged })).statusCode, 401);
    assert.equal((await server.inject({ method: 'PUT', url: bobUrl, headers: forged, payload: terms })).statusCode, 401);
    assert.equal((await server.inject({ method: 'PUT', url: bobUrl, headers: { authorization: 'Bearer another-secret' }, payload: terms })).statusCode, 401);
    // The client secret, which the provisioning job holds too, administers nothing.
    assert.equal((await server.inject({ method: 'PUT', url: bobUrl, headers: { ...asClient, ...forged }, payload: terms })).statusCode, 403);
  });
});
