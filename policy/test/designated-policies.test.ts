import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { assembleProfile } from '../src/mission-profile/assemble.ts';
import { type MissionState, readProfileSettings } from '../src/mission-profile/settings.ts';
import { signedProfile } from '../src/mission-profile/signatures.ts';
import type { MissionProfileOptions } from '../src/mission-profile/registry.ts';
import { parseSpif } from '../src/spif/reader.ts';
import { type Authority, authority, bindingSigner, freshAround, issued, NOW, revocationList, type Signer } from './certificates.ts';
import { CLIENT_SECRET, DEMO_ISSUER, type Person, policyServer, relayHeaders } from './client.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { MemoryMissionProfileStore } from './mission-profile-store.ts';
import { throwawayDatabase } from './postgres.ts';
import { signedSpifWithXmlsec } from './xmlsec.ts';

// The policies that a mission profile designates, which the service checks
// against those it loads, at each import and when it starts (ADR 0021), and
// the open missions it gives each person.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'missions');
const POLICY_SERVICE = path.join(import.meta.dirname, '..', 'src', 'main.ts');
const NATIONAL_SPIF = path.join(FIXTURES, 'national.spif.xml');
const ALLIANCE_SPIF = path.join(FIXTURES, 'alliance.spif.xml');
const SECRET = 'fictional-administration-secret';
// Under DEMO-NATION, alice holds RESTRICTED with the context value of the
// mission, NORTHWIND 26; bob holds the national context only.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };
const CLEARANCES = [
  { person: ALICE, categories: ['Context:NORTHWIND 26', 'Releasable To:XFR'] },
  { person: BOB, categories: ['Context:NATIONAL'] },
];

// The portal's call for a person, with the administration secret.
function asAdministrator(person: Person): Record<string, string> {
  return { ...relayHeaders(person), authorization: `Bearer ${SECRET}` };
}

// A policy the profile designates, by the OID and version its SPIF gives and
// the SHA-256 digest of its bytes.
interface Designation {
  oid: string;
  version: string;
  sha256: string;
  governing: boolean;
}

function designationOf(bytes: Uint8Array, governing: boolean): Designation {
  const policy = parseSpif(bytes, 'designated.spif.xml');
  return { oid: policy.oid, version: policy.version, sha256: createHash('sha256').update(bytes).digest('hex'), governing };
}

// What a profile of the tests says of its mission, when not the defaults:
// the Northwind exercise, open from September 2026 to March 2027, whose
// context value is NORTHWIND 26 and whose documents may be released to XFR
// and XDE, under DEMO-NATION, its label RESTRICTED with that context value.
interface ProfileTerms {
  mission?: string;
  version?: number;
  state?: MissionState;
  validity?: { notBefore: string; notAfter: string };
  context?: { tagSet: string; value: string };
  release?: { tagSet: string; nations: string[] };
  label?: { classification: string; categories: { tagSet: string; values: string[] }[] };
}

