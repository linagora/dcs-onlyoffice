import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { KeySigner } from '@dcs/pkcs11';
import { DOMParser } from '@xmldom/xmldom';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { buildPolicyServer } from '../src/server.ts';
import { bindingSigner } from './certificates.ts';
import { asClient, CLIENT_SECRET, policyServer } from './client.ts';
import { verifyWithXmlsec } from './xmlsec.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const WORKBOOK_TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind-logistics.xlsx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const SECRET = 'fictional-binding-signature-secret';
const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const LABEL_NAMESPACE = 'urn:nato:stanag:4774:confidentialitymetadatalabel:1:0';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const WSU_NAMESPACE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
// The namespace of the signature property that names the document signed for.
const SIGNED_DOCUMENT_NAMESPACE = 'urn:linagora:dcs:signature:1';
// ADatP-4778.2 Edition A Version 2 allows exclusive canonicalisation (Annex
// A.4.4), and makes SHA-384 digests and ECDSA with SHA-384 signatures
// mandatory (Tables 3 and 4).
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#sha384';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema';
const NOW = new Date('2026-09-28T09:00:00.000Z');
// The demo SPIF's policy identifier.
const DEMO_POLICY_URI = 'urn:oid:2.25.166231019600111174217682845337071458325';
// Parts ADatP-4778.2 Tables 12 and 13 require a whole-document binding to
// reference, when the package holds them; the relationship parts and the
// content types; and the Custom XML parts, of which the demo templates hold
// none but those the tests write. The binding references them all but its
// own part, BINDING_PART, which holds the signature.
const BINDABLE_PART =
  /^(word\/(document|styles|footnotes|endnotes|comments)\.xml|word\/(header|footer)\d*\.xml|word\/media\/.+|docProps\/(core|app|custom)\.xml|(.+\/)?_rels\/[^/]*\.rels|\[Content_Types\]\.xml|customXml\/[^/]+)$/;
const BINDING_PART = 'customXml/item1.xml';
// Codes of the demo SPIF's labels.
const NON_PROTEGE = 'DEMO-FR:1';
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const SPECIAL_FRANCE = 'DEMO-FR:2/1.1';
// DIFFUSION RESTREINTE with the informative category MORE RESTRICTIVE
// PORTIONS, the document label of a DIFFUSION RESTREINTE document that holds
// more restrictive portions.
const WITH_MORE_RESTRICTIVE_PORTIONS = 'DEMO-FR:2/3.1';
const PORTION_NAMESPACE = 'urn:linagora:dcs:portion:1';
// The extension in which ONLYOFFICE writes a sheet's user protected ranges.
const USER_PROTECTED_RANGES_EXTENSION = '{231B7EB2-2AFC-4442-B178-5FFDF5851E7C}';

interface Signed {
  part: string;
  xml: string;
  signatureValue: string;
}

// What a signed binding declares besides its values.
interface Declarations {
  canonicalization: string[];
  signature: string[];
  digests: string[];
  signingTime: string[];
  certificates: string[];
  metadataBindings: number;
}

