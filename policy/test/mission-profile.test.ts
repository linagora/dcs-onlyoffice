import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import { type Document, DOMParser, type Element } from '@xmldom/xmldom';
import { provisionedCertificates } from '../src/provisioning/token.ts';
import { type Authority, authority } from './certificates.ts';

const run = promisify(execFile);
const TOOL = path.join(import.meta.dirname, '..', 'src', 'mission-profile.ts');
const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'missions');
const NATIONAL_SPIF = path.join(FIXTURES, 'national.spif.xml');
const ALLIANCE_SPIF = path.join(FIXTURES, 'alliance.spif.xml');
const PROFILE_NAMESPACE = 'urn:linagora:dcs:mission-profile:1';
const ADATP_4774_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';

// The fictional policies, as their authorities publish them: OID, version,
// and the SHA-256 digest of the file, which `shasum -a 256` gives.
const NATIONAL = { oid: '2.25.143208112468129358745121396417640823221', version: '3', sha256: 'ac0adc75b4d191326d40c414850df060fe887807bd469d1b9bd32e93464444e8' };
const ALLIANCE = { oid: '2.25.262009453715340211736487108547298361412', version: '7', sha256: 'f4430e6f09ab837513e7d78a0d8f8ad72bf915b376e00c53406f930e1c4c83e1' };

// Fingerprints of fictional KAS keys, as their operators give them.
const XFR_KAS_KEY = 'a1'.repeat(32);
const XFR_KAS_NEXT_KEY = 'b2'.repeat(32);
const XFR_COI_KAS_KEY = 'c3'.repeat(32);
const XDE_KAS_KEY = 'd4'.repeat(32);

// The settings of a mission profile, as a mission authority writes them;
// files are named relative to the settings file.
function settings(): Record<string, unknown> {
  return {
    mission: {
      id: 'northwind-26',
      name: 'Exercise NORTHWIND 26',
      version: 1,
      state: 'open',
      validity: { notBefore: '2027-01-01T00:00:00Z', notAfter: '2027-06-30T23:59:59Z' },
      context: { tagSet: 'Context', value: 'NORTHWIND 26' },
      release: { tagSet: 'Releasable To', nations: ['XFR', 'XDE'] },
    },
    policies: [
      { ...NATIONAL, governing: true },
      { ...ALLIANCE, governing: false },
    ],
    issuers: [
      { issuer: 'https://idp.xfr.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } },
      { issuer: 'https://broker.fictional.test', claims: { name: 'displayName', email: 'mail', username: 'uid', groups: 'memberOf' } },
    ],
    securityOfficers: [{ issuer: 'https://idp.xfr.fictional.test', subject: 'officer-0001' }],
    participants: [
      {
        id: 'xfr',
        name: 'Fictional France',
        entry: '2027-01-01T00:00:00Z',
        exit: null,
        trustAnchors: ['anchors/xfr-root.pem'],
        certificateStatus: { sources: ['http://pki.xfr.fictional.test/root.crl'], maxAgeHours: 24 },
        identity: { issuer: 'https://idp.xfr.fictional.test', subjectDomain: null },
        keyAccessGroups: [
          {
            id: 'xfr-national',
            authority: 'Fictional France',
            kas: [
              { url: 'https://kas1.xfr.fictional.test/kas', keyFingerprints: [XFR_KAS_KEY, XFR_KAS_NEXT_KEY] },
              { url: 'https://kas2.xfr.fictional.test/kas', keyFingerprints: [XFR_KAS_KEY] },
            ],
          },
          { id: 'coi-logistics', authority: 'Fictional Logistics Community', kas: [{ url: 'https://kas.coi.fictional.test/kas', keyFingerprints: [XFR_COI_KAS_KEY] }] },
        ],
      },
      {
        id: 'xde',
        name: 'Fictional Germany',
        entry: '2027-02-01T00:00:00Z',
        exit: '2027-05-31T23:59:59Z',
        trustAnchors: ['anchors/xde-root.pem'],
        certificateStatus: { sources: ['http://pki.xde.fictional.test/ocsp'], maxAgeHours: 12 },
        identity: { issuer: 'https://broker.fictional.test', subjectDomain: 'xde.fictional.test' },
        keyAccessGroups: [{ id: 'xde-national', authority: 'Fictional Germany', kas: [{ url: 'https://kas.xde.fictional.test/kas', keyFingerprints: [XDE_KAS_KEY] }] }],
      },
    ],
    labelSyntax: 'json',
    algorithms: { bindingSignatures: { signWith: { signature: 'ecdsa-sha384', digest: 'sha384' }, accept: { signatures: ['ecdsa-sha384', 'ecdsa-sha512'], digests: ['sha384'] } } },
    keyAccessMode: 'any-of',
    journal: { required: true },
    authenticationLevels: ['urn:fictional:acr:password', 'urn:fictional:acr:smartcard'],
    label: { classification: 'RESTRICTED', categories: [{ tagSet: 'Context', values: ['NORTHWIND 26'] }] },
  };
}

// A certificate's DER, base64-encoded, as its PEM holds it.
function derOf(pem: string): string {
  return pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s/g, '');
}

