import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { DOMParser, type Element } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { bindingSigner } from './certificates.ts';
import { asClient, type Person, policyServer, relayHeaders } from './client.ts';
import { demoClearanceDirectory } from './demo-directory.ts';
import { verifyWithXmlsec } from './xmlsec.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-alternative-label-secret';
const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const NOW = new Date('2026-09-28T09:00:00.000Z');
// The parts of the demo template that a binding references, as
// binding-signature.test.ts lists them, and the binding's own part.
const BINDABLE_PART =
  /^(word\/(document|styles|footnotes|endnotes|comments)\.xml|word\/(header|footer)\d*\.xml|word\/media\/.+|docProps\/(core|app|custom)\.xml|(.+\/)?_rels\/[^/]*\.rels|\[Content_Types\]\.xml|customXml\/[^/]+)$/;
const BINDING_PART = 'customXml/item1.xml';
const DOCUMENT_PART = 'customXml/item2.xml';
// DIFFUSION RESTREINTE releasable to NATO, which DEMO-FR's SPIF makes
// equivalent to the alliance's ALLIANCE RESTRICTED releasable to the alliance.
const RESTRICTED_TO_NATO = 'DEMO-FR:2/2.1';
const DOCUMENT_ID = 'fictional-document';
const ALICE: Person = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test' };
const CHLOE: Person = { id: 'chloe', name: 'Chloé', email: 'chloe@example.org' };

// A label that a binding holds, as a reader names its parts.
interface ReadLabel {
  policy: string | null;
  classification: string | null;
  categories: string[];
}