describe('policies that a mission profile designates', () => {
  let missionAuthority: Signer;
  let endorsingAuthority: Signer;
  let missionRoot: Authority;
  let endorsingRoot: Authority;
  let participantRoot: Authority;
  let lists: string;
  let nationalBytes: Uint8Array;
  let allianceBytes: Uint8Array;
  let seeds: string;
  const servers: FastifyInstance[] = [];
  const folders: string[] = [];

  async function temporaryFolder(prefix: string): Promise<string> {
    const folder = await mkdtemp(path.join(tmpdir(), prefix));
    folders.push(folder);
    return folder;
  }

  before(async () => {
    missionRoot = await authority('Fictional Mission Authorities Root');
    endorsingRoot = await authority('Fictional Accreditation Root');
    missionAuthority = await issued(missionRoot, '0101', { namedCurve: 'P-384' });
    endorsingAuthority = await issued(endorsingRoot, '0201', { namedCurve: 'P-384' });
    participantRoot = await authority('Fictional Participant Root', 'P-384');
    lists = (await Promise.all([missionRoot, endorsingRoot].map((root) => revocationList(root, [], freshAround(NOW))))).join('');
    nationalBytes = await readFile(NATIONAL_SPIF);
    allianceBytes = await readFile(ALLIANCE_SPIF);
    seeds = await temporaryFolder('dcs-mission-seeds-');
    const clearances = CLEARANCES.map(({ person, categories }) => ({
      email: person.email,
      name: person.name,
      subject: person.id,
      policy: 'DEMO-NATION',
      classification: 'RESTRICTED',
      categories,
      validFrom: '2026-01-01T00:00:00Z',
      validUntil: '2036-01-01T00:00:00Z',
    }));
    await writeFile(path.join(seeds, 'missions.json'), JSON.stringify({ clearances }));
  });

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
    await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
  });

  // The service, loading the SPIFs given, by file name, and importing
  // profiles into `store`; its log lines go to `logLines` when given.
  async function service(
    spifs: Record<string, Uint8Array | string>,
    store = new MemoryMissionProfileStore(),
    missionProfiles: Partial<MissionProfileOptions> = {},
    logLines: string[] | null = null,
  ): Promise<FastifyInstance> {
    const folder = await temporaryFolder('dcs-designated-spifs-');
    for (const [file, content] of Object.entries(spifs)) {
      await writeFile(path.join(folder, file), content);
    }
    const server = await policyServer({
      logger: logLines === null ? false : { stream: { write: (line: string) => logLines.push(line) } },
      spifDirectory: folder,
      rollupRule: 'high-water-mark',
      clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: seeds, issuer: DEMO_ISSUER },
      directoryAdministrationSecret: SECRET,
      missionProfiles: {
        store,
        missionAuthorityAnchors: missionRoot.pem,
        endorsingAuthorityAnchors: endorsingRoot.pem,
        revocationLists: lists,
        statusMaxAgeMs: null,
        fetchStatuses: false,
        ...missionProfiles,
      },
      now: (): Date => NOW,
    });
    servers.push(server);
    return server;
  }

  // The SPIFs of the tests, as their authorities issued them.
  function issuedSpifs(): Record<string, Uint8Array> {
    return { 'national.spif.xml': nationalBytes, 'alliance.spif.xml': allianceBytes };
  }

  // A profile signed and endorsed, which designates DEMO-NATION, governing,
  // and DEMO-ALLIANCE, unless told otherwise, and whose label is one of
  // DEMO-NATION, or of the policy of the SPIF given; `altered` changes what
  // the tool assembled before it is signed, as another tool might make it.
  function profile(
    terms: ProfileTerms = {},
    designations: Designation[] = [designationOf(nationalBytes, true), designationOf(allianceBytes, false)],
    labelSpif: Uint8Array = nationalBytes,
    altered: (assembled: string) => string = (assembled) => assembled,
  ): string {
    const settings = readProfileSettings({
      mission: {
        id: terms.mission ?? 'northwind',
        name: 'Fictional Northwind exercise',
        version: terms.version ?? 1,
        state: terms.state ?? 'open',
        validity: terms.validity ?? { notBefore: '2026-09-01T00:00:00Z', notAfter: '2027-03-31T23:59:59Z' },
        context: terms.context ?? { tagSet: 'Context', value: 'NORTHWIND 26' },
        release: terms.release ?? { tagSet: 'Releasable To', nations: ['XFR', 'XDE'] },
      },
      policies: designations,
      issuers: [{ issuer: 'https://idp.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } }],
      securityOfficers: [{ issuer: 'https://idp.fictional.test', subject: 'officer-0001' }],
      participants: [
        {
          id: 'xfr',
          name: 'Fictional France',
          entry: '2026-09-01T00:00:00Z',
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
      label: terms.label ?? { classification: 'RESTRICTED', categories: [{ tagSet: 'Context', values: ['NORTHWIND 26'] }] },
    });
    const labelPolicy = parseSpif(labelSpif, 'label.spif.xml');
    const unsigned = altered(assembleProfile(settings, new Map([['participant-root.pem', [participantRoot.certificate.toString('base64')]]]), labelPolicy, NOW));
    const signed = signedProfile(unsigned, 'mission authority', bindingSigner(missionAuthority), []);
    return signedProfile(signed, 'endorsing authority', bindingSigner(endorsingAuthority), []);
  }

  async function imported(server: FastifyInstance, xml: string): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await server.inject({ method: 'POST', url: '/missions/profiles', headers: asAdministrator(ALICE), payload: { profile: xml } });
    return { status: response.statusCode, body: response.json() };
  }

  async function missionsOf(server: FastifyInstance, person: Person): Promise<unknown> {
    const response = await server.inject({ method: 'GET', url: '/missions', headers: relayHeaders(person) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }

  const NORTHWIND = {
    id: 'northwind',
    name: 'Fictional Northwind exercise',
    policy: 'DEMO-NATION',
    context: { tagSet: 'Context', value: 'NORTHWIND 26' },
    release: { tagSet: 'Releasable To', nations: ['XFR', 'XDE'] },
  };

  it('gives each person, after an import, the open missions whose context value their clearance holds, with the nations their documents may be released to', async () => {
    const server = await service(issuedSpifs());
    assert.deepEqual(await missionsOf(server, ALICE), { missions: [] });

    const { status, body } = await imported(server, profile());

    assert.equal(status, 201, JSON.stringify(body));
    assert.deepEqual(await missionsOf(server, ALICE), { missions: [NORTHWIND] });
    assert.deepEqual(await missionsOf(server, BOB), { missions: [] });
  });

  // Release policies are loaded too: a profile may designate none that the
  // service does not load.
  it('refuses, with the reason, a profile that designates a policy the service does not load, or loads with another version or another digest', async () => {
    const server = await service(issuedSpifs());
    const national = designationOf(nationalBytes, true);
    const alliance = designationOf(allianceBytes, false);
    const unknown = { oid: '2.25.307322410281139245207613916398536426919', version: '1', sha256: 'c3'.repeat(32), governing: false };

    const refusals = [];
    for (const designations of [
      [{ ...unknown, governing: true }, alliance],
      [national, unknown],
      [{ ...national, version: '2' }, alliance],
      [national, { ...alliance, sha256: 'ab'.repeat(32) }],
    ]) {
      refusals.push(await imported(server, profile({}, designations)));
    }

    assert.deepEqual(
      refusals.map(({ status }) => status),
      [422, 422, 422, 422],
    );
    assert.deepEqual(
      refusals.map(({ body }) => body.error),
      [
        'The policy 2.25.307322410281139245207613916398536426919, version 1, that the profile designates is not loaded',
        'The policy 2.25.307322410281139245207613916398536426919, version 1, that the profile designates is not loaded',
        'The policy DEMO-NATION (2.25.143208112468129358745121396417640823221) is loaded with version 3, where the profile designates version 2',
        `The policy DEMO-ALLIANCE (2.25.262009453715340211736487108547298361412), version 7, is loaded from a SPIF whose SHA-256 digest is f4430e6f09ab837513e7d78a0d8f8ad72bf915b376e00c53406f930e1c4c83e1, where the profile designates ${'ab'.repeat(32)}`,
      ],
    );
    assert.deepEqual(await missionsOf(server, ALICE), { missions: [] });
  });

  // A variant of the national policy, whose authority marked SOUTHERN CROSS
  // 27 and XES obsolete, and added an informative tag set.
  function nationalVariant(): Uint8Array {
    const variant = new TextDecoder()
      .decode(nationalBytes)
      .replace('<spif:tagCategory name="SOUTHERN CROSS 27" lacv="3"/>', '<spif:tagCategory name="SOUTHERN CROSS 27" lacv="3" obsolete="true"/>')
      .replace('<spif:tagCategory name="XES" lacv="4"/>', '<spif:tagCategory name="XES" lacv="4" obsolete="true"/>')
      .replace(
        '</spif:securityCategoryTagSets>',
        `<spif:securityCategoryTagSet name="Notes" id="2.25.143208112468129358745121396417640823221.3">
      <spif:securityCategoryTag name="Notes" tagType="tagType7" tag7Encoding="bitSetAttributes">
        <spif:tagCategory name="EXERCISE" lacv="1"/>
      </spif:securityCategoryTag>
    </spif:securityCategoryTagSet>
  </spif:securityCategoryTagSets>`,
      );
    return new TextEncoder().encode(variant);
  }

  // A mission's context value and its release nations grant access under the
  // governing policy: none may be missing from it, obsolete, or informative.
  it('refuses a context value or a release nation that the governing policy does not define, marks obsolete, or holds in an informative tag set', async () => {
    const variant = nationalVariant();
    const server = await service({ 'national.spif.xml': variant, 'alliance.spif.xml': allianceBytes });
    const designations = [designationOf(variant, true), designationOf(allianceBytes, false)];

    const refusals = [];
    for (const terms of [
      { context: { tagSet: 'Context', value: 'EASTERN SHIELD 28' } },
      { context: { tagSet: 'Mission', value: 'NORTHWIND 26' } },
      { context: { tagSet: 'Context', value: 'SOUTHERN CROSS 27' } },
      { context: { tagSet: 'Notes', value: 'EXERCISE' } },
      { release: { tagSet: 'Releasable To', nations: ['XFR', 'XPT'] } },
      { release: { tagSet: 'Releasable To', nations: ['XES'] } },
      { release: { tagSet: 'Notes', nations: ['EXERCISE'] } },
      { release: { tagSet: 'Nations', nations: [] } },
    ]) {
      refusals.push(await imported(server, profile(terms, designations)));
    }

    assert.deepEqual(
      refusals.map(({ status, body }) => [status, body.error]),
      [
        [422, "The mission's context value EASTERN SHIELD 28 is not a category of Context in the governing policy DEMO-NATION"],
        [422, "The mission's context value NORTHWIND 26 is not a category of Mission in the governing policy DEMO-NATION"],
        [422, "The mission's context value SOUTHERN CROSS 27 is an obsolete category of Context in the governing policy DEMO-NATION"],
        [422, "The mission's context value EXERCISE is a category of Notes, an informative tag set of the governing policy DEMO-NATION"],
        [422, 'The release nation XPT is not a category of Releasable To in the governing policy DEMO-NATION'],
        [422, 'The release nation XES is an obsolete category of Releasable To in the governing policy DEMO-NATION'],
        [422, 'The release nation EXERCISE is a category of Notes, an informative tag set of the governing policy DEMO-NATION'],
        [422, 'The release tag set Nations is not a tag set of the governing policy DEMO-NATION that grants access'],
      ],
    );
    assert.equal((await imported(server, profile({}, designations))).status, 201);
  });

  // Clearances name their categories as the SPIF does, for OpenTDF, which
  // matches names exactly: so does the policy service, of a mission.
  it("names the mission's context value and release nations as the governing policy's SPIF names them", async () => {
    const server = await service(issuedSpifs());

    const { status, body } = await imported(server, profile({ context: { tagSet: 'context', value: 'northwind 26' }, release: { tagSet: 'releasable to', nations: ['xfr', 'xde'] } }));

    assert.equal(status, 201, JSON.stringify(body));
    assert.deepEqual(await missionsOf(server, ALICE), { missions: [NORTHWIND] });
  });

  // The profile is handled at its own sensitivity, which the governing
  // policy decides: under the variant, SOUTHERN CROSS 27 is obsolete.
  it("refuses a profile whose own label is not a valid label of the governing policy", async () => {
    const variant = nationalVariant();
    const server = await service({ 'national.spif.xml': variant, 'alliance.spif.xml': allianceBytes });
    const designations = [designationOf(variant, true), designationOf(allianceBytes, false)];

    const otherPolicy = await imported(server, profile({ label: { classification: 'ALLIANCE UNCLASSIFIED', categories: [] } }, designations, allianceBytes));
    const obsolete = await imported(server, profile({ label: { classification: 'RESTRICTED', categories: [{ tagSet: 'Context', values: ['SOUTHERN CROSS 27'] }] } }, designations));

    assert.deepEqual([otherPolicy.status, otherPolicy.body.error], [422, "The profile's label is a label of DEMO-ALLIANCE, not of the governing policy DEMO-NATION"]);
    assert.equal(obsolete.status, 422);
    assert.match(String(obsolete.body.error), /^The profile's label is not a valid label of the governing policy DEMO-NATION: .*SOUTHERN CROSS 27/);
  });

  // A mission whose dates have passed keeps its context value, and the
  // documents labelled with it, until its mission authority closes it.
  it('refuses the context value of another mission that is not closed, without naming that mission, until it is closed', async () => {
    const server = await service(issuedSpifs());
    const past = { notBefore: '2026-06-01T00:00:00Z', notAfter: '2026-08-31T23:59:59Z' };
    assert.equal((await imported(server, profile({ mission: 'first-exercise', validity: past }))).status, 201);

    const taken = await imported(server, profile({ mission: 'second-exercise' }));
    const nextVersion = await imported(server, profile({ mission: 'first-exercise', version: 2, validity: past }));
    const closure = await imported(server, profile({ mission: 'first-exercise', version: 3, validity: past, state: 'closed' }));
    const freed = await imported(server, profile({ mission: 'second-exercise' }));

    assert.deepEqual(
      [taken.status, taken.body.error],
      [422, 'Another mission that is not closed has the context value NORTHWIND 26 of Context in the governing policy DEMO-NATION'],
    );
    assert.deepEqual([nextVersion.status, closure.status, freed.status], [201, 201, 201]);
    assert.deepEqual(await missionsOf(server, ALICE), { missions: [{ ...NORTHWIND, id: 'second-exercise' }] });
  });

  it('gives a person only the missions open now: their profile in force says so, and the time is within its validity', async () => {
    const cases: [string, ProfileTerms][] = [
      ['ended a second ago', { validity: { notBefore: '2026-06-01T00:00:00Z', notAfter: '2026-09-28T08:59:59Z' } }],
      ['to begin in a second', { validity: { notBefore: '2026-09-28T09:00:01Z', notAfter: '2027-03-31T23:59:59Z' } }],
      ['closed', { state: 'closed' }],
    ];

    const listed = [];
    for (const [kind, terms] of cases) {
      const server = await service(issuedSpifs());
      assert.equal((await imported(server, profile(terms))).status, 201, kind);
      listed.push([kind, await missionsOf(server, ALICE)]);
    }

    assert.deepEqual(
      listed,
      cases.map(([kind]) => [kind, { missions: [] }]),
    );
  });

  // A mission's context value is a category of the national policy: no
  // attribute is provisioned for the mission itself (ADR 0021).
  it('handles a label with the context value of a mission as any label of the national policy, and provisions nothing for the mission', async () => {
    const settings = JSON.stringify({ policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' }, attributeNamespace: 'demo-nation.dcs.test' });
    const server = await service({ ...issuedSpifs(), 'national.spif.json': settings });
    const asClient = relayHeaders(ALICE);
    const opentdfState = async (): Promise<string> => (await server.inject({ method: 'GET', url: '/policies/DEMO-NATION/opentdf', headers: asClient })).body;
    const before = await opentdfState();

    assert.equal((await imported(server, profile())).status, 201);
    const validation = await server.inject({ method: 'POST', url: '/policies/DEMO-NATION/labels/validate', headers: asClient, payload: { classification: 'RESTRICTED', categories: [{ tagSet: 'Context', values: ['NORTHWIND 26'] }] } });
    const marking = await server.inject({ method: 'POST', url: '/policies/DEMO-NATION/labels/adatp4774', headers: asClient, payload: { code: 'DEMO-NATION:2/1.2' } });
    const attributes = await server.inject({ method: 'POST', url: '/policies/DEMO-NATION/labels/attributes', headers: asClient, payload: { code: 'DEMO-NATION:2/1.2' } });

    assert.equal(validation.json().valid, true);
    assert.equal(marking.statusCode, 200, marking.body);
    assert.match(marking.json().xml, /NORTHWIND 26/);
    assert.deepEqual(attributes.json(), {
      attributes: ['https://demo-nation.dcs.test/attr/classification/value/restricted', 'https://demo-nation.dcs.test/attr/context/value/northwind-26'],
    });
    assert.equal(await opentdfState(), before);
  });

  // A profile designates a policy by its OID.
  it('does not start with two SPIFs of one OID', async () => {
    const copy = new TextDecoder().decode(nationalBytes).replace('name="DEMO-NATION"', 'name="DEMO-NATION-COPY"');

    await assert.rejects(service({ 'national.spif.xml': nationalBytes, 'other.spif.xml': copy }), (error: unknown) => {
      assert.match(String(error), /other\.spif\.xml: policy DEMO-NATION-COPY has the OID 2\.25\.143208112468129358745121396417640823221, which policy DEMO-NATION of national\.spif\.xml has already/);
      return true;
    });
  });

  it('reads a SPIF that gives no version as version 1, the default of the SPIF schema', async () => {
    const versionless = new TextEncoder().encode(new TextDecoder().decode(nationalBytes).replace(' version="3"', ''));
    const server = await service({ 'national.spif.xml': versionless, 'alliance.spif.xml': allianceBytes });

    const { status, body } = await imported(server, profile({}, [{ ...designationOf(versionless, true), version: '1' }, designationOf(allianceBytes, false)]));

    assert.equal(status, 201, JSON.stringify(body));
  });

  // The policies are checked again when the service starts, as signatures
  // are: a new version of the national policy leaves its missions without a
  // profile in force, until their authorities issue a profile that
  // designates it.
  it('leaves a mission without a profile in force once the service starts with another version of a policy its profile designates, and shows why to an administrator whose clearance allows its label', async () => {
    const store = new MemoryMissionProfileStore();
    assert.equal((await imported(await service(issuedSpifs(), store), profile())).status, 201);
    const fourth = new TextEncoder().encode(new TextDecoder().decode(nationalBytes).replace(' version="3"', ' version="4"'));

    const restarted = await service({ 'national.spif.xml': fourth, 'alliance.spif.xml': allianceBytes }, store);
    const profilesOf = async (person: Person): Promise<unknown> => (await restarted.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(person) })).json();

    assert.deepEqual(await profilesOf(ALICE), {
      profiles: [],
      withoutProfile: [{ mission: 'northwind', version: 1, reason: 'The policy DEMO-NATION (2.25.143208112468129358745121396417640823221) is loaded with version 4, where the profile designates version 3' }],
      hidden: 0,
    });
    assert.deepEqual(await profilesOf(BOB), { profiles: [], withoutProfile: [], hidden: 1 });
    assert.deepEqual(await missionsOf(restarted, ALICE), { missions: [] });

    const reissued = await imported(restarted, profile({ version: 2 }, [designationOf(fourth, true), designationOf(allianceBytes, false)]));

    assert.equal(reissued.status, 201, JSON.stringify(reissued.body));
    assert.deepEqual(await missionsOf(restarted, ALICE), { missions: [NORTHWIND] });
    assert.deepEqual(((await profilesOf(ALICE)) as { withoutProfile: unknown }).withoutProfile, []); // SAFETY: the answer's shape asserted above
  });

  // The label of the profile decides who may read why: under a policy the
  // service no longer loads, nobody may, and the log alone says it.
  it('leaves a mission without a profile in force once the service starts without a policy its profile designates, and gives the reason where it may', async () => {
    const store = new MemoryMissionProfileStore();
    assert.equal((await imported(await service(issuedSpifs(), store), profile())).status, 201);
    const otherOid = new TextDecoder()
      .decode(nationalBytes)
      .replace('name="DEMO-NATION" id="2.25.143208112468129358745121396417640823221"', 'name="DEMO-NATION" id="2.25.143208112468129358745121396417640823222"');
    const logLines: string[] = [];

    const withoutAlliance = await service({ 'national.spif.xml': nationalBytes }, store);
    const withAnotherOid = await service({ 'national.spif.xml': otherOid, 'alliance.spif.xml': allianceBytes }, store, {}, logLines);
    const profilesOf = async (server: FastifyInstance): Promise<unknown> => (await server.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(ALICE) })).json();

    assert.deepEqual(await profilesOf(withoutAlliance), {
      profiles: [],
      withoutProfile: [{ mission: 'northwind', version: 1, reason: 'The policy 2.25.262009453715340211736487108547298361412, version 7, that the profile designates is not loaded' }],
      hidden: 0,
    });
    assert.deepEqual(await profilesOf(withAnotherOid), { profiles: [], withoutProfile: [], hidden: 1 });
    const warning = logLines.map((line) => JSON.parse(line) as Record<string, unknown>).find((entry) => entry.mission === 'northwind');
    assert.equal(warning?.reason, 'The policy 2.25.143208112468129358745121396417640823221, version 3, that the profile designates is not loaded');
  });

  // A version stored before the service read the mission's terms may give
  // none: it claims no context value, and stops no other import.
  it('imports a profile while the service holds, of another mission, a version that does not give its terms', async () => {
    const store = new MemoryMissionProfileStore();
    const withoutRelease = profile({ mission: 'southwind' }, undefined, undefined, (xml) => xml.replace(/<Release[\s\S]*?<\/Release>/, ''));
    await store.add({ mission: 'southwind', version: 1, profile: withoutRelease, importedAt: NOW, importedBy: null });
    const server = await service(issuedSpifs(), store);

    const { status, body } = await imported(server, profile());
    const profiles = await server.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(ALICE) });

    assert.equal(status, 201, JSON.stringify(body));
    assert.deepEqual(
      (profiles.json() as { withoutProfile: unknown }).withoutProfile, // SAFETY: the answer's shape, which other tests assert whole
      [{ mission: 'southwind', version: 1, reason: "The profile does not give its mission's context value, release nations and validity" }],
    );
  });

  // The tool assembles neither, but another tool might.
  it('refuses a profile that designates no governing policy, or several, or holds no label that can be read', async () => {
    const server = await service(issuedSpifs());

    const refusals = [];
    for (const altered of [
      (xml: string): string => xml.replace('governing="true"', 'governing="false"'),
      (xml: string): string => xml.replace('governing="false"', 'governing="true"'),
      (xml: string): string => xml.replace(/<Label>[\s\S]*<\/Label>/, '<Label><Unreadable/></Label>'),
    ]) {
      const { status, body } = await imported(server, profile({}, undefined, undefined, altered));
      refusals.push([status, body.error]);
    }

    assert.deepEqual(refusals, [
      [422, 'The profile must designate exactly one governing policy'],
      [422, 'The profile must designate exactly one governing policy'],
      [422, 'The profile holds no ADatP-4774 label that can be read'],
    ]);
  });

  describe('signed SPIFs', () => {
    let policyRoot: Authority;
    let policyAuthority: Signer;
    let policyLists: string;

    before(async () => {
      policyRoot = await authority('Fictional Policy Authorities Root', 'P-384');
      policyAuthority = await issued(policyRoot, '0301', { namedCurve: 'P-384' });
      policyLists = await revocationList(policyRoot, [], freshAround(NOW));
    });

    // The service, loading DEMO-NATION's SPIF as given beside DEMO-ALLIANCE's,
    // with the anchor of the policy authorities, unless told otherwise, and
    // the answer to the import of a profile that designates both.
    async function importedWith(nationalSpif: Uint8Array, missionProfiles: Partial<MissionProfileOptions> = { policyAuthorityAnchors: policyRoot.pem }): Promise<{ status: number; body: Record<string, unknown> }> {
      const server = await service({ 'national.spif.xml': nationalSpif, 'alliance.spif.xml': allianceBytes }, new MemoryMissionProfileStore(), { revocationLists: `${lists}${policyLists}`, ...missionProfiles });
      return imported(server, profile({}, [designationOf(nationalSpif, true), designationOf(allianceBytes, false)]));
    }

    function signed(template: string, by: Signer = policyAuthority): Promise<Uint8Array> {
      return signedSpifWithXmlsec(template, by);
    }

    it('imports a profile that designates a SPIF signed over its whole by a policy authority, wherever the signature sits in the SPIF', async () => {
      for (const placement of ['extensions', 'end'] as const) {
        const { status, body } = await importedWith(await signed(spifTemplate(nationalBytes, { placement })));

        assert.equal(status, 201, `${placement}: ${JSON.stringify(body)}`);
      }
    });

    it('does not start with trust anchors of policy authorities that hold no certificate', async () => {
      await assert.rejects(service(issuedSpifs(), new MemoryMissionProfileStore(), { policyAuthorityAnchors: 'not a certificate' }), /The trust anchors of the policy authorities hold no certificate/);
    });

    it('refuses a profile that designates a signed SPIF when the service has no trust anchors of policy authorities', async () => {
      const { status, body } = await importedWith(await signed(spifTemplate(nationalBytes)), {});

      assert.deepEqual([status, body.error], [422, 'The SPIF of DEMO-NATION, national.spif.xml, is signed, and the service has no trust anchors of policy authorities to verify it with']);
    });

    // The certificate is checked when the policy authority says it created
    // the SPIF, which its signature covers; its status, now.
    it("checks the certificate of a SPIF's signer at the SPIF's creation date, and its status now", async () => {
      const validThen = await issued(policyRoot, '0303', { namedCurve: 'P-384', notBefore: new Date('2026-12-01T00:00:00Z'), notAfter: new Date('2026-12-31T00:00:00Z') });
      const expiredThen = await issued(policyRoot, '0304', { namedCurve: 'P-384', notBefore: new Date('2026-08-01T00:00:00Z'), notAfter: new Date('2026-11-30T00:00:00Z') });

      const createdWhileValid = await importedWith(await signed(spifTemplate(nationalBytes), validThen));
      const createdAfterExpiry = await importedWith(await signed(spifTemplate(nationalBytes), expiredThen));
      const revoked = await importedWith(await signed(spifTemplate(nationalBytes)), {
        policyAuthorityAnchors: policyRoot.pem,
        revocationLists: `${lists}${await revocationList(policyRoot, [policyAuthority.serialNumber], freshAround(NOW))}`,
      });

      assert.equal(createdWhileValid.status, 201, JSON.stringify(createdWhileValid.body));
      assert.deepEqual(
        [createdAfterExpiry, revoked].map(({ status, body }) => [status, body.error]),
        [
          [422, "The signature of the SPIF of DEMO-NATION, national.spif.xml, is not trusted: The signature was made outside its certificate's validity"],
          [422, 'The signature of the SPIF of DEMO-NATION, national.spif.xml, is not trusted: The signing certificate was revoked'],
        ],
      );
    });

    it('refuses, with the reason, a SPIF whose signature does not hold, is not trusted, or is not one over the whole SPIF with its certificate and algorithms of Version 2', async () => {
      // Canonical XML 1.1, which the service does not apply, and ecdsa-sha1,
      // which Version 2's tables do not list.
      const C14N_11 = 'http://www.w3.org/2006/12/xml-c14n11';
      const ECDSA_SHA1 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha1';
      const otherRoot = await authority('Fictional Other Root', 'P-384');
      const stranger = await issued(otherRoot, '0901', { namedCurve: 'P-384' });
      const whole = await signed(spifTemplate(nationalBytes));
      const signature = /<ds:Signature[\s\S]*<\/ds:Signature>/.exec(new TextDecoder().decode(whole))?.[0] ?? '';
      const undated = new TextEncoder().encode(new TextDecoder().decode(nationalBytes).replace('creationDate="20261215120000Z"', 'creationDate="mid-December"'));
      const spifs: [string, Uint8Array][] = [
        ['altered', new TextEncoder().encode(new TextDecoder().decode(whole).replace('name="XIT"', 'name="XPT"'))],
        ['untrusted', await signed(spifTemplate(nationalBytes), stranger)],
        ['partial', await signed(spifTemplate(nationalBytes, { reference: '#classifications' }))],
        ['c14n 1.1', await signed(spifTemplate(nationalBytes, { canonicalization: C14N_11 }))],
        ['c14n 1.1 transform', await signed(spifTemplate(nationalBytes, { transform: C14N_11 }))],
        ['ecdsa-sha1', await signed(spifTemplate(nationalBytes, { method: ECDSA_SHA1 }))],
        // xml-crypto takes the first method in the signature, wherever it is.
        ['decoy method', await signed(spifTemplate(nationalBytes, { object: `<ds:SignatureMethod Algorithm="${ECDSA_SHA1}"/>` }))],
        ['sha1', await signed(spifTemplate(nationalBytes, { digest: 'http://www.w3.org/2000/09/xmldsig#sha1' }))],
        ['no certificate', await signed(spifTemplate(nationalBytes, { certificate: false }))],
        ['two signatures', new TextEncoder().encode(new TextDecoder().decode(whole).replace('</spif:SPIF>', `${signature}</spif:SPIF>`))],
        ['undated', await signed(spifTemplate(undated))],
      ];

      const refusals = [];
      for (const [kind, spif] of spifs) {
        const { status, body } = await importedWith(spif);
        refusals.push([kind, status, body.error]);
      }

      const of = 'The signature of the SPIF of DEMO-NATION, national.spif.xml,';
      assert.deepEqual(refusals, [
        ['altered', 422, `${of} does not hold`],
        ['untrusted', 422, `${of} is not trusted: The signing certificate is not trusted`],
        ['partial', 422, `${of} must reference the whole SPIF, and nothing else`],
        ['c14n 1.1', 422, `${of} uses a canonicalization method that the service does not apply: ${C14N_11}`],
        ['c14n 1.1 transform', 422, `${of} uses a transform that the service does not apply: ${C14N_11}`],
        ['ecdsa-sha1', 422, `${of} uses a signature algorithm that ADatP-4778.2 Version 2 does not list: ${ECDSA_SHA1}`],
        ['decoy method', 422, `${of} uses a signature algorithm that ADatP-4778.2 Version 2 does not list: ${ECDSA_SHA1}`],
        ['sha1', 422, `${of} uses a digest algorithm that ADatP-4778.2 Version 2 does not list: http://www.w3.org/2000/09/xmldsig#sha1`],
        ['no certificate', 422, `${of} carries no certificate`],
        ['two signatures', 422, 'The SPIF of DEMO-NATION, national.spif.xml, holds several signatures, where one over the whole SPIF is accepted'],
        ['undated', 422, 'The SPIF of DEMO-NATION, national.spif.xml, is signed, and gives no creation date that reads as a time'],
      ]);
    });

    // The settings reach the import: without the anchors, the profile would
    // be refused. The service runs as its image runs it, on the real clock.
    it('imports, as its image starts it, a profile that designates a SPIF whose policy authority POLICY_AUTHORITY_TRUST_ANCHORS trusts', async () => {
      const database = await throwawayDatabase();
      const today = freshAround(new Date());
      const spifs = await temporaryFolder('dcs-started-spifs-');
      const spif = await signed(spifTemplate(nationalBytes));
      await writeFile(path.join(spifs, 'national.spif.xml'), spif);
      await writeFile(path.join(spifs, 'alliance.spif.xml'), allianceBytes);
      const base64 = (text: string): string => Buffer.from(text).toString('base64');
      const todayLists = await Promise.all([missionRoot, endorsingRoot, policyRoot].map((root) => revocationList(root, [], today)));
      const service = await listeningService({
        POLICY_CLIENT_SECRET: CLIENT_SECRET,
        SPIF_DIR: spifs,
        ROLLUP_RULE: 'high-water-mark',
        DIRECTORY_DB_HOST: database.directory.host,
        DIRECTORY_DB_PORT: String(database.directory.port),
        DIRECTORY_DB_NAME: database.directory.database,
        DIRECTORY_DB_USER: database.directory.user,
        DIRECTORY_DB_PASSWORD: database.directory.password,
        DIRECTORY_ISSUER: DEMO_ISSUER,
        DIRECTORY_ADMINISTRATION_SECRET: SECRET,
        MISSION_AUTHORITY_TRUST_ANCHORS: base64(missionRoot.pem),
        ENDORSING_AUTHORITY_TRUST_ANCHORS: base64(endorsingRoot.pem),
        POLICY_AUTHORITY_TRUST_ANCHORS: base64(policyRoot.pem),
        MISSION_REVOCATION_LISTS: base64(todayLists.join('')),
        BINDING_STATUS_FETCH: 'false',
        PORT: '0',
      });
      try {
        const response = await fetch(`${service.url}/missions/profiles`, {
          method: 'POST',
          headers: { ...asAdministrator(ALICE), 'content-type': 'application/json' },
          body: JSON.stringify({ profile: profile({}, [designationOf(spif, true), designationOf(allianceBytes, false)]) }),
        });

        assert.equal(response.status, 201, await response.text());
      } finally {
        await service.stop();
        await database.stop();
      }
    });

    it('leaves a mission without a profile in force once the service starts without the anchor that its SPIF signature leads to, and shows why', async () => {
      const store = new MemoryMissionProfileStore();
      const spif = await signed(spifTemplate(nationalBytes));
      const spifs = { 'national.spif.xml': spif, 'alliance.spif.xml': allianceBytes };
      const withAnchor = await service(spifs, store, { policyAuthorityAnchors: policyRoot.pem, revocationLists: `${lists}${policyLists}` });
      assert.equal((await imported(withAnchor, profile({}, [designationOf(spif, true), designationOf(allianceBytes, false)]))).status, 201);

      const restarted = await service(spifs, store, { revocationLists: `${lists}${policyLists}` });
      const answer = await restarted.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(ALICE) });

      assert.deepEqual(answer.json(), {
        profiles: [],
        withoutProfile: [{ mission: 'northwind', version: 1, reason: 'The SPIF of DEMO-NATION, national.spif.xml, is signed, and the service has no trust anchors of policy authorities to verify it with' }],
        hidden: 0,
      });
    });

    // Its signature covers the whole SPIF but itself: an extension that
    // stands in it would be read unsigned, against the settings beside.
    it('reads nothing of a signed SPIF from inside its signature', async () => {
      const spif = new TextDecoder()
        .decode(await signed(spifTemplate(nationalBytes)))
        .replace('</ds:Signature>', '<ds:Object><dcs:attributeNamespace xmlns:dcs="urn:linagora:dcs:spif:1" name="unsigned.example"/></ds:Object></ds:Signature>');
      const settings = JSON.stringify({ policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' }, attributeNamespace: 'demo-nation.dcs.test' });
      const bytes = new TextEncoder().encode(spif);
      const server = await service({ 'national.spif.xml': bytes, 'national.spif.json': settings, 'alliance.spif.xml': allianceBytes }, new MemoryMissionProfileStore(), {
        policyAuthorityAnchors: policyRoot.pem,
        revocationLists: `${lists}${policyLists}`,
      });

      const { status, body } = await imported(server, profile({}, [designationOf(bytes, true), designationOf(allianceBytes, false)]));
      const state = await server.inject({ method: 'GET', url: '/policies/DEMO-NATION/opentdf', headers: relayHeaders(ALICE) });

      assert.equal(status, 201, JSON.stringify(body));
      assert.equal(state.statusCode, 200, state.body);
      assert.match(state.body, /demo-nation\.dcs\.test/);
      assert.doesNotMatch(state.body, /unsigned\.example/);
    });
  });
});

