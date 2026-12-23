import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { assembleProfile } from '../src/mission-profile/assemble.ts';
import { readProfileSettings } from '../src/mission-profile/settings.ts';
import { signedProfile } from '../src/mission-profile/signatures.ts';
import type { PolicyServerOptions } from '../src/server.ts';
import type { SecurityPolicy } from '../src/spif/model.ts';
import { parseSpif } from '../src/spif/reader.ts';
import { type Authority, authority, bindingSigner, freshAround, issued, NOW, revocationList, type Signer } from './certificates.ts';
import { type Person, policyServer, relayHeaders } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';
import { MemoryMissionProfileStore } from './mission-profile-store.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const DEMO_FR_SPIF = path.join(DEMO_SPIFS, 'demo-fr.spif.xml');
const SECRET = 'fictional-administration-secret';
// The demo seed's people: alice holds DIFFUSION RESTREINTE with SPECIAL
// FRANCE, which the profiles' label requires; bob holds no SPECIAL FRANCE.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const BOB = { id: 'bob', name: 'Bob Walker', email: 'bob.walker@dcs.test' };

// The portal's call for a person, with the administration secret.
function asAdministrator(person: Person): Record<string, string> {
  return { ...relayHeaders(person), authorization: `Bearer ${SECRET}` };
}

