import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import JSZip from 'jszip';
import { type Authority, authority, bindingSigner, freshLists, issued, NOW, type Signer } from './certificates.ts';
import { asClient, policyServer } from './client.ts';
import { signedWithXmlsec, verifyWithXmlsec } from './xmlsec.ts';

const DEMO_SPIFS = path.join(import.meta.dirname, '..', '..', 'deploy', 'spif');
const TEMPLATE = path.join(import.meta.dirname, '..', '..', 'deploy', 'demo', 'documents', 'exercise-northwind.docx');
const DOCX_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
const SECRET = 'fictional-binding-signature-secret';
const HEADERS = { 'content-type': DOCX_TYPE, authorization: `Bearer ${SECRET}` };
// The code of the demo SPIF's DIFFUSION RESTREINTE.
const DIFFUSION_RESTREINTE = 'DEMO-FR:2';
const BINDING_PART = 'customXml/item1.xml';
const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const WSU_NAMESPACE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
// The algorithms of XML Signature that ADatP-4778.2 Annex A allows, by the
// identifiers of their specifications.
const C14N = 'http://www.w3.org/TR/2001/REC-xml-c14n-20010315';
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const EXCLUSIVE_C14N_WITH_COMMENTS = 'http://www.w3.org/2001/10/xml-exc-c14n#WithComments';
const C14N_11 = 'http://www.w3.org/2006/12/xml-c14n11';
const C14N_2 = 'http://www.w3.org/2010/xml-c14n2';
const ENVELOPED_SIGNATURE = 'http://www.w3.org/2000/09/xmldsig#enveloped-signature';
const XPATH = 'http://www.w3.org/TR/1999/REC-xpath-19991116';
const XPATH_FILTER_2 = 'http://www.w3.org/2002/06/xmldsig-filter2';
const ECDSA_SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384';
const SHA384 = 'http://www.w3.org/2001/04/xmldsig-more#sha384';
const MANIFEST_TYPE = 'http://www.w3.org/2000/09/xmldsig#Manifest';

// How another tool lays out a document label binding and signs it, as
// ADatP-4778.2 Annex A allows; each test changes what it needs of a layout
// unlike the label authority's: the MetadataBinding container before the
// signature, the Manifest and the signing time each in an object of their
// own, and identifiers of another form.
interface Layout {
  // Where the signature lies: after the MetadataBinding container, or
  // before it, beside it either way; in an object of which it holds the
  // container, an enveloping signature; or inside the MetadataBinding, an
  // enveloped one.
  place: 'after' | 'before' | 'enveloping' | 'enveloped';
  // The attribute that holds the MetadataBinding's identifier.
  idAttribute: 'Id' | 'ID' | 'id';
  canonicalization: string;
  // What the signature references to cover the MetadataBinding: the
  // MetadataBinding by its identifier, or the whole binding, with these
  // transforms.
  bindingReference: { uri: 'id' | 'whole'; transforms: string };
  // The key information, which xmlsec1 fills: the signing certificate
  // unless told otherwise.
  keyInfo: string;
  // Where the parts are referenced: in a Manifest, with these transforms, or
  // in the signed info itself.
  parts: { in: 'manifest'; transforms: string } | { in: 'signed info' };
  metadataBindings: 1 | 2;
}

const OTHER_TOOL: Layout = {
  place: 'after',
  idAttribute: 'Id',
  canonicalization: EXCLUSIVE_C14N,
  bindingReference: { uri: 'id', transforms: transforms(EXCLUSIVE_C14N) },
  keyInfo: '<X509Data/>',
  parts: { in: 'manifest', transforms: '' },
  metadataBindings: 1,
};

function transforms(...algorithms: string[]): string {
  return algorithms.map((algorithm) => `<Transform Algorithm="${algorithm}"/>`).join('');
}

