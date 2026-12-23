import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { PolicyServerOptions } from '../src/server.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { DEMO_ISSUER, type Person, policyServer } from './client.ts';
import { ALICE, BOB, DAN } from './large-policy.ts';

// Two fictional policies (fixtures/equivalences): HOMELAND, a nation's, whose
// SPIF declares how it reads the labels of LEAGUE, the league's, which
// declares no equivalence.
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'equivalences');

const ROLLUP_INDICATOR = { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' };

export const HOMELAND_SETTINGS = {
  policy: { name: 'HOMELAND', oid: '2.25.244639771751802976328138965238171497371' },
  attributeNamespace: 'homeland.dcs.test',
  rollupIndicator: ROLLUP_INDICATOR,
};

export const LEAGUE_SETTINGS = {
  policy: { name: 'LEAGUE', oid: '2.25.251723226071083664635429650629674350582' },
  attributeNamespace: 'league.dcs.test',
  rollupIndicator: ROLLUP_INDICATOR,
};

type Alteration = (spif: string) => string;

const asIssued: Alteration = (spif) => spif;

// A folder holding both SPIFs, as issued unless altered, each with its
// settings beside it; the league's is left out when `league` is null.
export async function folderWithEquivalences({ homeland = asIssued, league = asIssued }: { homeland?: Alteration; league?: Alteration | null } = {}): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dcs-equivalences-'));
  const copy = async (name: string, alteration: Alteration, settings: unknown): Promise<void> => {
    await writeFile(path.join(folder, `${name}.spif.xml`), alteration(await readFile(path.join(FIXTURES, `${name}.spif.xml`), 'utf8')));
    await writeFile(path.join(folder, `${name}.spif.json`), JSON.stringify(settings));
  };
  await copy('homeland', homeland, HOMELAND_SETTINGS);
  if (league !== null) {
    await copy('league', league, LEAGUE_SETTINGS);
  }
  return folder;
}

// A clearance of the seed, held by a person already signed in.
export interface SeededClearance {
  person: Person;
  policy: string;
  classification: string;
  categories: string[];
}

// Alice is cleared under the nation alone, up to RESTRICTED, for CRYPTO and
// a release to the league; Bob up to SECRET under the nation, and up to
// LEAGUE UNCLASSIFIED under the league, which prevails; Dan under the league
// alone, up to LEAGUE RESTRICTED, for EYES ONLY and a release to the league.
export const LEAGUE_CLEARANCES: SeededClearance[] = [
  { person: ALICE, policy: 'HOMELAND', classification: 'RESTRICTED', categories: ['Special Handling:CRYPTO', 'Releasable To:LEAGUE'] },
  { person: BOB, policy: 'HOMELAND', classification: 'SECRET', categories: ['Releasable To:LEAGUE'] },
  { person: BOB, policy: 'LEAGUE', classification: 'LEAGUE UNCLASSIFIED', categories: ['Releasable To:LEAGUE'] },
  { person: DAN, policy: 'LEAGUE', classification: 'LEAGUE RESTRICTED', categories: ['Special Handling:EYES ONLY', 'Releasable To:LEAGUE'] },
];

// The policy service, loading the policies of that folder, with those
// clearances in its directory, kept in that store.
export async function equivalencesPolicyServer(
  spifDirectory: string,
  { clearances = LEAGUE_CLEARANCES, store = new MemoryClearanceStore(), ...options }: { clearances?: SeededClearance[]; store?: MemoryClearanceStore } & Partial<PolicyServerOptions> = {},
): Promise<FastifyInstance> {
  const seeds = await mkdtemp(path.join(tmpdir(), 'dcs-equivalences-seeds-'));
  const seeded = clearances.map(({ person, policy, classification, categories }) => ({
    email: person.email,
    name: person.name,
    subject: person.id,
    policy,
    classification,
    categories,
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2036-01-01T00:00:00Z',
  }));
  await writeFile(path.join(seeds, 'league.json'), JSON.stringify({ clearances: seeded }));
  // The nation's policy governs outside missions.
  return policyServer({ spifDirectory, clearanceDirectory: { store, seedFolder: seeds, issuer: DEMO_ISSUER }, governingPolicy: 'HOMELAND', ...options });
}