const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const PIN = 'fictional-profile-user-pin';
const SO_PIN = 'fictional-profile-security-officer-pin';

interface ToolRun {
  code: number;
  stdout: string;
  stderr: string;
}

async function profileTool(args: string[], env: Record<string, string> = {}): Promise<ToolRun> {
  try {
    const { stdout, stderr } = await run(process.execPath, [TOOL, ...args], { env: { ...process.env, ...env } });
    return { code: 0, stdout, stderr };
  } catch (error: unknown) {
    const failure = error as { code?: number; stdout?: string; stderr?: string }; // SAFETY: execFile rejects with the child's exit code and output
    return { code: failure.code ?? 1, stdout: failure.stdout ?? '', stderr: failure.stderr ?? '' };
  }
}

// Whether xmlsec1, the independent verifier, verifies the signature of the
// profile with this Id from a trusted root, which it builds the path to.
function xmlsecVerifies(profileFile: string, trustedRoot: string, signatureId: string): boolean {
  const result = spawnSync(
    'xmlsec1',
    [
      '--verify',
      '--trusted-pem',
      trustedRoot,
      '--id-attr:Id',
      `${PROFILE_NAMESPACE}:Profile`,
      '--id-attr:Id',
      `${SIGNATURE_NAMESPACE}:Signature`,
      '--node-id',
      signatureId,
      profileFile,
    ],
    { encoding: 'utf8' },
  );
  return result.status === 0;
}

function all(parent: Element | Document, localName: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS(PROFILE_NAMESPACE, localName));
}

function only(parent: Element | Document, localName: string): Element {
  const [found, ...others] = all(parent, localName);
  assert.ok(found !== undefined && others.length === 0, `exactly one ${localName}`);
  return found;
}

