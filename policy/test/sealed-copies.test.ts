import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomBytes, verify } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { KeySigner } from '@dcs/pkcs11';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { type Assertion, LABEL_SCHEMA, signingInputOf } from './assertion-signing-input.ts';
import { bindingSigner, NOW } from './certificates.ts';
import { asClient, policyServer } from './client.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const WORKBOOK_TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind-logistics.xlsx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SECRET = 'fictional-sealed-copy-secret';
const DOCUMENT_ID = 'fictional-report-1a2b3c4d';
const BINDING_PART = 'customXml/item1.xml';
const DEMO_ATTRIBUTES = 'https://demo-fr.dcs.linagora.com/attr';
// What the portal sends the label authority: the assertion it gives the SDK
// and the signing input the SDK computes for its binding.
const SIGNING_REQUEST_HEADER = 'x-label-assertion-request';

// Codes of the demo SPIF's labels. DIFFUSION RESTREINTE with the informative
// category MORE RESTRICTIVE PORTIONS is the document label of a DIFFUSION
// RESTREINTE document that holds more restrictive portions.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SPECIAL_FRANCE = 'DEMO-FR:2/1.1';
const WITH_MORE_RESTRICTIVE_PORTIONS = 'DEMO-FR:2/3.1';

const DIFFUSION_RESTREINTE_ATTRIBUTES = [`${DEMO_ATTRIBUTES}/classification/value/diffusion-restreinte`];
const SPECIAL_FRANCE_ATTRIBUTES = [...DIFFUSION_RESTREINTE_ATTRIBUTES, `${DEMO_ATTRIBUTES}/special-handling/value/special-france`];

// A stored package, signed as the portal stores it, and the value of its
// signature, which the portal keeps as the latest for its document.
interface StoredPackage {
  file: Buffer;
  signatureValue: string;
}

interface StoredPackageOptions {
  base?: string;
  documentId?: string;
  template?: string;
  type?: string;
  // The label of a portion that the document holds, a text document's only.
  portion?: string;
  // Changes the package before the label authority signs its binding.
  prepare?: (zip: JSZip) => Promise<void>;
  signer?: FastifyInstance;
}

// What the portal sends along with a package.
interface PortalRequest {
  secret?: string | null;
  type?: string;
  headers?: Record<string, string>;
  service?: FastifyInstance;
}

