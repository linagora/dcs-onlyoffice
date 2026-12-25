import { type AlgorithmSetting, algorithmSettingOf } from '../algorithms.ts';
import { LABEL_SYNTAXES, type LabelSyntax } from '../bound-labels.ts';
import type { LabelRequest } from '../labels.ts';
import { ProfileError } from './errors.ts';

// The settings of a mission profile, as its mission authority writes them in
// JSON for the profile tool (docs/specification/mission-profiles.md).

export type MissionState = 'open' | 'closed';

export interface MissionDefinition {
  id: string;
  name: string;
  // Only grows from one version of the profile to the next.
  version: number;
  state: MissionState;
  validity: { notBefore: string; notAfter: string };
  // The value of the national policy's context category that is the mission.
  context: { tagSet: string; value: string };
  // The nations its documents may be released to, values of the national
  // policy's category that names them.
  release: { tagSet: string; nations: string[] };
}

// A security policy the profile designates: the national policy, of which the
// mission is a context value, governs; the others are those its documents may
// be released under.
export interface PolicyDesignation {
  oid: string;
  version: string;
  sha256: string;
  governing: boolean;
}

// The roles of the claims an identity issuer delivers, as the portal's
// sign-in takes them.
export const CLAIM_ROLES = ['name', 'email', 'username', 'groups'] as const;
export type ClaimRole = (typeof CLAIM_ROLES)[number];

// An OpenID Connect issuer whose tokens the mission accepts, with the name
// of the claim that delivers each role.
export interface IdentityIssuer {
  issuer: string;
  claims: Record<ClaimRole, string>;
}

// A person, as an OpenID Connect issuer names them.
export interface SecurityOfficer {
  issuer: string;
  subject: string;
}

// The issuer that vouches for a participant's people: theirs, or a broker
// that re-issues their tokens, with the domain of the subjects it relays for
// the participant.
export interface ParticipantIdentity {
  issuer: string;
  subjectDomain: string | null;
}

// The KAS that serve a key access group, with the SHA-256 fingerprints of
// their keys, in hexadecimal.
export interface KasSettings {
  url: string;
  keyFingerprints: string[];
}

// Keys that one authority holds, served by one KAS or more.
export interface KeyAccessGroup {
  id: string;
  authority: string;
  kas: KasSettings[];
}

export interface ParticipantSettings {
  id: string;
  name: string;
  entry: string;
  exit: string | null;
  // PEM files, named relative to the settings file.
  trustAnchors: string[];
  certificateStatus: { sources: string[]; maxAgeHours: number };
  identity: ParticipantIdentity;
  keyAccessGroups: KeyAccessGroup[];
}

export type KeyAccessMode = 'any-of' | 'all-of';

export interface ProfileSettings {
  mission: MissionDefinition;
  policies: PolicyDesignation[];
  issuers: IdentityIssuer[];
  securityOfficers: SecurityOfficer[];
  participants: ParticipantSettings[];
  // The syntax of the labels that the mission's envelopes bind.
  labelSyntax: LabelSyntax;
  // As the policy service's algorithm setting gives them.
  algorithms: AlgorithmSetting;
  keyAccessMode: KeyAccessMode;
  journal: { required: boolean };
  // The mission's authentication levels, as `acr` values, the weakest first.
  authenticationLevels: string[];
  // The profile's own label, under the national policy.
  label: LabelRequest;
}

export function readProfileSettings(value: unknown): ProfileSettings {
  const settings = readFields(value);
  checkPolicies(settings.policies);
  checkIssuers(settings);
  return settings;
}

