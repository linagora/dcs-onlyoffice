import { mkdtemp, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

// The folder of the demo policy, which the stack mounts.
export const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const DEMO_SPIF = 'demo-fr.spif.xml';

// The nations that version 3 of the demo policy added to Releasable To, with
// which its labels are too many to list.
const ADDED_NATIONS = ['ESP', 'POL', 'NLD', 'BEL', 'CAN', 'USA'];

let listable: Promise<string> | null = null;

// A folder holding the demo policy without the nations its version 3 added,
// whose labels can then be listed, beside the files of the demo's own folder:
// the tests that name every label a question offers use it.
export async function listableDemoSpifs(): Promise<string> {
  listable ??= (async () => {
    const folder = await mkdtemp(path.join(tmpdir(), 'dcs-listable-demo-'));
    for (const name of await readdir(DEMO_SPIFS)) {
      const content = await readFile(path.join(DEMO_SPIFS, name), 'utf8');
      await writeFile(path.join(folder, name), name === DEMO_SPIF ? withoutAddedNations(content) : content);
    }
    return folder;
  })();
  return listable;
}

function withoutAddedNations(spif: string): string {
  return ADDED_NATIONS.reduce((kept, nation) => {
    const category = new RegExp(`\\s*<spif:tagCategory name="${nation}"[\\s\\S]*?</spif:tagCategory>`);
    if (!category.test(kept)) {
      throw new Error(`${DEMO_SPIF} has no nation ${nation} to leave out`);
    }
    return kept.replace(category, '');
  }, spif);
}
