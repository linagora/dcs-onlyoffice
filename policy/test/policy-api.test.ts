import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { copyFile, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import { asClient, EXAMPLE_POLICIES, policyServer } from './client.ts';
import { listableDemoSpifs } from './demo-policy.ts';

interface LabelView {
  code: string;
  classification: string;
  categories: { tagSet: string; type: string; values: string[] }[];
  marking: { text: string; color: string | null };
}

interface ValidationAnswer {
  valid: boolean;
  label: unknown;
}

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const BROKEN_SPIFS = path.join(import.meta.dirname, 'fixtures', 'broken');
const REFERENCE_LABEL = readFileSync(path.join(import.meta.dirname, 'fixtures', 'reference-label.xml'), 'utf8');
const FIXED_NOW = (): Date => new Date('2026-09-26T12:00:00Z');

function validationAnswerOf(body: unknown): ValidationAnswer {
  assert.ok(typeof body === 'object' && body !== null && 'valid' in body && typeof body.valid === 'boolean', 'expected a validation answer');
  return { valid: body.valid, label: 'label' in body ? body.label : null };
}

// Whitespace between and inside tags carries no meaning here.
function compactXml(xml: string): string {
  return xml
    .replace(/<\?xml[^>]*\?>/, '')
    .replace(/>\s+</g, '><')
    .replace(/\s+/g, ' ')
    .replace(/ >/g, '>')
    .trim();
}

async function listLabels(server: FastifyInstance, policy: string, lang?: string): Promise<LabelView[]> {
  const query = lang === undefined ? '' : `?lang=${lang}`;
  const response = await server.inject({ headers: asClient, method: 'GET', url: `/policies/${policy}/labels${query}` });
  assert.equal(response.statusCode, 200);
  const body: unknown = response.json();
  assert.ok(Array.isArray(body), 'expected a label list');
  return body as LabelView[]; // SAFETY: the service's label views; each test compares the fields it names
}

// The markings of the labels of those codes, in that order.
function markingsOf(labels: LabelView[], codes: string[]): (string | undefined)[] {
  return codes.map((code) => labels.find((label) => label.code === code)?.marking.text);
}

// The demo policy as its version 2 had it (ADR 0022), without the six nations
// that version 3 added (ADR 0024), beyond which its labels cannot be listed:
// NON PROTEGE takes any set of the three Context values, and DIFFUSION
// RESTREINTE any set of them with SPECIAL FRANCE, or with any set of the five
// nations it may be released to: 8 + 8 + 8 × 32 labels.
const DEMO_LABEL_COUNT = 272;
// The labels of version 1, whose codes version 2 keeps.
const FIRST_VERSION_CODES = ['DEMO-FR:1', 'DEMO-FR:2', 'DEMO-FR:2/1.1', 'DEMO-FR:2/2.1'];
// Labels that version 2 adds: SPECIAL FRANCE in the national context, a
// mission's context released to two nations, and every category but SPECIAL
// FRANCE.
const SECOND_VERSION_CODES = ['DEMO-FR:2/1.1/4.1', 'DEMO-FR:2/4.2/2.2+3', 'DEMO-FR:2/4.1+2+3/2.1+2+3+4+5'];

// The label of a validation or document-label answer.
function labelOf(body: unknown): LabelView {
  assert.ok(typeof body === 'object' && body !== null && 'label' in body, 'expected an answer with a label');
  return body.label as LabelView; // SAFETY: the service's label view; each test compares the fields it names
}

// The XML of a serialization answer.
function xmlOf(body: unknown): string {
  assert.ok(typeof body === 'object' && body !== null && 'xml' in body && typeof body.xml === 'string', 'expected an answer with XML');
  return body.xml;
}

// A route of each module of the service, which a caller names a person to.
const ROUTES: { method: 'GET' | 'POST'; url: string }[] = [
  { method: 'GET', url: '/policies' },
  { method: 'GET', url: '/policies/DEMO-FR/labels' },
  { method: 'POST', url: '/policies/DEMO-FR/labels/steps' },
  { method: 'POST', url: '/policies/DEMO-FR/labels/offered' },
  { method: 'GET', url: '/policies/DEMO-FR/clearance-choices' },
  { method: 'GET', url: '/policies/DEMO-FR/opentdf' },
  { method: 'POST', url: '/policies/DEMO-FR/access-decision' },
  { method: 'POST', url: '/policies/DEMO-FR/document-label' },
  { method: 'POST', url: '/labels/decisions' },
  { method: 'POST', url: '/labels/lowering' },
  { method: 'POST', url: '/documents/fictional-document/portions/p-1/lock' },
  { method: 'GET', url: '/directory/clearances' },
  { method: 'GET', url: '/missions/profiles' },
  { method: 'POST', url: '/missions/profiles' },
  { method: 'GET', url: '/no-such-route' },
];

describe('the callers of the policy service', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR' });
  });
  after(async () => {
    await server.close();
  });

  it('answers anybody on its health check', async () => {
    const response = await server.inject({ method: 'GET', url: '/healthz' });

    assert.deepEqual([response.statusCode, response.json()], [200, { status: 'ok' }]);
  });

  it('refuses every other route to a caller without the client secret, whoever the caller says they are', async () => {
    const named = { 'x-user-email': encodeURIComponent('alice.martin@dcs.test'), 'x-user-groups': 'dcs-maquette-admin' };
    for (const { method, url } of ROUTES) {
      for (const headers of [named, { ...named, authorization: 'Bearer fictional-wrong-secret' }]) {
        const response = await server.inject({ method, url, headers, ...(method === 'POST' ? { payload: {} } : {}) });

        assert.deepEqual(
          [response.statusCode, response.headers['www-authenticate'], response.json()],
          [401, 'Bearer', { error: 'Only the components of the stack may call the policy service' }],
          `${method} ${url}`,
        );
      }
    }
  });
});

