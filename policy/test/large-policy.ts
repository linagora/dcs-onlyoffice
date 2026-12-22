import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { MemoryClearanceStore } from './clearance-store.ts';
import { DEMO_ISSUER, type Person, policyServer } from './client.ts';

// A fictional policy of 22 categories that a label may choose, too many to
// list its labels: Special Handling (arc 1) holds ALPHA 1 and BRAVO 2, which
// excludes every release, Releasable To (2) the nations XAA 1 to XNN 14, of
// which XBB goes with XAA only, Custody (3), one value at most, NATIONAL
// CUSTODY 1, JOINT CUSTODY 2, which requires a release, and CENTRAL REGISTRY
// 3, for CONFIDENTIAL only, which requires a custody, and Administrative (4),
// informative, two values at most, STAFF 1, MEDICAL 2 and LEGAL 3, beside the
// rollup indicator. All but the informative ones are excluded at OPEN.
const LARGE_SPIF = path.join(import.meta.dirname, 'fixtures', 'large', 'large.spif.xml');

export const LARGE_SETTINGS = {
  policy: { name: 'DEMO-LARGE', oid: '2.25.252058815072612894915179597866612776077' },
  rollupIndicator: { tagSet: 'Administrative', category: 'MORE RESTRICTIVE PORTIONS' },
  defaultLabel: { classification: 'OPEN' },
};

export const LARGE_NATIONS = ['XAA', 'XBB', 'XCC', 'XDD', 'XEE', 'XFF', 'XGG', 'XHH', 'XII', 'XJJ', 'XKK', 'XLL', 'XMM', 'XNN'];

// A folder holding the SPIF, as issued unless altered, and the settings
// beside it when given.
export async function folderWithLargeSpif(settings: unknown = LARGE_SETTINGS, altered: (spif: string) => string = (spif) => spif): Promise<string> {
  const folder = await mkdtemp(path.join(tmpdir(), 'dcs-large-spif-'));
  await writeFile(path.join(folder, 'large.spif.xml'), altered(await readFile(LARGE_SPIF, 'utf8')));
  if (settings !== null) {
    await writeFile(path.join(folder, 'large.spif.json'), JSON.stringify(settings));
  }
  return folder;
}

// The SPIF with its first three nations only, whose labels can be listed.
export function withThreeNations(spif: string): string {
  return LARGE_NATIONS.slice(3).reduce((kept, nation) => kept.replace(new RegExp(`\\s*<spif:tagCategory name="${nation}"[\\s\\S]*?</spif:tagCategory>`), ''), spif);
}

export const ALICE: Person = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
export const BOB: Person = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };
export const DAN: Person = { id: 'dan', name: 'Dan Moreau', email: 'dan.moreau@dcs.test' };

// Alice is cleared up to CONFIDENTIAL, Bob up to RESTRICTED; Dan holds no
// clearance.
const CLEARANCES = [
  { person: ALICE, classification: 'CONFIDENTIAL', categories: ['Special Handling:ALPHA', 'Releasable To:XAA', 'Releasable To:XCC', 'Custody:NATIONAL CUSTODY'] },
  { person: BOB, classification: 'RESTRICTED', categories: ['Releasable To:XCC'] },
];

// The policy service, loading the policy of that folder alone, with those
// clearances.
export async function largePolicyServer(spifDirectory: string): Promise<FastifyInstance> {
  const seeds = await mkdtemp(path.join(tmpdir(), 'dcs-large-seeds-'));
  const clearances = CLEARANCES.map(({ person, classification, categories }) => ({
    email: person.email,
    name: person.name,
    subject: person.id,
    policy: 'DEMO-LARGE',
    classification,
    categories,
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2036-01-01T00:00:00Z',
  }));
  await writeFile(path.join(seeds, 'large.json'), JSON.stringify({ clearances }));
  return policyServer({ spifDirectory, clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: seeds, issuer: DEMO_ISSUER } });
}