// The binding template that another tool signs, from what the label
// authority bound: the document label and the references to the parts.
function template(bound: { metadata: string; dataReferences: string[] }, layout: Layout): string {
  const uris = bound.dataReferences.map((reference) => /URI="([^"]*)"/.exec(reference)?.[1] ?? '');
  const ids = Array.from({ length: layout.metadataBindings }, (_unused, index) => `id-7a41c0de-other-tool-${index + 1}`);
  const reference = (uri: string, transformsXml: string, type = ''): string =>
    `<Reference URI="${uri}"${type}>${transformsXml === '' ? '' : `<Transforms>${transformsXml}</Transforms>`}<DigestMethod Algorithm="${SHA384}"/><DigestValue></DigestValue></Reference>`;
  const bindingReferences =
    layout.bindingReference.uri === 'whole' ? [reference('', layout.bindingReference.transforms)] : ids.map((id) => reference(`#${id}`, layout.bindingReference.transforms));
  const partReferences = (transformsXml: string): string => uris.map((uri) => reference(uri, transformsXml)).join('');
  const signedInfo =
    `<SignedInfo><CanonicalizationMethod Algorithm="${layout.canonicalization}"/><SignatureMethod Algorithm="${ECDSA_SHA384}"/>` +
    bindingReferences.join('') +
    (layout.parts.in === 'manifest' ? reference('#id-7a41c0de-parts', transforms(EXCLUSIVE_C14N), ` Type="${MANIFEST_TYPE}"`) : partReferences('')) +
    reference('#id-7a41c0de-time', transforms(EXCLUSIVE_C14N)) +
    '</SignedInfo>';
  const objects =
    (layout.parts.in === 'manifest' ? `<Object><Manifest Id="id-7a41c0de-parts">${partReferences(layout.parts.transforms)}</Manifest></Object>` : '') +
    '<Object><SignatureProperties Id="id-7a41c0de-time"><SignatureProperty Target="#id-7a41c0de-signature">' +
    `<wsu:Timestamp xmlns:wsu="${WSU_NAMESPACE}"><wsu:Created>${NOW.toISOString()}</wsu:Created></wsu:Timestamp>` +
    '</SignatureProperty></SignatureProperties></Object>';
  const signature = (enveloped: string): string =>
    `<Signature xmlns="${SIGNATURE_NAMESPACE}" Id="id-7a41c0de-signature">${signedInfo}<SignatureValue></SignatureValue><KeyInfo>${layout.keyInfo}</KeyInfo>${objects}${enveloped}</Signature>`;
  const container = (enveloping: string): string =>
    '<mb:MetadataBindingContainer>' +
    ids
      .map((id, index) => `<mb:MetadataBinding ${layout.idAttribute}="${id}">${bound.metadata}${bound.dataReferences.join('')}${index === 0 ? enveloping : ''}</mb:MetadataBinding>`)
      .join('') +
    '</mb:MetadataBindingContainer>';
  const children = {
    after: `${container('')}${signature('')}`,
    before: `${signature('')}${container('')}`,
    enveloping: signature(`<Object>${container('')}</Object>`),
    enveloped: container(signature('')),
  }[layout.place];
  return `<mb:BindingInformation xmlns:mb="${BINDING_NAMESPACE}" xmlns:xmime="http://www.w3.org/2005/05/xmlmime">${children}</mb:BindingInformation>`;
}