function readFields(value: unknown): ProfileSettings {
  const mission = record(member(value, 'settings', 'mission'), 'mission');
  return {
    mission: {
      id: text(mission, 'mission', 'id'),
      name: text(mission, 'mission', 'name'),
      version: positiveInteger(mission, 'mission', 'version'),
      state: oneOf(mission, 'mission', 'state', ['open', 'closed']),
      validity: {
        notBefore: dateTime(record(member(mission, 'mission', 'validity'), 'mission.validity'), 'mission.validity', 'notBefore'),
        notAfter: dateTime(record(member(mission, 'mission', 'validity'), 'mission.validity'), 'mission.validity', 'notAfter'),
      },
      context: {
        tagSet: text(record(member(mission, 'mission', 'context'), 'mission.context'), 'mission.context', 'tagSet'),
        value: text(record(member(mission, 'mission', 'context'), 'mission.context'), 'mission.context', 'value'),
      },
      release: {
        tagSet: text(record(member(mission, 'mission', 'release'), 'mission.release'), 'mission.release', 'tagSet'),
        nations: texts(record(member(mission, 'mission', 'release'), 'mission.release'), 'mission.release', 'nations'),
      },
    },
    policies: list(member(value, 'settings', 'policies'), 'policies').map((policy, index) => {
      const where = `policies[${index}]`;
      const designation = record(policy, where);
      return {
        oid: text(designation, where, 'oid'),
        version: text(designation, where, 'version'),
        sha256: sha256(text(designation, where, 'sha256'), `${where}.sha256`),
        governing: boolean(designation, where, 'governing'),
      };
    }),
    issuers: nonEmpty(list(member(value, 'settings', 'issuers'), 'issuers'), 'issuers').map((issuer, index) => {
      const where = `issuers[${index}]`;
      const given = record(issuer, where);
      const claims = record(member(given, where, 'claims'), `${where}.claims`);
      return {
        issuer: url(given, where, 'issuer', ['https:']),
        claims: Object.fromEntries(CLAIM_ROLES.map((role) => [role, text(claims, `${where}.claims`, role)])) as Record<ClaimRole, string>, // SAFETY: one entry per role
      };
    }),
    securityOfficers: list(member(value, 'settings', 'securityOfficers'), 'securityOfficers').map((officer, index) => {
      const where = `securityOfficers[${index}]`;
      const given = record(officer, where);
      return { issuer: url(given, where, 'issuer', ['https:']), subject: text(given, where, 'subject') };
    }),
    participants: nonEmpty(list(member(value, 'settings', 'participants'), 'participants'), 'participants').map((participant, index) => readParticipant(participant, `participants[${index}]`)),
    labelSyntax: oneOf(record(value, 'settings'), 'settings', 'labelSyntax', LABEL_SYNTAXES),
    algorithms: readAlgorithms(member(value, 'settings', 'algorithms')),
    keyAccessMode: oneOf(record(value, 'settings'), 'settings', 'keyAccessMode', ['any-of', 'all-of']),
    journal: { required: boolean(record(member(value, 'settings', 'journal'), 'journal'), 'journal', 'required') },
    authenticationLevels: list(member(value, 'settings', 'authenticationLevels'), 'authenticationLevels').map((level, index) => {
      if (typeof level !== 'string' || level.trim() === '') {
        throw new ProfileError(`authenticationLevels[${index}] must be a text`);
      }
      return level;
    }),
    label: readLabel(member(value, 'settings', 'label')),
  };
}

function readAlgorithms(value: unknown): AlgorithmSetting {
  try {
    return algorithmSettingOf(record(value, 'algorithms'));
  } catch (error: unknown) {
    if (error instanceof ProfileError) {
      throw error;
    }
    throw new ProfileError(error instanceof Error ? error.message : String(error), { cause: error });
  }
}

function readLabel(value: unknown): LabelRequest {
  const label = record(value, 'label');
  return {
    classification: text(label, 'label', 'classification'),
    categories: list(member(label, 'label', 'categories'), 'label.categories').map((category, index) => {
      const where = `label.categories[${index}]`;
      const given = record(category, where);
      return { tagSet: text(given, where, 'tagSet'), values: nonEmpty(texts(given, where, 'values'), `${where}.values`) };
    }),
  };
}

function readParticipant(value: unknown, where: string): ParticipantSettings {
  const participant = record(value, where);
  const status = record(member(participant, where, 'certificateStatus'), `${where}.certificateStatus`);
  const identity = record(member(participant, where, 'identity'), `${where}.identity`);
  return {
    id: text(participant, where, 'id'),
    name: text(participant, where, 'name'),
    entry: dateTime(participant, where, 'entry'),
    exit: member(participant, where, 'exit') === null ? null : dateTime(participant, where, 'exit'),
    trustAnchors: nonEmpty(texts(participant, where, 'trustAnchors'), `${where}.trustAnchors`),
    certificateStatus: {
      sources: nonEmpty(texts(status, `${where}.certificateStatus`, 'sources'), `${where}.certificateStatus.sources`).map((source, index) =>
        address(source, `${where}.certificateStatus.sources[${index}]`, ['http:', 'https:', 'ldap:']),
      ),
      maxAgeHours: positiveInteger(status, `${where}.certificateStatus`, 'maxAgeHours'),
    },
    identity: {
      issuer: url(identity, `${where}.identity`, 'issuer', ['https:']),
      subjectDomain: member(identity, `${where}.identity`, 'subjectDomain') === null ? null : text(identity, `${where}.identity`, 'subjectDomain'),
    },
    keyAccessGroups: nonEmpty(list(member(participant, where, 'keyAccessGroups'), `${where}.keyAccessGroups`), `${where}.keyAccessGroups`).map((group, index) =>
      readKeyAccessGroup(group, `${where}.keyAccessGroups[${index}]`),
    ),
  };
}

function readKeyAccessGroup(value: unknown, where: string): KeyAccessGroup {
  const group = record(value, where);
  return {
    id: text(group, where, 'id'),
    authority: text(group, where, 'authority'),
    kas: nonEmpty(list(member(group, where, 'kas'), `${where}.kas`), `${where}.kas`).map((kas, index) => {
      const at = `${where}.kas[${index}]`;
      const given = record(kas, at);
      return {
        url: url(given, at, 'url', ['https:']),
        keyFingerprints: nonEmpty(texts(given, at, 'keyFingerprints'), `${at}.keyFingerprints`).map((fingerprint, position) =>
          sha256(fingerprint, `${at}.keyFingerprints[${position}]`),
        ),
      };
    }),
  };
}

