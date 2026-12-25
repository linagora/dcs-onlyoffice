import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import type { LabelSyntax } from '../src/bound-labels.ts';
import { assembleProfile } from '../src/mission-profile/assemble.ts';
import type { MissionProfileOptions } from '../src/mission-profile/registry.ts';
import type { PolicyServerOptions } from '../src/server.ts';
import { type MissionState, readProfileSettings } from '../src/mission-profile/settings.ts';
import { signedProfile } from '../src/mission-profile/signatures.ts';
import { parseSpif } from '../src/spif/reader.ts';
import { type Authority, authority, bindingSigner, freshAround, issued, NOW, revocationList, type Signer } from './certificates.ts';
import { DEMO_ISSUER, type Person, policyServer, relayHeaders } from './client.ts';
import { MemoryClearanceStore } from './clearance-store.ts';
import { MemoryMissionProfileStore } from './mission-profile-store.ts';

// What the tests of missions share: the SPIFs of a national policy and of an
// alliance's, the authorities that sign and endorse profiles, and a policy
// service that loads the SPIFs given and imports profiles.

const FIXTURES = path.join(import.meta.dirname, 'fixtures', 'missions');
const NATIONAL_SPIF = path.join(FIXTURES, 'national.spif.xml');
const ALLIANCE_SPIF = path.join(FIXTURES, 'alliance.spif.xml');
export const ADMINISTRATION_SECRET = 'fictional-administration-secret';

export const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
export const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };

// The portal's call for a person, with the administration secret.
export function asAdministrator(person: Person): Record<string, string> {
  return { ...relayHeaders(person), authorization: `Bearer ${ADMINISTRATION_SECRET}` };
}

// A policy the profile designates, by the OID and version its SPIF gives and
// the SHA-256 digest of its bytes.
export interface Designation {
  oid: string;
  version: string;
  sha256: string;
  governing: boolean;
}

export function designationOf(bytes: Uint8Array, governing: boolean): Designation {
  const policy = parseSpif(bytes, 'designated.spif.xml');
  return { oid: policy.oid, version: policy.version, sha256: createHash('sha256').update(bytes).digest('hex'), governing };
}

// What a profile of the tests says of its mission, when not the defaults:
// the Northwind exercise, open from September 2026 to March 2027, whose
// context value is NORTHWIND 26 and whose documents may be released to XFR
// and XDE, under DEMO-NATION, its label RESTRICTED with that context value,
// and the labels it binds in XML.
export interface ProfileTerms {
  mission?: string;
  version?: number;
  state?: MissionState;
  validity?: { notBefore: string; notAfter: string };
  context?: { tagSet: string; value: string };
  release?: { tagSet: string; nations: string[] };
  label?: { classification: string; categories: { tagSet: string; values: string[] }[] };
  labelSyntax?: LabelSyntax;
}

// A person's clearance, under DEMO-NATION at RESTRICTED unless it says
// otherwise.
export interface MissionClearance {
  person: Person;
  categories: string[];
  policy?: string;
  classification?: string;
}

export interface MissionFixtures {
  missionRoot: Authority;
  endorsingRoot: Authority;
  // The revocation lists of the two roots.
  lists: string;
  nationalBytes: Uint8Array;
  allianceBytes: Uint8Array;
  // A folder that `close` removes.
  temporaryFolder(prefix: string): Promise<string>;
  // The service, loading the SPIFs given, by file name, and importing
  // profiles into `store`; its log lines go to `logLines` when given, and
  // `options` adds to its own, as the signing of bindings.
  service(
    spifs: Record<string, Uint8Array | string>,
    store?: MemoryMissionProfileStore,
    missionProfiles?: Partial<MissionProfileOptions>,
    logLines?: string[] | null,
    options?: Partial<Omit<PolicyServerOptions, 'clientSecret'>>,
  ): Promise<FastifyInstance>;
  // The SPIFs of the tests, as their authorities issued them.
  issuedSpifs(): Record<string, Uint8Array>;
  // A profile signed and endorsed, which designates DEMO-NATION, governing,
  // and DEMO-ALLIANCE, unless told otherwise, and whose label is one of
  // DEMO-NATION, or of the policy of the SPIF given; `altered` changes what
  // the tool assembled before it is signed, as another tool might make it.
  profile(terms?: ProfileTerms, designations?: Designation[], labelSpif?: Uint8Array, altered?: (assembled: string) => string): string;
  // Closes the services and removes the folders.
  close(): Promise<void>;
}