describe('the mission profile tool', () => {
  let work: string;
  let xfrRoot: Authority;
  let xdeRoot: Authority;
  // The roots of the mission authorities and of the endorsing authorities.
  let missionRoot: Authority;
  let endorsingRoot: Authority;
  let missionToken: Record<string, string>;
  let endorsingToken: Record<string, string>;

  // A token that keeps a P-384 key, certified by `root`, under `keyLabel`.
  async function readiedToken(tokenLabel: string, keyLabel: string, root: Authority, configuration: string): Promise<Record<string, string>> {
    await provisionedCertificates({
      module: softHsmModule(),
      tokenLabel,
      pin: PIN,
      holder: 'label authority',
      soPin: SO_PIN,
      authority: { privateKey: root.privateKey, certificate: root.pem },
      keys: [
        {
          label: keyLabel,
          labelSetting: 'the --key-label argument',
          curve: 'P-384',
          use: 'sig',
          purpose: 'signs mission profiles',
          demoSubject: `CN=${tokenLabel}`,
          certificate: null,
          heldOnAnotherCurve: null,
        },
      ],
    });
    return { SOFTHSM2_CONF: configuration, PKCS11_MODULE: softHsmModule(), PKCS11_TOKEN_LABEL: tokenLabel, PKCS11_PIN: PIN };
  }

  before(async () => {
    work = await mkdtemp(path.join(tmpdir(), 'mission-profile-'));
    xfrRoot = await authority('Fictional France Root', 'P-384');
    xdeRoot = await authority('Fictional Germany Root', 'P-384');
    await mkdir(path.join(work, 'anchors'));
    await writeFile(path.join(work, 'anchors', 'xfr-root.pem'), xfrRoot.pem);
    await writeFile(path.join(work, 'anchors', 'xde-root.pem'), xdeRoot.pem);
    // The job that readies a token certifies its keys with a P-256 root.
    missionRoot = await authority('Fictional Mission Authorities Root');
    endorsingRoot = await authority('Fictional Accreditation Authority Root');
    await writeFile(path.join(work, 'mission-root.pem'), missionRoot.pem);
    await writeFile(path.join(work, 'endorsing-root.pem'), endorsingRoot.pem);
    const tokens = await mkdtemp(path.join(tmpdir(), 'mission-profile-tokens-'));
    const configuration = await softHsmConfiguration(tokens);
    // SoftHSM lists the tokens of its folder when this process opens it.
    process.env.SOFTHSM2_CONF = configuration;
    missionToken = await readiedToken('Fictional mission authority', 'mission-authority', missionRoot, configuration);
    endorsingToken = await readiedToken('Fictional accreditation', 'endorsement', endorsingRoot, configuration);
  });

  after(async () => {
    await rm(work, { recursive: true, force: true });
  });

  async function assembled(profileSettings: Record<string, unknown>): Promise<{ run: ToolRun; profile: Document | null }> {
    const settingsFile = path.join(work, 'settings.json');
    const out = path.join(work, 'profile.xml');
    await rm(out, { force: true });
    await writeFile(settingsFile, JSON.stringify(profileSettings));
    const result = await profileTool(['assemble', settingsFile, '--spif', NATIONAL_SPIF, '--spif', ALLIANCE_SPIF, '--out', out]);
    const xml = result.code === 0 ? await readFile(out, 'utf8') : null;
    return { run: result, profile: xml === null ? null : new DOMParser().parseFromString(xml, 'application/xml') };
  }

  it('assembles a profile that names the mission and designates its policies by OID, version and digest', async () => {
    const { run: result, profile } = await assembled(settings());

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    assert.equal(profile.documentElement?.namespaceURI, PROFILE_NAMESPACE);
    assert.equal(profile.documentElement?.localName, 'MissionProfile');
    const mission = only(profile, 'Mission');
    assert.deepEqual(
      ['id', 'version', 'state'].map((name) => mission.getAttribute(name)),
      ['northwind-26', '1', 'open'],
    );
    assert.equal(only(mission, 'Name').textContent, 'Exercise NORTHWIND 26');
    const validity = only(mission, 'Validity');
    assert.deepEqual(
      [validity.getAttribute('notBefore'), validity.getAttribute('notAfter')],
      ['2027-01-01T00:00:00Z', '2027-06-30T23:59:59Z'],
    );
    const context = only(mission, 'Context');
    assert.deepEqual([context.getAttribute('tagSet'), context.getAttribute('value')], ['Context', 'NORTHWIND 26']);
    const release = only(mission, 'Release');
    assert.equal(release.getAttribute('tagSet'), 'Releasable To');
    assert.deepEqual(
      all(release, 'Nation').map((nation) => nation.textContent),
      ['XFR', 'XDE'],
    );
    assert.deepEqual(
      all(only(profile, 'Policies'), 'Policy').map((policy) => ({
        oid: policy.getAttribute('oid'),
        version: policy.getAttribute('version'),
        sha256: policy.getAttribute('sha256'),
        governing: policy.getAttribute('governing'),
      })),
      [
        { ...NATIONAL, governing: 'true' },
        { ...ALLIANCE, governing: 'false' },
      ],
    );
  });

  it('names each identity issuer once, with the claims that deliver a name, an e-mail address, a user name and groups', async () => {
    const { run: result, profile } = await assembled(settings());

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    assert.deepEqual(
      all(only(profile, 'Issuers'), 'Issuer').map((issuer) => ({
        url: issuer.getAttribute('url'),
        claims: Object.fromEntries(all(issuer, 'Claim').map((claim) => [claim.getAttribute('role'), claim.getAttribute('name')])),
      })),
      [
        { url: 'https://idp.xfr.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } },
        { url: 'https://broker.fictional.test', claims: { name: 'displayName', email: 'mail', username: 'uid', groups: 'memberOf' } },
      ],
    );
  });

  it('names the security officers and, for each participant, its dates, trust, identity issuer and key access groups', async () => {
    const { run: result, profile } = await assembled(settings());

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    assert.deepEqual(
      all(only(profile, 'SecurityOfficers'), 'SecurityOfficer').map((officer) => [officer.getAttribute('issuer'), officer.getAttribute('subject')]),
      [['https://idp.xfr.fictional.test', 'officer-0001']],
    );
    const participants = all(only(profile, 'Participants'), 'Participant');
    assert.deepEqual(
      participants.map((participant) => {
        const participation = only(participant, 'Participation');
        const status = only(participant, 'CertificateStatus');
        const identity = only(participant, 'Identity');
        return {
          id: participant.getAttribute('id'),
          name: participant.getAttribute('name'),
          entry: participation.getAttribute('entry'),
          exit: participation.getAttribute('exit') || null,
          anchors: all(participant, 'TrustAnchor').map((anchor) => anchor.textContent),
          maxAgeHours: status.getAttribute('maxAgeHours'),
          sources: all(status, 'Source').map((source) => source.textContent),
          issuer: identity.getAttribute('issuer'),
          subjectDomain: identity.getAttribute('subjectDomain') || null,
          groups: all(participant, 'KeyAccessGroup').map((group) => ({
            id: group.getAttribute('id'),
            authority: group.getAttribute('authority'),
            kas: all(group, 'Kas').map((kas) => ({ url: kas.getAttribute('url'), keys: all(kas, 'KeyFingerprint').map((key) => key.getAttribute('sha256')) })),
          })),
        };
      }),
      [
        {
          id: 'xfr',
          name: 'Fictional France',
          entry: '2027-01-01T00:00:00Z',
          exit: null,
          anchors: [derOf(xfrRoot.pem)],
          maxAgeHours: '24',
          sources: ['http://pki.xfr.fictional.test/root.crl'],
          issuer: 'https://idp.xfr.fictional.test',
          subjectDomain: null,
          groups: [
            {
              id: 'xfr-national',
              authority: 'Fictional France',
              kas: [
                { url: 'https://kas1.xfr.fictional.test/kas', keys: [XFR_KAS_KEY, XFR_KAS_NEXT_KEY] },
                { url: 'https://kas2.xfr.fictional.test/kas', keys: [XFR_KAS_KEY] },
              ],
            },
            { id: 'coi-logistics', authority: 'Fictional Logistics Community', kas: [{ url: 'https://kas.coi.fictional.test/kas', keys: [XFR_COI_KAS_KEY] }] },
          ],
        },
        {
          id: 'xde',
          name: 'Fictional Germany',
          entry: '2027-02-01T00:00:00Z',
          exit: '2027-05-31T23:59:59Z',
          anchors: [derOf(xdeRoot.pem)],
          maxAgeHours: '12',
          sources: ['http://pki.xde.fictional.test/ocsp'],
          issuer: 'https://broker.fictional.test',
          subjectDomain: 'xde.fictional.test',
          groups: [{ id: 'xde-national', authority: 'Fictional Germany', kas: [{ url: 'https://kas.xde.fictional.test/kas', keys: [XDE_KAS_KEY] }] }],
        },
      ],
    );
  });

  it('names the label syntax, the algorithms, the key access mode, the journal rules, the authentication levels and its own label', async () => {
    const { run: result, profile } = await assembled(settings());

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    assert.equal(only(profile, 'LabelSyntax').textContent, 'json');
    const bindings = only(only(profile, 'Algorithms'), 'BindingSignatures');
    const signWith = only(bindings, 'SignWith');
    assert.deepEqual([signWith.getAttribute('signature'), signWith.getAttribute('digest')], ['ecdsa-sha384', 'sha384']);
    const accept = only(bindings, 'Accept');
    assert.deepEqual(
      [all(accept, 'Signature').map((name) => name.textContent), all(accept, 'Digest').map((name) => name.textContent)],
      [['ecdsa-sha384', 'ecdsa-sha512'], ['sha384']],
    );
    assert.equal(only(profile, 'KeyAccessMode').textContent, 'any-of');
    assert.equal(only(profile, 'Journal').getAttribute('required'), 'true');
    assert.deepEqual(
      all(only(profile, 'AuthenticationLevels'), 'Level').map((level) => level.textContent),
      ['urn:fictional:acr:password', 'urn:fictional:acr:smartcard'],
    );
    const label = only(profile, 'Label');
    const inLabel = (name: string): Element[] => Array.from(label.getElementsByTagNameNS(ADATP_4774_NAMESPACE, name));
    assert.equal(inLabel('originatorConfidentialityLabel').length, 1);
    assert.deepEqual(
      inLabel('PolicyIdentifier').map((policy) => [policy.getAttribute('URI'), policy.textContent]),
      [[`urn:oid:${NATIONAL.oid}`, 'DEMO-NATION']],
    );
    assert.deepEqual(
      inLabel('Classification').map((classification) => classification.textContent),
      ['RESTRICTED'],
    );
    assert.deepEqual(
      inLabel('Category').map((category) => [category.getAttribute('TagName'), category.textContent]),
      [['Context', 'NORTHWIND 26']],
    );
  });

  it('refuses a label for the profile that the national policy does not define', async () => {
    const unknownLabel = settings();
    unknownLabel.label = { classification: 'TOP FICTIONAL', categories: [] };

    const { run: result, profile } = await assembled(unknownLabel);

    assert.notEqual(result.code, 0);
    assert.equal(profile, null);
    assert.match(result.stderr, /TOP FICTIONAL/);
  });

  it("signs a profile as mission authority through PKCS#11, in ecdsa-sha384, which xmlsec1 verifies from the mission authorities' root only", async () => {
    assert.equal((await assembled(settings())).run.code, 0);
    const signed = path.join(work, 'signed.xml');

    const result = await profileTool(['sign', path.join(work, 'profile.xml'), '--key-label', 'mission-authority', '--out', signed], missionToken);

    assert.equal(result.code, 0, result.stderr);
    const signatures = Array.from(new DOMParser().parseFromString(await readFile(signed, 'utf8'), 'application/xml').getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Signature'));
    assert.deepEqual(
      signatures.map((signature) => signature.getAttribute('Id')),
      ['mission-authority'],
    );
    assert.deepEqual(
      Array.from(signatures[0]?.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'SignatureMethod') ?? []).map((method) => method.getAttribute('Algorithm')),
      [ECDSA_SHA384],
    );
    assert.equal(xmlsecVerifies(signed, path.join(work, 'mission-root.pem'), 'mission-authority'), true);
    assert.equal(xmlsecVerifies(signed, path.join(work, 'endorsing-root.pem'), 'mission-authority'), false);
  });

  it('refuses a context value that the national policy does not define', async () => {
    const unknownContext = settings();
    Object.assign((unknownContext.mission as { context: object }).context, { value: 'ATLANTIC 99' }); // SAFETY: the settings' own shape

    const { run: result, profile } = await assembled(unknownContext);

    assert.notEqual(result.code, 0);
    assert.equal(profile, null);
    assert.match(result.stderr, /ATLANTIC 99/);
    assert.match(result.stderr, /Context/);
    assert.match(result.stderr, /DEMO-NATION/);
  });

  it('refuses a release nation that the national policy does not define', async () => {
    const unknownNation = settings();
    Object.assign((unknownNation.mission as { release: object }).release, { nations: ['XFR', 'XZZ'] }); // SAFETY: the settings' own shape

    const { run: result, profile } = await assembled(unknownNation);

    assert.notEqual(result.code, 0);
    assert.equal(profile, null);
    assert.match(result.stderr, /XZZ/);
    assert.match(result.stderr, /Releasable To/);
  });

  // A SPIF changed since its authority published its digest is not the
  // policy the profile designates.
  it('refuses a SPIF whose SHA-256 digest is not the one the settings designate', async () => {
    const otherDigest = settings();
    const [national] = otherDigest.policies as { sha256: string }[]; // SAFETY: the settings' own shape
    Object.assign(national ?? {}, { sha256: '0'.repeat(64) });

    const { run: result, profile } = await assembled(otherDigest);

    assert.notEqual(result.code, 0);
    assert.equal(profile, null);
    assert.match(result.stderr, /national\.spif\.xml/);
    assert.match(result.stderr, new RegExp(NATIONAL.sha256));
  });

  it('refuses settings that designate no governing policy, several, or one policy twice', async () => {
    const noneGoverning = settings();
    noneGoverning.policies = [
      { ...NATIONAL, governing: false },
      { ...ALLIANCE, governing: false },
    ];
    const twoGoverning = settings();
    twoGoverning.policies = [
      { ...NATIONAL, governing: true },
      { ...ALLIANCE, governing: true },
    ];
    const designatedTwice = settings();
    designatedTwice.policies = [
      { ...NATIONAL, governing: true },
      { ...ALLIANCE, governing: false },
      { ...ALLIANCE, governing: false },
    ];

    for (const [given, why] of [
      [noneGoverning, /governing/],
      [twoGoverning, /governing/],
      [designatedTwice, new RegExp(ALLIANCE.oid)],
    ] as const) {
      const { run: result, profile } = await assembled(given);

      assert.notEqual(result.code, 0, `refused for ${String(why)}`);
      assert.equal(profile, null);
      assert.match(result.stderr, why);
    }
  });

  it('refuses a participant or a security officer whose identity issuer it does not list', async () => {
    const unlistedForParticipant = settings();
    const [, xde] = unlistedForParticipant.participants as { identity: object }[]; // SAFETY: the settings' own shape
    Object.assign(xde?.identity ?? {}, { issuer: 'https://idp.unlisted.fictional.test' });
    const unlistedForOfficer = settings();
    const [officer] = unlistedForOfficer.securityOfficers as object[]; // SAFETY: the settings' own shape
    Object.assign(officer ?? {}, { issuer: 'https://idp.unlisted.fictional.test' });

    for (const given of [unlistedForParticipant, unlistedForOfficer]) {
      const { run: result, profile } = await assembled(given);

      assert.notEqual(result.code, 0);
      assert.equal(profile, null);
      assert.match(result.stderr, /https:\/\/idp\.unlisted\.fictional\.test/);
    }
  });

  it('writes the policy digests and key fingerprints it is given in lowercase', async () => {
    const upperCase = settings();
    upperCase.policies = [
      { ...NATIONAL, sha256: NATIONAL.sha256.toUpperCase(), governing: true },
      { ...ALLIANCE, governing: false },
    ];
    const [xfr] = upperCase.participants as { keyAccessGroups: { kas: object[] }[] }[]; // SAFETY: the settings' own shape
    Object.assign(xfr?.keyAccessGroups[0]?.kas[0] ?? {}, { keyFingerprints: [XFR_KAS_KEY.toUpperCase()] });

    const { run: result, profile } = await assembled(upperCase);

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    assert.equal(all(profile, 'Policy')[0]?.getAttribute('sha256'), NATIONAL.sha256);
    assert.equal(all(profile, 'KeyFingerprint')[0]?.getAttribute('sha256'), XFR_KAS_KEY);
  });

  // A participant may trust several roots, given in one file.
  it('keeps every certificate of a trust anchor file', async () => {
    const otherXfrRoot = await authority('Fictional France Second Root', 'P-384');
    await writeFile(path.join(work, 'anchors', 'xfr-roots.pem'), `${xfrRoot.pem}\n${otherXfrRoot.pem}`);
    const twoAnchors = settings();
    const [xfr] = twoAnchors.participants as object[]; // SAFETY: the settings' own shape
    Object.assign(xfr ?? {}, { trustAnchors: ['anchors/xfr-roots.pem'] });

    const { run: result, profile } = await assembled(twoAnchors);

    assert.equal(result.code, 0, result.stderr);
    assert.ok(profile !== null);
    const [participant] = all(profile, 'Participant');
    assert.ok(participant !== undefined);
    assert.deepEqual(
      all(participant, 'TrustAnchor').map((anchor) => anchor.textContent),
      [derOf(xfrRoot.pem), derOf(otherXfrRoot.pem)],
    );
  });
});
