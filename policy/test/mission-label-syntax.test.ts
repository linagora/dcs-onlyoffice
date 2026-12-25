import assert from 'node:assert/strict';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import type { LabelSyntax } from '../src/bound-labels.ts';
import type { PolicyServerOptions } from '../src/server.ts';
import { LABEL_SCHEMA, signingInputOf } from './assertion-signing-input.ts';
import { bindingSigner, NOW, selfSigned } from './certificates.ts';
import { type Person, relayHeaders } from './client.ts';
import { ALICE, BOB, imported, missionFixtures, type MissionFixtures } from './missions.ts';
import { minimalDocx } from './packages.ts';

// The syntax of the labels bound in the envelopes of a mission: the one that
// the mission's profile in force names (ADR 0028). Under DEMO-NATION, the
// Northwind exercise, whose context value is NORTHWIND 26, binds labels in
// JSON, and Southern Cross, whose context value is SOUTHERN CROSS 27, in XML.
// alice is a member of both, bob of Southern Cross only.

const CLEARANCES = [
  { person: ALICE, categories: ['Context:NORTHWIND 26', 'Context:SOUTHERN CROSS 27'] },
  { person: BOB, categories: ['Context:SOUTHERN CROSS 27'] },
];
const RESTRICTED_NORTHWIND = 'DEMO-NATION:2/1.2';
const RESTRICTED_SOUTHERN_CROSS = 'DEMO-NATION:2/1.3';
const RESTRICTED = 'DEMO-NATION:2';
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

// The label of RESTRICTED_NORTHWIND that alice gives at the tests' time, in
// the canonical form (RFC 8785) of the JSON of ADatP-4774.7.
const RESTRICTED_NORTHWIND_JSON =
  '{"ocl":{"catl":[{"name":"Context","type":"P","uri":"urn:oid:2.25.143208112468129358745121396417640823221.1","vals":["NORTHWIND 26"]}],' +
  '"cls":"RESTRICTED","dcr":"2026-09-28T09:00:00Z","drv":"2031-09-28T00:00:00Z","orig":{"id":"alice.martin@dcs.test","type":"rfc822"},' +
  '"pol":"DEMO-NATION","puri":"urn:oid:2.25.143208112468129358745121396417640823221"}}';

interface LabelAnswer {
  xml: string;
  statement: { format: string; schema: string; value: string };
}