describe('the sealed copies that the portal asks the label authority for', () => {
  let keys = '';
  // The certificate of the P-256 key that signs bound labels.
  let boundLabelCertificate = '';
  let server: FastifyInstance;
  // A policy service whose binding key is not the first one's, to sign what
  // the first one does not trust.
  let otherServer: FastifyInstance;

  before(async () => {
    keys = await mkdtemp(path.join(tmpdir(), 'sealed-copy-keys-'));
    for (const [name, curve] of [
      ['signer', 'secp384r1'],
      ['other-signer', 'secp384r1'],
      ['bound-label-signer', 'prime256v1'],
    ] as const) {
      execFileSync('openssl', ['ecparam', '-name', curve, '-genkey', '-noout', '-out', path.join(keys, `${name}.key`)]);
      execFileSync('openssl', ['req', '-new', '-x509', '-key', path.join(keys, `${name}.key`), '-out', path.join(keys, `${name}.pem`), '-days', '30', '-subj', `/CN=Fictional ${name}`]);
    }
    boundLabelCertificate = await readFile(path.join(keys, 'bound-label-signer.pem'), 'utf8');
    server = await signingServer('signer');
    otherServer = await signingServer('other-signer');
  });

  after(async () => {
    await server.close();
    await otherServer.close();
    await rm(keys, { recursive: true, force: true });
  });

  // A policy service that signs bindings with that key, and bound labels with
  // the P-256 key.
  async function signingServer(name: string): Promise<FastifyInstance> {
    return policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: { secret: SECRET, signer: await keySigner(name), boundLabelSigner: await keySigner('bound-label-signer') },
      now: () => NOW,
    });
  }

  async function keySigner(name: string): Promise<KeySigner> {
    return bindingSigner({ privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') });
  }

  // A document labelled `base`, whose binding the policy service signed for
  // the document, as the portal stores it.
  async function storedPackage({
    base = SPECIAL_FRANCE,
    documentId = DOCUMENT_ID,
    template = TEMPLATE,
    type = DOCX_TYPE,
    portion,
    prepare,
    signer = server,
  }: StoredPackageOptions = {}): Promise<StoredPackage> {
    const zip = await JSZip.loadAsync(await readFile(template));
    if (portion !== undefined) {
      const tag = JSON.stringify({ id: 'portion-1', label: portion }).replaceAll('"', '&quot;');
      const body = (await zip.file('word/document.xml')?.async('string')) ?? '';
      zip.file('word/document.xml', body.replace('<w:body>', `<w:body><w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt>`));
    }
    await prepare?.(zip);
    // The binding the panel writes, which the policy service writes again.
    const computed = await signer.inject({
      method: 'POST',
      url: '/policies/DEMO-FR/document-label',
      headers: asClient,
      payload: { base, portions: [], packageKind: type === XLSX_TYPE ? 'workbook' : 'text-document' },
    });
    assert.equal(computed.statusCode, 200);
    zip.file(BINDING_PART, computed.json<{ xml: string }>().xml);
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${base}" label="${base}"/>`);
    const response = await signer.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { 'content-type': type, authorization: `Bearer ${SECRET}`, 'x-document-id': documentId },
      payload: await zip.generateAsync({ type: 'nodebuffer' }),
    });
    assert.equal(response.statusCode, 200);
    const { signed } = response.json<{ signed: { part: string; xml: string; signatureValue: string } }>();
    zip.file(signed.part, signed.xml);
    return { file: await zip.generateAsync({ type: 'nodebuffer' }), signatureValue: signed.signatureValue };
  }

  // A copy of a package with one part rewritten.
  async function withChangedPart(file: Buffer, name: string, change: (content: string) => string): Promise<Buffer> {
    const zip = await JSZip.loadAsync(file);
    zip.file(name, change((await zip.file(name)?.async('string')) ?? ''));
    return zip.generateAsync({ type: 'nodebuffer' });
  }

  // The label the binding of a package holds, as the originator label
  // element a sealed copy carries.
  async function bindingLabelXml(file: Buffer): Promise<string> {
    const xml = (await (await JSZip.loadAsync(file)).file(BINDING_PART)?.async('string')) ?? '';
    const label = new DOMParser().parseFromString(xml, 'text/xml').getElementsByTagNameNS(LABEL_SCHEMA, 'originatorConfidentialityLabel')[0];
    assert.ok(label !== undefined, 'the binding holds a label');
    return label.toString();
  }

  function headersOf({ secret = SECRET, type = DOCX_TYPE, headers = { 'x-document-id': DOCUMENT_ID } }: PortalRequest): Record<string, string> {
    return { ...headers, 'content-type': type, ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) };
  }

  // The label authority's answer about the label of a stored file.
  async function askLabel(file: Uint8Array, request: PortalRequest = {}) {
    return (request.service ?? server).inject({ method: 'POST', url: '/sealed-copies/label', headers: headersOf(request), payload: Buffer.from(file) });
  }

  // The label authority's answer about the signature of a binding that
  // `signingInput` is the signing input of, for a stored file.
  async function askSignature(file: Uint8Array, assertion: object, signingInput: string, request: PortalRequest = {}) {
    const signing = Buffer.from(JSON.stringify({ assertion, signingInput })).toString('base64url');
    return (request.service ?? server).inject({
      method: 'POST',
      url: '/sealed-copies/assertion-signature',
      headers: { ...headersOf(request), [SIGNING_REQUEST_HEADER]: signing },
      payload: Buffer.from(file),
    });
  }

  // The statement that binds a label in XML, as outside any mission.
  function xmlStatement(labelXml: string): Assertion['statement'] {
    return { format: 'xml-structured', schema: LABEL_SCHEMA, value: labelXml };
  }

  // The document label assertion of a label, as the portal gives it to the
  // SDK, or as it changes it.
  function documentLabelAssertion(labelXml: string, changes: Partial<Assertion> = {}): Assertion {
    return {
      id: 'document-label',
      type: 'handling',
      scope: 'tdo',
      appliesToState: 'unencrypted',
      statement: xmlStatement(labelXml),
      ...changes,
    };
  }

  // The label element that the label authority gives for a stored file.
  async function sealedLabelXml(file: Uint8Array, request: PortalRequest = {}): Promise<string> {
    const response = await askLabel(file, request);
    assert.equal(response.statusCode, 200);
    return response.json<{ label: { statement: Assertion['statement'] } }>().label.statement.value;
  }

  function assertRefused(response: { statusCode: number; json: () => unknown }, error: string, changedParts: string[] = []): void {
    assert.equal(response.statusCode, 422);
    assert.deepEqual(response.json(), { error, changedParts });
  }

  describe('the label of a stored file', () => {
    it("gives the document label of a file whose signature verifies, as its binding holds it, with the label's attribute values", async () => {
      const { file } = await storedPackage();

      const response = await askLabel(file);

      assert.equal(response.statusCode, 200);
      const expectedXml = await bindingLabelXml(file);
      assert.deepEqual(response.json(), { label: { code: SPECIAL_FRANCE, statement: xmlStatement(expectedXml), attributes: SPECIAL_FRANCE_ATTRIBUTES } });
      // The element designates that label for whoever reads it.
      const parsed = await server.inject({ method: 'POST', url: '/labels/parse', headers: asClient, payload: { xml: expectedXml } });
      assert.equal(parsed.statusCode, 200);
      assert.equal(parsed.json<{ label: { code: string } }>().label.code, SPECIAL_FRANCE);
    });

    it('leaves the informative categories of the document label out of its attribute values', async () => {
      const { file } = await storedPackage({ base: DIFFUSION_RESTREINTE, portion: SPECIAL_FRANCE });

      const response = await askLabel(file);

      assert.equal(response.statusCode, 200);
      const { label } = response.json<{ label: { code: string; attributes: string[] } }>();
      assert.equal(label.code, WITH_MORE_RESTRICTIVE_PORTIONS);
      assert.deepEqual(label.attributes, DIFFUSION_RESTREINTE_ATTRIBUTES);
    });

    it("gives a workbook's document label as it does a text document's", async () => {
      const { file } = await storedPackage({ template: WORKBOOK_TEMPLATE, type: XLSX_TYPE });

      const response = await askLabel(file, { type: XLSX_TYPE });

      assert.equal(response.statusCode, 200);
      assert.deepEqual(response.json(), { label: { code: SPECIAL_FRANCE, statement: xmlStatement(await bindingLabelXml(file)), attributes: SPECIAL_FRANCE_ATTRIBUTES } });
    });

    it('accepts the latest signature the portal stored for the document, and refuses another', async () => {
      const { file, signatureValue } = await storedPackage();

      const latest = await askLabel(file, { headers: { 'x-document-id': DOCUMENT_ID, 'x-latest-signature': signatureValue } });
      const earlier = await askLabel(file, { headers: { 'x-document-id': DOCUMENT_ID, 'x-latest-signature': randomBytes(64).toString('base64') } });

      assert.equal(latest.statusCode, 200);
      assertRefused(earlier, 'Not the latest signed version');
    });

    it('refuses a file whose parts changed since signing, and names them', async () => {
      const { file } = await storedPackage();

      const response = await askLabel(await withChangedPart(file, 'docProps/app.xml', (xml) => `${xml}<!-- changed outside the portal -->`));

      assertRefused(response, 'Parts changed since signing', ['docProps/app.xml']);
    });

    it('refuses a file whose base label was lowered outside the portal', async () => {
      const { file } = await storedPackage({ base: DIFFUSION_RESTREINTE });

      const response = await askLabel(await withChangedPart(file, 'customXml/item2.xml', (xml) => xml.replace(`base="${DIFFUSION_RESTREINTE}"`, 'base="DEMO-FR:1"')));

      assertRefused(response, 'Parts changed since signing', ['customXml/item2.xml']);
    });

    it('refuses a file signed for another document', async () => {
      const { file } = await storedPackage({ documentId: 'fictional-other-report-5e6f7a8b' });

      assertRefused(await askLabel(file), 'Signed for another document');
    });

    it('refuses a file whose binding holds no signature', async () => {
      const { file } = await storedPackage();

      const response = await askLabel(await withChangedPart(file, BINDING_PART, (xml) => xml.replace(/<Signature\b[\s\S]*<\/Signature>/, '')));

      assertRefused(response, 'The binding holds no signature');
    });

    it('refuses a file whose binding another tool signed in a way the platform cannot validate, and says why', async () => {
      const { file } = await storedPackage();
      const c14n11 = 'http://www.w3.org/2006/12/xml-c14n11';

      const response = await askLabel(
        await withChangedPart(file, BINDING_PART, (xml) => xml.replace(/<CanonicalizationMethod Algorithm="[^"]*"/, `<CanonicalizationMethod Algorithm="${c14n11}"`)),
      );

      assertRefused(response, `The canonicalization method is not supported: ${c14n11}`);
    });

    it('refuses a file signed with a certificate that the platform does not trust', async () => {
      const { file } = await storedPackage({ signer: otherServer });

      assertRefused(await askLabel(file), 'The signing certificate is not trusted');
    });

    it('refuses a file that holds no label', async () => {
      const file = await readFile(TEMPLATE);

      assertRefused(await askLabel(file), 'The package holds no label');
    });

    it('refuses a file that holds a Sensitivity Label Information part, which its signature does not cover', async () => {
      const { file } = await storedPackage({
        prepare: async (zip) => {
          zip.file('docMetadata/LabelInfo.xml', '<clbl:labelList xmlns:clbl="http://schemas.microsoft.com/office/2020/mipLabelMetadata"/>');
          const relationships = (await zip.file('_rels/.rels')?.async('string')) ?? '';
          zip.file(
            '_rels/.rels',
            relationships.replace(
              '</Relationships>',
              '<Relationship Id="rIdLabels" Type="http://schemas.microsoft.com/office/2020/02/relationships/classificationlabels" Target="docMetadata/LabelInfo.xml"/></Relationships>',
            ),
          );
        },
      });

      assertRefused(await askLabel(file), 'The package holds a Sensitivity Label Information part, which no signature covers');
    });

    it('refuses a body that is no package, and a request that does not name the document', async () => {
      const { file } = await storedPackage();

      const notAPackage = await askLabel(Buffer.from('not a package'));
      const unnamed = await askLabel(file, { headers: {} });

      assert.equal(notAPackage.statusCode, 422);
      assert.equal(unnamed.statusCode, 400);
    });

    it('answers the portal only', async () => {
      const { file } = await storedPackage();

      for (const secret of [null, 'fictional-wrong-secret']) {
        assert.equal((await askLabel(file, { secret })).statusCode, 401, `${secret}`);
      }
      // Nor the holder of the client secret, which the provisioning job
      // holds too, whoever the caller says they are.
      const named = await server.inject({
        method: 'POST',
        url: '/sealed-copies/label',
        headers: { ...asClient, 'content-type': DOCX_TYPE, 'x-document-id': DOCUMENT_ID, 'x-user-email': 'alice.martin%40dcs.test' },
        payload: file,
      });
      assert.equal(named.statusCode, 403);
      const json = await server.inject({ method: 'POST', url: '/sealed-copies/label', headers: { authorization: `Bearer ${SECRET}`, 'x-document-id': DOCUMENT_ID }, payload: { any: 'thing' } });
      assert.equal(json.statusCode, 415);
    });
  });

  describe('the signature of the document label assertion of a sealed copy', () => {
    it('signs the binding of the assertion of the verified label, with the key that signs bound labels, as an ES256 JWS that its certificate verifies', async () => {
      const { file } = await storedPackage();
      const assertion = documentLabelAssertion(await sealedLabelXml(file));
      const signingInput = signingInputOf(assertion);

      const response = await askSignature(file, assertion, signingInput);

      assert.equal(response.statusCode, 200);
      const signature = Buffer.from(response.json<{ signature: string }>().signature, 'base64url');
      // R || S, 32 bytes each (RFC 7518, section 3.4).
      assert.equal(signature.length, 64);
      assert.ok(verify('sha256', Buffer.from(signingInput), { key: boundLabelCertificate, dsaEncoding: 'ieee-p1363' }, signature));
    });

    it("signs a workbook's as a text document's", async () => {
      const { file } = await storedPackage({ template: WORKBOOK_TEMPLATE, type: XLSX_TYPE });
      const assertion = documentLabelAssertion(await sealedLabelXml(file, { type: XLSX_TYPE }));

      const response = await askSignature(file, assertion, signingInputOf(assertion), { type: XLSX_TYPE });

      assert.equal(response.statusCode, 200);
    });

    it('refuses an assertion that carries another label than the stored file verified', async () => {
      const { file } = await storedPackage();
      const other = await storedPackage({ base: DIFFUSION_RESTREINTE });
      const assertion = documentLabelAssertion(await bindingLabelXml(other.file));

      const response = await askSignature(file, assertion, signingInputOf(assertion));

      assert.equal(response.statusCode, 422);
      assert.deepEqual(response.json(), { error: 'The assertion is not the document label assertion of the stored file' });
    });

    it('refuses any assertion but the document label assertion, as the portal seals it', async () => {
      const { file } = await storedPackage();
      const labelXml = await sealedLabelXml(file);
      const statement = documentLabelAssertion(labelXml).statement;
      const others = [
        // The id of a portion's label assertion, or any other.
        documentLabelAssertion(labelXml, { id: 'portion-label' }),
        documentLabelAssertion(labelXml, { id: 'other-label' }),
        documentLabelAssertion(labelXml, { type: 'metadata' }),
        documentLabelAssertion(labelXml, { scope: 'payload' }),
        documentLabelAssertion(labelXml, { appliesToState: 'encrypted' }),
        documentLabelAssertion(labelXml, { statement: { ...statement, format: 'xml' } }),
        documentLabelAssertion(labelXml, { statement: { ...statement, schema: 'urn:example:other-schema' } }),
        { ...documentLabelAssertion(labelXml), binding: { method: 'jws', signature: '' } },
      ];

      for (const other of others) {
        const response = await askSignature(file, other, signingInputOf(other));
        assert.equal(response.statusCode, 422, JSON.stringify(other));
        assert.deepEqual(response.json(), { error: 'The assertion is not the document label assertion of the stored file' }, JSON.stringify(other));
      }
    });

    it('refuses a signing input whose payload does not hash the assertion, or that holds anything else', async () => {
      const { file } = await storedPackage();
      const assertion = documentLabelAssertion(await sealedLabelXml(file));
      const otherLabel = documentLabelAssertion(await bindingLabelXml((await storedPackage({ base: DIFFUSION_RESTREINTE })).file));
      const jwk = JSON.stringify({ alg: 'ES256', jwk: { kty: 'EC', crv: 'P-256', x: randomBytes(32).toString('base64url'), y: randomBytes(32).toString('base64url') } });
      const signingInputs = [
        // Hashed for another label, or for the assertion of a portion.
        signingInputOf(otherLabel),
        signingInputOf(documentLabelAssertion(assertion.statement.value, { id: 'portion-label' })),
        // An assertionSig without the aggregate hash, or ending with another hash.
        signingInputOf(assertion, { aggregateHash: Buffer.alloc(0) }),
        signingInputOf(assertion, { change: ({ assertionHash }) => ({ assertionHash, assertionSig: randomBytes(64).toString('base64') }) }),
        // Fields the SDK does not write.
        signingInputOf(assertion, { change: (payload) => ({ ...payload, exp: '4102444800' }) }),
        // A header that names a key, or another algorithm.
        signingInputOf(assertion, { header: jwk }),
        signingInputOf(assertion, { header: '{"alg":"HS256"}' }),
      ];

      // The same assertion is signed with a signing input that fits it.
      assert.equal((await askSignature(file, assertion, signingInputOf(assertion))).statusCode, 200);
      for (const signingInput of signingInputs) {
        const response = await askSignature(file, assertion, signingInput);
        assert.equal(response.statusCode, 422, signingInput);
        assert.equal(response.json<{ signature?: string }>().signature, undefined, signingInput);
      }
    });

    it('verifies the stored file again, so that a file changed since the label was given gets no signature', async () => {
      const { file } = await storedPackage();
      const assertion = documentLabelAssertion(await sealedLabelXml(file));
      const signingInput = signingInputOf(assertion);
      const changed = await withChangedPart(file, 'docProps/app.xml', (xml) => `${xml}<!-- changed between the two requests -->`);

      assertRefused(await askSignature(changed, assertion, signingInput), 'Parts changed since signing', ['docProps/app.xml']);
      assertRefused(await askSignature(file, assertion, signingInput, { headers: { 'x-document-id': 'fictional-other-report-5e6f7a8b' } }), 'Signed for another document');
      assertRefused(await askSignature(file, assertion, signingInput, { headers: { 'x-document-id': DOCUMENT_ID, 'x-latest-signature': randomBytes(64).toString('base64') } }), 'Not the latest signed version');
      assertRefused(await askSignature((await storedPackage({ signer: otherServer })).file, assertion, signingInput), 'The signing certificate is not trusted');
      assertRefused(await askSignature(await readFile(TEMPLATE), assertion, signingInput), 'The package holds no label');
    });

    it('refuses a request without its assertion and signing input, or with them malformed', async () => {
      const { file } = await storedPackage();
      const assertion = documentLabelAssertion(await sealedLabelXml(file));
      const signingInput = signingInputOf(assertion);
      const encoded = (body: unknown): string => Buffer.from(JSON.stringify(body)).toString('base64url');
      const headers = headersOf({});

      for (const header of [
        null,
        'not base64url JSON',
        encoded({ assertion }),
        encoded({ signingInput }),
        encoded({ assertion, signingInput, more: 'fields' }),
        encoded({ assertion, signingInput: 42 }),
      ]) {
        const response = await server.inject({
          method: 'POST',
          url: '/sealed-copies/assertion-signature',
          headers: { ...headers, ...(header === null ? {} : { [SIGNING_REQUEST_HEADER]: header }) },
          payload: file,
        });
        assert.equal(response.statusCode, 400, `${header}`);
      }
    });

    it('signs for the portal only, which holds the secret', async () => {
      const { file } = await storedPackage();
      const assertion = documentLabelAssertion(await sealedLabelXml(file));

      for (const secret of [null, 'fictional-wrong-secret']) {
        const response = await askSignature(file, assertion, signingInputOf(assertion), { secret });
        assert.equal(response.statusCode, 401, `${secret}`);
      }
      // Nor for the holder of the client secret who names a person, as
      // the label of a portion is bound for its originator.
      const named = await server.inject({
        method: 'POST',
        url: '/sealed-copies/assertion-signature',
        headers: {
          ...asClient,
          'content-type': DOCX_TYPE,
          'x-document-id': DOCUMENT_ID,
          'x-user-email': 'alice.martin%40dcs.test',
          [SIGNING_REQUEST_HEADER]: Buffer.from(JSON.stringify({ assertion, signingInput: signingInputOf(assertion) })).toString('base64url'),
        },
        payload: file,
      });
      assert.equal(named.statusCode, 403);
    });
  });
});