// The policy service started as its image starts it, with these settings
// alone, once it listens; it is stopped by the test.
async function listeningService(settings: Record<string, string>): Promise<{ url: string; stop: () => Promise<void> }> {
  const child = spawn(process.execPath, [POLICY_SERVICE], { env: settings, stdio: ['ignore', 'pipe', 'pipe'] });
  let errors = '';
  child.stderr.on('data', (chunk: Buffer) => {
    errors += chunk.toString();
  });
  const exited = once(child, 'exit');
  const stop = async (): Promise<void> => {
    if (child.exitCode === null) {
      child.kill('SIGTERM');
      await exited;
    }
  };
  try {
    for await (const line of createInterface({ input: child.stdout })) {
      const port = /Server listening at http:\/\/[^:]+:(\d+)/.exec(line)?.[1];
      if (port !== undefined) {
        return { url: `http://127.0.0.1:${port}`, stop };
      }
    }
    throw new Error(`The policy service ended before it listened: ${errors}`);
  } catch (error: unknown) {
    await stop();
    throw error;
  }
}

// A signature template in a SPIF, which xmlsec1 fills: by default an
// enveloped signature over the whole SPIF, in ecdsa-sha384 with SHA-384,
// canonicalized in exclusive XML canonicalization, in the SPIF's extensions,
// with an empty X509Data for the signer's certificate.
interface SignatureTemplate {
  placement?: 'extensions' | 'end';
  reference?: '' | '#classifications';
  canonicalization?: string;
  transform?: string;
  method?: string;
  digest?: string;
  certificate?: boolean;
  // What an Object of the signature holds, after its key information.
  object?: string;
}