// Waits until the condition holds, or until the time given has passed.
async function until(condition: () => boolean, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition() && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

describe('mission profile import', () => {
  let missionRoot: Authority;
  let endorsingRoot: Authority;
  let missionAuthority: Signer;
  let endorsingAuthority: Signer;
  let participantRoot: Authority;
  let lists: string;
  let national: SecurityPolicy;
  let demoFr: { oid: string; version: string; sha256: string };
  const servers: FastifyInstance[] = [];

  before(async () => {
    missionRoot = await authority('Fictional Mission Authorities Root');
    endorsingRoot = await authority('Fictional Accreditation Root');
    missionAuthority = await issued(missionRoot, '0101', { namedCurve: 'P-384' });
    endorsingAuthority = await issued(endorsingRoot, '0201', { namedCurve: 'P-384' });
    participantRoot = await authority('Fictional Participant Root', 'P-384');
    lists = (await Promise.all([missionRoot, endorsingRoot].map((root) => revocationList(root, [], freshAround(NOW))))).join('');
    const bytes = await readFile(DEMO_FR_SPIF);
    national = parseSpif(bytes, DEMO_FR_SPIF);
    demoFr = { oid: national.oid, version: national.version, sha256: createHash('sha256').update(bytes).digest('hex') };
  });

  after(async () => {
    await Promise.all(servers.map((server) => server.close()));
  });

  // The service, with the demo SPIF and the demo directory, importing
  // profiles into `store` with the anchors of each role.
  async function service(store: MemoryMissionProfileStore, revocationLists: string = lists, extra: Partial<PolicyServerOptions> = {}): Promise<FastifyInstance> {
    const server = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      clearanceDirectory: await demoClearanceDirectory(),
      directoryAdministrationSecret: SECRET,
      missionProfiles: {
        store,
        missionAuthorityAnchors: missionRoot.pem,
        endorsingAuthorityAnchors: endorsingRoot.pem,
        revocationLists,
        statusMaxAgeMs: null,
        fetchStatuses: false,
      },
      now: (): Date => NOW,
      ...extra,
    });
    servers.push(server);
    return server;
  }

  // A profile of the mission, under DEMO-FR, whose label requires DIFFUSION
  // RESTREINTE and SPECIAL FRANCE: unsigned, signed by the mission authority,
  // or also endorsed.
  function unsignedProfile(version: number, mission = 'fictional-exercise'): string {
    const settings = readProfileSettings({
      mission: {
        id: mission,
        name: 'Fictional exercise',
        version,
        state: 'open',
        validity: { notBefore: '2026-10-01T00:00:00Z', notAfter: '2027-03-31T23:59:59Z' },
        context: { tagSet: 'Releasable To', value: 'NATO' },
        release: { tagSet: 'Releasable To', nations: ['NATO'] },
      },
      policies: [{ ...demoFr, governing: true }],
      issuers: [{ issuer: 'https://idp.fictional.test', claims: { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' } }],
      securityOfficers: [{ issuer: 'https://idp.fictional.test', subject: 'officer-0001' }],
      participants: [
        {
          id: 'xfr',
          name: 'Fictional France',
          entry: '2026-10-01T00:00:00Z',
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
      label: { classification: 'DIFFUSION RESTREINTE', categories: [{ tagSet: 'Special Handling', values: ['SPECIAL FRANCE'] }] },
    });
    return assembleProfile(settings, new Map([['participant-root.pem', [participantRoot.certificate.toString('base64')]]]), national, NOW);
  }

  function signed(profile: string, by: Signer = missionAuthority): string {
    return signedProfile(profile, 'mission authority', bindingSigner(by), []);
  }

  function endorsed(profile: string, by: Signer = endorsingAuthority): string {
    return signedProfile(profile, 'endorsing authority', bindingSigner(by), []);
  }

  async function imported(server: FastifyInstance, profile: string): Promise<{ status: number; body: Record<string, unknown> }> {
    const response = await server.inject({ method: 'POST', url: '/missions/profiles', headers: asAdministrator(ALICE), payload: { profile } });
    return { status: response.statusCode, body: response.json() };
  }

  async function inForce(server: FastifyInstance, person: Person): Promise<{ profiles: { mission: string; version: number }[]; hidden: number }> {
    const response = await server.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(person) });
    assert.equal(response.statusCode, 200, response.body);
    return response.json();
  }

  it('imports a profile whose two signatures hold, and names its mission, version and signers', async () => {
    const server = await service(new MemoryMissionProfileStore());

    const { status, body } = await imported(server, endorsed(signed(unsignedProfile(1))));

    assert.equal(status, 201, JSON.stringify(body));
    assert.deepEqual(body, {
      mission: 'fictional-exercise',
      version: 1,
      signers: { 'mission authority': 'CN=Fictional binding signer 0101', 'endorsing authority': 'CN=Fictional binding signer 0201' },
    });
  });

  it("refuses, with the reason, a profile whose mission authority's signature does not hold, or that is not endorsed", async () => {
    const server = await service(new MemoryMissionProfileStore());
    const changed = endorsed(signed(unsignedProfile(1))).replace('<Nation>NATO</Nation>', '<Nation>FRA</Nation>');

    const refusals = [await imported(server, changed), await imported(server, signed(unsignedProfile(1)))];

    assert.deepEqual(
      refusals.map(({ status }) => status),
      [422, 422],
    );
    assert.match(String(refusals[0]?.body.error), /mission authority's signature does not hold/);
    assert.match(String(refusals[1]?.body.error), /the endorsement/);
    assert.deepEqual(
      refusals.map(({ body }) => [body.mission, body.version]),
      [
        ['fictional-exercise', 1],
        ['fictional-exercise', 1],
      ],
    );
    // Who the signatures say signed, as their certificates name them.
    assert.deepEqual(
      refusals.map(({ body }) => body.signers),
      [{ 'mission authority': 'CN=Fictional binding signer 0101', 'endorsing authority': 'CN=Fictional binding signer 0201' }, { 'mission authority': 'CN=Fictional binding signer 0101' }],
    );
  });

  // The page lists each field of the profile in force: a profile that does
  // not read as the format has it is no profile.
  it('refuses a profile whose trust anchor is not a certificate, even though its signatures hold', async () => {
    const server = await service(new MemoryMissionProfileStore());
    const malformed = unsignedProfile(1).replace(/<TrustAnchor>[^<]+<\/TrustAnchor>/, '<TrustAnchor>bm90IGEgY2VydGlmaWNhdGU=</TrustAnchor>');

    const { status, body } = await imported(server, endorsed(signed(malformed)));

    assert.equal(status, 422);
    assert.match(String(body.error), /trust anchor that is not a certificate/);
  });

  it('refuses a profile whose endorsement does not hold', async () => {
    const server = await service(new MemoryMissionProfileStore());
    const profile = endorsed(signed(unsignedProfile(1)));
    const values = [...profile.matchAll(/<SignatureValue>([^<]+)<\/SignatureValue>/g)];
    const endorsement = values[1];
    assert.ok(endorsement !== undefined);
    const forged = Buffer.from(endorsement[1] ?? '', 'base64');
    forged[0] = (forged[0] ?? 0) ^ 0xff;
    const changed = profile.replace(endorsement[0], `<SignatureValue>${forged.toString('base64')}</SignatureValue>`);

    const { status, body } = await imported(server, changed);

    assert.equal(status, 422);
    assert.match(String(body.error), /endorsing authority's signature does not hold/);
  });

  it("refuses a signer whose certificate leads to the other role's anchors", async () => {
    const server = await service(new MemoryMissionProfileStore());
    const otherRole = await issued(missionRoot, '0102', { namedCurve: 'P-384' });

    const { status, body } = await imported(server, endorsed(signed(unsignedProfile(1)), otherRole));

    assert.equal(status, 422);
    assert.match(String(body.error), /endorsing authority's signature is not trusted/);
  });

  // Replay: an older profile of the mission cannot come back into force.
  it('refuses a version that is not newer than the one in force for the mission', async () => {
    const server = await service(new MemoryMissionProfileStore());
    const first = endorsed(signed(unsignedProfile(1)));
    const second = endorsed(signed(unsignedProfile(2)));

    const statuses = [];
    for (const profile of [first, first, second, first]) {
      statuses.push((await imported(server, profile)).status);
    }
    const replayed = await imported(server, second);

    assert.deepEqual(statuses, [201, 422, 201, 422]);
    assert.match(String(replayed.body.error), /Version 2 of mission fictional-exercise is not newer than version 2/);
    assert.deepEqual(
      (await inForce(server, ALICE)).profiles.map(({ mission, version }) => [mission, version]),
      [['fictional-exercise', 2]],
    );
  });

  // Two administrators may import at once: the older version must not win,
  // even when the newer one is still being stored as the older one comes.
  it('refuses an older version imported while a newer one is stored', async () => {
    const store = new MemoryMissionProfileStore();
    const server = await service(store);
    const release = store.holdAdditions();
    const newer = imported(server, endorsed(signed(unsignedProfile(3))));
    await until(() => store.waiting === 1);
    const older = imported(server, endorsed(signed(unsignedProfile(2))));
    // The older import reaches the store too, unless the service lets it
    // wait for the newer one.
    await until(() => store.waiting === 2, 500);
    release();

    assert.deepEqual([(await newer).status, (await older).status], [201, 422]);
    assert.deepEqual(
      (await inForce(server, ALICE)).profiles.map(({ mission, version }) => [mission, version]),
      [['fictional-exercise', 3]],
    );
  });

  // Version 1 and version 2 have signers of their own: once version 2's is
  // revoked, version 1, which still verifies, does not come back into force.
  it('keeps every version, and after a restart knows the profile in force, its signatures verified again', async () => {
    const store = new MemoryMissionProfileStore();
    const before = await service(store);
    const secondMissionAuthority = await issued(missionRoot, '0103', { namedCurve: 'P-384' });
    assert.equal((await imported(before, endorsed(signed(unsignedProfile(1))))).status, 201);
    assert.equal((await imported(before, endorsed(signed(unsignedProfile(2), secondMissionAuthority)))).status, 201);

    const restarted = await service(store);
    const revoking = (await Promise.all([revocationList(missionRoot, [secondMissionAuthority.serialNumber], freshAround(NOW)), revocationList(endorsingRoot, [], freshAround(NOW))])).join('');
    const afterRevocation = await service(store, revoking);

    assert.deepEqual(
      store.records.map(({ mission, version }) => [mission, version]),
      [
        ['fictional-exercise', 1],
        ['fictional-exercise', 2],
      ],
    );
    assert.deepEqual(
      (await inForce(restarted, ALICE)).profiles.map(({ mission, version }) => [mission, version]),
      [['fictional-exercise', 2]],
    );
    assert.deepEqual((await inForce(afterRevocation, ALICE)).profiles, []);
  });

  it('shows the profile in force only to an administrator whose clearance allows its label', async () => {
    const server = await service(new MemoryMissionProfileStore());
    assert.equal((await imported(server, endorsed(signed(unsignedProfile(1))))).status, 201);

    const alice = await inForce(server, ALICE);
    const bob = await inForce(server, BOB);

    assert.equal(alice.hidden, 0);
    assert.equal(alice.profiles.length, 1);
    const fields = (alice.profiles[0] as unknown as { fields: { path: string; value: string }[] }).fields; // SAFETY: the answer's own shape
    for (const expected of [
      { path: `Policies/Policy[${demoFr.oid}]/@governing`, value: 'true' },
      { path: 'Participants/Participant[xfr]/KeyAccessGroups/KeyAccessGroup[xfr-national]/Kas[https://kas.fictional.test/kas]/KeyFingerprint/@sha256', value: 'a1'.repeat(32) },
      { path: 'LabelSyntax', value: 'xml' },
    ]) {
      assert.ok(
        fields.some((field) => field.path === expected.path && field.value === expected.value),
        `the profile shows ${expected.path}`,
      );
    }
    assert.ok(fields.some((field) => field.path === 'Participants/Participant[xfr]/TrustAnchors/TrustAnchor' && field.value.startsWith('CN=Fictional Participant Root')));
    assert.deepEqual(bob, { profiles: [], withoutProfile: [], hidden: 1 });
  });

  it('answers the portal only, with the administration secret', async () => {
    const server = await service(new MemoryMissionProfileStore());

    const response = await server.inject({ method: 'GET', url: '/missions/profiles', headers: relayHeaders(ALICE) });

    assert.equal(response.statusCode, 403);
  });

  it('answers that it imports no profile without the anchors of both roles', async () => {
    const server = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', directoryAdministrationSecret: SECRET });
    servers.push(server);

    const response = await server.inject({ method: 'GET', url: '/missions/profiles', headers: asAdministrator(ALICE) });

    assert.equal(response.statusCode, 503);
  });
});
