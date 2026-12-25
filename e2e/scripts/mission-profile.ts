import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { newerProfileVersion, signedMissionProfile } from '../tests/support/mission-profiles.ts';

// Steps 25 and 29 of docs/walkthrough.md, prepared for a demo played by hand:
// writes two versions of the profile of the demo's mission, newer than any a
// replay imported before, signed with the keys of the stack's demo authorities
// of missions, which it reads from the environment, else from deploy/.env, as
// the replay does. The first names XML for the labels bound in the mission,
// the second, newer, JSON. It prints where the files are, for the presenter to
// import on the portal's Missions page.
const VERSIONS = [
  { step: 25, labelSyntax: 'xml' },
  { step: 29, labelSyntax: 'json' },
] as const;

for (const { step, labelSyntax } of VERSIONS) {
  const profile = await signedMissionProfile(newerProfileVersion(), { labelSyntax });
  const file = path.join(tmpdir(), profile.name);
  await writeFile(file, profile.buffer);
  process.stdout.write(`Step ${step}: import ${file} on the Missions page, as the French officer\n`);
}