describe('the signature of the document label binding', () => {
  let server: FastifyInstance;
  let keys = '';
  let certificate = '';

  // Keys and their self-signed certificates, which a token would keep: the
  // P-384 key that signs bindings, and the P-256 key that signs bound labels;
  // the other P-384 keys belong to other signers.
  before(async () => {
    keys = await mkdtemp(path.join(tmpdir(), 'binding-keys-'));
    // The unnamed signer's certificate has an empty subject, as one that names
    // its subject in its alternative names alone has.
    const signers: [string, string, string][] = [
      ['signer', 'secp384r1', '/C=FR/O=Fictional ministry/CN=Fictional signer'],
      ['other-signer', 'secp384r1', '/C=FR/O=Fictional ministry/CN=Fictional other-signer'],
      ['unnamed-signer', 'secp384r1', '/'],
      ['bound-label-signer', 'prime256v1', '/CN=Fictional bound-label-signer'],
    ];
    for (const [name, curve, subject] of signers) {
      execFileSync('openssl', ['ecparam', '-name', curve, '-genkey', '-noout', '-out', path.join(keys, `${name}.key`)]);
      execFileSync('openssl', ['req', '-new', '-x509', '-key', path.join(keys, `${name}.key`), '-out', path.join(keys, `${name}.pem`), '-days', '30', '-subj', subject]);
    }
    certificate = await readFile(path.join(keys, 'signer.pem'), 'utf8');
    server = await signingServer('signer');
  });
  after(async () => {
    await server.close();
    await rm(keys, { recursive: true, force: true });
  });

  async function keySigner(name: string): Promise<KeySigner> {
    return bindingSigner({ privateKey: await readFile(path.join(keys, `${name}.key`), 'utf8'), certificate: await readFile(path.join(keys, `${name}.pem`), 'utf8') });
  }

  it('does not start with a client secret that is the secret of signing', async () => {
    const bindingSignature = { secret: SECRET, signer: await keySigner('signer'), boundLabelSigner: await keySigner('bound-label-signer') };

    await assert.rejects(buildPolicyServer({ clientSecret: SECRET, spifDirectory: DEMO_SPIFS, governingPolicy: 'DEMO-FR', bindingSignature }), /must differ from the secrets of signing and of the clearance directory's administration/);
  });

  async function signingServer(name: string, signingTime: Date = NOW): Promise<FastifyInstance> {
    return policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: { secret: SECRET, signer: await keySigner(name), boundLabelSigner: await keySigner('bound-label-signer') },
      now: () => signingTime,
    });
  }

  // A demo template, the text one unless told otherwise, labelled: its base
  // label, and a binding that the policy service computed for `bindingLabel`
  // over its bindable parts, which `alter` may change.
  async function labelledDocument(
    base: string,
    bindingLabel: string,
    { template = TEMPLATE, extraParts = [], alter = (xml) => xml }: { template?: string; extraParts?: string[]; alter?: (xml: string) => string } = {},
  ): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await readFile(template));
    const computed = await server.inject({
      method: 'POST',
      url: '/policies/DEMO-FR/document-label',
      headers: { ...asClient, 'x-user-email': 'alice%40example.org' },
      payload: { base: bindingLabel, portions: [], parts: [...bindableParts(zip), ...extraParts] },
    });
    assert.equal(computed.statusCode, 200);
    zip.file(BINDING_PART, alter((computed.json() as { xml: string }).xml)); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${base}" label="${bindingLabel}"/>`);
    return zip.generateAsync({ type: 'uint8array' });
  }

  function bindableParts(zip: JSZip): string[] {
    return Object.keys(zip.files)
      .filter((name) => BINDABLE_PART.test(name) && name !== BINDING_PART)
      .sort();
  }

  // The portal's request to sign a package; `headers` may name the document
  // the package is.
  async function sign(
    docx: Uint8Array,
    secret: string | null = SECRET,
    type: string = DOCX_TYPE,
    headers: Record<string, string> = {},
  ): Promise<{ statusCode: number; body: unknown }> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { ...headers, 'content-type': type, ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) },
      payload: Buffer.from(docx),
    });
    return { statusCode: response.statusCode, body: response.json() };
  }

  function signedOf(body: unknown): Signed {
    assert.ok(typeof body === 'object' && body !== null && 'signed' in body, 'expected a signed binding');
    const { signed } = body;
    assert.ok(typeof signed === 'object' && signed !== null && 'part' in signed && 'xml' in signed && 'signatureValue' in signed, 'expected a signed binding');
    assert.ok(typeof signed.part === 'string' && typeof signed.xml === 'string' && typeof signed.signatureValue === 'string', 'expected a signed binding');
    return { part: signed.part, xml: signed.xml, signatureValue: signed.signatureValue };
  }

  // A package whose binding `signer` signed, as the portal stores it.
  async function signedPackage(docx: Uint8Array, signer: FastifyInstance = server, type: string = DOCX_TYPE, headers: Record<string, string> = {}): Promise<Uint8Array> {
    const response = await signer.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { ...headers, 'content-type': type, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    const signed = signedOf(response.json());
    const zip = await JSZip.loadAsync(docx);
    zip.file(signed.part, signed.xml);
    return zip.generateAsync({ type: 'uint8array' });
  }

  // A package with one of its parts rewritten.
  async function withChangedPart(docx: Uint8Array, name: string, change: (content: string) => string): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(docx);
    zip.file(name, change((await zip.file(name)?.async('string')) ?? ''));
    return zip.generateAsync({ type: 'uint8array' });
  }

  // A package with parts added, by name.
  async function withParts(docx: Uint8Array, parts: Record<string, string>): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(docx);
    for (const [name, content] of Object.entries(parts)) {
      zip.file(name, content);
    }
    return zip.generateAsync({ type: 'uint8array' });
  }

  // The policy service's verdict on a package; `headers` may name the
  // document the portal serves it as, and the latest signature it stored for
  // that document.
  async function verdictOf(
    docx: Uint8Array,
    secret: string | null = SECRET,
    type: string = DOCX_TYPE,
    headers: Record<string, string> = {},
  ): Promise<{ statusCode: number; body: unknown }> {
    const response = await server.inject({
      method: 'POST',
      url: '/bindings/verify',
      headers: { ...headers, 'content-type': type, ...(secret === null ? {} : { authorization: `Bearer ${secret}` }) },
      payload: Buffer.from(docx),
    });
    return { statusCode: response.statusCode, body: response.json() };
  }

  function replacementOf(body: unknown): unknown {
    assert.ok(typeof body === 'object' && body !== null && 'replacement' in body, 'expected a replacement');
    return body.replacement;
  }

  // The originators the labels in a binding name.
  function originatorsOf(xml: string): { idType: string | null; name: string | null }[] {
    const document = new DOMParser().parseFromString(xml, 'text/xml');
    return Array.from(document.getElementsByTagNameNS(LABEL_NAMESPACE, 'OriginatorID')).map((element) => ({ idType: element.getAttribute('IDType'), name: element.textContent }));
  }

  function declarationsOf(xml: string): Declarations {
    const document = new DOMParser().parseFromString(xml, 'text/xml');
    const algorithms = (localName: string): string[] =>
      Array.from(document.getElementsByTagNameNS(SIGNATURE_NAMESPACE, localName)).map((element) => element.getAttribute('Algorithm') ?? '');
    const texts = (namespace: string, localName: string): string[] =>
      Array.from(document.getElementsByTagNameNS(namespace, localName)).map((element) => (element.textContent ?? '').replace(/\s/g, ''));
    return {
      canonicalization: algorithms('CanonicalizationMethod'),
      signature: algorithms('SignatureMethod'),
      digests: [...new Set(algorithms('DigestMethod'))],
      signingTime: texts(WSU_NAMESPACE, 'Created'),
      certificates: texts(SIGNATURE_NAMESPACE, 'X509Certificate'),
      metadataBindings: document.getElementsByTagNameNS(BINDING_NAMESPACE, 'MetadataBinding').length,
    };
  }

  it('signs the binding first in its part, as xmlsec1 verifies against the certificate', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

    const { statusCode, body } = await sign(docx);

    assert.equal(statusCode, 200);
    const signed = signedOf(body);
    assert.equal(signed.part, 'customXml/item1.xml');
    const root = new DOMParser().parseFromString(signed.xml, 'text/xml').documentElement;
    const first = Array.from(root?.childNodes ?? []).find((node) => node.nodeType === 1);
    assert.equal(`${first?.namespaceURI} ${first?.localName}`, `${SIGNATURE_NAMESPACE} Signature`);
    assert.equal(replacementOf(body), null);
    assert.deepEqual(declarationsOf(signed.xml), {
      canonicalization: [EXCLUSIVE_C14N],
      signature: [ECDSA_SHA384],
      digests: [SHA384],
      signingTime: ['2026-09-28T09:00:00.000Z'],
      certificates: [certificate.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s/g, '')],
      metadataBindings: 1,
    });
    const verification = await verifyWithXmlsec(docx, signed.xml, certificate);
    const count = bindableParts(await JSZip.loadAsync(docx)).length;
    assert.deepEqual([verification.status, verification.manifest], [0, `${count}/${count}`]);
  });

  it('declares its Signature element without a namespace prefix, and the type of its signing time, xsd:dateTime', async () => {
    const signed = signedOf((await sign(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE))).body);

    assert.match(signed.xml, /<Signature [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/09\/xmldsig#"[ >]/);
    assert.doesNotMatch(signed.xml, /<[\w.-]+:Signature[\s>/]/);
    const [created] = Array.from(new DOMParser().parseFromString(signed.xml, 'text/xml').getElementsByTagNameNS(WSU_NAMESPACE, 'Created'));
    assert.deepEqual([created?.getAttribute('ValueType'), created?.lookupNamespaceURI('xsd')], ['xsd:dateTime', XSD_NAMESPACE]);
  });

  it('finds the binding valid with its whitespace as signed, and altered with whitespace added to its signature', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    const signed = signedOf((await sign(docx)).body);
    const stored = async (xml: string): Promise<Uint8Array> => withParts(docx, { [signed.part]: xml });

    assert.deepEqual((await verdictOf(await stored(signed.xml))).body, { status: 'valid', labelInformationPart: null });
    assert.match(signed.xml, /<SignedInfo>/);
    assert.deepEqual((await verdictOf(await stored(signed.xml.replace('<SignedInfo>', '<SignedInfo>\n')))).body, {
      status: 'altered',
      reason: 'The signature does not hold',
      changedParts: [],
      labelInformationPart: null,
    });
  });

  it('gives a binding that a part changed after signing no longer matches', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    const signed = signedOf((await sign(docx)).body);

    const verification = await verifyWithXmlsec(docx, signed.xml, certificate, async (parts) => {
      const document = path.join(parts, 'word', 'document.xml');
      await writeFile(document, `${await readFile(document, 'utf8')}<!-- changed after signing -->`);
    });

    const count = bindableParts(await JSZip.loadAsync(docx)).length;
    assert.equal(verification.manifest, `${count - 1}/${count}`);
  });

  it('replaces a document label the content does not give, and reports it', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, NON_PROTEGE);

    const { statusCode, body } = await sign(docx);

    assert.equal(statusCode, 200);
    assert.deepEqual(replacementOf(body), { before: NON_PROTEGE, after: DIFFUSION_RESTREINTE });
    const signed = signedOf(body);
    assert.match(signed.xml, /<slab:Classification>DIFFUSION RESTREINTE<\/slab:Classification>/);
    const count = bindableParts(await JSZip.loadAsync(docx)).length;
    const verification = await verifyWithXmlsec(docx, signed.xml, certificate);
    assert.deepEqual([verification.status, verification.manifest], [0, `${count}/${count}`]);
  });

  it('writes the binding again from the labels in clear, so that nothing written in it by hand gets signed', async () => {
    const forged = '<mb:MetadataBinding Id="forged"><mb:Metadata>Fictional forged metadata</mb:Metadata></mb:MetadataBinding>';
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE, {
      alter: (xml) => xml.replace('</mb:MetadataBindingContainer>', `${forged}</mb:MetadataBindingContainer>`),
    });

    const signed = signedOf((await sign(docx)).body);

    assert.equal(declarationsOf(signed.xml).metadataBindings, 1);
    assert.doesNotMatch(signed.xml, /forged/);
  });

  it('names the label authority, by the subject of its certificate, as the originator of the label it signs', async () => {
    // The panel's binding names its author.
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

    const signed = signedOf((await sign(docx)).body);

    // A distinguished name as a string, its most specific part first
    // (ADatP-4774 Appendix 1, Table 9).
    assert.deepEqual(originatorsOf(signed.xml), [{ idType: 'directoryName', name: 'CN=Fictional signer, O=Fictional ministry, C=FR' }]);
  });

  it('names no originator when the subject of its certificate is empty', async () => {
    const unnamed = await signingServer('unnamed-signer');
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

    const response = await unnamed.inject({ method: 'POST', url: '/bindings/sign', headers: { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` }, payload: Buffer.from(docx) });
    await unnamed.close();

    assert.deepEqual(originatorsOf(signedOf(response.json()).xml), []);
  });

  // A document label as an earlier save signed it. Its review falls on a day
  // that no review period gives from its creation.
  function storedLabelXml(classification: string): string {
    return (
      `<slab:originatorConfidentialityLabel xmlns:slab="${LABEL_NAMESPACE}" ReviewDateTime="2029-03-15T00:00:00Z"><slab:ConfidentialityInformation>` +
      `<slab:PolicyIdentifier URI="${DEMO_POLICY_URI}">DEMO-FR</slab:PolicyIdentifier><slab:Classification>${classification}</slab:Classification>` +
      '</slab:ConfidentialityInformation><slab:OriginatorID IDType="directoryName">CN=Fictional signer, O=Fictional ministry, C=FR</slab:OriginatorID>' +
      '<slab:CreationDateTime>2026-03-02T10:20:30Z</slab:CreationDateTime></slab:originatorConfidentialityLabel>'
    );
  }

  // The header in which the portal sends, with a save, the document label of
  // the file it stored.
  function storedLabelHeaders(labelXml: string): Record<string, string> {
    return { 'x-stored-document-label': Buffer.from(labelXml).toString('base64') };
  }

  // When the label a binding holds was created, and when it is to be
  // reviewed.
  function labelDatesOf(xml: string): { creation: string | null; review: string | null } {
    const document = new DOMParser().parseFromString(xml, 'text/xml');
    const label = document.getElementsByTagNameNS(LABEL_NAMESPACE, 'originatorConfidentialityLabel')[0];
    return { creation: label?.getElementsByTagNameNS(LABEL_NAMESPACE, 'CreationDateTime')[0]?.textContent ?? null, review: label?.getAttribute('ReviewDateTime') ?? null };
  }

  it('keeps the dates of the label the stored file holds while the document label stays the same', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

    const signed = signedOf((await sign(docx, SECRET, DOCX_TYPE, storedLabelHeaders(storedLabelXml('DIFFUSION RESTREINTE')))).body);

    assert.deepEqual(labelDatesOf(signed.xml), { creation: '2026-03-02T10:20:30Z', review: '2029-03-15T00:00:00Z' });
  });

  const datedAnew: [string, Record<string, string>][] = [
    ['changed since the stored file', storedLabelHeaders(storedLabelXml('NON PROTEGE'))],
    ['of a file stored without a label', {}],
    ['of a stored file whose label does not read', storedLabelHeaders('<label/>')],
  ];
  for (const [kind, headers] of datedAnew) {
    it(`dates a document label ${kind} anew`, async () => {
      const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

      const signed = signedOf((await sign(docx, SECRET, DOCX_TYPE, headers)).body);

      // Created at the signing time, to be reviewed five years later, at the
      // start of the day.
      assert.deepEqual(labelDatesOf(signed.xml), { creation: '2026-09-28T09:00:00Z', review: '2031-09-28T00:00:00Z' });
    });
  }

  it('refuses a package whose base label has no binding', async () => {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    zip.file('customXml/item1.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}"/>`);

    const { statusCode, body } = await sign(await zip.generateAsync({ type: 'uint8array' }));

    assert.equal(statusCode, 422);
    assert.deepEqual(body, { error: 'The package has a base label but no document label binding' });
  });

  it('refuses a package with several bindings', async () => {
    const zip = await JSZip.loadAsync(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    zip.file('customXml/item3.xml', (await zip.file('customXml/item1.xml')?.async('string')) ?? '');

    const { statusCode, body } = await sign(await zip.generateAsync({ type: 'uint8array' }));

    assert.equal(statusCode, 422);
    assert.deepEqual(body, { error: 'The package holds several document label bindings, where ADatP-4778.2 allows one' });
  });

  it('references the parts the package holds, whatever parts the binding it received named', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE, { extraParts: ['word/media/image9.png'] });

    const signed = signedOf((await sign(docx)).body);

    const verification = await verifyWithXmlsec(docx, signed.xml, certificate);
    const present = bindableParts(await JSZip.loadAsync(docx));
    assert.deepEqual([...verification.references].sort(), [...present].sort());
    assert.equal(verification.manifest, `${present.length}/${present.length}`);
  });

  // The properties part of a Custom XML part, and the relationship to it.
  function customXmlProperties(item: number, namespace: string): Record<string, string> {
    return {
      [`customXml/itemProps${item}.xml`]: `<ds:datastoreItem ds:itemID="{00000000-0000-4000-8000-00000000000${item}}" xmlns:ds="http://schemas.openxmlformats.org/officeDocument/2006/customXml"><ds:schemaRefs><ds:schemaRef ds:uri="${namespace}"/></ds:schemaRefs></ds:datastoreItem>`,
      [`customXml/_rels/item${item}.xml.rels`]: `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXmlProps" Target="itemProps${item}.xml"/></Relationships>`,
    };
  }

  // A text document that holds, besides its template's parts, every part that
  // can hold its content: those of ADatP-4778.2 Tables 12 and 13 and those
  // the tables leave out; a SPECIAL FRANCE portion's part; and the properties
  // of its Custom XML parts. Its theme and web settings hold no content, as
  // the font table, the settings and the numbering definitions of the
  // template. Its content types declare an embedded macro-enabled workbook
  // and an ActiveX control's parts.
  async function textDocumentWithEveryPart(): Promise<Uint8Array> {
    const labelled = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    const declared = await withChangedPart(labelled, '[Content_Types].xml', (xml) =>
      xml.replace(
        '</Types>',
        '<Default Extension="xlsm" ContentType="application/vnd.ms-excel.sheet.macroEnabled.12"/>' +
          '<Override PartName="/word/activeX/activeX1.xml" ContentType="application/vnd.ms-office.activeX+xml"/>' +
          '<Override PartName="/word/activeX/activeX1.bin" ContentType="application/vnd.ms-office.activeX"/></Types>',
      ),
    );
    return withParts(declared, {
      'word/commentsExtended.xml': '<w15:commentsEx xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>',
      'word/media/image1.png': 'Fictional picture',
      // Parts the tables leave out that hold content.
      'word/people.xml': '<w15:people xmlns:w15="http://schemas.microsoft.com/office/word/2012/wordml"/>',
      'word/commentsIds.xml': '<w16cid:commentsIds xmlns:w16cid="http://schemas.microsoft.com/office/word/2016/wordml/cid"/>',
      'word/commentsExtensible.xml': '<w16cex:commentsExtensible xmlns:w16cex="http://schemas.microsoft.com/office/word/2018/wordml/cex"/>',
      'word/glossary/document.xml': '<w:glossaryDocument xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
      'word/glossary/styles.xml': '<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
      'word/charts/chart1.xml': '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>',
      'word/charts/colors1.xml': '<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>',
      'word/charts/style1.xml': '<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>',
      'word/charts/chartEx1.xml': '<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"/>',
      'word/diagrams/data1.xml': '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>',
      'word/embeddings/oleObject1.bin': 'Fictional embedded object',
      'word/embeddings/Microsoft_Excel_Worksheet1.xlsx': 'Fictional embedded workbook',
      'word/embeddings/Microsoft_Excel_Macro-Enabled_Worksheet1.xlsm': 'Fictional embedded macro-enabled workbook',
      'word/drawings/drawing1.xml': '<c:userShapes xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>',
      'word/ink/ink1.xml': '<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"/>',
      'word/activeX/activeX1.xml': '<ax:ocx xmlns:ax="http://schemas.microsoft.com/office/2006/activeX"/>',
      'word/activeX/activeX1.bin': 'Fictional ActiveX control state',
      'docProps/thumbnail.jpeg': 'Fictional thumbnail',
      'customXml/item3.xml': `<dcs:portion xmlns:dcs="${PORTION_NAMESPACE}" id="p1" version="1" label="${SPECIAL_FRANCE}"><dcs:label/><dcs:content encoding="ztdf">RmljdGlvbmFs</dcs:content></dcs:portion>`,
      ...customXmlProperties(1, BINDING_NAMESPACE),
      ...customXmlProperties(2, 'urn:linagora:dcs:document:1'),
      // Parts that hold no content.
      'word/theme/theme1.xml': '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>',
      'word/webSettings.xml': '<w:webSettings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
      'word/glossary/settings.xml': '<w:settings xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    });
  }

  it('references every part of a text document that can hold its content, its relationships, its content types and its Custom XML parts but the binding, and not its theme or settings, as xmlsec1 verifies', async () => {
    const docx = await textDocumentWithEveryPart();

    const { statusCode, body } = await sign(docx);

    assert.equal(statusCode, 200);
    const verification = await verifyWithXmlsec(docx, signedOf(body).xml, certificate);
    assert.deepEqual([...verification.references].sort(), [
      '[Content_Types].xml',
      '_rels/.rels',
      'customXml/_rels/item1.xml.rels',
      'customXml/_rels/item2.xml.rels',
      'customXml/item2.xml',
      'customXml/item3.xml',
      'customXml/itemProps1.xml',
      'customXml/itemProps2.xml',
      'docProps/app.xml',
      'docProps/core.xml',
      'docProps/custom.xml',
      'docProps/thumbnail.jpeg',
      'word/_rels/comments.xml.rels',
      'word/_rels/document.xml.rels',
      'word/_rels/endnotes.xml.rels',
      'word/_rels/fontTable.xml.rels',
      'word/_rels/footer1.xml.rels',
      'word/_rels/footnotes.xml.rels',
      'word/_rels/header1.xml.rels',
      'word/activeX/activeX1.bin',
      'word/activeX/activeX1.xml',
      'word/charts/chart1.xml',
      'word/charts/chartEx1.xml',
      'word/charts/colors1.xml',
      'word/charts/style1.xml',
      'word/comments.xml',
      'word/commentsExtended.xml',
      'word/commentsExtensible.xml',
      'word/commentsIds.xml',
      'word/diagrams/data1.xml',
      'word/document.xml',
      'word/drawings/drawing1.xml',
      'word/embeddings/Microsoft_Excel_Macro-Enabled_Worksheet1.xlsm',
      'word/embeddings/Microsoft_Excel_Worksheet1.xlsx',
      'word/embeddings/oleObject1.bin',
      'word/endnotes.xml',
      'word/footer1.xml',
      'word/footnotes.xml',
      'word/glossary/document.xml',
      'word/glossary/styles.xml',
      'word/header1.xml',
      'word/ink/ink1.xml',
      'word/media/image1.png',
      'word/people.xml',
      'word/styles.xml',
    ]);
    assert.deepEqual([verification.status, verification.manifest], [0, '45/45']);
    const { xml } = signedOf(body);
    // A URI cannot hold brackets: the address of the content types
    // percent-encodes them.
    assert.match(xml, /URI="pack:\/\/\/%5BContent_Types%5D\.xml"/);
    // Annex A has a reference to data that is not XML state its content type:
    // the one the package declares, or else the one its extension gives.
    assert.match(xml, /URI="pack:\/\/\/word\/embeddings\/Microsoft_Excel_Macro-Enabled_Worksheet1\.xlsm" xmime:contentType="application\/vnd\.ms-excel\.sheet\.macroEnabled\.12"/);
    assert.match(xml, /URI="pack:\/\/\/word\/activeX\/activeX1\.bin" xmime:contentType="application\/vnd\.ms-office\.activeX"/);
    assert.match(xml, /URI="pack:\/\/\/word\/activeX\/activeX1\.xml"\/>/);
    assert.match(xml, /URI="pack:\/\/\/word\/embeddings\/Microsoft_Excel_Worksheet1\.xlsx" xmime:contentType="application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet"/);
    assert.match(xml, /URI="pack:\/\/\/docProps\/thumbnail\.jpeg" xmime:contentType="image\/jpeg"/);
  });

  it("names a text document's base label part, portion part, relationship part or content types changed since signing", async () => {
    const signed = await signedPackage(await textDocumentWithEveryPart());
    const changes: [string, (xml: string) => string][] = [
      // The base label lowered in clear, and a portion relabelled.
      ['customXml/item2.xml', (xml) => xml.replace(`base="${DIFFUSION_RESTREINTE}"`, `base="${NON_PROTEGE}"`)],
      ['customXml/item3.xml', (xml) => xml.replace(`label="${SPECIAL_FRANCE}"`, `label="${NON_PROTEGE}"`)],
      // A part related, and its content type declared.
      [
        'word/_rels/document.xml.rels',
        (xml) =>
          xml.replace(
            '</Relationships>',
            '<Relationship Id="rIdFictional" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/customXml" Target="../customXml/item9.xml"/></Relationships>',
          ),
      ],
      ['[Content_Types].xml', (xml) => xml.replace('</Types>', '<Override PartName="/customXml/item9.xml" ContentType="application/xml"/></Types>')],
    ];

    for (const [part, change] of changes) {
      assert.deepEqual(await verdictOf(await withChangedPart(signed, part, change)), {
        statusCode: 200,
        body: { status: 'altered', reason: 'Parts changed since signing', changedParts: [part], labelInformationPart: null },
      });
    }
  });

  // Custom XML parts named as Office names them, and a header, are read by
  // their names alone, without a relationship or a content type of their own.
  it('names a part added since signing that the binding would reference, such as a Custom XML part or a header', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const additions: Record<string, string> = {
      'customXml/item9.xml': `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${NON_PROTEGE}" label="${NON_PROTEGE}"/>`,
      'word/header9.xml': '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>',
    };

    for (const [part, content] of Object.entries(additions)) {
      assert.deepEqual(await verdictOf(await withParts(signed, { [part]: content })), {
        statusCode: 200,
        body: { status: 'altered', reason: 'Parts changed since signing', changedParts: [part], labelInformationPart: null },
      });
    }
  });

  // A workbook that holds, besides its template's parts, every part that can
  // hold its content: those of ADatP-4778.2 Tables 12 and 13, chart styles
  // under both their names, and those the tables leave out; with its theme,
  // calculation chain and printer settings, which hold none.
  async function workbookWithEveryPart(): Promise<Uint8Array> {
    const labelled = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE, { template: WORKBOOK_TEMPLATE });
    return withParts(labelled, {
      'xl/worksheets/sheet2.xml': '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/charts/chart1.xml': '<c:chartSpace xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart"/>',
      'xl/charts/colors1.xml': '<cs:colorStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>',
      // The chart style part as Microsoft Excel and ONLYOFFICE name it, and
      // as the table does.
      'xl/charts/style1.xml': '<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>',
      'xl/charts/styles2.xml': '<cs:chartStyle xmlns:cs="http://schemas.microsoft.com/office/drawing/2012/chartStyle"/>',
      'xl/pivotTables/pivotTable1.xml': '<pivotTableDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/comments1.xml': '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/media/image1.png': 'Fictional picture',
      'docProps/custom.xml': '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/custom-properties"/>',
      // Parts the tables leave out that hold content.
      'xl/threadedComments/threadedComment1.xml': '<ThreadedComments xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"/>',
      'xl/persons/person.xml': '<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments"/>',
      'xl/drawings/drawing1.xml': '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing"/>',
      'xl/drawings/vmlDrawing1.vml': '<xml xmlns:v="urn:schemas-microsoft-com:vml"/>',
      'xl/diagrams/data1.xml': '<dgm:dataModel xmlns:dgm="http://schemas.openxmlformats.org/drawingml/2006/diagram"/>',
      'xl/charts/chartEx1.xml': '<cx:chartSpace xmlns:cx="http://schemas.microsoft.com/office/drawing/2014/chartex"/>',
      'xl/pivotCache/pivotCacheDefinition1.xml': '<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/pivotCache/pivotCacheRecords1.xml': '<pivotCacheRecords xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/tables/table1.xml': '<table xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/slicers/slicer1.xml': '<slicers xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"/>',
      'xl/slicerCaches/slicerCache1.xml': '<slicerCacheDefinition xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"/>',
      'xl/externalLinks/externalLink1.xml': '<externalLink xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/richData/rdrichvalue.xml': '<rvData xmlns="http://schemas.microsoft.com/office/spreadsheetml/2017/richdata"/>',
      'xl/metadata.xml': '<metadata xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/chartsheets/sheet1.xml': '<chartsheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/queryTables/queryTable1.xml': '<queryTable xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/connections.xml': '<connections xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/embeddings/oleObject1.bin': 'Fictional embedded object',
      'xl/activeX/activeX1.xml': '<ax:ocx xmlns:ax="http://schemas.microsoft.com/office/2006/activeX"/>',
      'xl/activeX/activeX1.bin': 'Fictional ActiveX control state',
      'xl/ctrlProps/ctrlProp1.xml': '<formControlPr xmlns="http://schemas.microsoft.com/office/spreadsheetml/2009/9/main"/>',
      'xl/ink/ink1.xml': '<inkml:ink xmlns:inkml="http://www.w3.org/2003/InkML"/>',
      'docProps/thumbnail.jpeg': 'Fictional thumbnail',
      // Parts that hold no content.
      'xl/theme/theme1.xml': '<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"/>',
      'xl/calcChain.xml': '<calcChain xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      'xl/printerSettings/printerSettings1.bin': 'Fictional printer settings',
    });
  }

  it('references every part of a workbook that can hold its content, its relationships, its content types and its Custom XML parts but the binding, and not its theme, calculation chain or printer settings, as xmlsec1 verifies', async () => {
    const xlsx = await workbookWithEveryPart();

    const { statusCode, body } = await sign(xlsx, SECRET, XLSX_TYPE);

    assert.equal(statusCode, 200);
    const verification = await verifyWithXmlsec(xlsx, signedOf(body).xml, certificate);
    assert.deepEqual([...verification.references].sort(), [
      '[Content_Types].xml',
      '_rels/.rels',
      'customXml/item2.xml',
      'docProps/app.xml',
      'docProps/core.xml',
      'docProps/custom.xml',
      'docProps/thumbnail.jpeg',
      'xl/_rels/workbook.xml.rels',
      'xl/activeX/activeX1.bin',
      'xl/activeX/activeX1.xml',
      'xl/charts/chart1.xml',
      'xl/charts/chartEx1.xml',
      'xl/charts/colors1.xml',
      'xl/charts/style1.xml',
      'xl/charts/styles2.xml',
      'xl/chartsheets/sheet1.xml',
      'xl/comments1.xml',
      'xl/connections.xml',
      'xl/ctrlProps/ctrlProp1.xml',
      'xl/diagrams/data1.xml',
      'xl/drawings/drawing1.xml',
      'xl/drawings/vmlDrawing1.vml',
      'xl/embeddings/oleObject1.bin',
      'xl/externalLinks/externalLink1.xml',
      'xl/ink/ink1.xml',
      'xl/media/image1.png',
      'xl/metadata.xml',
      'xl/persons/person.xml',
      'xl/pivotCache/pivotCacheDefinition1.xml',
      'xl/pivotCache/pivotCacheRecords1.xml',
      'xl/pivotTables/pivotTable1.xml',
      'xl/queryTables/queryTable1.xml',
      'xl/richData/rdrichvalue.xml',
      'xl/sharedStrings.xml',
      'xl/slicerCaches/slicerCache1.xml',
      'xl/slicers/slicer1.xml',
      'xl/styles.xml',
      'xl/tables/table1.xml',
      'xl/threadedComments/threadedComment1.xml',
      'xl/workbook.xml',
      'xl/worksheets/sheet1.xml',
      'xl/worksheets/sheet2.xml',
    ]);
    assert.deepEqual([verification.status, verification.manifest], [0, '42/42']);
    // Annex A has a reference to data that is not XML state its content type.
    const { xml } = signedOf(body);
    assert.match(xml, /URI="pack:\/\/\/xl\/embeddings\/oleObject1\.bin" xmime:contentType="application\/vnd\.openxmlformats-officedocument\.oleObject"/);
    assert.match(xml, /URI="pack:\/\/\/xl\/drawings\/vmlDrawing1\.vml" xmime:contentType="application\/vnd\.openxmlformats-officedocument\.vmlDrawing"/);
  });

  it('names a threaded comment, a pivot cache, a drawing or a table of a workbook changed since signing', async () => {
    const signed = await signedPackage(await workbookWithEveryPart(), server, XLSX_TYPE);

    for (const part of ['xl/threadedComments/threadedComment1.xml', 'xl/pivotCache/pivotCacheRecords1.xml', 'xl/drawings/drawing1.xml', 'xl/tables/table1.xml']) {
      const changed = await withChangedPart(signed, part, (xml) => `${xml}<!-- changed after signing -->`);
      assert.deepEqual(await verdictOf(changed, SECRET, XLSX_TYPE), {
        statusCode: 200,
        body: { status: 'altered', reason: 'Parts changed since signing', changedParts: [part], labelInformationPart: null },
      });
    }
  });

  // A DIFFUSION RESTREINTE workbook holding SPECIAL FRANCE portion parts, and
  // a user protected range for each id in `ranges`, as ONLYOFFICE saves them.
  async function workbookWithPortions(ids: string[], ranges: string[]): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE, { template: WORKBOOK_TEMPLATE }));
    for (const [index, id] of ids.entries()) {
      zip.file(
        `customXml/item${index + 3}.xml`,
        `<dcs:portion xmlns:dcs="${PORTION_NAMESPACE}" id="${id}" version="1" label="${SPECIAL_FRANCE}"><dcs:label/><dcs:content encoding="ztdf">RmljdGlvbmFs</dcs:content></dcs:portion>`,
      );
    }
    const userProtectedRanges = ranges.map((id, index) => `<userProtectedRange name="${id}" sqref="F${4 + 3 * index}:G${5 + 3 * index}"></userProtectedRange>`).join('');
    const sheet = (await zip.file('xl/worksheets/sheet1.xml')?.async('string')) ?? '';
    zip.file(
      'xl/worksheets/sheet1.xml',
      sheet.replace('</worksheet>', `<extLst><ext uri="${USER_PROTECTED_RANGES_EXTENSION}"><userProtectedRanges>${userProtectedRanges}</userProtectedRanges></ext></extLst></worksheet>`),
    );
    return zip.generateAsync({ type: 'uint8array' });
  }

  // Anyone able to write the file could add a part named as a workbook's to a
  // text document: its main part, a Word document, decides how it is read.
  it("reads a text document that holds a part named as a workbook's as a text document: its portions count, and its Word parts are bound", async () => {
    const tag = JSON.stringify({ id: 'p1', label: SPECIAL_FRANCE }).replaceAll('"', '&quot;');
    const labelled = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    const withPortion = await withChangedPart(labelled, 'word/document.xml', (xml) =>
      xml.replace('<w:body>', `<w:body><w:sdt><w:sdtPr><w:tag w:val="${tag}"/></w:sdtPr><w:sdtContent><w:p/></w:sdtContent></w:sdt>`),
    );
    const docx = await withParts(withPortion, { 'xl/workbook.xml': '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>' });

    const { statusCode, body } = await sign(docx);

    assert.equal(statusCode, 200);
    assert.deepEqual(replacementOf(body), { before: DIFFUSION_RESTREINTE, after: WITH_MORE_RESTRICTIVE_PORTIONS });
    const verification = await verifyWithXmlsec(docx, signedOf(body).xml, certificate);
    assert.ok(verification.references.includes('word/document.xml'));
    assert.ok(!verification.references.includes('xl/workbook.xml'));
  });

  it("counts a workbook's portion parts that have a user protected range in its document label", async () => {
    const xlsx = await workbookWithPortions(['portion-with-range', 'portion-without-range'], ['portion-with-range']);

    const { statusCode, body } = await sign(xlsx, SECRET, XLSX_TYPE);

    assert.equal(statusCode, 200);
    assert.deepEqual(replacementOf(body), { before: DIFFUSION_RESTREINTE, after: WITH_MORE_RESTRICTIVE_PORTIONS });
    assert.match(signedOf(body).xml, /MORE RESTRICTIVE PORTIONS/);
  });

  it("leaves a workbook's portion part without a user protected range out of its document label", async () => {
    const xlsx = await workbookWithPortions(['portion-without-range'], ['a-range-without-part']);

    const { statusCode, body } = await sign(xlsx, SECRET, XLSX_TYPE);

    assert.equal(statusCode, 200);
    assert.equal(replacementOf(body), null);
    assert.doesNotMatch(signedOf(body).xml, /MORE RESTRICTIVE PORTIONS/);
  });

  it('finds a workbook whose binding it signed valid, and names its parts changed since signing', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE, { template: WORKBOOK_TEMPLATE }), server, XLSX_TYPE);

    const changed = await withChangedPart(signed, 'xl/worksheets/sheet1.xml', (xml) => `${xml}<!-- changed after signing -->`);

    assert.deepEqual(await verdictOf(signed, SECRET, XLSX_TYPE), { statusCode: 200, body: { status: 'valid', labelInformationPart: null } });
    assert.deepEqual(await verdictOf(changed, SECRET, XLSX_TYPE), {
      statusCode: 200,
      body: { status: 'altered', reason: 'Parts changed since signing', changedParts: ['xl/worksheets/sheet1.xml'], labelInformationPart: null },
    });
  });

  it('leaves a document without a binding unsigned', async () => {
    const { statusCode, body } = await sign(new Uint8Array(await readFile(TEMPLATE)));
    assert.equal(statusCode, 200);
    assert.deepEqual(body, { signed: null, parts: [], replacement: null });
  });

  it('finds a stored package whose binding it signed valid', async () => {
    const docx = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));

    assert.deepEqual(await verdictOf(docx), { statusCode: 200, body: { status: 'valid', labelInformationPart: null } });
  });

  it('names the parts changed since signing', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));

    const docx = await withChangedPart(signed, 'word/document.xml', (xml) => `${xml}<!-- changed after signing -->`);

    assert.deepEqual(await verdictOf(docx), {
      statusCode: 200,
      body: { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/document.xml'], labelInformationPart: null },
    });
  });

  it('names the document it signs for among its signature properties, and gives its signature value, as xmlsec1 verifies', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);

    const { statusCode, body } = await sign(docx, SECRET, DOCX_TYPE, { 'x-document-id': 'fictional-document' });

    assert.equal(statusCode, 200);
    const signed = signedOf(body);
    const binding = new DOMParser().parseFromString(signed.xml, 'text/xml');
    const named = Array.from(binding.getElementsByTagNameNS(SIGNED_DOCUMENT_NAMESPACE, 'document'));
    assert.deepEqual(
      named.map((element) => [element.parentNode?.localName, element.textContent]),
      [['SignatureProperty', 'fictional-document']],
    );
    assert.deepEqual(
      Array.from(binding.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'SignatureValue')).map((element) => (element.textContent ?? '').replace(/\s/g, '')),
      [signed.signatureValue],
    );
    const verification = await verifyWithXmlsec(docx, signed.xml, certificate);
    const count = bindableParts(await JSZip.loadAsync(docx)).length;
    assert.deepEqual([verification.status, verification.manifest], [0, `${count}/${count}`]);
  });

  it('reports a stored file whose signature names another document, or none, and finds one that names its document valid', async () => {
    const forAnother = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE), server, DOCX_TYPE, { 'x-document-id': 'fictional-other-document' });
    const forNone = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const servedAs = { 'x-document-id': 'fictional-document' };

    assert.deepEqual(await verdictOf(forAnother, SECRET, DOCX_TYPE, servedAs), {
      statusCode: 200,
      body: { status: 'altered', reason: 'Signed for another document', changedParts: [], labelInformationPart: null },
    });
    assert.deepEqual(await verdictOf(forNone, SECRET, DOCX_TYPE, servedAs), {
      statusCode: 200,
      body: { status: 'altered', reason: 'The signature names no document', changedParts: [], labelInformationPart: null },
    });
    assert.deepEqual(await verdictOf(forAnother, SECRET, DOCX_TYPE, { 'x-document-id': 'fictional-other-document' }), {
      statusCode: 200,
      body: { status: 'valid', labelInformationPart: null },
    });
  });

  it('reports a stored file whose signature is not the latest the portal stored for its document', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    const servedAs = { 'x-document-id': 'fictional-document' };
    const earlier = signedOf((await sign(docx, SECRET, DOCX_TYPE, servedAs)).body);
    // The next save, signed a minute later.
    const laterSigner = await signingServer('signer', new Date(NOW.getTime() + 60_000));
    const response = await laterSigner.inject({
      method: 'POST',
      url: '/bindings/sign',
      headers: { ...servedAs, 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` },
      payload: Buffer.from(docx),
    });
    await laterSigner.close();
    const latest = signedOf(response.json());
    const stored = await withParts(docx, { [earlier.part]: earlier.xml });

    assert.deepEqual(await verdictOf(stored, SECRET, DOCX_TYPE, { ...servedAs, 'x-latest-signature': latest.signatureValue }), {
      statusCode: 200,
      body: { status: 'altered', reason: 'Not the latest signed version', changedParts: [], labelInformationPart: null },
    });
    assert.deepEqual(await verdictOf(stored, SECRET, DOCX_TYPE, { ...servedAs, 'x-latest-signature': earlier.signatureValue }), {
      statusCode: 200,
      body: { status: 'valid', labelInformationPart: null },
    });
  });

  it('names the parts of a stored file changed since signing before the document its signature names', async () => {
    const forAnother = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE), server, DOCX_TYPE, { 'x-document-id': 'fictional-other-document' });
    const changed = await withChangedPart(forAnother, 'word/document.xml', (xml) => `${xml}<!-- changed after signing -->`);

    assert.deepEqual(await verdictOf(changed, SECRET, DOCX_TYPE, { 'x-document-id': 'fictional-document' }), {
      statusCode: 200,
      body: { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/document.xml'], labelInformationPart: null },
    });
  });

  it('finds a binding changed since signing altered, one signed with another key untrusted, and that one altered once changed, whoever signed it', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const relabel = (xml: string) => xml.replace('<slab:Classification>DIFFUSION RESTREINTE</slab:Classification>', '<slab:Classification>NON PROTÉGÉ</slab:Classification>');
    const relabelled = await withChangedPart(signed, 'customXml/item1.xml', relabel);
    const otherSigner = await signingServer('other-signer');
    const signedElsewhere = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE), otherSigner);
    await otherSigner.close();

    const altered = { statusCode: 200, body: { status: 'altered', reason: 'The signature does not hold', changedParts: [], labelInformationPart: null } };
    assert.deepEqual(await verdictOf(relabelled), altered);
    // Without trust anchors, the service trusts its own certificate alone.
    assert.deepEqual(await verdictOf(signedElsewhere), {
      statusCode: 200,
      body: { status: 'untrusted', reason: 'The signing certificate is not trusted', labelInformationPart: null },
    });
    assert.deepEqual(await verdictOf(await withChangedPart(signedElsewhere, 'customXml/item1.xml', relabel)), altered);
  });

  it('finds a signature whose certificate was replaced, by another one or by what is none, altered', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const otherCertificate = (await readFile(path.join(keys, 'other-signer.pem'), 'utf8')).replace(/-----[A-Z ]+-----|\s/g, '');

    for (const replacement of [otherCertificate, Buffer.from('no certificate').toString('base64')]) {
      const replaced = await withChangedPart(signed, BINDING_PART, (xml) =>
        xml.replace(/<X509Certificate>[^<]*<\/X509Certificate>/, `<X509Certificate>${replacement}</X509Certificate>`),
      );
      assert.deepEqual(await verdictOf(replaced), {
        statusCode: 200,
        body: { status: 'altered', reason: 'The signature does not hold', changedParts: [], labelInformationPart: null },
      });
    }
  });

  it('finds what the binding holds beside what its signature covers altered', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const forged =
      '<slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0">' +
      '<slab:ConfidentialityInformation><slab:Classification>NON PROTÉGÉ</slab:Classification></slab:ConfidentialityInformation>' +
      '</slab:originatorConfidentialityLabel>';
    const forgedBinding = `<mb:MetadataBinding><mb:Metadata>${forged}</mb:Metadata></mb:MetadataBinding>`;
    const additions: ((xml: string) => string)[] = [
      // A MetadataBinding that the signature does not cover, in a container
      // of its own, before the signed one, or in an object of the signature,
      // whose label a reader could take for the document's.
      (xml) => xml.replace('<mb:MetadataBindingContainer>', `<mb:MetadataBindingContainer>${forgedBinding}</mb:MetadataBindingContainer><mb:MetadataBindingContainer>`),
      (xml) => xml.replace('<mb:MetadataBindingContainer>', `<mb:MetadataBindingContainer>${forgedBinding}`),
      (xml) => xml.replace('</Signature>', `<Object>${forgedBinding}</Object></Signature>`),
      (xml) => xml.replace('</mb:MetadataBindingContainer>', '</mb:MetadataBindingContainer><mb:DataReference URI="pack:///word/fictional.xml"/>'),
      (xml) => xml.replace('</Signature>', '</Signature><Signature xmlns="http://www.w3.org/2000/09/xmldsig#"/>'),
      (xml) => xml.replace('</Signature>', '<mb:Metadata/></Signature>'),
    ];
    // Unsigned, as key information and objects may be, but where a reader
    // could take it for the document label.
    const labels: ((xml: string) => string)[] = [
      (xml) => xml.replace('<mb:MetadataBindingContainer>', `<mb:MetadataBindingContainer><mb:Metadata>${forged}</mb:Metadata></mb:MetadataBindingContainer><mb:MetadataBindingContainer>`),
      (xml) => xml.replace('<X509Data>', `${forged}<X509Data>`),
      (xml) => xml.replace('</Signature>', `<Object>${forged}</Object></Signature>`),
    ];

    for (const add of additions) {
      assert.deepEqual(await verdictOf(await withChangedPart(signed, 'customXml/item1.xml', add)), {
        statusCode: 200,
        body: { status: 'altered', reason: 'The binding holds what its signature does not cover', changedParts: [], labelInformationPart: null },
      });
    }
    for (const add of labels) {
      assert.deepEqual(await verdictOf(await withChangedPart(signed, 'customXml/item1.xml', add)), {
        statusCode: 200,
        body: { status: 'altered', reason: 'The binding holds a label outside its MetadataBinding', changedParts: [], labelInformationPart: null },
      });
    }
  });

  it('verifies a binding whose key information also names its certificate, as other tools write it', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const named = await withChangedPart(signed, 'customXml/item1.xml', (xml) =>
      xml.replace('</X509Data>', '<X509SubjectName>CN=Fictional signer</X509SubjectName></X509Data><KeyName>Fictional label authority</KeyName>'),
    );
    assert.deepEqual(await verdictOf(named), { statusCode: 200, body: { status: 'valid', labelInformationPart: null } });
  });

  it('finds a binding that is no well-formed XML without a DTD altered', async () => {
    const signed = await signedPackage(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE));
    const breakages: ((xml: string) => string)[] = [(xml) => `<!DOCTYPE fictional [<!ENTITY label "NON PROTÉGÉ">]>${xml}`, (xml) => xml.slice(0, -20)];

    for (const breakage of breakages) {
      assert.deepEqual(await verdictOf(await withChangedPart(signed, 'customXml/item1.xml', breakage)), {
        statusCode: 200,
        body: { status: 'altered', reason: 'The binding is not well-formed XML', changedParts: [], labelInformationPart: null },
      });
    }
  });

  it('finds a package whose base label has no binding altered', async () => {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    zip.file('customXml/item1.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}"/>`);

    assert.deepEqual(await verdictOf(await zip.generateAsync({ type: 'uint8array' })), {
      statusCode: 200,
      body: { status: 'altered', reason: 'The package has a base label but no document label binding', changedParts: [], labelInformationPart: null },
    });
  });

  it('finds a binding without a signature unsigned, and a package without labels unlabelled', async () => {
    assert.deepEqual(await verdictOf(await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE)), {
      statusCode: 200,
      body: { status: 'unsigned', labelInformationPart: null },
    });
    assert.deepEqual(await verdictOf(new Uint8Array(await readFile(TEMPLATE))), { statusCode: 200, body: { status: 'unlabelled', labelInformationPart: null } });
  });

  it('answers only the holder of the shared secret', async () => {
    const docx = await labelledDocument(DIFFUSION_RESTREINTE, DIFFUSION_RESTREINTE);
    assert.equal((await sign(docx, null)).statusCode, 401);
    assert.equal((await sign(docx, 'not-the-secret')).statusCode, 401);
    assert.equal((await verdictOf(docx, null)).statusCode, 401);
    assert.equal((await verdictOf(docx, 'not-the-secret')).statusCode, 401);
    // The client secret, which the provisioning job holds too, signs and
    // verifies nothing.
    assert.equal((await sign(docx, CLIENT_SECRET)).statusCode, 403);
    assert.equal((await verdictOf(docx, CLIENT_SECRET)).statusCode, 403);
  });
});