export async function missionFixtures(clearances: readonly MissionClearance[]): Promise<MissionFixtures> {
  const servers: FastifyInstance[] = [];
  const folders: string[] = [];
  const temporaryFolder = async (prefix: string): Promise<string> => {
    const folder = await mkdtemp(path.join(tmpdir(), prefix));
    folders.push(folder);
    return folder;
  };
  const missionRoot = await authority('Fictional Mission Authorities Root');
  const endorsingRoot = await authority('Fictional Accreditation Root');
  const missionAuthority: Signer = await issued(missionRoot, '0101', { namedCurve: 'P-384' });
  const endorsingAuthority: Signer = await issued(endorsingRoot, '0201', { namedCurve: 'P-384' });
  const participantRoot = await authority('Fictional Participant Root', 'P-384');
  const lists = (await Promise.all([missionRoot, endorsingRoot].map((root) => revocationList(root, [], freshAround(NOW))))).join('');
  const nationalBytes = await readFile(NATIONAL_SPIF);
  const allianceBytes = await readFile(ALLIANCE_SPIF);
  const seeds = await temporaryFolder('dcs-mission-seeds-');
  const seeded = clearances.map(({ person, categories, policy = 'DEMO-NATION', classification = 'RESTRICTED' }) => ({
    email: person.email,
    name: person.name,
    subject: person.id,
    policy,
    classification,
    categories,
    validFrom: '2026-01-01T00:00:00Z',
    validUntil: '2036-01-01T00:00:00Z',
  }));
  await writeFile(path.join(seeds, 'missions.json'), JSON.stringify({ clearances: seeded }));

  return {
    missionRoot,
    endorsingRoot,
    lists,
    nationalBytes,
    allianceBytes,
    temporaryFolder,
    async service(spifs, store = new MemoryMissionProfileStore(), missionProfiles = {}, logLines = null, options = {}) {
      const folder = await temporaryFolder('dcs-designated-spifs-');
      for (const [file, content] of Object.entries(spifs)) {
        await writeFile(path.join(folder, file), content);
      }
      const server = await policyServer({
        logger: logLines === null ? false : { stream: { write: (line: string) => logLines.push(line) } },
        spifDirectory: folder,
        rollupRule: 'high-water-mark',
        clearanceDirectory: { store: new MemoryClearanceStore(), seedFolder: seeds, issuer: DEMO_ISSUER },
        directoryAdministrationSecret: ADMINISTRATION_SECRET,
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
        // The national policy governs outside missions.
        governingPolicy: 'DEMO-NATION',
        ...options,
      });
      servers.push(server);
      return server;
    },
    issuedSpifs() {
      return { 'national.spif.xml': nationalBytes, 'alliance.spif.xml': allianceBytes };
    },
    profile(
      terms = {},
      designations = [designationOf(nationalBytes, true), designationOf(allianceBytes, false)],
      labelSpif = nationalBytes,
      altered = (assembled) => assembled,
    ) {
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
        labelSyntax: terms.labelSyntax ?? 'xml',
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
    },
    async close() {
      await Promise.all(servers.map((server) => server.close()));
      await Promise.all(folders.map((folder) => rm(folder, { recursive: true, force: true })));
    },
  };
}

// The answer to the import of a profile, by alice as an administrator.
export async function imported(server: FastifyInstance, xml: string): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await server.inject({ method: 'POST', url: '/missions/profiles', headers: asAdministrator(ALICE), payload: { profile: xml } });
  return { status: response.statusCode, body: response.json() };
}

// The open missions the service gives a person.
export async function missionsOf(server: FastifyInstance, person: Person): Promise<unknown> {
  const response = await server.inject({ method: 'GET', url: '/missions', headers: relayHeaders(person) });
  assert.equal(response.statusCode, 200, response.body);
  return response.json();
}
