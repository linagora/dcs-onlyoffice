import { createHash, type KeyObject, sign } from 'node:crypto';
import { DOMParser } from '@xmldom/xmldom';
import JSZip from 'jszip';

// The signature and digest algorithms that ADatP-4778.2 Edition A Version 2
// lists as mandatory or optional (Tables 3 and 4), as bindings name them, and
// the hash each computes: written out here from the tables, apart from the
// policy service's own. Some of those the tables prohibit follow.
const XMLDSIG_MORE = 'http://www.w3.org/2001/04/xmldsig-more#';
const XMLDSIG = 'http://www.w3.org/2000/09/xmldsig#';
const XMLENC = 'http://www.w3.org/2001/04/xmlenc#';

export const TABLE_3_DIGESTS = {
  sha384: { uri: `${XMLDSIG_MORE}sha384`, hash: 'sha384' },
  sha256: { uri: `${XMLENC}sha256`, hash: 'sha256' },
  sha512: { uri: `${XMLENC}sha512`, hash: 'sha512' },
  ripemd160: { uri: `${XMLENC}ripemd160`, hash: 'ripemd160' },
} as const;

export const TABLE_4_SIGNATURES = {
  'rsa-sha384': { uri: `${XMLDSIG_MORE}rsa-sha384`, hash: 'sha384', key: 'rsa' },
  'ecdsa-sha384': { uri: `${XMLDSIG_MORE}ecdsa-sha384`, hash: 'sha384', key: 'ec' },
  'dsa-sha256': { uri: 'http://www.w3.org/2009/xmldsig11#dsa-sha256', hash: 'sha256', key: 'dsa' },
  'rsa-sha224': { uri: `${XMLDSIG_MORE}rsa-sha224`, hash: 'sha224', key: 'rsa' },
  'rsa-sha256': { uri: `${XMLDSIG_MORE}rsa-sha256`, hash: 'sha256', key: 'rsa' },
  'rsa-sha512': { uri: `${XMLDSIG_MORE}rsa-sha512`, hash: 'sha512', key: 'rsa' },
  'rsa-ripemd160': { uri: `${XMLDSIG_MORE}rsa-ripemd160`, hash: 'ripemd160', key: 'rsa' },
  'ecdsa-sha224': { uri: `${XMLDSIG_MORE}ecdsa-sha224`, hash: 'sha224', key: 'ec' },
  'ecdsa-sha256': { uri: `${XMLDSIG_MORE}ecdsa-sha256`, hash: 'sha256', key: 'ec' },
  'ecdsa-sha512': { uri: `${XMLDSIG_MORE}ecdsa-sha512`, hash: 'sha512', key: 'ec' },
} as const;

export const PROHIBITED_DIGESTS = {
  md5: { uri: `${XMLDSIG_MORE}md5`, hash: 'md5' },
  sha1: { uri: `${XMLDSIG}sha1`, hash: 'sha1' },
  sha224: { uri: `${XMLDSIG_MORE}sha224`, hash: 'sha224' },
} as const;

export const PROHIBITED_SIGNATURES = {
  'rsa-sha1': { uri: `${XMLDSIG}rsa-sha1`, hash: 'sha1', key: 'rsa' },
  'ecdsa-sha1': { uri: `${XMLDSIG_MORE}ecdsa-sha1`, hash: 'sha1', key: 'ec' },
} as const;

export type Table3Digest = keyof typeof TABLE_3_DIGESTS;
export type Table4Signature = keyof typeof TABLE_4_SIGNATURES;
export type ProhibitedDigest = keyof typeof PROHIBITED_DIGESTS;
export type ProhibitedSignature = keyof typeof PROHIBITED_SIGNATURES;

const DIGESTS = { ...TABLE_3_DIGESTS, ...PROHIBITED_DIGESTS };
const SIGNATURES = { ...TABLE_4_SIGNATURES, ...PROHIBITED_SIGNATURES };

const BINDING_NAMESPACE = 'urn:nato:stanag:4778:bindinginformation:1:0';
const XMIME_NAMESPACE = 'http://www.w3.org/2005/05/xmlmime';
const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const WSU_NAMESPACE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
const SIGNED_DOCUMENT_NAMESPACE = 'urn:linagora:dcs:signature:1';
const BINDING_PART = 'customXml/item1.xml';

// How the signer of the tests signs: with which algorithms, the digest of
// the Manifest's references being another than that of the signed info's
// references when given, and key, the certificates its key information
// carries, the signing certificate first, as PEM, when, and for which
// document.
export interface IndependentSigning {
  signature: Table4Signature | ProhibitedSignature;
  digest: Table3Digest | ProhibitedDigest;
  manifestDigest: Table3Digest | ProhibitedDigest | null;
  key: KeyObject;
  certificates: readonly string[];
  signingTime: Date;
  documentId: string | null;
}

