import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, type Page } from '@playwright/test';
import { deploymentSetting } from './deployment.ts';
import { isXmlsec12 } from './signature.ts';

const REPOSITORY = path.join(import.meta.dirname, '..', '..', '..');
const PROFILE_TOOL = path.join(REPOSITORY, 'policy', 'src', 'mission-profile.ts');
const DEMO_FR_SPIF = path.join(REPOSITORY, 'deploy', 'spif', 'demo-fr.spif.xml');
const PROFILE_NAMESPACE = 'urn:linagora:dcs:mission-profile:1';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#sha384';

// The mission of the tests, of which each run imports a newer version, its
// name, its context value and the nations its documents may be released to.
export const E2E_MISSION = 'e2e-exercise';
export const E2E_MISSION_NAME = 'Fictional e2e exercise';
export const MISSION_CONTEXT = { tagSet: 'Context', value: 'NORTHWIND 26' };
export const MISSION_RELEASE = { tagSet: 'Releasable To', nations: ['FRA', 'GBR'] };

// The dates within which a mission is open.
export interface Validity {
  notBefore: string;
  notAfter: string;
}

// The validity of the profiles of the tests, open until 2035.
const OPEN_VALIDITY: Validity = { notBefore: '2026-01-01T00:00:00Z', notAfter: '2035-12-31T23:59:59Z' };
// A validity that ended in June 2026, of a mission that is no longer open.
export const ENDED_VALIDITY: Validity = { notBefore: '2026-01-01T00:00:00Z', notAfter: '2026-06-30T23:59:59Z' };

// A profile of a mission under DEMO-FR, the stack's policy, which the profile
// tool assembles, then signed with xmlsec1 by a mission authority and
// endorsed by an endorsing authority, each certified by the demo authority of
// its role that init-env.sh generated. The profile takes NORTHWIND 26, a
// value of the Context tag set of DEMO-FR version 2, as the mission's
// context value, which the import checks against the policy, and FRA and
// GBR as its release, within the validity given. Its label, DIFFUSION
// RESTREINTE in that context, is one that the clearances of alice and bob
// allow, which hold the context value, and chloe's does not.
export async function signedMissionProfile(mission: string, version: number, validity: Validity = OPEN_VALIDITY): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'mission-profile-'));
  const run = (command: string, args: string[]): void => {
    execFileSync(command, args, { cwd: directory, stdio: 'pipe' });
  };
  run('openssl', [
    'req',
    '-x509',
    '-newkey',
    'ec',
    '-pkeyopt',
    'ec_paramgen_curve:P-384',
    '-nodes',
    '-keyout',
    'participant-root.key',
    '-out',
    'participant-root.pem',
    '-subj',
    '/CN=Fictional e2e participant root',
    '-days',
    '2',
    '-addext',
    'basicConstraints=critical,CA:TRUE',
    '-addext',
    'keyUsage=critical,keyCertSign,cRLSign',
  ]);
  const spif = await readFile(DEMO_FR_SPIF);
  await writeFile(path.join(directory, 'settings.json'), JSON.stringify(settings(mission, version, validity, createHash('sha256').update(spif).digest('hex'))));
  run(process.execPath, [PROFILE_TOOL, 'assemble', 'settings.json', '--spif', DEMO_FR_SPIF, '--out', 'profile.xml']);

  await signerCertifiedBy(directory, 'mission', 'MISSION_AUTHORITY', 'Fictional e2e mission authority');
  await signerCertifiedBy(directory, 'endorsing', 'ENDORSING_AUTHORITY', 'Fictional e2e endorsing authority');
  const profile = await readFile(path.join(directory, 'profile.xml'), 'utf8');
  await writeFile(path.join(directory, 'step-1.xml'), withTemplate(profile, 'mission-authority', ['profile']));
  xmlsecSign(directory, 'mission', 'mission-authority', 'step-1.xml', 'signed.xml');
  await writeFile(path.join(directory, 'step-2.xml'), withTemplate(await readFile(path.join(directory, 'signed.xml'), 'utf8'), 'endorsement', ['profile', 'mission-authority']));
  xmlsecSign(directory, 'endorsing', 'endorsement', 'step-2.xml', 'endorsed.xml');
  return path.join(directory, 'endorsed.xml');
}

function settings(mission: string, version: number, validity: Validity, demoFrDigest: string): unknown {
  return {
    mission: {
      id: mission,
      name: E2E_MISSION_NAME,
      version,
      state: 'open',
      validity,
      context: MISSION_CONTEXT,
      release: MISSION_RELEASE,
    },
    policies: [{ oid: '2.25.166231019600111174217682845337071458325', version: '2', sha256: demoFrDigest, governing: true }],
    issuers: [{ issuer: 'https://idp.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } }],
    securityOfficers: [{ issuer: 'https://idp.fictional.test', subject: 'officer-0001' }],
    participants: [
      {
        id: 'xfr',
        name: 'Fictional France',
        entry: '2026-01-01T00:00:00Z',
        exit: null,
        trustAnchors: ['participant-root.pem'],
        certificateStatus: { sources: ['http://pki.fictional.test/root.crl'], maxAgeHours: 24 },
        identity: { issuer: 'https://idp.fictional.test', subjectDomain: null },
        keyAccessGroups: [{ id: 'xfr-national', authority: 'Fictional France', kas: [{ url: 'https://kas.fictional.test/kas', keyFingerprints: ['a1'.repeat(32)] }] }],
      },
    ],
    labelSyntax: 'xml',
    algorithms: {},
    keyAccessMode: 'any-of',
    journal: { required: true },
    authenticationLevels: ['urn:fictional:acr:password'],
    label: { classification: 'DIFFUSION RESTREINTE', categories: [{ tagSet: 'Context', values: ['NORTHWIND 26'] }] },
  };
}

// Imports a newer version of the mission of the tests, within the validity
// given, through the portal's Missions page, as an administrator: the stack
// keeps every profile from one run to the next. Versions are seconds since
// the epoch, of which each import takes the next after the last one.
let lastVersion = 0;
export async function importE2eMission(page: Page, validity: Validity = OPEN_VALIDITY): Promise<void> {
  const version = Math.max(Math.floor(Date.now() / 1000), lastVersion + 1);
  lastVersion = version;
  const profile = await signedMissionProfile(E2E_MISSION, version, validity);
  await page.goto('/admin/missions');
  await page.getByLabel('Mission profile', { exact: true }).setInputFiles(profile);
  await page.getByRole('button', { name: 'Import' }).click();
  await expect(page.getByRole('status')).toHaveText(`Version ${version} of the profile of mission ${E2E_MISSION} imported.`);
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
  const run = (args: string[]): void => {
    execFileSync('openssl', args, { cwd: directory, stdio: 'pipe' });
  };
  run(['req', '-new', '-newkey', 'ec', '-pkeyopt', 'ec_paramgen_curve:P-384', '-nodes', '-keyout', `${role}.key`, '-subj', `/CN=${name}`, '-out', `${role}.csr`]);
  run([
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
    '2',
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
