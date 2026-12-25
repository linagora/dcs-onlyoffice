import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { deploymentSetting } from './deployment.ts';
import { isXmlsec12 } from './signature.ts';
import type { UploadedFile } from './uploads.ts';

const REPOSITORY = path.join(import.meta.dirname, '..', '..', '..');
const PROFILE_TOOL = path.join(REPOSITORY, 'policy', 'src', 'mission-profile.ts');
const DEMO_FR_SPIF = path.join(REPOSITORY, 'deploy', 'spif', 'demo-fr.spif.xml');
const PROFILE_NAMESPACE = 'urn:linagora:dcs:mission-profile:1';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#sha384';

// The mission of the tests and of the demo, its name, its context value and
// the nations its documents may be released to. A context value belongs to
// one mission at a time that is not closed (ADR 0021), so everything that
// works in the space of NORTHWIND 26 shares this one, of which each import
// takes a newer version: the demo replays on a stack where the tests ran,
// and the tests run on one where the demo did.
export const NORTHWIND_MISSION = 'exercise-northwind-26';
export const NORTHWIND_MISSION_NAME = 'Exercise NORTHWIND 26';
export const MISSION_CONTEXT = { tagSet: 'Context', value: 'NORTHWIND 26' };
export const MISSION_RELEASE = { tagSet: 'Releasable To', nations: ['FRA', 'GBR'] };
// Its participants: a fictional nation for each of those two.
const PARTICIPANTS = [
  { id: 'xfr', name: 'Fictional France', kasKey: 'a1'.repeat(32) },
  { id: 'xgb', name: 'Fictional United Kingdom', kasKey: 'b2'.repeat(32) },
] as const;
// How long the certificates of a profile last, in days. The policy service
// checks its signers' again at each start: a mission imported for a demo has
// no profile in force any more at the first start after they expire.
const CERTIFICATE_DAYS = '365';

// The dates within which a mission is open.
export interface Validity {
  notBefore: string;
  notAfter: string;
}

// The validity of the profiles of the tests and of the demo, open until 2035.
const OPEN_VALIDITY: Validity = { notBefore: '2026-01-01T00:00:00Z', notAfter: '2035-12-31T23:59:59Z' };
// A validity that ended in June 2026, of a mission that is no longer open.
export const ENDED_VALIDITY: Validity = { notBefore: '2026-01-01T00:00:00Z', notAfter: '2026-06-30T23:59:59Z' };

// What a version of the mission's profile may change: its validity, open
// until 2035 unless told, and the syntax of the labels bound in the mission's
// envelopes, XML unless told (ADR 0028).
export interface ProfileTerms {
  validity?: Validity;
  labelSyntax?: 'xml' | 'json';
}

// A version of the mission's profile, with the terms given, as a file to
// import: under DEMO-FR, the stack's policy, the profile tool assembles it,
// then xmlsec1 signs it as a mission authority and endorses it as an
// endorsing authority, each certified by the demo authority of its role that
// init-env.sh generated. The import checks its context value and its release
// against the policy. Its label, DIFFUSION RESTREINTE in that context, is
// one that the clearances of alice and bob allow, which hold the context
// value, and chloe's does not.
export async function signedMissionProfile(version: number, terms: ProfileTerms = {}): Promise<UploadedFile> {
  const directory = await mkdtemp(path.join(tmpdir(), 'mission-profile-'));
  try {
    for (const { id, name } of PARTICIPANTS) {
      participantRoot(directory, id, name);
    }
    const spif = await readFile(DEMO_FR_SPIF);
    const demoFr = { version: spifVersionOf(spif), sha256: createHash('sha256').update(spif).digest('hex') };
    await writeFile(path.join(directory, 'settings.json'), JSON.stringify(settings(version, terms, demoFr)));
    run(directory, process.execPath, [PROFILE_TOOL, 'assemble', 'settings.json', '--spif', DEMO_FR_SPIF, '--out', 'profile.xml']);

    await signerCertifiedBy(directory, 'mission', 'MISSION_AUTHORITY', 'Fictional mission authority');
    await signerCertifiedBy(directory, 'endorsing', 'ENDORSING_AUTHORITY', 'Fictional endorsing authority');
    const profile = await readFile(path.join(directory, 'profile.xml'), 'utf8');
    await writeFile(path.join(directory, 'step-1.xml'), withTemplate(profile, 'mission-authority', ['profile']));
    xmlsecSign(directory, 'mission', 'mission-authority', 'step-1.xml', 'signed.xml');
    await writeFile(path.join(directory, 'step-2.xml'), withTemplate(await readFile(path.join(directory, 'signed.xml'), 'utf8'), 'endorsement', ['profile', 'mission-authority']));
    xmlsecSign(directory, 'endorsing', 'endorsement', 'step-2.xml', 'endorsed.xml');
    return { name: `${NORTHWIND_MISSION}-${version}.xml`, mimeType: 'application/xml', buffer: await readFile(path.join(directory, 'endorsed.xml')) };
  } finally {
    // It holds the keys of the demo authorities, among others.
    await rm(directory, { recursive: true, force: true });
  }
}