describe('the alternative labels of a document released under another policy', () => {
  let server: FastifyInstance;
  let keys = '';
  let certificate = '';

  before(async () => {
    keys = await mkdtemp(path.join(tmpdir(), 'alternative-label-keys-'));
    for (const [name, curve, subject] of [
      ['signer', 'secp384r1', '/C=FR/O=Fictional ministry/CN=Fictional label authority'],
      ['bound-label-signer', 'prime256v1', '/CN=Fictional bound-label-signer'],
    ] as const) {
      execFileSync('openssl', ['ecparam', '-name', curve, '-genkey', '-noout', '-out', path.join(keys, `${name}.key`)]);
      execFileSync('openssl', ['req', '-new', '-x509', '-key', path.join(keys, `${name}.key`), '-out', path.join(keys, `${name}.pem`), '-days', '30', '-subj', subject]);
    }
    certificate = await readFile(path.join(keys, 'signer.pem'), 'utf8');
    const signer = async (name: string) => bindingSigner({ privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') });
    server = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: { secret: SECRET, signer: await signer('signer'), boundLabelSigner: await signer('bound-label-signer') },
      clearanceDirectory: await demoClearanceDirectory(),
      now: () => NOW,
    });
  });
  after(async () => {
    await server.close();
    await rm(keys, { recursive: true, force: true });
  });

  // The demo template with a base label, and the binding that the policy
  // service computes for it over the template's bindable parts.
  async function labelledDocument(base: string): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const parts = Object.keys(zip.files)
      .filter((name) => BINDABLE_PART.test(name) && name !== BINDING_PART)
      .sort();
    const computed = await server.inject({
      method: 'POST',
      url: `/policies/${base.slice(0, base.indexOf(':'))}/document-label`,
      headers: { ...asClient, 'x-user-email': 'alice%40example.org' },
      payload: { base, portions: [], parts },
    });
    assert.equal(computed.statusCode, 200);
    zip.file(BINDING_PART, (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file(DOCUMENT_PART, `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${base}" label="${base}"/>`);
    return zip.generateAsync({ type: 'uint8array' });
  }

  // The portal's request to sign a package it stores, with these headers.
  async function sign(docx: Uint8Array, headers: Record<string, string> = {}): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { ...headers, 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    return { statusCode: response.statusCode, body: response.json() };
  }

  async function verdictOf(docx: Uint8Array, headers: Record<string, string> = {}): Promise<unknown> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/verify',
      headers: { ...headers, 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    return response.json();
  }

  function signedXmlOf(body: Record<string, unknown>): string {
    const { signed } = body;
    assert.ok(typeof signed === 'object' && signed !== null && 'xml' in signed && typeof signed.xml === 'string', 'expected a signed binding');
    return signed.xml;
  }

  async function withBinding(docx: Uint8Array, xml: string): Promise<Uint8Array> {
    return withChangedParts(docx, { [BINDING_PART]: () => xml });
  }

  // A package whose parts these changes give, from what they held, empty for
  // a part it did not hold.
  async function withChangedParts(docx: Uint8Array, changes: Record<string, (xml: string) => string>): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(docx);
    for (const [part, change] of Object.entries(changes)) {
      zip.file(part, change((await zip.file(part)?.async('string')) ?? ''));
    }
    return zip.generateAsync({ type: 'uint8array' });
  }

  function elementChildren(element: Element, namespace: string, localName: string): Element[] {
    return Array.from(element.childNodes).filter((node): node is Element => node.nodeType === 1 && node.namespaceURI === namespace && node.localName === localName);
  }

  // The labels of each container of a binding, by the Id of their
  // MetadataBinding, with the parts it references.
  function containersOf(xml: string): { id: string | null; label: ReadLabel; parts: string[] }[][] {
    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    assert.ok(root !== null);
    return elementChildren(root, BINDING_NAMESPACE, 'MetadataBindingContainer').map((container) =>
      elementChildren(container, BINDING_NAMESPACE, 'MetadataBinding').map((binding) => {
        const label = Array.from(binding.getElementsByTagNameNS(LABEL_NAMESPACE, '*')).find(
          (element) => element.localName === 'originatorConfidentialityLabel' || element.localName === 'alternativeConfidentialityLabel',
        );
        const text = (localName: string): string | null => label?.getElementsByTagNameNS(LABEL_NAMESPACE, localName)[0]?.textContent ?? null;
        return {
          id: binding.getAttribute('Id'),
          label: {
            policy: label === undefined ? null : `${label.localName === 'alternativeConfidentialityLabel' ? 'alternative' : 'originator'} ${text('PolicyIdentifier')}`,
            classification: text('Classification'),
            categories: Array.from(label?.getElementsByTagNameNS(LABEL_NAMESPACE, 'Category') ?? []).flatMap((category) =>
              Array.from(category.getElementsByTagNameNS(LABEL_NAMESPACE, 'GenericValue')).map((value) => `${category.getAttribute('TagName')}:${value.textContent}`),
            ),
          },
          parts: elementChildren(binding, BINDING_NAMESPACE, 'DataReference').map((reference) => decodeURIComponent((reference.getAttribute('URI') ?? '').replace('pack:///', ''))),
        };
      }),
    );
  }

  // The Ids of the signatures of a binding, in their order.
  function signatureIdsOf(xml: string): (string | null)[] {
    const root = new DOMParser().parseFromString(xml, 'text/xml').documentElement;
    assert.ok(root !== null);
    return elementChildren(root, SIGNATURE_NAMESPACE, 'Signature').map((signature) => signature.getAttribute('Id'));
  }

  it('signs at each save, beside the originator binding, an alternative label of the document and of its base label under each policy it is released under, in a container with a signature of its own, as xmlsec1 verifies', async () => {
    const docx = await labelledDocument(RESTRICTED_TO_NATO);

    const { statusCode, body } = await sign(docx, { 'x-document-releases': 'DEMO-ALLIANCE' });

    assert.equal(statusCode, 200);
    const xml = signedXmlOf(body);
    const [originator, alternative, ...others] = containersOf(xml);
    assert.deepEqual(others, []);
    assert.deepEqual(
      originator?.map(({ id, label }) => ({ id, label })),
      [{ id: 'mb-document', label: { policy: 'originator DEMO-FR', classification: 'DIFFUSION RESTREINTE', categories: ['Releasable To:NATO'] } }],
    );
    const restricted = { policy: 'alternative DEMO-ALLIANCE', classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] };
    assert.deepEqual(
      alternative?.map(({ label, parts }) => ({ label, parts })),
      [
        { label: restricted, parts: originator?.[0]?.parts },
        { label: restricted, parts: [DOCUMENT_PART] },
      ],
    );
    assert.deepEqual(body.alternatives, [{ policy: 'DEMO-ALLIANCE', kind: 'release', issued: true }]);
    const [first, second, ...more] = signatureIdsOf(xml);
    assert.deepEqual([first, more], ['binding-signature', []]);
    for (const signature of [first, second]) {
      assert.ok(typeof signature === 'string', 'each signature has an Id');
      const verification = await verifyWithXmlsec(docx, xml, certificate, async () => {}, signature);
      assert.equal(verification.status, 0, `xmlsec1 verifies the signature ${signature}: ${verification.output}`);
    }
    assert.deepEqual(await verdictOf(await withBinding(docx, xml)), { status: 'valid', labelInformationPart: null });
  });

  it("binds the alternative label of each portion to the portion's part", async () => {
    const tag = JSON.stringify({ id: 'p1', label: RESTRICTED_TO_NATO }).replaceAll('"', '&quot;');
    const docx = await withChangedParts(await labelledDocument(RESTRICTED_TO_NATO), {
      'word/document.xml': (xml) => xml.replace('<w:body>', `<w:body><w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt>`),
      'customXml/item3.xml': () =>
        `<dcs:portion xmlns:dcs="urn:linagora:dcs:portion:1" id="p1" version="1" label="${RESTRICTED_TO_NATO}"><dcs:label/><dcs:content encoding="ztdf">RmljdGlvbmFs</dcs:content></dcs:portion>`,
    });

    const { statusCode, body } = await sign(docx, { 'x-document-releases': 'DEMO-ALLIANCE' });

    assert.equal(statusCode, 200);
    const xml = signedXmlOf(body);
    const [, alternative] = containersOf(xml);
    const restricted = { policy: 'alternative DEMO-ALLIANCE', classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] };
    assert.deepEqual(
      alternative?.slice(1).map(({ label, parts }) => ({ label, parts })),
      [
        { label: restricted, parts: [DOCUMENT_PART] },
        { label: restricted, parts: ['customXml/item3.xml'] },
      ],
    );
    assert.equal(new Set(alternative?.map(({ id }) => id)).size, 3);
    assert.equal((await verifyWithXmlsec(docx, xml, certificate, async () => {}, 'alternative-signature-1')).status, 0);
    assert.deepEqual(await verdictOf(await withBinding(docx, xml)), { status: 'valid', labelInformationPart: null });
  });

  it('signs a save whose labels no longer have an alternative under that policy without alternative labels there, and says which values have no equivalent', async () => {
    // FRA has no equivalent under the alliance's policy.
    const docx = await labelledDocument('DEMO-FR:2/2.1+2');

    const { statusCode, body } = await sign(docx, { 'x-document-releases': 'DEMO-ALLIANCE' });

    assert.equal(statusCode, 200);
    assert.deepEqual(containersOf(signedXmlOf(body)).length, 1);
    assert.deepEqual(body.alternatives, [{ policy: 'DEMO-ALLIANCE', kind: 'release', issued: false, refusal: { reason: 'no-equivalent', values: ['Releasable To:FRA'] } }]);
  });

  it('gives a document whose labels are under another policy alternative labels under the policy that governs its place, as its SPIF reads them at reception', async () => {
    // ALLIANCE RESTRICTED, releasable to the alliance.
    const docx = await labelledDocument('DEMO-ALLIANCE:2/2.1');

    const { statusCode, body } = await sign(docx);

    assert.equal(statusCode, 200);
    const xml = signedXmlOf(body);
    const [originator, alternative] = containersOf(xml);
    assert.equal(originator?.[0]?.label.policy, 'originator DEMO-ALLIANCE');
    const restricted = { policy: 'alternative DEMO-FR', classification: 'DIFFUSION RESTREINTE', categories: ['Releasable To:NATO'] };
    assert.deepEqual(
      alternative?.map(({ label }) => label),
      [restricted, restricted],
    );
    assert.deepEqual(body.alternatives, [{ policy: 'DEMO-FR', kind: 'governing', issued: true }]);
    assert.deepEqual(await verdictOf(await withBinding(docx, xml)), { status: 'valid', labelInformationPart: null });
  });

  it('finds a binding altered when an alternative label changed, lost its signature, or stands for a release the portal no longer has', async () => {
    const docx = await labelledDocument(RESTRICTED_TO_NATO);
    const xml = signedXmlOf((await sign(docx, { 'x-document-releases': 'DEMO-ALLIANCE' })).body);
    const altered = (reason: string): unknown => ({ status: 'altered', reason, changedParts: [], labelInformationPart: null });

    const lowered = xml.replace(/(<slab:alternativeConfidentialityLabel[^>]*>.*?<slab:Classification>)ALLIANCE RESTRICTED/, '$1ALLIANCE UNCLASSIFIED');
    assert.notEqual(lowered, xml);
    assert.deepEqual(await verdictOf(await withBinding(docx, lowered)), altered('The signature does not hold'));
    const unsigned = xml.replace(/<Signature[^>]*Id="alternative-signature-1"[^>]*>.*?<\/Signature>/s, '');
    assert.notEqual(unsigned, xml);
    assert.deepEqual(await verdictOf(await withBinding(docx, unsigned)), altered('The binding holds what its signature does not cover'));
    assert.deepEqual(await verdictOf(await withBinding(docx, xml), { 'x-document-releases': '' }), altered('Released under a policy the document is no longer released under'));
    assert.deepEqual(await verdictOf(await withBinding(docx, xml), { 'x-document-releases': 'DEMO-ALLIANCE' }), { status: 'valid', labelInformationPart: null });
  });

  // What the portal reads of a stored file's releases.
  async function releasesIn(docx: Uint8Array): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/alternatives',
      headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    return { statusCode: response.statusCode, body: response.json() };
  }

  it("gives the portal a stored file's alternative labels, each with the originator label it comes from, and the policies its place lets it be released under", async () => {
    const released = await labelledDocument(RESTRICTED_TO_NATO);
    const releasedXml = signedXmlOf((await sign(released, { 'x-document-releases': 'DEMO-ALLIANCE' })).body);

    assert.deepEqual(await releasesIn(await withBinding(released, releasedXml)), {
      statusCode: 200,
      body: {
        releaseTargets: ['DEMO-ALLIANCE'],
        alternatives: [{ policy: 'DEMO-ALLIANCE', kind: 'release', labels: [{ from: RESTRICTED_TO_NATO, code: 'DEMO-ALLIANCE:2/2.1' }] }],
      },
    });
    // The alliance's SPIF declares no equivalence: its documents are released
    // under no other policy, and take the governing one's alternative labels.
    const alliance = await labelledDocument('DEMO-ALLIANCE:2/2.1');
    const allianceXml = signedXmlOf((await sign(alliance)).body);
    assert.deepEqual((await releasesIn(await withBinding(alliance, allianceXml))).body, {
      releaseTargets: [],
      alternatives: [{ policy: 'DEMO-FR', kind: 'governing', labels: [{ from: 'DEMO-ALLIANCE:2/2.1', code: 'DEMO-FR:2/2.1' }] }],
    });
  });

  // A stored file, as the portal stores a save of the document, and the
  // headers with which the portal serves it.
  async function storedDocument(base: string): Promise<{ docx: Uint8Array; served: Record<string, string> }> {
    const docx = await labelledDocument(base);
    const { body } = await sign(docx, { 'x-document-id': DOCUMENT_ID });
    const { signed } = body;
    assert.ok(typeof signed === 'object' && signed !== null && 'signatureValue' in signed && typeof signed.signatureValue === 'string');
    return { docx: await withBinding(docx, signedXmlOf(body)), served: { 'x-document-id': DOCUMENT_ID, 'x-latest-signature': signed.signatureValue } };
  }

  // The portal's request, for that person, to release a stored file under a
  // policy, or to end its release there.
  async function release(
    route: 'releases' | 'releases/end',
    docx: Uint8Array,
    policy: string,
    person: Person,
    headers: Record<string, string>,
  ): Promise<{ statusCode: number; body: Record<string, unknown> }> {
    const { authorization: _, ...identity } = relayHeaders(person);
    const response = await server.inject({
      method: 'POST',
      url: `/bindings/${route}?policy=${encodeURIComponent(policy)}`,
      headers: { ...identity, ...headers, 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    return { statusCode: response.statusCode, body: response.json() };
  }

  it("releases a stored document under another policy at once: the label authority adds a container of its alternative labels, signed apart, and keeps the originator's binding and its latest signature", async () => {
    const { docx, served } = await storedDocument(RESTRICTED_TO_NATO);

    const released = await release('releases', docx, 'DEMO-ALLIANCE', ALICE, served);

    assert.equal(released.statusCode, 200);
    const { xml } = released.body;
    assert.ok(typeof xml === 'string');
    assert.equal(released.body.part, BINDING_PART);
    const restricted = { policy: 'alternative DEMO-ALLIANCE', classification: 'ALLIANCE RESTRICTED', categories: ['Releasable To:ALLIANCE'] };
    const [originator, alternative] = containersOf(xml);
    assert.equal(originator?.[0]?.id, 'mb-document');
    assert.deepEqual(
      alternative?.map(({ label }) => label),
      [restricted, restricted],
    );
    assert.equal((await verifyWithXmlsec(docx, xml, certificate, async () => {}, 'alternative-signature-1')).status, 0);
    const releasedDocx = await withBinding(docx, xml);
    assert.deepEqual(await verdictOf(releasedDocx, { ...served, 'x-document-releases': 'DEMO-ALLIANCE' }), { status: 'valid', labelInformationPart: null });

    // Released once per policy; ended, the container and its signature go.
    assert.deepEqual((await release('releases', releasedDocx, 'DEMO-ALLIANCE', ALICE, { ...served, 'x-document-releases': 'DEMO-ALLIANCE' })).body.refusal, {
      reason: 'already-released',
    });
    const ended = await release('releases/end', releasedDocx, 'DEMO-ALLIANCE', ALICE, { ...served, 'x-document-releases': 'DEMO-ALLIANCE' });
    assert.equal(ended.statusCode, 200);
    assert.ok(typeof ended.body.xml === 'string');
    assert.equal(containersOf(ended.body.xml).length, 1);
    assert.deepEqual(signatureIdsOf(ended.body.xml), ['binding-signature']);
    assert.deepEqual(await verdictOf(await withBinding(docx, ended.body.xml), served), { status: 'valid', labelInformationPart: null });
  });

  it('refuses a release that the place does not allow, that the caller cannot read, or whose labels have no alternative under that policy, and says why', async () => {
    const { docx, served } = await storedDocument(RESTRICTED_TO_NATO);

    assert.deepEqual((await release('releases', docx, 'DEMO-FR', ALICE, served)).body.refusal, { reason: 'not-a-target' });
    // Chloé's clearance stops at NON PROTEGE; the refusal names the label by
    // its marking in English, as DEMO-FR's SPIF gives it.
    assert.deepEqual((await release('releases', docx, 'DEMO-ALLIANCE', CHLOE, served)).body.refusal, {
      reason: 'clearance',
      labels: ['RESTRICTED – RELEASABLE TO NATO'],
    });
    const toFrance = await storedDocument('DEMO-FR:2/2.1+2');
    const refused = await release('releases', toFrance.docx, 'DEMO-ALLIANCE', ALICE, toFrance.served);
    assert.equal(refused.statusCode, 409);
    assert.deepEqual(refused.body.refusal, { reason: 'no-equivalent', values: ['Releasable To:FRA'] });
    // Nor does the label authority release a file it does not vouch for.
    const otherDocument = await release('releases', docx, 'DEMO-ALLIANCE', ALICE, { ...served, 'x-document-id': 'another-document' });
    assert.deepEqual(otherDocument.body.refusal, { reason: 'unverified', status: 'altered' });
  });

  it('answers the portal alone: the client secret neither releases a document, nor ends a release, nor reads alternative labels', async () => {
    const { docx, served } = await storedDocument(RESTRICTED_TO_NATO);
    const { authorization: _, ...identity } = relayHeaders(ALICE);

    for (const url of ['/bindings/releases?policy=DEMO-ALLIANCE', '/bindings/releases/end?policy=DEMO-ALLIANCE', '/bindings/alternatives']) {
      const response = await server.inject({ method: 'POST', url, headers: { ...identity, ...served, ...asClient, 'content-type': DOCX_TYPE }, payload: Buffer.from(docx) });
      assert.equal(response.statusCode, 403, url);
    }
  });
});
