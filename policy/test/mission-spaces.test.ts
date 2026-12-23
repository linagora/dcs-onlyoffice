import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { bindingSigner, selfSigned } from './certificates.ts';
import { type Person, relayHeaders } from './client.ts';
import { type OfferQuestion, offeredCodes } from './label-step.ts';
import { ALICE, BOB, imported, missionFixtures, type MissionFixtures } from './missions.ts';
import { minimalDocx } from './packages.ts';

// A mission's space (ADR 0022): a document of the space holds the mission's
// context value as its base label, its portions that value or the national
// context, and is released to no nation that the mission's profile does not
// list. Under DEMO-NATION, the Northwind exercise's context value is
// NORTHWIND 26 and its documents may be released to XFR and XDE; the national
// context is NATIONAL. Label codes give the classification's lacv, then the
// tag sets by the last arc of their OID: Context is 1 (NATIONAL 1,
// NORTHWIND 26 2, SOUTHERN CROSS 27 3), Releasable To 2 (XFR 1, XDE 2, XIT 3,
// XES 4).

const CHLOE = { id: 'chloe', name: 'Chloe Bernard', email: 'chloe.bernard@dcs.test' };
// alice and bob are members of the exercise; alice holds the national
// context too; chloe holds neither.
const CLEARANCES = [
  { person: ALICE, categories: ['Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:XFR'] },
  { person: BOB, categories: ['Context:NORTHWIND 26', 'Releasable To:XDE'] },
  { person: CHLOE, categories: [] },
];
// A national context needs the clear-parts rule, and so a rollup indicator
// for each policy.
const NATIONAL_SETTINGS = JSON.stringify({
  policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' },
  rollupIndicator: { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' },
  nationalContext: { tagSet: 'Context', category: 'NATIONAL' },
});
const ALLIANCE_SETTINGS = JSON.stringify({
  policy: { name: 'DEMO-ALLIANCE', oid: '2.25.262009453715340211736487108547298361412' },
  rollupIndicator: { tagSet: 'Composition', category: 'MORE RESTRICTIVE PORTIONS' },
});

// The secret with which the portal has packages read and signed.
const SIGNING_SECRET = 'fictional-binding-signature-secret';
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// The platform's part for a document's base label, and the tag of a
// portion's content control, as the panel writes them.
function basePart(code: string): string {
  return `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${code}"/>`;
}

function portionTag(id: string, code: string): string {
  return JSON.stringify({ id, label: code });
}

describe('mission spaces', () => {
  let fixtures: MissionFixtures;
  let server: FastifyInstance;

  before(async () => {
    fixtures = await missionFixtures(CLEARANCES);
    const signer = await selfSigned('Fictional binding signer', 'P-384');
    const boundLabelSigner = await selfSigned('Fictional bound label signer', 'P-256');
    server = await fixtures.service({ ...fixtures.issuedSpifs(), 'national.spif.json': NATIONAL_SETTINGS, 'alliance.spif.json': ALLIANCE_SETTINGS }, undefined, {}, null, {
      bindingSignature: { secret: SIGNING_SECRET, signer: bindingSigner(signer), boundLabelSigner: bindingSigner(boundLabelSigner) },
      rollupRule: 'clear-parts',
    });
    assert.equal((await imported(server, fixtures.profile())).status, 201);
  });

  after(async () => {
    await fixtures.close();
  });

  // The codes of the labels of DEMO-NATION that a person may give for that
  // question, in the order of the list.
  async function codesOf(person: Person, question: OfferQuestion): Promise<string[]> {
    return offeredCodes(server, 'DEMO-NATION', question, relayHeaders(person));
  }

  describe('the base labels offered in a space', () => {
    it("are the labels that hold the mission's context value alone and release to the profile's nations only", async () => {
      assert.deepEqual((await codesOf(ALICE, { role: 'base', mission: 'northwind' })).sort(), [
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:1/1.2/2.2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1',
        'DEMO-NATION:2/1.2/2.1+2',
        'DEMO-NATION:2/1.2/2.2',
      ]);
    });
  });

  describe('the labels offered for a new portion in a space', () => {
    it("hold the mission's context value or the national context, for a member who holds both", async () => {
      assert.deepEqual((await codesOf(ALICE, { role: 'portion', mission: 'northwind' })).sort(), [
        'DEMO-NATION:1/1.1',
        'DEMO-NATION:1/1.1/2.1',
        'DEMO-NATION:1/1.1/2.1+2',
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:2/1.1',
        'DEMO-NATION:2/1.1/2.1',
        'DEMO-NATION:2/1.1/2.1+2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1',
        'DEMO-NATION:2/1.2/2.1+2',
      ]);
    });

    it("hold the mission's context value only, for a member who does not hold the national context", async () => {
      assert.deepEqual((await codesOf(BOB, { role: 'portion', mission: 'northwind' })).sort(), [
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:1/1.2/2.2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1+2',
        'DEMO-NATION:2/1.2/2.2',
      ]);
    });
  });

  describe('the base labels offered for an upload into a space', () => {
    it("are the space's base labels that the uploader's clearance allows", async () => {
      assert.deepEqual((await codesOf(ALICE, { role: 'upload', mission: 'northwind' })).sort(), [
        'DEMO-NATION:1/1.2',
        'DEMO-NATION:1/1.2/2.1',
        'DEMO-NATION:1/1.2/2.1+2',
        'DEMO-NATION:2/1.2',
        'DEMO-NATION:2/1.2/2.1',
        'DEMO-NATION:2/1.2/2.1+2',
      ]);
    });
  });

  describe('the choices of a space', () => {
    const questions = [
      ['a new portion', { role: 'portion', current: null }],
      ['a base label', { role: 'base', current: null }],
      ['a portion label', { role: 'portion', current: 'DEMO-NATION:1/1.2' }],
      ['an upload', { role: 'upload', current: null }],
    ] as const;
    // The answer on the whole labels of a question in the space of a mission,
    // under a policy.
    const offer = async (person: Person, question: { role: string; current: string | null }, mission: string, policy = 'DEMO-NATION'): Promise<{ status: number; body: unknown }> => {
      const response = await server.inject({
        method: 'POST',
        url: `/policies/${policy}/labels/offered?mission=${mission}`,
        headers: relayHeaders(person),
        payload: { ...question, codes: [] },
      });
      return { status: response.statusCode, body: response.json() };
    };
    for (const [what, question] of questions) {
      it(`are refused, for ${what}, to a person whose clearance does not hold the mission's context value`, async () => {
        assert.deepEqual(await offer(CHLOE, question, 'northwind'), { status: 403, body: { error: 'The mission northwind is not open to you' } });
      });

      it(`are refused, for ${what}, for a mission that is not open`, async () => {
        assert.deepEqual(await offer(ALICE, question, 'southern-cross'), { status: 403, body: { error: 'The mission southern-cross is not open to you' } });
      });
    }

    it('are refused under a policy that does not govern the mission', async () => {
      assert.deepEqual(await offer(ALICE, { role: 'base', current: null }, 'northwind', 'DEMO-ALLIANCE'), {
        status: 422,
        body: { error: 'The mission northwind is governed by DEMO-NATION, not DEMO-ALLIANCE' },
      });
    });
  });

  // What the policy service reads of an uploaded file, as the portal sends
  // it, into the space of the mission given or outside any mission.
  async function readUpload(file: Uint8Array, mission: string | null = null): Promise<{ status: number; body: unknown }> {
    const response = await server.inject({
      method: 'POST',
      url: mission === null ? '/uploads/read' : `/uploads/read?mission=${encodeURIComponent(mission)}`,
      headers: { authorization: `Bearer ${SIGNING_SECRET}`, 'content-type': DOCX_TYPE },
      payload: Buffer.from(file),
    });
    return { status: response.statusCode, body: response.json() };
  }

  describe('an upload into a space', () => {
    it("is refused when its base label does not hold the mission's context value", async () => {
      assert.deepEqual(await readUpload(await minimalDocx([], [basePart('DEMO-NATION:2/1.1')]), 'northwind'), {
        status: 422,
        body: { error: "The base label must hold the mission's context value, NORTHWIND 26, and no other value of Context", reason: 'mission-terms' },
      });
    });

    it("is read when its labels meet the mission's terms, a portion under the national context among them", async () => {
      const file = await minimalDocx([portionTag('p1', 'DEMO-NATION:2/1.2'), portionTag('p2', 'DEMO-NATION:2/1.1')], [basePart('DEMO-NATION:2/1.2/2.1')]);
      assert.deepEqual(await readUpload(file, 'northwind'), {
        status: 200,
        body: { label: { code: 'DEMO-NATION:2/1.2/2.1', source: 'base-label' }, documentLabel: null, signature: 'absent' },
      });
    });

    it('is read without a label, which the person then chooses among those of the space', async () => {
      assert.deepEqual(await readUpload(await minimalDocx(), 'northwind'), { status: 200, body: { label: null, documentLabel: null, signature: 'absent' } });
    });

    it("is refused when its label releases to a nation that the mission's profile does not list", async () => {
      assert.deepEqual(await readUpload(await minimalDocx([], [basePart('DEMO-NATION:2/1.2/2.1+3')]), 'northwind'), {
        status: 422,
        body: { error: "The base label releases to XIT, which the mission's profile does not list", reason: 'mission-terms' },
      });
    });

    it("is refused when a portion label holds another mission's context value", async () => {
      const file = await minimalDocx([portionTag('p1', 'DEMO-NATION:2/1.3')], [basePart('DEMO-NATION:2/1.2')]);
      assert.deepEqual(await readUpload(file, 'northwind'), {
        status: 422,
        body: {
          error: "A portion label must hold the mission's context value, NORTHWIND 26, or the national context, NATIONAL, and no other value of Context",
          reason: 'mission-terms',
        },
      });
    });

    it('is refused into a mission that is not open', async () => {
      assert.deepEqual(await readUpload(await minimalDocx([], [basePart('DEMO-NATION:2/1.3')]), 'southern-cross'), {
        status: 422,
        body: { error: 'The mission southern-cross is not open', reason: 'mission-not-open' },
      });
    });
  });

  describe('an upload outside any mission', () => {
    it("is refused when its label holds a mission's context value", async () => {
      assert.deepEqual(await readUpload(await minimalDocx([], [basePart('DEMO-NATION:2/1.2')])), {
        status: 422,
        body: { error: "The base label holds NORTHWIND 26 of Context, which only a document of a mission's space holds", reason: 'mission-terms' },
      });
    });

    it('is read with the national context', async () => {
      assert.deepEqual(await readUpload(await minimalDocx([], [basePart('DEMO-NATION:2/1.1')])), {
        status: 200,
        body: { label: { code: 'DEMO-NATION:2/1.1', source: 'base-label' }, documentLabel: null, signature: 'absent' },
      });
    });
  });

  // A file with the parts the panel writes, its base label and the binding
  // of its document label, as the policy service prepares an upload.
  async function labelledFile(base: string, portions: string[] = []): Promise<Buffer> {
    const response = await server.inject({
      method: 'POST',
      url: `/uploads/prepare?base=${encodeURIComponent(base)}`,
      headers: { authorization: `Bearer ${SIGNING_SECRET}`, 'content-type': DOCX_TYPE },
      payload: Buffer.from(await minimalDocx(portions.map((code, index) => portionTag(`p${index + 1}`, code)))),
    });
    assert.equal(response.statusCode, 200, response.body);
    return response.rawPayload;
  }

  // The policy service's answer to the signing of a save, which the portal
  // asks for a document of the mission's space, or outside any mission.
  async function signedSave(file: Buffer, mission: string | null): Promise<{ status: number; body: unknown }> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: {
        authorization: `Bearer ${SIGNING_SECRET}`,
        'content-type': DOCX_TYPE,
        'x-document-id': 'fictional-document',
        ...(mission === null ? {} : { 'x-document-mission': encodeURIComponent(mission) }),
      },
      payload: file,
    });
    return { status: response.statusCode, body: response.json() };
  }

  describe('the signing of a save', () => {
    it("is refused, for a document of a space, when its base label no longer holds the mission's context value", async () => {
      assert.deepEqual(await signedSave(await labelledFile('DEMO-NATION:2/1.1'), 'northwind'), {
        status: 409,
        body: { error: "The base label must hold the mission's context value, NORTHWIND 26, and no other value of Context", reason: 'mission-terms' },
      });
    });

    it("signs the save of a document of a space whose labels meet the mission's terms", async () => {
      const { status, body } = await signedSave(await labelledFile('DEMO-NATION:2/1.2/2.1+2', ['DEMO-NATION:2/1.1']), 'northwind');
      assert.equal(status, 200);
      assert.ok(typeof body === 'object' && body !== null && 'signed' in body && body.signed !== null);
    });

    it('is refused, for a document of a space, when a portion label releases to a nation the profile does not list', async () => {
      assert.deepEqual(await signedSave(await labelledFile('DEMO-NATION:2/1.2', ['DEMO-NATION:2/1.2/2.4']), 'northwind'), {
        status: 409,
        body: { error: "A portion label releases to XES, which the mission's profile does not list", reason: 'mission-terms' },
      });
    });

    it('is refused, for a document of a space, without a base label, which counts as the default label of the policy that governs outside missions', async () => {
      assert.deepEqual(await signedSave(Buffer.from(await minimalDocx()), 'northwind'), {
        status: 409,
        body: { error: "The base label must hold the mission's context value, NORTHWIND 26, and no other value of Context", reason: 'mission-terms' },
      });
    });

    it('is refused for a document of a mission that is no longer open', async () => {
      assert.deepEqual(await signedSave(await labelledFile('DEMO-NATION:2/1.3'), 'southern-cross'), {
        status: 409,
        body: { error: 'The mission southern-cross is not open', reason: 'mission-not-open' },
      });
    });

    it("is refused, for a document outside any mission, when its label holds a mission's context value", async () => {
      assert.deepEqual(await signedSave(await labelledFile('DEMO-NATION:1', ['DEMO-NATION:2/1.2+3']), null), {
        status: 409,
        body: { error: "A portion label holds NORTHWIND 26, SOUTHERN CROSS 27 of Context, which only a document of a mission's space holds", reason: 'mission-terms' },
      });
    });

    it('signs the save of a document outside any mission, unlabelled or under the national context', async () => {
      assert.equal((await signedSave(Buffer.from(await minimalDocx()), null)).status, 200);
      assert.equal((await signedSave(await labelledFile('DEMO-NATION:2/1.1'), null)).status, 200);
    });
  });

  describe('the choices outside any mission', () => {
    it('offer no value of the tag set of the national context', async () => {
      assert.deepEqual((await codesOf(CHLOE, { role: 'base' })).sort(), [
        'DEMO-NATION:1',
        'DEMO-NATION:1/2.1',
        'DEMO-NATION:1/2.1+2',
        'DEMO-NATION:1/2.1+2+3',
        'DEMO-NATION:1/2.1+2+3+4',
        'DEMO-NATION:1/2.1+2+4',
        'DEMO-NATION:1/2.1+3',
        'DEMO-NATION:1/2.1+3+4',
        'DEMO-NATION:1/2.1+4',
        'DEMO-NATION:1/2.2',
        'DEMO-NATION:1/2.2+3',
        'DEMO-NATION:1/2.2+3+4',
        'DEMO-NATION:1/2.2+4',
        'DEMO-NATION:1/2.3',
        'DEMO-NATION:1/2.3+4',
        'DEMO-NATION:1/2.4',
        'DEMO-NATION:2',
        'DEMO-NATION:2/2.1',
        'DEMO-NATION:2/2.1+2',
        'DEMO-NATION:2/2.1+2+3',
        'DEMO-NATION:2/2.1+2+3+4',
        'DEMO-NATION:2/2.1+2+4',
        'DEMO-NATION:2/2.1+3',
        'DEMO-NATION:2/2.1+3+4',
        'DEMO-NATION:2/2.1+4',
        'DEMO-NATION:2/2.2',
        'DEMO-NATION:2/2.2+3',
        'DEMO-NATION:2/2.2+3+4',
        'DEMO-NATION:2/2.2+4',
        'DEMO-NATION:2/2.3',
        'DEMO-NATION:2/2.3+4',
        'DEMO-NATION:2/2.4',
      ]);
      // alice holds XFR, which a label releasable to XFR among others lets
      // her read.
      const releasableToXfr = ['', '/2.1', '/2.1+2', '/2.1+2+3', '/2.1+2+3+4', '/2.1+2+4', '/2.1+3', '/2.1+3+4', '/2.1+4'];
      assert.deepEqual(
        (await codesOf(ALICE, { role: 'portion' })).sort(),
        ['1', '2'].flatMap((classification) => releasableToXfr.map((release) => `DEMO-NATION:${classification}${release}`)),
      );
    });

    it('keep a current label in the national context, which a document outside any mission may hold', async () => {
      for (const role of ['portion', 'base', 'upload'] as const) {
        assert.ok((await codesOf(ALICE, { role, current: 'DEMO-NATION:2/1.1' })).includes('DEMO-NATION:2/1.1'), role);
      }
    });

    it("keep no current label in a mission's context value", async () => {
      assert.ok(!(await codesOf(ALICE, { role: 'portion', current: 'DEMO-NATION:2/1.2' })).includes('DEMO-NATION:2/1.2'));
    });
  });
});