describe('policy API with the demo SPIF', () => {
  let server: FastifyInstance;
  // The demo policy without the nations of its version 3, whose labels can be
  // listed.
  let listable: FastifyInstance;
  before(async () => {
    server = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', markingLanguage: 'fr' });
    listable = await policyServer({ spifDirectory: await listableDemoSpifs(), governingPolicy: 'DEMO-FR', markingLanguage: 'fr' });
  });
  after(async () => {
    await server.close();
    await listable.close();
  });

  it('lists the demo policies, each with its default label, the national one governing outside missions', async () => {
    const response = await server.inject({ headers: asClient, method: 'GET', url: '/policies' });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.json(), [
      {
        name: 'DEMO-ALLIANCE',
        oid: '2.25.262009453715340211736487108547298361412',
        defaultLabel: {
          code: 'DEMO-ALLIANCE:1',
          policy: 'DEMO-ALLIANCE',
          classification: 'ALLIANCE UNCLASSIFIED',
          categories: [],
          marking: { text: 'ALLIANCE SANS CLASSIFICATION', color: '#1565C0' },
        },
        governing: false,
      },
      {
        name: 'DEMO-FR',
        oid: '2.25.166231019600111174217682845337071458325',
        defaultLabel: { code: 'DEMO-FR:1', policy: 'DEMO-FR', classification: 'NON PROTEGE', categories: [], marking: { text: 'NON PROTÉGÉ', color: '#2E7D32' } },
        governing: true,
      },
    ]);
  });

  it('lists the labels the demo policy allows, fewest categories first, with their French markings', async () => {
    const labels = await listLabels(listable, 'DEMO-FR');

    assert.equal(labels.length, DEMO_LABEL_COUNT);
    assert.deepEqual(
      labels.slice(0, 10).map((label) => label.marking.text),
      [
        'NON PROTÉGÉ',
        'NON PROTÉGÉ – NATIONAL',
        'NON PROTÉGÉ – NORTHWIND 26',
        'NON PROTÉGÉ – SOUTHERN CROSS 27',
        'NON PROTÉGÉ – NATIONAL, NORTHWIND 26',
        'NON PROTÉGÉ – NATIONAL, SOUTHERN CROSS 27',
        'NON PROTÉGÉ – NORTHWIND 26, SOUTHERN CROSS 27',
        'NON PROTÉGÉ – NATIONAL, NORTHWIND 26, SOUTHERN CROSS 27',
        'DIFFUSION RESTREINTE',
        'DIFFUSION RESTREINTE – SPÉCIAL FRANCE',
      ],
    );
    assert.deepEqual(markingsOf(labels, [...FIRST_VERSION_CODES, ...SECOND_VERSION_CODES]), [
      'NON PROTÉGÉ',
      'DIFFUSION RESTREINTE',
      'DIFFUSION RESTREINTE – SPÉCIAL FRANCE',
      'DIFFUSION RESTREINTE – DIFFUSION OTAN',
      'DIFFUSION RESTREINTE – SPÉCIAL FRANCE – NATIONAL',
      'DIFFUSION RESTREINTE – NORTHWIND 26 – DIFFUSION FRA, GBR',
      'DIFFUSION RESTREINTE – NATIONAL, NORTHWIND 26, SOUTHERN CROSS 27 – DIFFUSION OTAN, FRA, GBR, DEU, ITA',
    ]);
  });

  it('keeps the Releasable To prefix in a language the demo policy lacks', async () => {
    const labels = await listLabels(listable, 'DEMO-FR', 'de');
    assert.deepEqual(markingsOf(labels, [...FIRST_VERSION_CODES, 'DEMO-FR:2/4.2/2.2+3']), [
      'NON PROTEGE',
      'DIFFUSION RESTREINTE',
      'DIFFUSION RESTREINTE – SPECIAL FRANCE',
      'DIFFUSION RESTREINTE – DIFFUSION NATO',
      'DIFFUSION RESTREINTE – NORTHWIND 26 – DIFFUSION FRA, GBR',
    ]);
  });

  it('gives every label a stable short code and the colour of its classification', async () => {
    const labels = await listLabels(listable, 'DEMO-FR');
    const colourOf = (code: string): string | null | undefined => labels.find((label) => label.code === code)?.marking.color;
    assert.deepEqual(
      [...FIRST_VERSION_CODES, ...SECOND_VERSION_CODES].map((code) => [code, colourOf(code)]),
      [
        ['DEMO-FR:1', '#2E7D32'],
        ['DEMO-FR:2', '#E8590C'],
        ['DEMO-FR:2/1.1', '#E8590C'],
        ['DEMO-FR:2/2.1', '#E8590C'],
        ['DEMO-FR:2/1.1/4.1', '#E8590C'],
        ['DEMO-FR:2/4.2/2.2+3', '#E8590C'],
        ['DEMO-FR:2/4.1+2+3/2.1+2+3+4+5', '#E8590C'],
      ],
    );
    assert.equal(new Set(labels.map((label) => label.code)).size, DEMO_LABEL_COUNT, 'each label its own code');
  });

  it('describes a label with its classification and typed categories', async () => {
    const labels = await listLabels(listable, 'DEMO-FR');
    const specialFrance = labels.find((label) => label.code === 'DEMO-FR:2/1.1');
    assert.deepEqual(specialFrance?.classification, 'DIFFUSION RESTREINTE');
    assert.deepEqual(specialFrance?.categories, [
      { tagSet: 'Special Handling', type: 'RESTRICTIVE', values: ['SPECIAL FRANCE'] },
    ]);
  });

  async function validateDemo(body: Record<string, unknown>): Promise<ValidationAnswer> {
    const response = await server.inject({ headers: asClient, method: 'POST', url: '/policies/DEMO-FR/labels/validate', payload: body });
    assert.equal(response.statusCode, 200);
    return validationAnswerOf(response.json());
  }

  it('accepts SPECIAL FRANCE on DIFFUSION RESTREINTE and renders its marking', async () => {
    const answer = await validateDemo({
      classification: 'DIFFUSION RESTREINTE',
      categories: [{ tagSet: 'Special Handling', values: ['SPECIAL FRANCE'] }],
    });
    assert.equal(answer.valid, true);
    assert.equal(labelOf(answer).marking.text, 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE');
  });

  it('refuses SPECIAL FRANCE on NON PROTEGE', async () => {
    const answer = await validateDemo({
      classification: 'NON PROTEGE',
      categories: [{ tagSet: 'Special Handling', values: ['SPECIAL FRANCE'] }],
    });
    assert.equal(answer.valid, false);
  });

  it('refuses a release to NATO on NON PROTEGE', async () => {
    const answer = await validateDemo({
      classification: 'NON PROTEGE',
      categories: [{ tagSet: 'Releasable To', values: ['NATO'] }],
    });
    assert.equal(answer.valid, false);
  });

  it('refuses SPECIAL FRANCE together with a release to NATO', async () => {
    const answer = await validateDemo({
      classification: 'DIFFUSION RESTREINTE',
      categories: [
        { tagSet: 'Special Handling', values: ['SPECIAL FRANCE'] },
        { tagSet: 'Releasable To', values: ['NATO'] },
      ],
    });
    assert.equal(answer.valid, false);
  });

  it('answers 404 for an unknown policy', async () => {
    const response = await server.inject({ headers: asClient, method: 'GET', url: '/policies/UNKNOWN/labels' });
    assert.equal(response.statusCode, 404);
  });
});

