import { createHash } from 'node:crypto';
import type { SecurityPolicy } from '../spif/model.ts';
import { parseSpif } from '../spif/reader.ts';
import { ProfileError } from './errors.ts';
import type { MissionDefinition, PolicyDesignation } from './settings.ts';

// The SPIFs a profile designates, found among those the tool is given, and
// what the mission takes from the national one.

// A SPIF as its authority issued it: its digest is that of these bytes.
export interface SpifFile {
  file: string;
  bytes: Uint8Array;
}

export interface DesignatedPolicy {
  designation: PolicyDesignation;
  policy: SecurityPolicy;
}

export function designatedPolicies(designations: PolicyDesignation[], files: SpifFile[]): DesignatedPolicy[] {
  const given = files.map(({ file, bytes }) => ({
    file,
    sha256: createHash('sha256').update(bytes).digest('hex'),
    policy: parseSpif(new TextDecoder().decode(bytes), file),
  }));
  return designations.map((designation) => {
    const found = given.find(({ policy }) => policy.oid === designation.oid && policy.version === designation.version);
    if (found === undefined) {
      throw new ProfileError(`No SPIF given is the policy ${designation.oid}, version ${designation.version}, that the settings designate`);
    }
    if (found.sha256 !== designation.sha256) {
      throw new ProfileError(`${found.file} has the SHA-256 digest ${found.sha256}, not the ${designation.sha256} that the settings designate`);
    }
    return { designation, policy: found.policy };
  });
}

// The mission is a value of the national policy's context category, and the
// nations its documents may be released to are values of the category that
// names them.
export function checkMission(mission: MissionDefinition, national: SecurityPolicy): void {
  for (const [tagSetName, value] of [[mission.context.tagSet, mission.context.value], ...mission.release.nations.map((nation) => [mission.release.tagSet, nation])]) {
    const tagSet = national.tagSets.find((candidate) => candidate.name === tagSetName);
    if (tagSet === undefined || !tagSet.categories.some((category) => category.name === value)) {
      throw new ProfileError(`The national policy ${national.name} defines no value ${value} in its category ${tagSetName}`);
    }
  }
}