function run(directory: string, command: string, args: string[]): void {
  execFileSync(command, args, { cwd: directory, stdio: 'pipe' });
}

// The self-signed root of a participant's PKI, `<id>-root.pem`.
function participantRoot(directory: string, id: string, name: string): void {
  run(directory, 'openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-384',
    '-nodes',
    '-keyout',
    `${id}-root.key`,
    '-out',
    `${id}-root.pem`,
    '-subj',
    `/CN=${name} root`,
    '-days',
    CERTIFICATE_DAYS,
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);
}

// The version of the SPIF, as its root element gives it: the profile
// designates DEMO-FR by its version and digest, whichever version the stack
// loads.
function spifVersionOf(spif: Buffer): string {
  const version = /<spif:SPIF\b[^>]*\sversion="([^"]+)"/.exec(spif.toString('utf8'))?.[1];
  if (version === undefined) {
    throw new Error(`${DEMO_FR_SPIF} gives no version`);
  }
  return version;
}

function settings(version: number, { validity = OPEN_VALIDITY, labelSyntax = 'xml' }: ProfileTerms, demoFr: { version: string; sha256: string }): unknown {
  return {
    mission: {
      id: NORTHWIND_MISSION,
      name: NORTHWIND_MISSION_NAME,
      version,
      state: 'open',
      validity,
      context: MISSION_CONTEXT,
      release: MISSION_RELEASE,
    },
    policies: [{ oid: '2.25.166231019600111174217682845337071458325', ...demoFr, governing: true }],
    issuers: [{ issuer: 'https://idp.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } }],
    securityOfficers: [{ issuer: 'https://idp.fictional.test', subject: 'officer-0001' }],
    participants: PARTICIPANTS.map(({ id, name, kasKey }) => ({
      id,
      name,
      entry: '2026-01-01T00:00:00Z',
      exit: null,
      trustAnchors: [`${id}-root.pem`],
      certificateStatus: { sources: [`http://pki.fictional.test/${id}-root.crl`], maxAgeHours: 24 },
      identity: { issuer: 'https://idp.fictional.test', subjectDomain: null },
      keyAccessGroups: [{ id: `${id}-national`, authority: name, kas: [{ url: `https://kas.${id}.fictional.test/kas`, keyFingerprints: [kasKey] }] }],
    })),
    labelSyntax,
    algorithms: {},
    keyAccessMode: 'any-of',
    journal: { required: true },
    authenticationLevels: ['urn:fictional:acr:password'],
    label: { classification: 'DIFFUSION RESTREINTE', categories: [{ tagSet: 'Context', values: ['NORTHWIND 26'] }] },
  };
}

// A version of the mission's profile newer than any imported before, since
// the stack keeps every one from one run to the next: the seconds since the
// epoch, or the next after the last one given.
let lastVersion = 0;
export function newerProfileVersion(): number {
  lastVersion = Math.max(Math.floor(Date.now() / 1000), lastVersion + 1);
  return lastVersion;
}

// Imports a newer version of the mission's profile, with the terms given,
// through the portal's Missions page, as an administrator, and gives that
// version.
export async function importNorthwindMission(page: Page, terms: ProfileTerms = {}): Promise<number> {
  const version = newerProfileVersion();
  const profile = await signedMissionProfile(version, terms);
  await page.goto('/admin/missions');
  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('status')).toHaveText(`Version ${version} of the profile of mission ${NORTHWIND_MISSION} imported.`);
  return version;
}

// A P-384 key, `<role>.key`, and its certificate, `<role>.pem`, which the
// demo authority whose settings start with `setting` issues.
async function signerCertifiedBy(directory: string, role: string, setting: string, name: string): Promise<void> {
  await writeFile(path.join(directory, `${role}-authority.key`), Buffer.from(deploymentSetting(`${setting}_KEY`), 'base64'), { mode: 0o600 });
  await writeFile(path.join(directory, `${role}-authority.pem`), Buffer.from(deploymentSetting(`${setting}_TRUST_ANCHORS`), 'base64'));
  await writeFile(
    path.join(directory, 'signer.cnf'),
    '[ signer ]\nbasicConstraints = critical, CA:FALSE\nkeyUsage = critical, digitalSignature\nsubjectKeyIdentifier = hash\nauthorityKeyIdentifier = keyid\n',
  );
  run(directory, 'openssl', ['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-384', '-nodes', '-keyout', `${role}.key`, '-subj', `/CN=${name}`, '-out', `${role}.csr`]);
  run(directory, 'openssl', [
    'x509',
    '-req',
    '-in',
    `${role}.csr`,
    '-CA',
    `${role}-authority.pem`,
    '-CAkey',
    `${role}-authority.key`,
    '-set_serial',
    `0x${createHash('sha256').update(`${name}${Date.now()}`).digest('hex').slice(0, 16)}`,
    '-days',
    CERTIFICATE_DAYS,
    '-extfile',
    'signer.cnf',
    '-extensions',
    'signer',
    '-out',
    `${role}.pem`,
  ]);
}

// The profile with a signature template appended to its root, which
// references these Ids in exclusive XML canonicalization, as the format
// requires.
function withTemplate(profile: string, id: string, references: string[]): string {
  const digest = `<DigestMethod Algorithm="${SHA384}"/><DigestValue/>`;
  const template =
    `<Signature xmlns="${SIGNATURE_NAMESPACE}" Id="${id}"><SignedInfo>` +
    `<CanonicalizationMethod Algorithm="${EXCLUSIVE_C14N}"/><SignatureMethod Algorithm="${ECDSA_SHA384}"/>` +
    references.map((reference) => `<Reference URI="#${reference}"><Transforms><Transform Algorithm="${EXCLUSIVE_C14N}"/></Transforms>${digest}</Reference>`).join('') +
    '</SignedInfo><SignatureValue/><KeyInfo><X509Data/></KeyInfo></Signature>';
  return profile.replace('</MissionProfile>', `${template}</MissionProfile>`);
}

function xmlsecSign(directory: string, role: string, id: string, input: string, output: string): void {
  // xmlsec1 1.3 signs with the key given only once told to search keys
  // laxly; 1.2 does so always, and knows no --lax-key-search.
  const laxKeySearch = isXmlsec12() ? [] : ['--lax-key-search'];
  const result = spawnSync(
    'xmlsec1',
    [
      '--sign',
      ...laxKeySearch,
      '--privkey-pem',
      `${path.join(directory, `${role}.key`)},${path.join(directory, `${role}.pem`)}`,
      '--id-attr:Id',
      `${PROFILE_NAMESPACE}:Profile`,
      '--id-attr:Id',
      `${SIGNATURE_NAMESPACE}:Signature`,
      '--node-id',
      id,
      '--output',
      path.join(directory, output),
      path.join(directory, input),
    ],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    throw new Error(`xmlsec1 did not sign the profile as ${id}: ${result.stderr}`);
  }
}
