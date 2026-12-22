import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newerProfileVersion, signedMissionProfile } from '../tests/support/mission-profiles.ts';

// Step 25 of docs/walkthrough.md, prepared for a demo played by hand: writes
// a version of the profile of the demo's mission, newer than any a replay
// imported before, signed with the keys of the stack's demo authorities of
// missions, which it reads from the environment, else from deploy/.env, as
// the replay does. It prints where the file is, for the presenter to import
// on the portal's Missions page.
const profile = await signedMissionProfile(newerProfileVersion());
const file = path.join(tmpdir(), profile.name);
await writeFile(file, profile.buffer);
process.stdout.write(`Step 25: import ${file} on the Missions page, as the French officer\n`);