describe('policy API with the demo SPIF in English', () => {
  // The demo policy without the nations of its version 3, whose labels can be
  // listed.
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({ spifDirectory: await listableDemoSpifs(), governingPolicy: 'DEMO-FR', markingLanguage: 'en' });
  });
  after(async () => {
    await server.close();
  });

  it('lists the labels the demo policy allows, with their English markings', async () => {
    const labels = await listLabels(server, 'DEMO-FR');

    assert.equal(labels.length, DEMO_LABEL_COUNT);
    assert.deepEqual(markingsOf(labels, [...FIRST_VERSION_CODES, ...SECOND_VERSION_CODES]), [
      'NOT PROTECTED',
      'RESTRICTED',
      'RESTRICTED – SPECIAL FRANCE',
      'RESTRICTED – RELEASABLE TO NATO',
      'RESTRICTED – SPECIAL FRANCE – NATIONAL',
      'RESTRICTED – NORTHWIND 26 – RELEASABLE TO FRA, GBR',
      'RESTRICTED – NATIONAL, NORTHWIND 26, SOUTHERN CROSS 27 – RELEASABLE TO NATO, FRA, GBR, DEU, ITA',
    ]);
  });
});

// Expected markings and verdicts come from running spiffing-java on the same
// SPIF and label (docs/research/labelling-standards.md, section 6.3).
describe('label validation with the reference EXAMPLE SPIF', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({ ...EXAMPLE_POLICIES, markingLanguage: 'en' });
  });
  after(async () => {
    await server.close();
  });

  async function validate(body: Record<string, unknown>, lang?: string): Promise<{ statusCode: number; json: ValidationAnswer }> {
    const query = lang === undefined ? '' : `?lang=${lang}`;
    const response = await server.inject({ headers: asClient, method: 'POST', url: `/policies/EXAMPLE/labels/validate${query}`, payload: body });
    return { statusCode: response.statusCode, json: validationAnswerOf(response.json()) };
  }

  const referenceLabel = {
    classification: 'RESTRICTED',
    categories: [
      { tagSet: 'Special Handling', values: ['ALPHA'] },
      { tagSet: 'Releasable To', values: ['XAA', 'XBB'] },
    ],
  };

  it('accepts the reference label and renders its marking', async () => {
    const { statusCode, json } = await validate(referenceLabel);
    assert.equal(statusCode, 200);
    assert.equal(json.valid, true);
    assert.deepEqual(labelOf(json).marking.text, 'EXAMPLE RESTRICTED ALPHA REL TO XAA, XBB');
  });

  it('renders the marking in another language when the SPIF has phrases for it', async () => {
    const { json } = await validate(referenceLabel, 'fr');
    assert.deepEqual(labelOf(json).marking.text, 'EXAMPLE RESTREINT ALPHA REL TO XAA, XBB');
  });

  it('refuses a category excluded at the classification', async () => {
    const { json } = await validate({ classification: 'UNCLASSIFIED', categories: [{ tagSet: 'Special Handling', values: ['ALPHA'] }] });
    assert.equal(json.valid, false);
  });

  it('refuses a category that excludes another one', async () => {
    const { json } = await validate({
      classification: 'RESTRICTED',
      categories: [
        { tagSet: 'Special Handling', values: ['BRAVO'] },
        { tagSet: 'Releasable To', values: ['XAA'] },
      ],
    });
    assert.equal(json.valid, false);
  });

  it('refuses a category whose required category is missing', async () => {
    const { json } = await validate({ classification: 'RESTRICTED', categories: [{ tagSet: 'Releasable To', values: ['XBB'] }] });
    assert.equal(json.valid, false);
  });

  it('refuses an unknown classification', async () => {
    const { json } = await validate({ classification: 'TOP SECRET', categories: [] });
    assert.equal(json.valid, false);
  });

  it('matches names without regard to case and answers with the SPIF spelling', async () => {
    const { json } = await validate({ classification: 'restricted', categories: [{ tagSet: 'releasable to', values: ['xaa'] }] });
    assert.equal(json.valid, true);
    assert.deepEqual(labelOf(json).categories, [{ tagSet: 'Releasable To', type: 'PERMISSIVE', values: ['XAA'] }]);
  });
});