describe("the syntax of a mission's bound labels", () => {
  let fixtures: MissionFixtures;
  let server: FastifyInstance;

  before(async () => {
    fixtures = await missionFixtures(CLEARANCES);
    server = await fixtures.service(fixtures.issuedSpifs());
    assert.equal((await imported(server, fixtures.profile({ labelSyntax: 'json' }))).status, 201);
    assert.equal((await imported(server, fixtures.profile({ mission: 'southern-cross', context: { tagSet: 'Context', value: 'SOUTHERN CROSS 27' } }))).status, 201);
  });

  after(async () => {
    await fixtures.close();
  });

  // The answer to the label of a code, which a person asks for a portion of a
  // document of the mission's space, or outside any mission.
  async function askLabel(person: Person, code: string, mission: string | null, policy = 'DEMO-NATION') {
    return server.inject({
      method: 'POST',
      url: `/policies/${policy}/labels/adatp4774${mission === null ? '' : `?mission=${encodeURIComponent(mission)}`}`,
      headers: relayHeaders(person),
      payload: { code },
    });
  }

  it('is JSON, in its canonical form, for a mission whose profile names it, beside the label in clear in XML', async () => {
    const response = await askLabel(ALICE, RESTRICTED_NORTHWIND, 'northwind');

    assert.equal(response.statusCode, 200);
    const { xml, statement } = response.json<LabelAnswer>();
    assert.deepEqual(statement, { format: 'json-structured', schema: LABEL_SCHEMA, value: RESTRICTED_NORTHWIND_JSON });
    assert.match(xml, /<slab:originatorConfidentialityLabel [^>]*ReviewDateTime="2031-09-28T00:00:00Z"/);
    assert.match(xml, /<slab:CreationDateTime>2026-09-28T09:00:00Z</);
    assert.match(xml, />alice\.martin@dcs\.test</);
  });

  it('is XML, the label in clear itself, for a mission whose profile names it, and outside any mission', async () => {
    for (const [code, mission] of [
      [RESTRICTED_SOUTHERN_CROSS, 'southern-cross'],
      [RESTRICTED, null],
    ] as const) {
      const response = await askLabel(ALICE, code, mission);

      assert.equal(response.statusCode, 200, code);
      const { xml, statement } = response.json<LabelAnswer>();
      assert.deepEqual(statement, { format: 'xml-structured', schema: LABEL_SCHEMA, value: xml }, code);
    }
  });

  it('is that of the newest version of the profile, from its import on', async () => {
    const service = await fixtures.service(fixtures.issuedSpifs());
    const formatNow = async (): Promise<string> => {
      const response = await service.inject({
        method: 'POST',
        url: '/policies/DEMO-NATION/labels/adatp4774?mission=northwind',
        headers: relayHeaders(ALICE),
        payload: { code: RESTRICTED_NORTHWIND },
      });
      return response.json<LabelAnswer>().statement.format;
    };

    const formats = [];
    for (const [version, labelSyntax] of [[1, 'xml'], [2, 'json'], [3, 'xml']] as const) {
      assert.equal((await imported(service, fixtures.profile({ version, labelSyntax }))).status, 201);
      formats.push(await formatNow());
    }

    assert.deepEqual(formats, ['xml-structured', 'json-structured', 'xml-structured']);
  });

  it('is given for no mission that is not open to the person, nor under a policy that does not govern it', async () => {
    const notOpen = await askLabel(BOB, RESTRICTED_NORTHWIND, 'northwind');
    const unknown = await askLabel(ALICE, RESTRICTED_NORTHWIND, 'eastern-shield');
    const otherPolicy = await askLabel(ALICE, 'DEMO-ALLIANCE:1', 'northwind', 'DEMO-ALLIANCE');

    assert.deepEqual([notOpen.statusCode, notOpen.json()], [403, { error: 'The mission northwind is not open to you' }]);
    assert.deepEqual([unknown.statusCode, unknown.json()], [403, { error: 'The mission eastern-shield is not open to you' }]);
    assert.deepEqual([otherPolicy.statusCode, otherPolicy.json()], [422, { error: 'The mission northwind is governed by DEMO-NATION, not DEMO-ALLIANCE' }]);
  });

  // The portal seals a stored document whole, and binds the label that the
  // file's own binding holds, once the policy service verified it.
  describe('in a sealed copy', () => {
    const SECRET = 'fictional-binding-signature-secret';
    // The label of RESTRICTED_NORTHWIND that a stored file's binding holds,
    // whose originator is the label authority; and the same label in JSON.
    const STORED_LABEL_XML =
      `<slab:originatorConfidentialityLabel xmlns:slab="${LABEL_SCHEMA}" ReviewDateTime="2031-09-28T00:00:00Z"><slab:ConfidentialityInformation>` +
      '<slab:PolicyIdentifier URI="urn:oid:2.25.143208112468129358745121396417640823221">DEMO-NATION</slab:PolicyIdentifier><slab:Classification>RESTRICTED</slab:Classification>' +
      '<slab:Category Type="PERMISSIVE" TagName="Context" URI="urn:oid:2.25.143208112468129358745121396417640823221.1"><slab:GenericValue>NORTHWIND 26</slab:GenericValue></slab:Category>' +
      '</slab:ConfidentialityInformation><slab:OriginatorID IDType="directoryName">CN=Fictional binding signer</slab:OriginatorID>' +
      '<slab:CreationDateTime>2026-09-28T09:00:00Z</slab:CreationDateTime></slab:originatorConfidentialityLabel>';
    const STORED_LABEL_JSON =
      '{"ocl":{"catl":[{"name":"Context","type":"P","uri":"urn:oid:2.25.143208112468129358745121396417640823221.1","vals":["NORTHWIND 26"]}],' +
      '"cls":"RESTRICTED","dcr":"2026-09-28T09:00:00Z","drv":"2031-09-28T00:00:00Z","orig":{"id":"CN=Fictional binding signer","type":"dir"},' +
      '"pol":"DEMO-NATION","puri":"urn:oid:2.25.143208112468129358745121396417640823221"}}';
    const XML_STATEMENT = { format: 'xml-structured', schema: LABEL_SCHEMA, value: STORED_LABEL_XML };
    const JSON_STATEMENT = { format: 'json-structured', schema: LABEL_SCHEMA, value: STORED_LABEL_JSON };
    // A sealed copy restricts its readers by attribute values, which need a
    // namespace.
    const NATIONAL_SETTINGS = JSON.stringify({ policy: { name: 'DEMO-NATION', oid: '2.25.143208112468129358745121396417640823221' }, attributeNamespace: 'demo-nation.dcs.test' });
    let signing: Pick<PolicyServerOptions, 'bindingSignature'>;

    before(async () => {
      const signer = bindingSigner(await selfSigned('Fictional binding signer', 'P-384'));
      const boundLabelSigner = bindingSigner(await selfSigned('Fictional bound label signer', 'P-256'));
      signing = { bindingSignature: { secret: SECRET, signer, boundLabelSigner } };
    });

    // A service that signs, whose time is `clock.now`, once it has imported
    // the Northwind exercise's profile, which names that syntax.
    async function signingService(labelSyntax: LabelSyntax, clock = { now: NOW }): Promise<FastifyInstance> {
      const service = await fixtures.service({ ...fixtures.issuedSpifs(), 'national.spif.json': NATIONAL_SETTINGS }, undefined, {}, null, { ...signing, now: () => clock.now });
      assert.equal((await imported(service, fixtures.profile({ labelSyntax }))).status, 201);
      return service;
    }

    async function asPortal(service: FastifyInstance, url: string, file: Uint8Array, headers: Record<string, string> = {}) {
      return service.inject({ method: 'POST', url, headers: { authorization: `Bearer ${SECRET}`, 'content-type': DOCX_TYPE, ...headers }, payload: Buffer.from(file) });
    }

    // The headers that say which document the portal serves a file as: one of
    // the mission's space, or outside any mission.
    function documentOf(mission: string | null): Record<string, string> {
      return { 'x-document-id': 'fictional-document', ...(mission === null ? {} : { 'x-document-mission': encodeURIComponent(mission) }) };
    }

    // A document of the exercise's space, labelled RESTRICTED_NORTHWIND, as
    // the portal stores it.
    async function storedFile(service: FastifyInstance): Promise<Buffer> {
      const prepared = await asPortal(service, `/uploads/prepare?base=${encodeURIComponent(RESTRICTED_NORTHWIND)}`, await minimalDocx());
      assert.equal(prepared.statusCode, 200, prepared.body);
      const saved = await asPortal(service, '/bindings/sign', prepared.rawPayload, documentOf('northwind'));
      assert.equal(saved.statusCode, 200, saved.body);
      const { signed } = saved.json<{ signed: { part: string; xml: string } }>();
      const zip = await JSZip.loadAsync(prepared.rawPayload);
      zip.file(signed.part, signed.xml);
      return zip.generateAsync({ type: 'nodebuffer' });
    }

    // The statement that the label authority gives for a copy of a file.
    async function statementFor(service: FastifyInstance, file: Uint8Array, mission: string | null): Promise<LabelAnswer['statement']> {
      const response = await asPortal(service, '/sealed-copies/label', file, documentOf(mission));
      assert.equal(response.statusCode, 200, response.body);
      return response.json<{ label: { statement: LabelAnswer['statement'] } }>().label.statement;
    }

    it("is JSON for a mission whose profile names it, with the originator and the dates of the stored file's binding", async () => {
      const clock = { now: NOW };
      const service = await signingService('json', clock);
      const file = await storedFile(service);
      clock.now = new Date(NOW.getTime() + 2 * 60 * 60 * 1000);

      assert.deepEqual(await statementFor(service, file, 'northwind'), JSON_STATEMENT);
    });

    it("is XML, as the stored file's binding holds it, for a mission whose profile names it, or without a profile in force, and outside any mission", async () => {
      const service = await signingService('xml');
      const file = await storedFile(service);

      for (const mission of ['northwind', 'eastern-shield', null]) {
        assert.deepEqual(await statementFor(service, file, mission), XML_STATEMENT, `${mission}`);
      }
    });

    it('is that of the profile in force for a mission that is closed, or past its dates', async () => {
      const service = await signingService('json');
      const file = await storedFile(service);

      const statements = [];
      for (const terms of [
        { version: 2, validity: { notBefore: '2026-09-01T00:00:00Z', notAfter: '2026-09-28T08:00:00Z' } },
        { version: 3, state: 'closed' },
      ] as const) {
        assert.equal((await imported(service, fixtures.profile({ ...terms, labelSyntax: 'json' }))).status, 201);
        statements.push(await statementFor(service, file, 'northwind'));
      }

      assert.deepEqual(statements, [JSON_STATEMENT, JSON_STATEMENT]);
    });

    it('is refused for a mission that does not decode', async () => {
      const service = await signingService('json');

      const response = await asPortal(service, '/sealed-copies/label', await storedFile(service), { ...documentOf(null), 'x-document-mission': '%' });

      assert.deepEqual([response.statusCode, response.json<{ error: string }>().error], [400, 'The x-document-mission header must be a URI-encoded mission identifier']);
    });

    // The mission's profile may change between the label and its signature.
    it('is signed in either syntax, as the service gives it and in no other form', async () => {
      const service = await signingService('json');
      const file = await storedFile(service);
      const signed = async (statement: LabelAnswer['statement']): Promise<{ status: number; error?: string }> => {
        const assertion = { id: 'document-label', type: 'handling', scope: 'tdo', appliesToState: 'unencrypted', statement };
        const request = Buffer.from(JSON.stringify({ assertion, signingInput: signingInputOf(assertion) })).toString('base64url');
        const response = await asPortal(service, '/sealed-copies/assertion-signature', file, { ...documentOf('northwind'), 'x-label-assertion-request': request });
        return { status: response.statusCode, error: response.json<{ error?: string }>().error };
      };

      assert.equal((await signed(JSON_STATEMENT)).status, 200);
      assert.equal((await signed(XML_STATEMENT)).status, 200);
      for (const other of [
        { ...JSON_STATEMENT, value: JSON.stringify(JSON.parse(STORED_LABEL_JSON), null, 2) },
        { ...JSON_STATEMENT, value: STORED_LABEL_JSON.replace('"RESTRICTED"', '"UNPROTECTED"') },
        { ...JSON_STATEMENT, value: STORED_LABEL_XML },
        { ...XML_STATEMENT, value: STORED_LABEL_JSON },
      ]) {
        assert.deepEqual(await signed(other), { status: 422, error: 'The assertion is not the document label assertion of the stored file' }, other.value);
      }
    });
  });

  it('is one that the service writes, or the profile is refused', async () => {
    const other = fixtures.profile({ version: 2, labelSyntax: 'json' }, undefined, undefined, (assembled) => assembled.replace('<LabelSyntax>json</LabelSyntax>', '<LabelSyntax>cbor</LabelSyntax>'));

    const { status, body } = await imported(server, other);

    assert.deepEqual([status, body.error], [422, 'The profile must name the syntax of its labels, xml or json']);
  });
});