describe('a binding that another tool signed', () => {
  let demo: Authority;
  let demoList: string;
  let boundLabelSigner: Signer;
  // The key of the label authority, and that of the other tool, both of
  // which the demo authority certified.
  let labelAuthority: Signer;
  let otherTool: Signer;
  let server: FastifyInstance;
  // The template labelled DIFFUSION RESTREINTE, as the label authority signed
  // it for an upload.
  let signed: Uint8Array;

  before(async () => {
    demo = await authority('Fictional demo signing authority');
    demoList = await freshLists(demo);
    boundLabelSigner = await issued(demo, '0b01');
    labelAuthority = await issued(demo, '7401', { namedCurve: 'P-384' });
    otherTool = await issued(demo, '7402', { namedCurve: 'P-384' });
    server = await policyServer({
      spifDirectory: DEMO_SPIFS,
      governingPolicy: 'DEMO-FR',
      bindingSignature: {
        secret: SECRET,
        signer: bindingSigner(labelAuthority),
        boundLabelSigner: bindingSigner(boundLabelSigner),
        tokenCertificates: [labelAuthority.certificate, ...labelAuthority.chain, boundLabelSigner.certificate, ...boundLabelSigner.chain],
        trustAnchors: demo.pem,
        revocationLists: demoList,
        statusMaxAgeMs: null,
      },
      now: () => NOW,
    });
    signed = await signedTemplate();
  });

  after(async () => {
    await server.close();
  });

  async function signedTemplate(): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(await readFile(TEMPLATE));
    const computed = await server.inject({ method: 'POST', url: '/policies/DEMO-FR/document-label', headers: asClient, payload: { base: DIFFUSION_RESTREINTE, portions: [] } });
    assert.equal(computed.statusCode, 200);
    zip.file(BINDING_PART, (computed.json() as { xml: string }).xml); // SAFETY: the answer asserted just above
    zip.file('customXml/item2.xml', `<dcs:document xmlns:dcs="urn:linagora:dcs:document:1" base="${DIFFUSION_RESTREINTE}" label="${DIFFUSION_RESTREINTE}"/>`);
    const docx = await zip.generateAsync({ type: 'uint8array' });
    const response = await server.inject({ method: 'POST', url: '/bindings/sign', headers: HEADERS, payload: Buffer.from(docx) });
    assert.equal(response.statusCode, 200);
    const answer = response.json() as { signed: { part: string; xml: string } }; // SAFETY: the status asserted just above
    zip.file(answer.signed.part, answer.signed.xml);
    return zip.generateAsync({ type: 'uint8array' });
  }

  // The signed template with its binding laid out and signed by the other
  // tool, through xmlsec1, referencing the parts the label authority's
  // binding references, or those `references` keeps; `edit` may then change
  // the signed binding.
  async function signedByOtherTool(
    layout: Layout,
    edit: (xml: string) => string = (xml) => xml,
    references: (part: string) => boolean = () => true,
  ): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(signed);
    const xml = await bindingXmlOf(signed);
    const dataReferences = (xml.match(/<mb:DataReference [^>]*\/>/g) ?? []).filter((reference) => references(decodeURIComponent(/URI="pack:\/\/\/([^"]*)"/.exec(reference)?.[1] ?? '')));
    const bound = { metadata: /<mb:Metadata>.*?<\/mb:Metadata>/s.exec(xml)?.[0] ?? '', dataReferences };
    zip.file(BINDING_PART, edit(await signedWithXmlsec(signed, template(bound, layout), otherTool)));
    return zip.generateAsync({ type: 'uint8array' });
  }

  async function bindingXmlOf(docx: Uint8Array): Promise<string> {
    const zip = await JSZip.loadAsync(docx);
    return (await zip.file(BINDING_PART)?.async('string')) ?? '';
  }

  async function verdictOf(docx: Uint8Array): Promise<unknown> {
    const response = await server.inject({ method: 'POST', url: '/bindings/verify', headers: HEADERS, payload: Buffer.from(docx) });
    assert.equal(response.statusCode, 200);
    return response.json();
  }

  // What reading the file for an upload says of its binding signature.
  async function uploadSignatureOf(docx: Uint8Array): Promise<unknown> {
    const response = await server.inject({ method: 'POST', url: '/uploads/read', headers: HEADERS, payload: Buffer.from(docx) });
    assert.equal(response.statusCode, 200);
    return (response.json() as { signature: unknown }).signature; // SAFETY: the status asserted just above
  }

  // What xmlsec1 makes of the other tool's binding, with the demo authority
  // trusted: whether it verifies, and the references of its Manifest.
  async function xmlsecVerdictOf(docx: Uint8Array): Promise<{ status: number | null; manifest: string | null }> {
    const { status, manifest } = await verifyWithXmlsec(docx, await bindingXmlOf(docx), demo.pem);
    return { status, manifest };
  }

  // The file with one more paragraph in its main part.
  async function withChangedText(docx: Uint8Array): Promise<Uint8Array> {
    const zip = await JSZip.loadAsync(docx);
    const body = (await zip.file('word/document.xml')?.async('string')) ?? '';
    zip.file('word/document.xml', body.replace('</w:body>', '<w:p><w:r><w:t>Fictional sentence added later</w:t></w:r></w:p></w:body>'));
    return zip.generateAsync({ type: 'uint8array' });
  }

  // The verdict on a binding that another tool signed and the verifier did
  // not validate.
  function notValidated(reason: string): unknown {
    return { status: 'signed-by-another-tool', reason, labelInformationPart: null };
  }

  it('verifies one that another tool laid out as Annex A allows and the verifier supports, which xmlsec1 verifies, and reads it as altered once a part changes', async () => {
    const layouts: Layout[] = [
      OTHER_TOOL,
      {
        ...OTHER_TOOL,
        place: 'before',
        idAttribute: 'ID',
        canonicalization: C14N,
        bindingReference: { uri: 'id', transforms: transforms(C14N) },
        keyInfo: '<KeyName>Fictional other tool</KeyName><X509Data/>',
      },
      { ...OTHER_TOOL, idAttribute: 'id', bindingReference: { uri: 'whole', transforms: transforms(ENVELOPED_SIGNATURE, EXCLUSIVE_C14N_WITH_COMMENTS) } },
    ];
    for (const layout of layouts) {
      const docx = await signedByOtherTool(layout);
      const changed = await withChangedText(docx);
      assert.deepEqual(
        [await xmlsecVerdictOf(docx), await verdictOf(docx), await uploadSignatureOf(docx), await verdictOf(changed), await uploadSignatureOf(changed)],
        [
          // The 20 parts of the template that a binding references, which
          // the other tool's Manifest references too.
          { status: 0, manifest: '20/20' },
          { status: 'valid', labelInformationPart: null },
          'matched',
          { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/document.xml'], labelInformationPart: null },
          'not-matched',
        ],
        JSON.stringify(layout),
      );
    }
  });

  it('reads one that uses a construct Annex A allows but the verifier does not support as signed by another tool and not validated, even with a part changed since, never as altered', async () => {
    const whole = (...algorithms: string[]): Layout['bindingReference'] => ({ uri: 'whole', transforms: algorithms.join('') });
    const cases: { layout: Layout; reason: string }[] = [
      { layout: { ...OTHER_TOOL, canonicalization: C14N_11 }, reason: `The canonicalization method is not supported: ${C14N_11}` },
      { layout: { ...OTHER_TOOL, bindingReference: { uri: 'id', transforms: transforms(C14N_11) } }, reason: `A transform is not supported: ${C14N_11}` },
      {
        layout: { ...OTHER_TOOL, bindingReference: whole(`<Transform Algorithm="${XPATH}"><XPath xmlns:dsig="${SIGNATURE_NAMESPACE}">not(ancestor-or-self::dsig:Signature)</XPath></Transform>`) },
        reason: `A transform is not supported: ${XPATH}`,
      },
      {
        layout: {
          ...OTHER_TOOL,
          bindingReference: whole(
            `<Transform Algorithm="${XPATH_FILTER_2}"><XPath xmlns="${XPATH_FILTER_2}" xmlns:dsig="${SIGNATURE_NAMESPACE}" Filter="subtract">//dsig:Signature</XPath></Transform>`,
          ),
        },
        reason: `A transform is not supported: ${XPATH_FILTER_2}`,
      },
      { layout: { ...OTHER_TOOL, parts: { in: 'manifest', transforms: transforms(C14N) } }, reason: `A transform of a part is not supported: ${C14N}` },
      { layout: { ...OTHER_TOOL, parts: { in: 'signed info' } }, reason: 'A reference is not supported: pack:///word/document.xml' },
      {
        layout: { ...OTHER_TOOL, place: 'enveloped', bindingReference: { uri: 'id', transforms: transforms(ENVELOPED_SIGNATURE, EXCLUSIVE_C14N) } },
        reason: 'The signature lies inside its MetadataBinding',
      },
    ];
    for (const { layout, reason } of cases) {
      const docx = await signedByOtherTool(layout);
      assert.deepEqual(
        [(await xmlsecVerdictOf(docx)).status, await verdictOf(docx), await uploadSignatureOf(docx), await verdictOf(await withChangedText(docx))],
        [0, notValidated(reason), 'signed-by-another-tool', notValidated(reason)],
        reason,
      );
    }
    // A signature without a certificate, which xmlsec1 cannot trust either:
    // its key named alone, as xmlsec1 1.2, which writes no EC key value,
    // signs one too.
    const keyless = await signedByOtherTool({ ...OTHER_TOOL, keyInfo: '<KeyName>Fictional other tool</KeyName>' });
    assert.deepEqual(
      [await verdictOf(keyless), await uploadSignatureOf(keyless), await verdictOf(await withChangedText(keyless))],
      [notValidated('The signature carries no certificate'), 'signed-by-another-tool', notValidated('The signature carries no certificate')],
    );
  });

  it('reads one that holds several MetadataBindings, or whose signature envelops its MetadataBinding, as signed by another tool and not validated once its signature holds and covers each, and as altered once a part changes', async () => {
    const cases: { layout: Layout; reason: string }[] = [
      { layout: { ...OTHER_TOOL, metadataBindings: 2 }, reason: 'The binding holds several MetadataBindings' },
      { layout: { ...OTHER_TOOL, place: 'enveloping' }, reason: 'The signature envelops its MetadataBinding' },
    ];
    for (const { layout, reason } of cases) {
      const docx = await signedByOtherTool(layout);
      assert.deepEqual(
        [(await xmlsecVerdictOf(docx)).status, await verdictOf(docx), await uploadSignatureOf(docx), await verdictOf(await withChangedText(docx))],
        [0, notValidated(reason), 'signed-by-another-tool', { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/document.xml'], labelInformationPart: null }],
        reason,
      );
    }
  });

  it('verifies one whose Manifest references the parts of Tables 12 and 13 alone, as ADatP-4778.2 asks, and reads it as altered once another such part is added', async () => {
    // The parts of the tables that the template holds.
    const tableParts = [
      'word/document.xml',
      'word/styles.xml',
      'word/header1.xml',
      'word/footer1.xml',
      'word/footnotes.xml',
      'word/endnotes.xml',
      'word/comments.xml',
      'docProps/core.xml',
      'docProps/app.xml',
      'docProps/custom.xml',
    ];
    const docx = await signedByOtherTool(OTHER_TOOL, (xml) => xml, (part) => tableParts.includes(part));
    const zip = await JSZip.loadAsync(docx);
    zip.file('word/header2.xml', '<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"/>');
    const withHeader = await zip.generateAsync({ type: 'uint8array' });
    assert.deepEqual(
      [await xmlsecVerdictOf(docx), await verdictOf(docx), await uploadSignatureOf(docx), await verdictOf(withHeader)],
      [
        { status: 0, manifest: '10/10' },
        { status: 'valid', labelInformationPart: null },
        'matched',
        { status: 'altered', reason: 'Parts changed since signing', changedParts: ['word/header2.xml'], labelInformationPart: null },
      ],
    );
  });

  it('reads one canonicalized with Canonical XML 2.0, which xmlsec1 does not write either, as signed by another tool and not validated', async () => {
    // xmlsec1 signs with Canonical XML 1.1; the method is then named 2.0.
    const docx = await signedByOtherTool({ ...OTHER_TOOL, canonicalization: C14N_11 }, (xml) => xml.replace(`<CanonicalizationMethod Algorithm="${C14N_11}"/>`, `<CanonicalizationMethod Algorithm="${C14N_2}"/>`));
    assert.deepEqual(await verdictOf(docx), notValidated(`The canonicalization method is not supported: ${C14N_2}`));
  });

  it('reads one that holds a label outside its MetadataBinding, where a reader could take it for the document label, as altered', async () => {
    const label = '<slab:originatorConfidentialityLabel xmlns:slab="urn:nato:stanag:4774:confidentialitymetadatalabel:1:0"/>';
    const docx = await signedByOtherTool(OTHER_TOOL, (xml) => xml.replace('</Signature>', `<Object>${label}</Object></Signature>`));
    assert.deepEqual(await verdictOf(docx), { status: 'altered', reason: 'The binding holds a label outside its MetadataBinding', changedParts: [], labelInformationPart: null });
  });
});