// The reference label was validated against the ADatP-4774 XSD and by
// spiffing-java (docs/research/labelling-standards.md, section 2.5).
describe('ADatP-4774 serialization', () => {
  let exampleServer: FastifyInstance;
  let demoServer: FastifyInstance;
  before(async () => {
    exampleServer = await policyServer({ ...EXAMPLE_POLICIES, now: FIXED_NOW, reviewPeriodYears: 5 });
    demoServer = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', now: FIXED_NOW, reviewPeriodYears: 5 });
  });
  after(async () => {
    await exampleServer.close();
    await demoServer.close();
  });

  it('produces the reference originator label for a label code', async () => {
    const response = await exampleServer.inject({
      headers: { ...asClient, 'x-user-email': encodeURIComponent('author@example.org') },
      method: 'POST',
      url: '/policies/EXAMPLE/labels/adatp4774',
      payload: { code: 'EXAMPLE:2/1.1/2.1+2' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(compactXml(xmlOf(response.json())), compactXml(REFERENCE_LABEL));
  });

  it('serializes a demo label with its policy OID and typed category', async () => {
    const response = await demoServer.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/DEMO-FR/labels/adatp4774',
      payload: { code: 'DEMO-FR:2/1.1' },
    });
    assert.equal(response.statusCode, 200);
    assert.equal(
      compactXml(xmlOf(response.json())),
      compactXml(`<slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0" ReviewDateTime="2031-09-26T00:00:00Z">
        <slab:ConfidentialityInformation>
          <slab:PolicyIdentifier URI="urn:oid:2.25.166231019600111174217682845337071458325">DEMO-FR</slab:PolicyIdentifier>
          <slab:Classification>DIFFUSION RESTREINTE</slab:Classification>
          <slab:Category Type="RESTRICTIVE" TagName="Special Handling" URI="urn:oid:2.25.166231019600111174217682845337071458325.1">
            <slab:GenericValue>SPECIAL FRANCE</slab:GenericValue>
          </slab:Category>
        </slab:ConfidentialityInformation>
        <slab:CreationDateTime>2026-09-26T12:00:00Z</slab:CreationDateTime>
      </slab:originatorConfidentialityLabel>`),
    );
  });

  it('refuses a code that does not designate a valid label', async () => {
    const response = await demoServer.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/DEMO-FR/labels/adatp4774',
      payload: { code: 'DEMO-FR:1/1.1' },
    });
    assert.equal(response.statusCode, 422);
  });
});

