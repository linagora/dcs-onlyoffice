import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, afterEach, before, beforeEach, describe, it } from 'node:test';
import { type ThrowawayDatabase, throwawayDatabase } from '@dcs/journal/testing';
import type { Clearance, DirectoryEntry } from '../src/directory/clearance.ts';
import { type ClearanceDerivation, clearanceDerivation } from '../src/directory/derived-clearance.ts';
import { PostgresClearanceStore } from '../src/directory/store.ts';
import { loadPolicies } from '../src/spif/reader.ts';
import { folderWithEquivalences } from './equivalence-policies.ts';

const ISSUER = 'https://idp.dcs.test/';
const OTHER_ISSUER = 'https://idp.north.fictional.test/';
const OPENTDF_SETTINGS = path.join(import.meta.dirname, '..', '..', 'deploy', 'opentdf', 'opentdf.yaml');

// Where no policy reads another's labels.
const NO_DERIVATION: ClearanceDerivation = () => [];

// The directory's table as the service created it before it knew issuers,
// with people by their e-mail address alone.
const TABLE_BEFORE_ISSUERS = `
CREATE TABLE directory.clearances (
  email text NOT NULL,
  policy text NOT NULL,
  name text NOT NULL,
  nationality text,
  classification text NOT NULL,
  categories text[] NOT NULL,
  valid_from timestamptz NOT NULL,
  valid_until timestamptz NOT NULL,
  PRIMARY KEY (email, policy)
)`;

const NOW_PERIOD = { validFrom: new Date('2026-01-01T00:00:00Z'), validUntil: new Date('2036-01-01T00:00:00Z') };

function clearance(fields: Partial<Clearance> & Pick<Clearance, 'email' | 'name'>): Clearance {
  return {
    issuer: ISSUER,
    subject: null,
    nationality: 'FRA',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: [{ tagSet: 'Releasable To', name: 'NATO' }],
    source: 'seed',
    ...NOW_PERIOD,
    ...fields,
  };
}

const ALICE = clearance({ email: 'alice.martin@dcs.test', name: 'Alice Martin', categories: [{ tagSet: 'Special Handling', name: 'SPECIAL FRANCE' }, { tagSet: 'Releasable To', name: 'NATO' }] });
const BOB = clearance({ email: 'bob.walker@dcs.test', name: 'Bob Walker', nationality: 'GBR' });

// Who an entry belongs to, and where it came from.
function holderOf(entry: DirectoryEntry): unknown[] {
  return [entry.issuer, entry.subject, entry.email, entry.source];
}

// The query of the strategy that reads the clearance directory, from OpenTDF's
// settings, and the claims of the token it takes, in the order OpenTDF gives
// them to the query: that of their parameters' names.
async function entityResolution(): Promise<{ query: string; claims: string[] }> {
  const lines = (await readFile(OPENTDF_SETTINGS, 'utf8')).split('\n');
  const indentOf = (line: string): number => line.length - line.trimStart().length;
  const start = lines.findIndex((line) => line.trim() === '- name: clearance_directory');
  assert.ok(start !== -1, 'OpenTDF reads the clearance directory');
  const end = lines.findIndex((line, index) => index > start && line.trim() !== '' && indentOf(line) <= indentOf(lines[start] ?? ''));
  const strategy = lines.slice(start, end === -1 ? undefined : end);
  // The lines under a key, more indented than it.
  const blockOf = (key: string): string[] => {
    const at = strategy.findIndex((line) => line.trim().startsWith(`${key}:`));
    assert.ok(at !== -1, `the strategy has ${key}`);
    const indent = indentOf(strategy[at] ?? '');
    const after = strategy.slice(at + 1);
    const stop = after.findIndex((line) => line.trim() !== '' && indentOf(line) <= indent);
    return after.slice(0, stop === -1 ? undefined : stop);
  };
  const mappings: { claim: string; parameter: string }[] = [];
  for (const line of blockOf('input_mapping')) {
    const [, key = '', value = ''] = /^\s*(?:- )?(\w+): (.+)$/.exec(line) ?? [];
    if (key === 'jwt_claim') {
      mappings.push({ claim: value, parameter: '' });
    } else if (key === 'parameter') {
      const last = mappings.at(-1);
      assert.ok(last !== undefined, 'each parameter follows its claim');
      last.parameter = value;
    }
  }
  return {
    query: blockOf('query').join('\n'),
    claims: mappings.sort((left, right) => left.parameter.localeCompare(right.parameter)).map(({ claim }) => claim),
  };
}