// One policy governs, the national one, and none is designated twice.
function checkPolicies(policies: readonly PolicyDesignation[]): void {
  if (policies.filter(({ governing }) => governing).length !== 1) {
    throw new ProfileError('The settings must designate exactly one governing national policy');
  }
  for (const [index, { oid }] of policies.entries()) {
    if (policies.findIndex((policy) => policy.oid === oid) !== index) {
      throw new ProfileError(`The settings designate the policy ${oid} twice`);
    }
  }
}

// Each issuer is listed once, and each security officer and participant is
// vouched for by one of them.
function checkIssuers({ issuers, securityOfficers, participants }: ProfileSettings): void {
  const listed = issuers.map(({ issuer }) => issuer);
  for (const [index, issuer] of listed.entries()) {
    if (listed.indexOf(issuer) !== index) {
      throw new ProfileError(`The settings list the issuer ${issuer} twice`);
    }
  }
  for (const issuer of [...securityOfficers.map((officer) => officer.issuer), ...participants.map(({ identity }) => identity.issuer)]) {
    if (!listed.includes(issuer)) {
      throw new ProfileError(`The settings do not list the issuer ${issuer} among their issuers`);
    }
  }
}

// A SHA-256 digest in hexadecimal, written in lowercase.
function sha256(given: string, where: string): string {
  if (!/^[0-9a-f]{64}$/i.test(given)) {
    throw new ProfileError(`${where} must be a SHA-256 digest in hexadecimal`);
  }
  return given.toLowerCase();
}

function nonEmpty<T>(items: T[], where: string): T[] {
  if (items.length === 0) {
    throw new ProfileError(`${where} must not be empty`);
  }
  return items;
}

function url(value: Record<string, unknown>, where: string, name: string, schemes: readonly string[]): string {
  return address(text(value, where, name), `${where}.${name}`, schemes);
}

// An absolute address with one of the schemes given.
function address(given: string, where: string, schemes: readonly string[]): string {
  if (!URL.canParse(given)) {
    throw new ProfileError(`${where} must be an address`);
  }
  if (!schemes.includes(new URL(given).protocol)) {
    throw new ProfileError(`${where} must be an address in ${schemes.map((scheme) => scheme.replace(':', '')).join(', ')}`);
  }
  return given;
}

function member(value: unknown, where: string, name: string): unknown {
  if (typeof value !== 'object' || value === null || Array.isArray(value) || !(name in value)) {
    throw new ProfileError(`${where} lacks ${name}`);
  }
  return (value as Record<string, unknown>)[name]; // SAFETY: a non-array object that holds the member, checked above
}

function record(value: unknown, where: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new ProfileError(`${where} must be an object`);
  }
  return value as Record<string, unknown>; // SAFETY: a non-array object, checked above
}

function list(value: unknown, where: string): unknown[] {
  if (!Array.isArray(value)) {
    throw new ProfileError(`${where} must be a list`);
  }
  return value;
}

function text(value: Record<string, unknown>, where: string, name: string): string {
  const found = member(value, where, name);
  if (typeof found !== 'string' || found.trim() === '') {
    throw new ProfileError(`${where}.${name} must be a text`);
  }
  return found;
}

function texts(value: Record<string, unknown>, where: string, name: string): string[] {
  return list(member(value, where, name), `${where}.${name}`).map((item, index) => {
    if (typeof item !== 'string' || item.trim() === '') {
      throw new ProfileError(`${where}.${name}[${index}] must be a text`);
    }
    return item;
  });
}

function boolean(value: Record<string, unknown>, where: string, name: string): boolean {
  const found = member(value, where, name);
  if (typeof found !== 'boolean') {
    throw new ProfileError(`${where}.${name} must be true or false`);
  }
  return found;
}

function positiveInteger(value: Record<string, unknown>, where: string, name: string): number {
  const found = member(value, where, name);
  if (typeof found !== 'number' || !Number.isSafeInteger(found) || found < 1) {
    throw new ProfileError(`${where}.${name} must be a positive integer`);
  }
  return found;
}

function oneOf<T extends string>(value: Record<string, unknown>, where: string, name: string, allowed: readonly T[]): T {
  const found = member(value, where, name);
  const match = allowed.find((candidate) => candidate === found);
  if (match === undefined) {
    throw new ProfileError(`${where}.${name} must be one of ${allowed.join(', ')}`);
  }
  return match;
}

// An instant in UTC, as XML Schema's dateTime writes it with a Z.
function dateTime(value: Record<string, unknown>, where: string, name: string): string {
  const found = text(value, where, name);
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(found) || Number.isNaN(Date.parse(found))) {
    throw new ProfileError(`${where}.${name} must be an instant in UTC, such as 2027-01-01T00:00:00Z`);
  }
  return found;
}