// The label bound in an envelope is ADatP-4774 XML: reading it back gives the
// label it designates, which the panel compares with the portion's label in
// clear.
describe('ADatP-4774 reading', () => {
  let exampleServer: FastifyInstance;
  let demoServer: FastifyInstance;
  before(async () => {
    exampleServer = await policyServer({ ...EXAMPLE_POLICIES, markingLanguage: 'en' });
    demoServer = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', markingLanguage: 'fr' });
  });
  after(async () => {
    await exampleServer.close();
    await demoServer.close();
  });

  async function read(server: FastifyInstance, payload: Record<string, string>): Promise<{ statusCode: number; body: unknown }> {
    const response = await server.inject({ headers: asClient, method: 'POST', url: '/labels/parse', payload });
    return { statusCode: response.statusCode, body: response.json() };
  }

  it('reads the reference originator label', async () => {
    const { statusCode, body } = await read(exampleServer, { xml: REFERENCE_LABEL });
    assert.equal(statusCode, 200);
    assert.equal(labelOf(body).code, 'EXAMPLE:2/1.1/2.1+2');
  });

  it('reads back the label a code was serialized to, with its marking', async () => {
    const serialized = await demoServer.inject({ headers: asClient, method: 'POST', url: '/policies/DEMO-FR/labels/adatp4774', payload: { code: 'DEMO-FR:2/1.1' } });
    const { statusCode, body } = await read(demoServer, { xml: xmlOf(serialized.json()) });
    assert.equal(statusCode, 200);
    assert.equal(labelOf(body).code, 'DEMO-FR:2/1.1');
    assert.equal(labelOf(body).marking.text, 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE');
  });

  // ADatP-4774 Appendix 1 lets a label carry more than the service writes: a
  // privacy mark, an originator named otherwise than by an e-mail address, a
  // succession, and elements and attributes of other namespaces, which other
  // systems MAY ignore.
  const extension = 'xmlns:nat="urn:example:fictional-national-extension"';
  const additions: [string, string, string][] = [
    ['a privacy mark', '<slab:Classification>RESTRICTED</slab:Classification>', '<slab:Classification>RESTRICTED</slab:Classification><slab:PrivacyMark>CLEAR</slab:PrivacyMark>'],
    [
      'an element of another namespace in its confidentiality information',
      '</slab:ConfidentialityInformation>',
      `<nat:Handling ${extension}>Fictional national handling</nat:Handling></slab:ConfidentialityInformation>`,
    ],
    [
      'an originator named by a distinguished name',
      '<slab:OriginatorID IDType="rfc822Name">author@example.org</slab:OriginatorID>',
      '<slab:OriginatorID IDType="directoryName">CN=Fictional author, O=Fictional ministry</slab:OriginatorID>',
    ],
    [
      'a succession',
      '</slab:originatorConfidentialityLabel>',
      '<slab:SuccessionHandling><slab:SuccessionDateTime>2030-01-01T00:00:00Z</slab:SuccessionDateTime><slab:SuccessorConfidentialityLabel>' +
        '<slab:ConfidentialityInformation><slab:PolicyIdentifier>EXAMPLE</slab:PolicyIdentifier><slab:Classification>UNCLASSIFIED</slab:Classification></slab:ConfidentialityInformation>' +
        '<slab:CreationDateTime>2026-09-26T12:00:00Z</slab:CreationDateTime></slab:SuccessorConfidentialityLabel></slab:SuccessionHandling></slab:originatorConfidentialityLabel>',
    ],
    ['an element of another namespace after its creation time', '</slab:originatorConfidentialityLabel>', `<nat:Origin ${extension}>Fictional system</nat:Origin></slab:originatorConfidentialityLabel>`],
    ['an identifier and an attribute of another namespace', 'ReviewDateTime=', `Id="fictional-label" ${extension} nat:origin="Fictional system" ReviewDateTime=`],
  ];
  for (const [addition, before, after] of additions) {
    it(`reads a label that carries ${addition}`, async () => {
      const xml = REFERENCE_LABEL.replace(before, after);
      assert.notEqual(xml, REFERENCE_LABEL);

      const { statusCode, body } = await read(exampleServer, { xml });

      assert.equal(statusCode, 200);
      assert.equal(labelOf(body).code, 'EXAMPLE:2/1.1/2.1+2');
    });
  }

  it('refuses a label of a policy it does not hold, or that the policy does not allow', async () => {
    assert.equal((await read(demoServer, { xml: REFERENCE_LABEL })).statusCode, 422);
    assert.equal((await read(exampleServer, { xml: REFERENCE_LABEL.replace('XBB', 'XZZ') })).statusCode, 422);
    const otherIdentifier = REFERENCE_LABEL.replace(/URI="urn:oid:[^"]*">EXAMPLE</, 'URI="urn:oid:1.2.3">EXAMPLE<');
    assert.notEqual(otherIdentifier, REFERENCE_LABEL);
    assert.equal((await read(exampleServer, { xml: otherIdentifier })).statusCode, 422);
  });

  it('refuses what is not an originator label in the form the service writes', async () => {
    const twoClassifications = REFERENCE_LABEL.replace(/(<slab:Classification>[^<]*<\/slab:Classification>)/, '$1<slab:Classification>UNCLASSIFIED</slab:Classification>');
    const lacvValue = REFERENCE_LABEL.replace('<slab:GenericValue>XBB</slab:GenericValue>', '<slab:LACV>2</slab:LACV>');
    // The schema lets confidentiality information carry elements of other
    // namespaces (xs:any ##other), never elements of no namespace.
    const unqualified = REFERENCE_LABEL.replace('</slab:ConfidentialityInformation>', '<Handling>Fictional handling</Handling></slab:ConfidentialityInformation>');
    assert.notEqual(twoClassifications, REFERENCE_LABEL);
    assert.notEqual(lacvValue, REFERENCE_LABEL);
    assert.notEqual(unqualified, REFERENCE_LABEL);
    for (const xml of [twoClassifications, lacvValue, unqualified, '<!DOCTYPE label [<!ENTITY a "a">]><label/>', '<label/>', 'not xml']) {
      assert.equal((await read(exampleServer, { xml })).statusCode, 400, xml.slice(0, 60));
    }
    assert.equal((await read(exampleServer, {})).statusCode, 400);
  });

  // The reference originator label in the JSON syntax of ADatP-4774.7, which
  // the service reads whatever its form, canonical or not.
  const alpha = { type: 'R', name: 'Special Handling', uri: 'urn:oid:2.25.283505922519774543341581604402970826256.1', vals: ['ALPHA'] };
  const releasable = { type: 'P', name: 'Releasable To', uri: 'urn:oid:2.25.283505922519774543341581604402970826256.2', vals: ['XAA', 'XBB'] };
  const referenceInJson = {
    pol: 'EXAMPLE',
    puri: 'urn:oid:2.25.283505922519774543341581604402970826256',
    cls: 'RESTRICTED',
    catl: [alpha, releasable],
    orig: { type: 'rfc822', id: 'author@example.org' },
    dcr: '2026-09-26T12:00:00Z',
    drv: '2031-09-26T00:00:00Z',
  };

  async function readJson(server: FastifyInstance, label: object): Promise<{ statusCode: number; body: unknown }> {
    return read(server, { xml: JSON.stringify(label, null, 2) });
  }

  const successor = { pol: 'EXAMPLE', cls: 'UNCLASSIFIED', dcr: '2026-09-26T12:00:00Z' };
  const labelsInJson: [string, object][] = [
    ['what the service writes', { ocl: referenceInJson }],
    ['the members alone that its schema requires', { ocl: { pol: 'EXAMPLE', cls: 'RESTRICTED', catl: [alpha, releasable].map(({ type, name, vals }) => ({ type, name, vals })), dcr: '2026-09-26T12:00:00Z' } }],
    ['a privacy mark', { ocl: { ...referenceInJson, pm: 'CLEAR' } }],
    ['an originator named by a distinguished name', { ocl: { ...referenceInJson, orig: { type: 'dir', id: 'CN=Fictional author, O=Fictional ministry' } } }],
    ['a succession', { ocl: { ...referenceInJson, dsn: '2030-01-01T00:00:00Z', scl: successor } }],
    ['an alternative label beside it', { ocl: referenceInJson, acl: { ...successor, pol: 'OTHER' } }],
    ['an identifier, and members of its own', { ocl: { ...referenceInJson, idt: 'fictional-label', 'x-nat': 'Fictional handling' }, 'x-nat': { origin: 'Fictional system' } }],
  ];
  for (const [content, label] of labelsInJson) {
    it(`reads a label in JSON that carries ${content}`, async () => {
      const { statusCode, body } = await readJson(exampleServer, label);

      assert.equal(statusCode, 200);
      assert.equal(labelOf(body).code, 'EXAMPLE:2/1.1/2.1+2');
    });
  }

  it('refuses a label in JSON of a policy it does not hold, or that the policy does not allow', async () => {
    assert.equal((await readJson(demoServer, { ocl: referenceInJson })).statusCode, 422);
    assert.equal((await readJson(exampleServer, { ocl: { ...referenceInJson, catl: [alpha, { ...releasable, vals: ['XAA', 'XZZ'] }] } })).statusCode, 422);
    assert.equal((await readJson(exampleServer, { ocl: { ...referenceInJson, puri: 'urn:oid:1.2.3' } })).statusCode, 422);
  });

  const { pol, cls, ...withoutPolicyNorClassification } = referenceInJson;
  const malformed: [string, object][] = [
    ['no originator label', { acl: referenceInJson }],
    ['a list in place of its originator label', { ocl: [referenceInJson] }],
    ['no policy', { ocl: { cls, ...withoutPolicyNorClassification } }],
    ['no classification', { ocl: { pol, ...withoutPolicyNorClassification } }],
    ['an empty classification', { ocl: { ...referenceInJson, cls: '' } }],
    ['a number as its policy identifier', { ocl: { ...referenceInJson, puri: 4774 } }],
    ['a category in place of the list of them', { ocl: { ...referenceInJson, catl: alpha } }],
    ['a category without a name', { ocl: { ...referenceInJson, catl: [{ type: 'R', vals: ['ALPHA'] }] } }],
    ['a category without a value', { ocl: { ...referenceInJson, catl: [{ ...alpha, vals: [] }] } }],
    ['a value that is not a text', { ocl: { ...referenceInJson, catl: [{ ...alpha, vals: ['ALPHA', 2] }] } }],
  ];
  for (const [content, label] of malformed) {
    it(`refuses JSON that holds ${content}`, async () => {
      assert.equal((await readJson(exampleServer, label)).statusCode, 400);
    });
  }
});

describe('document label rollup with the demo SPIF', () => {
  let clearParts: FastifyInstance;
  let highWaterMark: FastifyInstance;
  let clearPartsInEnglish: FastifyInstance;
  before(async () => {
    clearParts = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', markingLanguage: 'fr', now: FIXED_NOW });
    // A national context needs the clear-parts rule: the high-water-mark
    // server loads the demo SPIF with settings that declare none.
    const withoutNationalContext = await mkdtemp(path.join(tmpdir(), 'dcs-demo-spif-'));
    await copyFile(path.join(DEMO_SPIFS, 'demo-fr.spif.xml'), path.join(withoutNationalContext, 'demo-fr.spif.xml'));
    const { nationalContext, ...settings } = JSON.parse(await readFile(path.join(DEMO_SPIFS, 'demo-fr.spif.json'), 'utf8'));
    assert.notEqual(nationalContext, undefined);
    await writeFile(path.join(withoutNationalContext, 'demo-fr.spif.json'), JSON.stringify(settings));
    highWaterMark = await policyServer({
      spifDirectory: withoutNationalContext,
      markingLanguage: 'fr',
      now: FIXED_NOW,
      rollupRule: 'high-water-mark',
    });
    clearPartsInEnglish = await policyServer({ spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', markingLanguage: 'en', now: FIXED_NOW });
  });
  after(async () => {
    await clearParts.close();
    await highWaterMark.close();
    await clearPartsInEnglish.close();
  });

  async function documentLabel(server: FastifyInstance, base: string, portions: string[]): Promise<{ label: LabelView; moreRestrictivePortions: unknown }> {
    const response = await server.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/DEMO-FR/document-label',
      payload: { base, portions },
    });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    return { label: labelOf(body), moreRestrictivePortions: typeof body === 'object' && body !== null && 'moreRestrictivePortions' in body ? body.moreRestrictivePortions : null };
  }

  it('keeps the base label and flags a more restrictive portion under the clear-parts rule', async () => {
    const result = await documentLabel(clearParts, 'DEMO-FR:2/2.1', ['DEMO-FR:2/1.1']);
    assert.equal(result.moreRestrictivePortions, true);
    assert.equal(result.label.code, 'DEMO-FR:2/2.1/3.1');
    assert.equal(
      result.label.marking.text,
      'DIFFUSION RESTREINTE – DIFFUSION OTAN – CONTIENT DES PORTIONS PLUS RESTRICTIVES',
    );
  });

  it('flags a more restrictive portion in English', async () => {
    const result = await documentLabel(clearPartsInEnglish, 'DEMO-FR:2/2.1', ['DEMO-FR:2/1.1']);
    assert.equal(
      result.label.marking.text,
      'RESTRICTED – RELEASABLE TO NATO – CONTAINS MORE RESTRICTIVE PORTIONS',
    );
  });

  const NP = 'DEMO-FR:1';
  const DR = 'DEMO-FR:2';
  const DR_SF = 'DEMO-FR:2/1.1';
  const DR_NATO = 'DEMO-FR:2/2.1';

  // Every base label against every portion label. A portion is more
  // restrictive when a reader allowed by the base label can be refused the
  // portion by the SPIF access decision: higher classification, a restrictive
  // category the base lacks, or a permissive category the base does not
  // impose. Plain DIFFUSION RESTREINTE imposes no release category, so a
  // portion releasable to NATO only is more restrictive than it, while a
  // portion without release category never is on that account.
  const clearPartsMatrix: Record<string, Record<string, string>> = {
    [NP]: { [NP]: NP, [DR]: 'DEMO-FR:1/3.1', [DR_SF]: 'DEMO-FR:1/3.1', [DR_NATO]: 'DEMO-FR:1/3.1' },
    [DR]: { [NP]: DR, [DR]: DR, [DR_SF]: 'DEMO-FR:2/3.1', [DR_NATO]: 'DEMO-FR:2/3.1' },
    [DR_SF]: { [NP]: DR_SF, [DR]: DR_SF, [DR_SF]: DR_SF, [DR_NATO]: 'DEMO-FR:2/1.1/3.1' },
    [DR_NATO]: { [NP]: DR_NATO, [DR]: DR_NATO, [DR_SF]: 'DEMO-FR:2/2.1/3.1', [DR_NATO]: DR_NATO },
  };
  for (const [base, row] of Object.entries(clearPartsMatrix)) {
    for (const [portion, expected] of Object.entries(row)) {
      it(`clear-parts: ${base} with [${portion}] gives ${expected}`, async () => {
        assert.equal((await documentLabel(clearParts, base, [portion])).label.code, expected);
      });
    }
  }

  const clearPartsSeveralPortionsCases: [string, string[], string][] = [
    [DR_NATO, [NP, DR_NATO], DR_NATO],
    [NP, [NP, DR_SF], 'DEMO-FR:1/3.1'],
    [DR, [], DR],
  ];
  for (const [base, portions, expected] of clearPartsSeveralPortionsCases) {
    it(`clear-parts: ${base} with [${portions.join(', ')}] gives ${expected}`, async () => {
      assert.equal((await documentLabel(clearParts, base, portions)).label.code, expected);
    });
  }

  // ADatP-4774.1 section 4.4: highest classification, restrictive categories
  // united, permissive categories intersected and dropped when one label lacks
  // them. The standard reads release categories as widening dissemination: a
  // part without one makes the whole not releasable. So NON PROTÉGÉ with
  // DIFFUSION RESTREINTE releasable to NATO gives plain DIFFUSION RESTREINTE,
  // although the access decision would refuse the second part to a reader
  // without NATO. The clear-parts rule flags that case.
  const highWaterMarkMatrix: Record<string, Record<string, string>> = {
    [NP]: { [NP]: NP, [DR]: DR, [DR_SF]: DR_SF, [DR_NATO]: DR },
    [DR]: { [NP]: DR, [DR]: DR, [DR_SF]: DR_SF, [DR_NATO]: DR },
    [DR_SF]: { [NP]: DR_SF, [DR]: DR_SF, [DR_SF]: DR_SF, [DR_NATO]: DR_SF },
    [DR_NATO]: { [NP]: DR, [DR]: DR, [DR_SF]: DR_SF, [DR_NATO]: DR_NATO },
  };
  for (const [base, row] of Object.entries(highWaterMarkMatrix)) {
    for (const [portion, expected] of Object.entries(row)) {
      it(`high-water-mark: ${base} with [${portion}] gives ${expected}`, async () => {
        assert.equal((await documentLabel(highWaterMark, base, [portion])).label.code, expected);
      });
    }
  }

  const highWaterMarkSeveralPortionsCases: [string, string[], string][] = [
    [DR_NATO, [DR_NATO, DR_NATO], DR_NATO],
    [DR_NATO, [DR_NATO, NP], DR],
    [DR_NATO, [], DR_NATO],
  ];
  for (const [base, portions, expected] of highWaterMarkSeveralPortionsCases) {
    it(`high-water-mark: ${base} with [${portions.join(', ')}] gives ${expected}`, async () => {
      assert.equal((await documentLabel(highWaterMark, base, portions)).label.code, expected);
    });
  }

  // The portion labels that the route calls more restrictive than the base
  // label, which a panel watches for copies in clear of their text: the same
  // whatever the roll-up rule, each once, in the order sent.
  async function moreRestrictiveLabels(server: FastifyInstance, base: string, portions: string[]): Promise<{ labels: unknown; flag: unknown }> {
    const response = await server.inject({ headers: asClient, method: 'POST', url: '/policies/DEMO-FR/document-label', payload: { base, portions } });
    assert.equal(response.statusCode, 200);
    const body: unknown = response.json();
    return {
      labels: typeof body === 'object' && body !== null && 'moreRestrictiveLabels' in body ? body.moreRestrictiveLabels : null,
      flag: typeof body === 'object' && body !== null && 'moreRestrictivePortions' in body ? body.moreRestrictivePortions : null,
    };
  }

  const moreRestrictiveThan: Record<string, string[]> = {
    [NP]: [DR, DR_SF, DR_NATO],
    [DR]: [DR_SF, DR_NATO],
    [DR_SF]: [DR_NATO],
    [DR_NATO]: [DR_SF],
  };
  for (const [base, expected] of Object.entries(moreRestrictiveThan)) {
    for (const [name, server] of [
      ['clear-parts', () => clearParts],
      ['high-water-mark', () => highWaterMark],
    ] as const) {
      it(`${name}: lists the portion labels more restrictive than ${base}`, async () => {
        const result = await moreRestrictiveLabels(server(), base, [NP, DR, DR_SF, DR_NATO]);
        assert.deepEqual(result.labels, expected);
        assert.equal(result.flag, true);
      });
    }
  }

  it('lists a portion label once, however many portions carry it', async () => {
    assert.deepEqual((await moreRestrictiveLabels(clearParts, DR, [DR_SF, NP, DR_SF, DR_SF])).labels, [DR_SF]);
  });

  it('lists no portion label when none is more restrictive, or when there is no portion', async () => {
    for (const [base, portions] of [
      [DR_NATO, []],
      [DR_SF, [DR_SF, DR, NP]],
      [NP, [NP]],
    ] as const) {
      const result = await moreRestrictiveLabels(clearParts, base, [...portions]);
      assert.deepEqual(result.labels, [], `${base} with [${portions.join(', ')}]`);
      assert.equal(result.flag, false);
    }
  });

  it('never offers the rollup indicator as a label an author can pick', async () => {
    const listable = await policyServer({ spifDirectory: await listableDemoSpifs(), governingPolicy: 'DEMO-FR', markingLanguage: 'fr', now: FIXED_NOW });
    try {
      const labels = await listLabels(listable, 'DEMO-FR');
      assert.equal(labels.some((label) => label.code.includes('/3.')), false);
    } finally {
      await listable.close();
    }
  });
});

// The expected part is the tested example of docs/research/labelling-standards.md,
// section 4.5, with the optional Category URIs that section 2.5 validates.
describe('ADatP-4778.2 document label part', () => {
  let server: FastifyInstance;
  before(async () => {
    server = await policyServer({ ...EXAMPLE_POLICIES, now: FIXED_NOW });
  });
  after(async () => {
    await server.close();
  });

  it('binds the document label to the listed package parts', async () => {
    const response = await server.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/EXAMPLE/document-label',
      payload: {
        base: 'EXAMPLE:2/1.1/2.1+2/3.1',
        portions: [],
        parts: [
          'word/document.xml',
          'word/styles.xml',
          'word/header1.xml',
          'word/footer1.xml',
          'word/footnotes.xml',
          'word/endnotes.xml',
          'word/comments.xml',
          'word/media/image1.png',
          'docProps/core.xml',
          'docProps/app.xml',
          'docProps/custom.xml',
        ],
      },
    });
    assert.equal(response.statusCode, 200);
    const oid = '2.25.283505922519774543341581604402970826256';
    assert.equal(
      compactXml(xmlOf(response.json())),
      compactXml(`<mb:BindingInformation xmlns:mb="urn:nato:stanag:4778:bindinginformation:1:0" xmlns:xmime="http://www.w3.org/2005/05/xmlmime">
        <mb:MetadataBindingContainer>
          <mb:MetadataBinding Id="mb-document">
            <mb:Metadata>
              <slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0" ReviewDateTime="2031-09-26T00:00:00Z">
                <slab:ConfidentialityInformation>
                  <slab:PolicyIdentifier URI="urn:oid:${oid}">EXAMPLE</slab:PolicyIdentifier>
                  <slab:Classification>RESTRICTED</slab:Classification>
                  <slab:Category Type="RESTRICTIVE" TagName="Special Handling" URI="urn:oid:${oid}.1">
                    <slab:GenericValue>ALPHA</slab:GenericValue>
                  </slab:Category>
                  <slab:Category Type="PERMISSIVE" TagName="Releasable To" URI="urn:oid:${oid}.2">
                    <slab:GenericValue>XAA</slab:GenericValue>
                    <slab:GenericValue>XBB</slab:GenericValue>
                  </slab:Category>
                  <slab:Category Type="INFORMATIVE" TagName="Administrative" URI="urn:oid:${oid}.3">
                    <slab:GenericValue>STAFF</slab:GenericValue>
                  </slab:Category>
                </slab:ConfidentialityInformation>
                <slab:CreationDateTime>2026-09-26T12:00:00Z</slab:CreationDateTime>
              </slab:originatorConfidentialityLabel>
            </mb:Metadata>
            <mb:DataReference URI="pack:///word/document.xml"/>
            <mb:DataReference URI="pack:///word/styles.xml"/>
            <mb:DataReference URI="pack:///word/header1.xml"/>
            <mb:DataReference URI="pack:///word/footer1.xml"/>
            <mb:DataReference URI="pack:///word/footnotes.xml"/>
            <mb:DataReference URI="pack:///word/endnotes.xml"/>
            <mb:DataReference URI="pack:///word/comments.xml"/>
            <mb:DataReference URI="pack:///word/media/image1.png" xmime:contentType="image/png"/>
            <mb:DataReference URI="pack:///docProps/core.xml"/>
            <mb:DataReference URI="pack:///docProps/app.xml"/>
            <mb:DataReference URI="pack:///docProps/custom.xml"/>
          </mb:MetadataBinding>
        </mb:MetadataBindingContainer>
      </mb:BindingInformation>`),
    );
  });

  it('references the parts a document always has when none are listed', async () => {
    const response = await server.inject({
      headers: asClient,
      method: 'POST',
      url: '/policies/EXAMPLE/document-label',
      payload: { base: 'EXAMPLE:1', portions: [] },
    });
    const uris = [...xmlOf(response.json()).matchAll(/DataReference URI="([^"]+)"/g)].map((match) => match[1]);
    assert.deepEqual(uris, [
      'pack:///word/document.xml',
      'pack:///word/styles.xml',
      'pack:///word/footnotes.xml',
      'pack:///word/endnotes.xml',
      'pack:///docProps/core.xml',
      'pack:///docProps/app.xml',
    ]);
  });

  // The binding the panel writes during an editing session, which each save
  // signs again, names the parts ONLYOFFICE always saves in the document's
  // format.
  it("references the parts of the document's format when none are listed", async () => {
    const referencesOf = async (packageKind: string): Promise<string[]> => {
      const response = await server.inject({
        headers: asClient,
        method: 'POST',
        url: '/policies/EXAMPLE/document-label',
        payload: { base: 'EXAMPLE:1', portions: [], packageKind },
      });
      return [...xmlOf(response.json()).matchAll(/DataReference URI="([^"]+)"/g)].map((match) => match[1] ?? '');
    };

    assert.deepEqual(await referencesOf('workbook'), [
      'pack:///xl/workbook.xml',
      'pack:///xl/styles.xml',
      'pack:///xl/sharedStrings.xml',
      'pack:///xl/worksheets/sheet1.xml',
      'pack:///docProps/core.xml',
      'pack:///docProps/app.xml',
    ]);
    assert.deepEqual(await referencesOf('text-document'), [
      'pack:///word/document.xml',
      'pack:///word/styles.xml',
      'pack:///word/footnotes.xml',
      'pack:///word/endnotes.xml',
      'pack:///docProps/core.xml',
      'pack:///docProps/app.xml',
    ]);
  });
});

describe('policy service start-up', () => {
  it('refuses to start on a SPIF it cannot read, naming the file', async () => {
    await assert.rejects(policyServer({ spifDirectory: BROKEN_SPIFS }), /broken\.spif\.xml/);
  });

  // A lenient parse would read "2oops" as 2, and a NaN limit would never apply.
  for (const maxSelection of ['2oops', 'none']) {
    it(`refuses a SPIF whose maxSelection is ${maxSelection}`, async () => {
      const directory = await mkdtemp(path.join(tmpdir(), 'dcs-spif-'));
      const demo = readFileSync(path.join(DEMO_SPIFS, 'demo-fr.spif.xml'), 'utf8');
      await writeFile(
        path.join(directory, 'demo-fr.spif.xml'),
        demo.replace('tagType="enumerated" enumType="permissive">', `tagType="enumerated" enumType="permissive" maxSelection="${maxSelection}">`),
      );
      await assert.rejects(policyServer({ spifDirectory: directory }), /maxSelection/);
    });
  }
});