describe("the clearance directory's PostgreSQL store", () => {
  let database: ThrowawayDatabase;
  let store: PostgresClearanceStore;
  before(async () => {
    database = await throwawayDatabase();
  });
  after(async () => {
    await database.stop();
  });
  // Each test starts from a database without the directory's tables.
  beforeEach(async () => {
    await database.query(
      database.directory,
      'DROP TABLE IF EXISTS directory.clearances, directory.derived_clearances, directory.derived_changes, directory.removed_clearances',
    );
    store = new PostgresClearanceStore(database.directory);
  });
  afterEach(async () => {
    await store.close();
  });

  it('keeps the entries of a directory that knew people by e-mail address alone, pending under the deployment issuer, until each attaches', async () => {
    await database.query(database.directory, TABLE_BEFORE_ISSUERS);
    for (const { email, name, nationality, policy, classification } of [ALICE, BOB]) {
      await database.query(
        database.directory,
        'INSERT INTO directory.clearances VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [email, policy, name, nationality, classification, ['Releasable To:NATO'], NOW_PERIOD.validFrom, NOW_PERIOD.validUntil],
      );
    }

    await store.prepare(ISSUER, NO_DERIVATION);
    const migrated = await store.list(null);
    const attachment = await store.attach({ issuer: ISSUER, subject: 'alice' }, ALICE.email);
    await store.prepare(ISSUER, NO_DERIVATION);

    assert.deepEqual(migrated.map(holderOf), [
      [ISSUER, null, ALICE.email, 'seed'],
      [ISSUER, null, BOB.email, 'seed'],
    ]);
    assert.equal(new Set(migrated.map((entry) => entry.id)).size, 2, 'each entry has an identifier of its own');
    assert.deepEqual(attachment.attached.map(holderOf), [[ISSUER, 'alice', ALICE.email, 'seed']]);
    assert.equal((await store.clearanceOf({ issuer: ISSUER, subject: 'alice' }, 'DEMO-FR'))?.classification, 'DIFFUSION RESTREINTE');
    // Started again, the store changes nothing.
    assert.deepEqual(
      (await store.list(null)).map((entry) => [entry.id, entry.subject]),
      migrated.map((entry) => [entry.id, entry.email === ALICE.email ? 'alice' : null]),
    );
  });

  it('adds a seed entry once, whether it still waits or has been attached since', async () => {
    await store.prepare(ISSUER, NO_DERIVATION);

    const added = [await store.addMissing([ALICE, BOB]), await store.addMissing([ALICE])];
    await store.attach({ issuer: ISSUER, subject: 'alice' }, ALICE.email);
    added.push(await store.addMissing([ALICE, { ...ALICE, subject: 'alice' }]));
    added.push(await store.addMissing([{ ...ALICE, issuer: OTHER_ISSUER }]));
    // Bob's entry waits for his sign-in: one that names his subject is his.
    added.push(await store.addMissing([{ ...BOB, subject: 'bob' }]));

    assert.deepEqual(added, [2, 0, 0, 1, 0]);
  });

  it("keeps the entry of another person whom the issuer gives an attached person's address", async () => {
    await store.prepare(ISSUER, NO_DERIVATION);
    await store.addMissing([{ ...ALICE, subject: 'alice' }]);

    const added = await store.addMissing([{ ...ALICE, subject: 'alice-2', classification: 'NON PROTEGE', categories: [] }]);

    assert.equal(added, 1);
    assert.equal((await store.clearanceOf({ issuer: ISSUER, subject: 'alice' }, 'DEMO-FR'))?.classification, 'DIFFUSION RESTREINTE');
    assert.equal((await store.clearanceOf({ issuer: ISSUER, subject: 'alice-2' }, 'DEMO-FR'))?.classification, 'NON PROTEGE');
  });

  it('attaches pending entries to a subject, leaving waiting those under a policy the person holds one under', async () => {
    await store.prepare(ISSUER, NO_DERIVATION);
    await store.addMissing([{ ...ALICE, subject: 'alice' }, { ...ALICE, email: 'alice.new@dcs.test', classification: 'NON PROTEGE', categories: [] }, BOB]);

    const refused = await store.attach({ issuer: ISSUER, subject: 'alice' }, 'alice.new@dcs.test');
    const elsewhere = await store.attach({ issuer: OTHER_ISSUER, subject: 'bob' }, BOB.email);

    assert.deepEqual([refused.attached, refused.alreadyHeld.map(holderOf)], [[], [[ISSUER, null, 'alice.new@dcs.test', 'seed']]]);
    assert.deepEqual([elsewhere.attached, elsewhere.alreadyHeld], [[], []]);
    assert.deepEqual((await store.pendingOf(ISSUER, BOB.email)).map(holderOf), [[ISSUER, null, BOB.email, 'seed']]);
  });

  it('finds an entry by issuer and subject, by identifier, and entries by part of a name or address as written', async () => {
    await store.prepare(ISSUER, NO_DERIVATION);
    await store.addMissing([{ ...ALICE, subject: 'alice' }, BOB]);
    const [alice] = await store.list('alice');

    assert.equal(await store.clearanceOf({ issuer: OTHER_ISSUER, subject: 'alice' }, 'DEMO-FR'), null);
    assert.deepEqual(await store.clearanceOf({ issuer: ISSUER, subject: 'alice' }, 'DEMO-FR'), alice);
    assert.deepEqual(await store.entry(alice?.id ?? ''), alice);
    assert.equal(await store.entry('not-an-identifier'), null);
    assert.deepEqual((await store.list('WALKER')).map((entry) => entry.email), [BOB.email]);
    assert.deepEqual(await store.list('%'), []);
    assert.deepEqual(await store.list('_'), []);
  });

  it('replaces the terms, the validity period and the source of an entry by its identifier', async () => {
    await store.prepare(ISSUER, NO_DERIVATION);
    await store.addMissing([BOB]);
    const [bob] = await store.list(null);
    assert.ok(bob !== undefined);
    const changed: DirectoryEntry = { ...bob, classification: 'NON PROTEGE', categories: [], validUntil: new Date('2030-01-01T00:00:00Z'), source: 'administrator' };

    assert.equal(await store.update(changed), true);
    assert.deepEqual(await store.entry(bob.id), changed);
    assert.equal(await store.update({ ...changed, id: '00000000-0000-4000-8000-000000000000' }), false);
  });

  it("lets OpenTDF's entity resolution read, as its own role, the clearance a person holds now by issuer and subject, and nothing more", async () => {
    await store.prepare(ISSUER, NO_DERIVATION);
    await store.addMissing([{ ...ALICE, subject: 'alice' }, BOB, clearance({ email: 'erin.petit@dcs.test', name: 'Erin Petit', subject: 'erin', validFrom: new Date('2025-01-01T00:00:00Z'), validUntil: new Date('2026-01-01T00:00:00Z') })]);
    const { query, claims } = await entityResolution();
    // What the query finds for a token that carries these claims.
    const resolved = async (token: Record<string, string>): Promise<{ classifications: string[]; categories: string[] }> => {
      const { rows } = await database.query(database.reader, query, claims.map((claim) => token[claim]));
      const [row] = rows as { classifications: string; categories: string }[]; // SAFETY: the query's two text columns
      const listOf = (text = ''): string[] => (text === '' ? [] : text.split(',').sort());
      return { classifications: listOf(row?.classifications), categories: listOf(row?.categories) };
    };

    assert.deepEqual(claims, ['iss', 'sub']);
    assert.deepEqual(await resolved({ iss: ISSUER, sub: 'alice' }), {
      classifications: ['DEMO-FR:DIFFUSION RESTREINTE'],
      categories: ['DEMO-FR:Releasable To:NATO', 'DEMO-FR:Special Handling:SPECIAL FRANCE'],
    });
    const nothing = { classifications: [], categories: [] };
    assert.deepEqual(await resolved({ iss: OTHER_ISSUER, sub: 'alice' }), nothing);
    assert.deepEqual(await resolved({ iss: ISSUER, sub: 'bob' }), nothing);
    assert.deepEqual(await resolved({ iss: ISSUER, sub: 'erin' }), nothing);
    for (const column of ['email', 'name', 'nationality', 'source']) {
      await assert.rejects(database.query(database.reader, `SELECT ${column} FROM directory.clearances`), /permission denied/);
    }
  });

  describe('with a nation whose SPIF reads the labels of its league', () => {
    let derive: ClearanceDerivation;
    // Alice holds a clearance under the nation alone, attached to her.
    const homeland = (fields: Partial<Clearance> = {}): Clearance =>
      clearance({
        email: ALICE.email,
        name: ALICE.name,
        subject: 'alice',
        policy: 'HOMELAND',
        classification: 'RESTRICTED',
        categories: [
          { tagSet: 'Special Handling', name: 'CRYPTO' },
          { tagSet: 'Releasable To', name: 'LEAGUE' },
        ],
        ...fields,
      });
    const derivedUnderLeague = {
      policy: 'LEAGUE',
      derivedFrom: 'HOMELAND',
      classification: 'LEAGUE RESTRICTED',
      categories: [
        { tagSet: 'Special Handling', name: 'CRYPTO' },
        { tagSet: 'Releasable To', name: 'LEAGUE' },
      ],
      ...NOW_PERIOD,
    };

    before(async () => {
      derive = clearanceDerivation(await loadPolicies(await folderWithEquivalences()));
    });

    it('derives the clearances of a person in the same transaction as each change of an entry attached to them, and keeps the changes for the journal', async () => {
      await store.prepare(ISSUER, derive);
      await store.addMissing([homeland()]);
      const alice = await store.clearanceOf({ issuer: ISSUER, subject: 'alice' }, 'HOMELAND');
      assert.ok(alice !== null);

      assert.deepEqual(await store.derivedOf({ issuer: ISSUER, subject: 'alice' }, 'LEAGUE'), [derivedUnderLeague]);
      await store.update({ ...alice, classification: 'OPEN', categories: [], source: 'administrator' });
      const lowered = { ...derivedUnderLeague, classification: 'LEAGUE UNCLASSIFIED', categories: [] };
      assert.deepEqual(await store.derivedOf({ issuer: ISSUER, subject: 'alice' }, 'LEAGUE'), [lowered]);

      const changes = await store.derivedChanges(10);
      assert.deepEqual(
        changes.map(({ id: _id, ...change }) => change),
        [
          { issuer: ISSUER, subject: 'alice', email: ALICE.email, name: ALICE.name, policy: 'LEAGUE', cause: 'held-clearance', before: [], after: [derivedUnderLeague] },
          { issuer: ISSUER, subject: 'alice', email: ALICE.email, name: ALICE.name, policy: 'LEAGUE', cause: 'held-clearance', before: [derivedUnderLeague], after: [lowered] },
        ],
      );
      // Derivations of two people do not wait for each other: one may commit
      // a change after a later one that the portal has already read. Told
      // which changes it journaled, the store keeps any other, whatever its
      // identifier.
      await store.forgetDerivedChanges([changes[1]?.id ?? '']);
      assert.deepEqual(
        (await store.derivedChanges(10)).map(({ id }) => id),
        [changes[0]?.id],
      );
    });

    it('removes an entry but the last of its person, derives their clearances anew, and keeps the seed from adding it again', async () => {
      const alice = { issuer: ISSUER, subject: 'alice' };
      const underLeague = homeland({ policy: 'LEAGUE', classification: 'LEAGUE UNCLASSIFIED', categories: [] });
      await store.prepare(ISSUER, derive);
      await store.addMissing([homeland(), underLeague]);
      const [league, nation] = [await store.clearanceOf(alice, 'LEAGUE'), await store.clearanceOf(alice, 'HOMELAND')];
      assert.ok(league !== null && nation !== null);
      assert.deepEqual(await store.derivedOf(alice, 'LEAGUE'), []);

      assert.deepEqual(await store.remove(league.id), { removed: league });
      assert.deepEqual(await store.derivedOf(alice, 'LEAGUE'), [derivedUnderLeague]);
      assert.deepEqual(await store.remove(nation.id), { refused: 'last', entry: nation });
      assert.deepEqual(await store.remove('00000000-0000-4000-8000-000000000000'), { refused: 'missing' });
      assert.equal(await store.addMissing([underLeague, { ...underLeague, subject: null }]), 0);
    });

    it('adds the clearance an administrator grants a person unless they hold one under its policy, and derives their clearances anew', async () => {
      const alice = { issuer: ISSUER, subject: 'alice' };
      const underLeague = homeland({ policy: 'LEAGUE', classification: 'LEAGUE UNCLASSIFIED', categories: [], source: 'administrator' });
      await store.prepare(ISSUER, derive);
      await store.addMissing([homeland()]);

      const added = await store.add(underLeague);

      assert.deepEqual(added, { ...underLeague, id: added?.id });
      assert.equal(await store.add(underLeague), null);
      assert.deepEqual(await store.derivedOf(alice, 'LEAGUE'), []);
    });

    it('lists the clearances derived for the people whose name or address holds the text searched', async () => {
      await store.prepare(ISSUER, derive);
      await store.addMissing([homeland(), homeland({ email: BOB.email, name: BOB.name, subject: 'bob' }), homeland({ email: 'pending@dcs.test', subject: null })]);

      assert.deepEqual(await store.listDerived('WALKER'), [{ issuer: ISSUER, subject: 'bob', ...derivedUnderLeague }]);
      assert.deepEqual(
        (await store.listDerived(null)).map(({ subject }) => subject),
        ['alice', 'bob'],
      );
    });

    it('derives anew at its start the clearances of everyone, for the policies loaded', async () => {
      await store.prepare(ISSUER, NO_DERIVATION);
      await store.addMissing([homeland()]);
      assert.deepEqual(await store.derivedChanges(10), []);

      await store.prepare(ISSUER, derive);

      assert.deepEqual(await store.derivedOf({ issuer: ISSUER, subject: 'alice' }, 'LEAGUE'), [derivedUnderLeague]);
      assert.deepEqual(
        (await store.derivedChanges(10)).map(({ cause, policy }) => [cause, policy]),
        [['policies', 'LEAGUE']],
      );
    });

    it("lets OpenTDF's entity resolution read, as its own role, the clearances derived for a person and valid now beside those held, and nothing more", async () => {
      await store.prepare(ISSUER, derive);
      await store.addMissing([
        homeland(),
        homeland({ email: 'erin.petit@dcs.test', name: 'Erin Petit', subject: 'erin', validFrom: new Date('2025-01-01T00:00:00Z'), validUntil: new Date('2026-01-01T00:00:00Z') }),
      ]);
      const { query, claims } = await entityResolution();
      const resolved = async (token: Record<string, string>): Promise<{ classifications: string[]; categories: string[] }> => {
        const { rows } = await database.query(database.reader, query, claims.map((claim) => token[claim]));
        const [row] = rows as { classifications: string; categories: string }[]; // SAFETY: the query's two text columns
        const listOf = (text = ''): string[] => (text === '' ? [] : text.split(',').sort());
        return { classifications: listOf(row?.classifications), categories: listOf(row?.categories) };
      };

      assert.deepEqual(await resolved({ iss: ISSUER, sub: 'alice' }), {
        classifications: ['HOMELAND:RESTRICTED', 'LEAGUE:LEAGUE RESTRICTED'],
        categories: ['HOMELAND:Releasable To:LEAGUE', 'HOMELAND:Special Handling:CRYPTO', 'LEAGUE:Releasable To:LEAGUE', 'LEAGUE:Special Handling:CRYPTO'],
      });
      // Erin's clearance ended, and the one derived from it with it.
      assert.deepEqual(await resolved({ iss: ISSUER, sub: 'erin' }), { classifications: [], categories: [] });
      await assert.rejects(database.query(database.reader, 'SELECT derived_from FROM directory.derived_clearances'), /permission denied/);
      await assert.rejects(database.query(database.reader, 'SELECT * FROM directory.derived_changes'), /permission denied/);
    });
  });
});