// A package whose document label binding a signer written for the tests signs
// again, as another labelling tool would, in the layout of ADatP-4778.2
// Annexes A and B: the label and the parts of the binding the policy service
// signed, the same references, with the algorithms given. It writes every
// element its signature covers as exclusive canonicalization gives it, so
// that it digests and signs what it writes, with Node's crypto and nothing of
// the XML signature library the policy service uses.
export async function signedIndependently(docx: Uint8Array, signing: IndependentSigning): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(docx);
  const signed = (await zip.file(BINDING_PART)?.async('string')) ?? '';
  const label = /<mb:Metadata>(.*)<\/mb:Metadata>/s.exec(signed)?.[1] ?? '';
  // The label element, as the policy service writes it, has no empty element
  // nor anything else canonicalization would write otherwise.
  if (label === '' || label.includes('/>')) {
    throw new Error('The binding holds no label in canonical form');
  }
  const references = Array.from(new DOMParser().parseFromString(signed, 'text/xml').getElementsByTagNameNS(BINDING_NAMESPACE, 'DataReference'), (reference) => ({
    uri: reference.getAttribute('URI') ?? '',
    contentType: reference.getAttributeNS(XMIME_NAMESPACE, 'contentType') || null,
  }));
  const digest = DIGESTS[signing.digest];
  const manifestDigest = DIGESTS[signing.manifestDigest ?? signing.digest];
  const digestOf = (data: string | Uint8Array, { hash } = digest): string => createHash(hash).update(data).digest('base64');

  const dataReferences = references.map(({ uri, contentType }) =>
    contentType === null
      ? `<mb:DataReference URI="${attribute(uri)}"></mb:DataReference>`
      : `<mb:DataReference xmlns:xmime="${XMIME_NAMESPACE}" URI="${attribute(uri)}" xmime:contentType="${attribute(contentType)}"></mb:DataReference>`,
  );
  const metadataBinding = `<mb:MetadataBinding xmlns:mb="${BINDING_NAMESPACE}" Id="mb-document"><mb:Metadata>${label}</mb:Metadata>${dataReferences.join('')}</mb:MetadataBinding>`;

  const manifestReferences = [];
  for (const { uri } of references) {
    const part = (await zip.file(decodeURIComponent(uri.replace('pack:///', '')))?.async('uint8array')) ?? new Uint8Array();
    manifestReferences.push(
      `<Reference URI="${attribute(uri)}"><DigestMethod Algorithm="${manifestDigest.uri}"></DigestMethod><DigestValue>${digestOf(part, manifestDigest)}</DigestValue></Reference>`,
    );
  }
  const manifest = `<Manifest xmlns="${SIGNATURE_NAMESPACE}" Id="binding-parts">${manifestReferences.join('')}</Manifest>`;

  const document =
    signing.documentId === null
      ? ''
      : `<SignatureProperty Target="#binding-signature"><sig:document xmlns:sig="${SIGNED_DOCUMENT_NAMESPACE}">${text(signing.documentId)}</sig:document></SignatureProperty>`;
  const properties =
    `<SignatureProperties xmlns="${SIGNATURE_NAMESPACE}" Id="binding-signing-time"><SignatureProperty Target="#binding-signature">` +
    `<wsu:Timestamp xmlns:wsu="${WSU_NAMESPACE}"><wsu:Created ValueType="xsd:dateTime">${signing.signingTime.toISOString()}</wsu:Created></wsu:Timestamp>` +
    `</SignatureProperty>${document}</SignatureProperties>`;

  const reference = (uri: string, type: string | null, canonical: string): string =>
    `<Reference${type === null ? '' : ` Type="${type}"`} URI="${uri}"><Transforms><Transform Algorithm="${EXCLUSIVE_C14N}"></Transform></Transforms>` +
    `<DigestMethod Algorithm="${digest.uri}"></DigestMethod><DigestValue>${digestOf(canonical)}</DigestValue></Reference>`;
  const signature = SIGNATURES[signing.signature];
  const signedInfo =
    `<SignedInfo xmlns="${SIGNATURE_NAMESPACE}"><CanonicalizationMethod Algorithm="${EXCLUSIVE_C14N}"></CanonicalizationMethod>` +
    `<SignatureMethod Algorithm="${signature.uri}"></SignatureMethod>` +
    reference('#mb-document', null, metadataBinding) +
    reference('#binding-parts', `${SIGNATURE_NAMESPACE}Manifest`, manifest) +
    reference('#binding-signing-time', `${SIGNATURE_NAMESPACE}SignatureProperties`, properties) +
    '</SignedInfo>';
  // XML Signature 1.1, sections 6.4.1 and 6.4.3: a DSA or an ECDSA value is
  // r and s concatenated; RSA signs as PKCS#1 v1.5 does, Node's default.
  const value = sign(signature.hash, Buffer.from(signedInfo), signature.key === 'rsa' ? signing.key : { key: signing.key, dsaEncoding: 'ieee-p1363' }).toString('base64');

  const certificates = signing.certificates.map((pem) => `<X509Certificate>${pem.replace(/-----(BEGIN|END) CERTIFICATE-----|\s/g, '')}</X509Certificate>`);
  zip.file(
    BINDING_PART,
    `<mb:BindingInformation xmlns:mb="${BINDING_NAMESPACE}" xmlns:xmime="${XMIME_NAMESPACE}">` +
      `<Signature xmlns="${SIGNATURE_NAMESPACE}" Id="binding-signature">${signedInfo}<SignatureValue>${value}</SignatureValue>` +
      `<KeyInfo><X509Data>${certificates.join('')}</X509Data></KeyInfo><Object>${manifest}${properties}</Object></Signature>` +
      `<mb:MetadataBindingContainer>${metadataBinding}</mb:MetadataBindingContainer></mb:BindingInformation>`,
  );
  return zip.generateAsync({ type: 'uint8array' });
}

// An attribute value, and text, as canonical XML writes them.
function attribute(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;').replace(/\t/g, '&#x9;').replace(/\n/g, '&#xA;').replace(/\r/g, '&#xD;');
}

function text(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\r/g, '&#xD;');
}