const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';

function spifTemplate(
  bytes: Uint8Array,
  {
    placement = 'extensions',
    reference = '',
    canonicalization = EXCLUSIVE_C14N,
    transform = EXCLUSIVE_C14N,
    method = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384',
    digest = 'http://www.w3.org/2001/04/xmldsig-more#sha384',
    certificate = true,
    object,
  }: SignatureTemplate = {},
): string {
  const signature =
    '<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#"><ds:SignedInfo>' +
    `<ds:CanonicalizationMethod Algorithm="${canonicalization}"/><ds:SignatureMethod Algorithm="${method}"/>` +
    `<ds:Reference URI="${reference}"><ds:Transforms><ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"/><ds:Transform Algorithm="${transform}"/></ds:Transforms>` +
    `<ds:DigestMethod Algorithm="${digest}"/><ds:DigestValue/></ds:Reference></ds:SignedInfo><ds:SignatureValue/>${certificate ? '<ds:KeyInfo><ds:X509Data/></ds:KeyInfo>' : ''}` +
    `${object === undefined ? '' : `<ds:Object>${object}</ds:Object>`}</ds:Signature>`;
  const spif = new TextDecoder().decode(bytes).replace('<spif:securityClassifications>', reference === '' ? '<spif:securityClassifications>' : '<spif:securityClassifications Id="classifications">');
  return spif.replace('</spif:SPIF>', placement === 'end' ? `${signature}\n</spif:SPIF>` : `<spif:extensions>${signature}</spif:extensions>\n</spif:SPIF>`);
}
