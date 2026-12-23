import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fieldOf } from '../src/directory/record.ts';
import type { ClearanceDirectoryOptions } from '../src/directory/seed.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { DEMO_ISSUER } from './client.ts';

const DEMO_SEED = path.join(import.meta.dirname, '..', '..', 'deploy', 'directory', 'seeds', 'demo.json');

// The subject that the stack's identity provider gives each demo account with
// a clearance: its user name (deploy/idp/lmConf-1.json).
const DEMO_SUBJECTS: Record<string, string> = {
  'alice.martin@dcs.test': 'alice',
  'bob.walker@dcs.test': 'bob',
  'dan.moreau@dcs.test': 'dan',
  'chloe.bernard@dcs.test': 'chloe',
  'erin.petit@dcs.test': 'erin',
};

let attachedSeeds: Promise<string> | null = null;

// A folder holding the demo seed with the subject of each entry, as the
// directory holds it once each demo account has signed in.
async function attachedDemoSeeds(): Promise<string> {
  attachedSeeds ??= (async () => {
    const seed: unknown = JSON.parse(await readFile(DEMO_SEED, 'utf8'));
    const entries = fieldOf(seed, 'clearances');
    if (!Array.isArray(entries)) {
      throw new Error(`${DEMO_SEED} holds no clearances`);
    }
    const clearances = entries.map((entry: unknown) => {
      const subject = DEMO_SUBJECTS[String(fieldOf(entry, 'email'))];
      if (subject === undefined || typeof entry !== 'object' || entry === null) {
        throw new Error(`${DEMO_SEED} holds an entry of an account the tests do not know`);
      }
      return { ...entry, subject };
    });
    const folder = await mkdtemp(path.join(tmpdir(), 'dcs-demo-seed-'));
    await writeFile(path.join(folder, 'demo.json'), JSON.stringify({ clearances }));
    return folder;
  })();
  return attachedSeeds;
}

// The clearance directory of the demo seed, each entry attached to the subject
// of its demo account, in memory unless the test gives a store.
export async function demoClearanceDirectory(store: MemoryClearanceStore = new MemoryClearanceStore()): Promise<ClearanceDirectoryOptions> {
  return { store, seedFolder: await attachedDemoSeeds(), issuer: DEMO_ISSUER };
}
