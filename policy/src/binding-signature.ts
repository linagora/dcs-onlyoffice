import { type BinaryLike, createPublicKey, type KeyLike, KeyObject, X509Certificate } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { type HashAlgorithm, type SignatureAlgorithm, SignedXml } from 'xml-crypto';
import { escapeXml } from './adatp4774.ts';
import { BINDING_NAMESPACE, DOCUMENT_BINDING_ID, packPartName, packUri, serializeDocumentBinding } from './adatp4778.ts';
import {
  type AcceptedAlgorithms,
  DIGEST_ALGORITHMS,
  DIGEST_NAMES,
  type DigestAlgorithmName,
  digestAlgorithmOf,
  digestOf,
  SIGNATURE_ALGORITHMS,
  SIGNATURE_NAMES,
  type SignatureAlgorithmName,
  type SigningAlgorithms,
  signatureAlgorithmOf,
  signatureValueHolds,
  signingCurveFor,
} from './algorithms.ts';
import { type Distrust, distinguishedName, MAX_PATH_CERTIFICATES, type RevokedReason, type SignatureTrust, type StatusUnknownReason, type UntrustedReason } from './certification-paths.ts';
import { childElements, childrenNamed, parseXml } from './xml.ts';

const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
const WSU_NAMESPACE = 'http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd';
// The namespace of the xsd prefix in the type of the signing time, which
// ADatP-4778.2 Version 2 Annex A.4.16 sets to xsd:dateTime.
const XSD_NAMESPACE = 'http://www.w3.org/2001/XMLSchema';
const SIGNATURE_ID = 'binding-signature';
const MANIFEST_ID = 'binding-parts';
// The signature properties keep the Id they had when they held the signing
// time alone, which earlier signatures reference.
const PROPERTIES_ID = 'binding-signing-time';
// The namespace of the signature property that names the document signed
// for.
const SIGNED_DOCUMENT_NAMESPACE = 'urn:linagora:dcs:signature:1';

// Why a document label binding, or its package, no longer matches what the
// policy service signed.
export type AlterationReason =
  | 'The binding is not well-formed XML'
  | 'The binding holds what its signature does not cover'
  | 'The signature does not hold'
  | 'Parts changed since signing'
  | 'Signed for another document'
  | 'The signature names no document'
  | 'Not the latest signed version'
  | 'The package has a base label but no document label binding'
  | 'The package holds several document label bindings, where ADatP-4778.2 allows one';

// A certificate as the journal names it: its subject and its issuer, as
// distinguished names, their most specific part first, and its serial
// number in hexadecimal.
export interface CertificateName {
  subject: string;
  issuer: string;
  serialNumber: string;
}

// Why a signature that holds is not trusted all the same: an algorithm it
// uses is one the deployment's algorithm setting does not accept.
export type AlgorithmReason = 'The signature algorithm is not accepted' | 'A digest algorithm is not accepted';

// What a binding signature is trusted by: the certificates that may sign, and
// the algorithms the deployment accepts.
export interface BindingTrust {
  certificates: SignatureTrust;
  algorithms: AcceptedAlgorithms;
}

// What verifying a document label binding finds: a signature that holds,
// over parts unchanged since, with a certificate the platform trusts; one
// that no longer does, and why; one that holds with an algorithm the
// deployment does not accept, or with a certificate from which no
// certification path that holds leads to a trust anchor, or that its
// authority, or one above it, revoked; one whose certificate status is
// unknown, which counts as not verified, with the certificate concerned; or
// none.
export type BindingVerification =
  | { status: 'valid' }
  | { status: 'altered'; reason: AlterationReason; changedParts: string[] }
  | { status: 'untrusted'; reason: UntrustedReason | AlgorithmReason }
  | { status: 'revoked'; reason: RevokedReason }
  | { status: 'certificate-status-unknown'; reason: StatusUnknownReason; certificate: CertificateName }
  | { status: 'unsigned' };

// A key the label authority signs with, wherever it is kept, and the
// certificate, as PEM, that says whose key it is: the key that signs
// document label bindings, on P-384 unless the algorithm setting says
// otherwise, or the P-256 key that signs bound labels. It signs with ECDSA
// over the digest of what it is given that its key's curve pairs with,
// SHA-256 for P-256, SHA-384 for P-384 and SHA-512 for P-521, and gives r
// and s concatenated, as both XML Signature 1.1 (section 6.4.3) and JWS
// (RFC 7518, section 3.4) carry them. It throws SignerUnavailable when its
// key cannot sign.
export interface KeySigner {
  certificate: string;
  sign(data: Uint8Array): Uint8Array;
}

// The key that signs document label bindings, with the chain that its
// bindings carry after its certificate, its issuer's first, as PEM.
export interface BindingSigner extends KeySigner {
  chain: readonly string[];
}

// Throws unless the signer of document label bindings can sign with the
// algorithm: an ECDSA algorithm, with a key on the curve its digest pairs
// with, since the label authority's token signs with EC keys alone.
export function ensureSignsWith(signer: BindingSigner, algorithm: SignatureAlgorithmName): void {
  const curve = signingCurveFor(algorithm);
  const key = new X509Certificate(signer.certificate).publicKey;
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== curve.nodeName) {
    throw new Error(`Signing document label bindings with ${algorithm} needs an EC ${curve.name} key`);
  }
}

// Why a signer could not sign, as when its token is out of reach: the policy
// service answers that it is unavailable, with the binding of a save written
// unsigned, and the portal stores the save with it and logs the failure
// (ADR 0012).
export class SignerUnavailable extends Error {
  // Fastify answers a request that ends with this error with this status.
  readonly statusCode = 503;
}

// Who signs a binding, with which algorithms, when, and for which document:
// the one the portal stores the package as, null when it names none.
export interface SigningContext {
  signer: BindingSigner;
  signWith: SigningAlgorithms;
  now: Date;
  documentId: string | null;
}

// The document the portal serves a package as, and the value of the latest
// signature it stored for that document; null where it does not say.
export interface ServedDocument {
  documentId: string | null;
  latestSignature: string | null;
}

// A signed binding, and its signature's value, which the portal keeps as the
// latest it stored for the document.
export interface SignedBinding {
  xml: string;
  signatureValue: string;
}

// A digest algorithm of Version 2, as xml-crypto computes it.
function hashAlgorithm(name: DigestAlgorithmName): new () => HashAlgorithm {
  return class implements HashAlgorithm {
    getHash(xml: string): string {
      return digestOf(name, xml);
    }

    getAlgorithmName(): string {
      return DIGEST_ALGORITHMS[name].uri;
    }
  };
}

// A signature algorithm of Version 2, as xml-crypto verifies it. Only a
// binding signer signs, with the algorithm signingAlgorithmWith gives.
function signatureAlgorithm(name: SignatureAlgorithmName): new () => SignatureAlgorithm {
  return class implements SignatureAlgorithm {
    getSignature(_signedInfo: BinaryLike): string {
      throw new Error('Bindings are signed by a binding signer only');
    }

    verifySignature(material: string, key: KeyLike, signatureValue: string): boolean {
      const publicKey = key instanceof KeyObject ? key : createPublicKey(key);
      return signatureValueHolds(name, Buffer.from(material), publicKey, Buffer.from(signatureValue, 'base64'));
    }

    getAlgorithmName(): string {
      return SIGNATURE_ALGORITHMS[name].uri;
    }
  };
}

// Every algorithm that Version 2's Tables 3 and 4 list as mandatory or
// optional, by its URI, as xml-crypto takes them: a signature is verified
// with whichever it names, and the algorithm setting then says whether the
// deployment accepts it.
const HASH_ALGORITHMS = Object.fromEntries(DIGEST_NAMES.map((name) => [DIGEST_ALGORITHMS[name].uri, hashAlgorithm(name)]));
const VERIFYING_ALGORITHMS = Object.fromEntries(SIGNATURE_NAMES.map((name) => [SIGNATURE_ALGORITHMS[name].uri, signatureAlgorithm(name)]));

// The signature algorithm with which xml-crypto has the signer sign: xml-crypto
// creates the algorithm itself, and hands it the private key, which the
// signer keeps instead.
function signingAlgorithmWith(name: SignatureAlgorithmName, signer: BindingSigner): new () => SignatureAlgorithm {
  return class extends signatureAlgorithm(name) {
    override getSignature(signedInfo: BinaryLike): string {
      return Buffer.from(signer.sign(signedInfoBytes(signedInfo))).toString('base64');
    }
  };
}

function signedInfoBytes(signedInfo: BinaryLike): Uint8Array {
  if (typeof signedInfo === 'string') {
    return Buffer.from(signedInfo);
  }
  return signedInfo instanceof Uint8Array ? signedInfo : new Uint8Array(signedInfo.buffer, signedInfo.byteOffset, signedInfo.byteLength);
}

// The document label binding of a package, signed as ADatP-4778.2 Annexes A
// and B lay out. Its DataReferences name the given package parts, with the
// content types the package declares, and the parts go into a Manifest with
// their digests: signature libraries do not read pack:/// addresses, so a
// verifier digests those parts again itself. The signature also covers the
// MetadataBinding, whose label it vouches for, and its properties: the
// signing time and the document signed for. It goes first in the
// BindingInformation element, made with the signature and digest algorithms
// given. Its key information carries the signing certificate, then the
// signer's chain, each certificate in an X509Certificate element of one
// X509Data, as Annex B.8 asks.
export function signedDocumentBinding(
  labelXml: string,
  parts: ReadonlyMap<string, Uint8Array>,
  contentTypes: ReadonlyMap<string, string>,
  { signer, signWith, now, documentId }: SigningContext,
): SignedBinding {
  const digest = DIGEST_ALGORITHMS[signWith.digest].uri;
  const references = Array.from(
    parts,
    ([name, bytes]) => `<Reference URI="${escapeXml(packUri(name))}"><DigestMethod Algorithm="${digest}"/><DigestValue>${digestOf(signWith.digest, bytes)}</DigestValue></Reference>`,
  );
  const signatureMethod = SIGNATURE_ALGORITHMS[signWith.signature].uri;
  const signature = new SignedXml({
    // xml-crypto signs only once given a private key, which it hands to the
    // signature algorithm; the signer's algorithm signs with the key the
    // signer keeps, and ignores this one.
    privateKey: Buffer.alloc(0),
    publicCert: [signer.certificate, ...signer.chain].join('\n'),
    signatureAlgorithm: signatureMethod,
    canonicalizationAlgorithm: EXCLUSIVE_C14N,
    objects: [
      {
        content:
          `<Manifest Id="${MANIFEST_ID}">${references.join('')}</Manifest>` +
          `<SignatureProperties Id="${PROPERTIES_ID}"><SignatureProperty Target="#${SIGNATURE_ID}">` +
          `<wsu:Timestamp xmlns:wsu="${WSU_NAMESPACE}" xmlns:xsd="${XSD_NAMESPACE}"><wsu:Created ValueType="xsd:dateTime">${now.toISOString()}</wsu:Created></wsu:Timestamp>` +
          '</SignatureProperty>' +
          (documentId === null
            ? ''
            : `<SignatureProperty Target="#${SIGNATURE_ID}"><sig:document xmlns:sig="${SIGNED_DOCUMENT_NAMESPACE}">${escapeXml(documentId)}</sig:document></SignatureProperty>`) +
          '</SignatureProperties>',
      },
    ],
  });
  signature.HashAlgorithms = HASH_ALGORITHMS;
  signature.SignatureAlgorithms = { [signatureMethod]: signingAlgorithmWith(signWith.signature, signer) };
  signature.addReference({
    xpath: `//*[local-name(.)='MetadataBinding' and namespace-uri(.)='${BINDING_NAMESPACE}']`,
    transforms: [EXCLUSIVE_C14N],
    digestAlgorithm: digest,
  });
  signature.addReference({ xpath: `//*[@Id='${MANIFEST_ID}']`, transforms: [EXCLUSIVE_C14N], digestAlgorithm: digest, type: `${SIGNATURE_NAMESPACE}Manifest` });
  signature.addReference({
    xpath: `//*[@Id='${PROPERTIES_ID}']`,
    transforms: [EXCLUSIVE_C14N],
    digestAlgorithm: digest,
    type: `${SIGNATURE_NAMESPACE}SignatureProperties`,
  });
  signature.computeSignature(serializeDocumentBinding(labelXml, [...parts.keys()], contentTypes), {
    attrs: { Id: SIGNATURE_ID },
    location: { reference: '/*', action: 'prepend' },
  });
  const xml = signature.getSignedXml();
  const parsed = parseXml(xml);
  const signed = parsed.ok ? childrenNamed(parsed.root, SIGNATURE_NAMESPACE, 'Signature')[0] : undefined;
  if (signed === undefined) {
    throw new Error('A binding signed without its signature');
  }
  return { xml, signatureValue: signatureValueOf(signed) };
}

// Verifies a document label binding against what the policy service trusts.
// Only a binding as signedDocumentBinding writes it counts: the signature and
// the MetadataBinding it covers, nothing beside them; references to the
// MetadataBinding, the Manifest and the signature properties, with any
// signature and digest algorithms of Version 2's Tables 3 and 4. A binding
// that names any other algorithm, or one the deployment's algorithm setting
// leaves out, is not trusted, and its signature is not checked: no verifier
// checks one with an algorithm it does not know. The signature must then
// hold with one of the certificates its KeyInfo holds, the others serving to
// build its certification path. The package parts the signed Manifest names
// are digested again. A part among `bindable`, those the binding would
// reference now, that the Manifest does not name counts as changed too: it
// was added since signing, or an earlier signature left it out. A package
// whose parts are unchanged is then checked against the document it is
// served as: the one its signature names, and the latest signature the
// portal stored for it. Only a package that matches its signature is then
// checked for trust in its signing certificate, at the signing time its
// properties give. A package that no longer matches reads as altered,
// whoever signed it.
export function verifyDocumentBinding(
  bindingXml: string,
  parts: ReadonlyMap<string, Uint8Array>,
  bindable: readonly string[],
  trust: BindingTrust,
  served: ServedDocument,
): BindingVerification {
  const parsed = parseXml(bindingXml);
  if (!parsed.ok) {
    return bindingAltered('The binding is not well-formed XML');
  }
  const signature = childrenNamed(parsed.root, SIGNATURE_NAMESPACE, 'Signature')[0];
  if (signature === undefined) {
    return { status: 'unsigned' };
  }
  if (!holdsOnlySignedContent(parsed.root)) {
    return bindingAltered('The binding holds what its signature does not cover');
  }
  const unaccepted = unacceptedAlgorithmOf(signature, trust.algorithms);
  if (unaccepted !== null) {
    return { status: 'untrusted', reason: unaccepted };
  }
  const carried = carriedCertificatesOf(signature);
  const signing = carried === null ? null : signingVerifierOf(carried, signature.toString(), bindingXml);
  if (carried === null || signing === null) {
    return bindingAltered('The signature does not hold');
  }
  const { verifier, certificate } = signing;
  const expectedReferences = [DOCUMENT_BINDING_ID, MANIFEST_ID, PROPERTIES_ID].map((id) => `#${id}`);
  const manifest = signedElement(verifier.getSignedReferences(), 'Manifest');
  if (manifest === null || verifier.getReferences().map((reference) => reference.uri).join(' ') !== expectedReferences.join(' ')) {
    return bindingAltered('The signature does not hold');
  }
  const properties = signedElement(verifier.getSignedReferences(), 'SignatureProperties');
  const references = childrenNamed(manifest, SIGNATURE_NAMESPACE, 'Reference').map((reference) => {
    const uri = reference.getAttribute('URI') ?? '';
    const method = childrenNamed(reference, SIGNATURE_NAMESPACE, 'DigestMethod')[0]?.getAttribute('Algorithm') ?? '';
    return { reference, uri, name: packPartName(uri), algorithm: digestAlgorithmOf(method) };
  });
  const digestChanged = references.flatMap(({ reference, uri, name, algorithm }) => {
    const part = name === null ? null : (parts.get(name) ?? null);
    const digest = childrenNamed(reference, SIGNATURE_NAMESPACE, 'DigestValue')[0]?.textContent?.trim();
    return algorithm !== null && part !== null && digestOf(algorithm, part) === digest ? [] : [name ?? uri];
  });
  const named = new Set(references.map(({ name }) => name));
  const unreferenced = bindable.filter((part) => !named.has(part));
  const changedParts = [...digestChanged, ...unreferenced].sort();
  if (changedParts.length > 0) {
    return { status: 'altered', reason: 'Parts changed since signing', changedParts };
  }
  const signedDocument = signedPropertyText(properties, SIGNED_DOCUMENT_NAMESPACE, 'document');
  if (served.documentId !== null && signedDocument === null) {
    return bindingAltered('The signature names no document');
  }
  if (served.documentId !== null && signedDocument !== served.documentId) {
    return bindingAltered('Signed for another document');
  }
  if (served.latestSignature !== null && signatureValueOf(signature) !== served.latestSignature) {
    return bindingAltered('Not the latest signed version');
  }
  const distrust = trust.certificates.distrustOf(
    certificate,
    carried.filter((other) => other !== certificate),
    signingTimeOf(properties),
  );
  return distrust === null ? { status: 'valid' } : verificationOf(distrust);
}

export function bindingAltered(reason: AlterationReason): BindingVerification {
  return { status: 'altered', reason, changedParts: [] };
}

// Why a signature uses an algorithm the deployment does not accept: its
// signature algorithm, or the digest algorithm of a reference, in its signed
// info or in its Manifest, is one Version 2 does not list as mandatory or
// optional, or one the algorithm setting leaves out; null when it accepts
// them all. It reads them where xml-crypto does: the first SignatureMethod
// in the signature, and the references of its SignedInfo, whatever their
// namespace.
function unacceptedAlgorithmOf(signature: Element, accepted: AcceptedAlgorithms): AlgorithmReason | null {
  const method = Array.from(signature.getElementsByTagName('*')).find((element) => element.localName === 'SignatureMethod');
  const signatureAlgorithm = signatureAlgorithmOf(method?.getAttribute('Algorithm') ?? '');
  if (signatureAlgorithm === null || !accepted.signatures.has(signatureAlgorithm)) {
    return 'The signature algorithm is not accepted';
  }
  const signedInfoReferences = childElements(signature)
    .filter((element) => element.localName === 'SignedInfo')
    .flatMap((signedInfo) => childElements(signedInfo).filter((element) => element.localName === 'Reference'));
  const manifestReferences = childrenNamed(signature, SIGNATURE_NAMESPACE, 'Object')
    .flatMap((object) => childrenNamed(object, SIGNATURE_NAMESPACE, 'Manifest'))
    .flatMap((manifest) => childrenNamed(manifest, SIGNATURE_NAMESPACE, 'Reference'));
  const digests = [
    ...signedInfoReferences.map((reference) => childElements(reference).find((element) => element.localName === 'DigestMethod')),
    ...manifestReferences.map((reference) => childrenNamed(reference, SIGNATURE_NAMESPACE, 'DigestMethod')[0]),
  ].map((digestMethod) => digestAlgorithmOf(digestMethod?.getAttribute('Algorithm') ?? ''));
  return digests.every((digest) => digest !== null && accepted.digests.has(digest)) ? null : 'A digest algorithm is not accepted';
}

// What verifying a binding finds when its signature holds with a certificate
// the platform does not trust.
function verificationOf(distrust: Distrust): BindingVerification {
  return distrust.status === 'certificate-status-unknown' ? { ...distrust, certificate: certificateNameOf(distrust.certificate) } : distrust;
}

// A certificate as the journal names it.
export function certificateNameOf(certificate: X509Certificate): CertificateName {
  return { subject: distinguishedName(certificate.subject), issuer: distinguishedName(certificate.issuer), serialNumber: certificate.serialNumber };
}

// Whether a signed binding holds the elements signedDocumentBinding writes and
// no other: first the signature, with its signed info, its value, the signing
// certificate and its chain, and one object holding the Manifest and the
// signature properties; then one container of the MetadataBinding the
// signature references. Anything else, a label a reader could take for the
// document's included, is unsigned.
function holdsOnlySignedContent(root: Element): boolean {
  const [signature, container, ...rest] = childElements(root);
  const [binding, ...otherBindings] = container === undefined ? [] : childElements(container);
  const [signedInfo, value, keyInfo, object, ...otherSignatureElements] = signature === undefined ? [] : childElements(signature);
  const [certificateData, ...otherKeys] = keyInfo === undefined ? [] : childElements(keyInfo);
  const certificates = certificateData === undefined ? [] : childElements(certificateData);
  const [manifest, properties, ...otherObjects] = object === undefined ? [] : childElements(object);
  return (
    [rest, otherBindings, otherSignatureElements, otherKeys, otherObjects].every((extra) => extra.length === 0) &&
    certificates.length > 0 &&
    certificates.every((certificate) => isElement(certificate, SIGNATURE_NAMESPACE, 'X509Certificate') && childElements(certificate).length === 0) &&
    isElement(signature, SIGNATURE_NAMESPACE, 'Signature') &&
    isElement(container, BINDING_NAMESPACE, 'MetadataBindingContainer') &&
    isElement(binding, BINDING_NAMESPACE, 'MetadataBinding', DOCUMENT_BINDING_ID) &&
    isElement(signedInfo, SIGNATURE_NAMESPACE, 'SignedInfo') &&
    isElement(value, SIGNATURE_NAMESPACE, 'SignatureValue') &&
    isElement(keyInfo, SIGNATURE_NAMESPACE, 'KeyInfo') &&
    isElement(certificateData, SIGNATURE_NAMESPACE, 'X509Data') &&
    isElement(object, SIGNATURE_NAMESPACE, 'Object') &&
    isElement(manifest, SIGNATURE_NAMESPACE, 'Manifest', MANIFEST_ID) &&
    isElement(properties, SIGNATURE_NAMESPACE, 'SignatureProperties', PROPERTIES_ID)
  );
}

function isElement(element: Element | undefined, namespace: string, localName: string, id: string | null = null): boolean {
  return element?.namespaceURI === namespace && element.localName === localName && (id === null || element.getAttribute('Id') === id);
}

// xml-crypto throws on a signature value that does not verify, and answers
// false on a reference whose digest does not match. It gets the signature as
// XML: it parses with its own version of xmldom.
function signatureHolds(verifier: SignedXml, signatureXml: string, bindingXml: string): boolean {
  try {
    verifier.loadSignature(signatureXml);
    return verifier.checkSignature(bindingXml);
  } catch (error: unknown) {
    if (error instanceof Error) {
      return false;
    }
    throw error;
  }
}

// The certificates a signature's KeyInfo holds, which holdsOnlySignedContent
// found alone in its X509Data, in their order; null when one does not read
// as a certificate. No more are read than a certification path holds: a
// signature that carries more, to slow the verifier down, gets no further.
function carriedCertificatesOf(signature: Element): X509Certificate[] | null {
  const [keyInfo] = childrenNamed(signature, SIGNATURE_NAMESPACE, 'KeyInfo');
  const [data] = keyInfo === undefined ? [] : childrenNamed(keyInfo, SIGNATURE_NAMESPACE, 'X509Data');
  const elements = (data === undefined ? [] : childrenNamed(data, SIGNATURE_NAMESPACE, 'X509Certificate')).slice(0, MAX_PATH_CERTIFICATES);
  try {
    return elements.map((element) => new X509Certificate(Buffer.from(element.textContent ?? '', 'base64')));
  } catch (error: unknown) {
    if (error instanceof Error) {
      return null;
    }
    throw error;
  }
}

// The verifier of a signature that holds, and the certificate, among those it
// carries, whose key it holds with; null when it holds with none. Annex B.8
// sets no order on the certificates of an X509Data.
function signingVerifierOf(carried: readonly X509Certificate[], signatureXml: string, bindingXml: string): { verifier: SignedXml; certificate: X509Certificate } | null {
  for (const certificate of carried) {
    const verifier = new SignedXml({ publicCert: certificate.toString(), getCertFromKeyInfo: () => null });
    verifier.SignatureAlgorithms = VERIFYING_ALGORITHMS;
    verifier.HashAlgorithms = HASH_ALGORITHMS;
    if (signatureHolds(verifier, signatureXml, bindingXml)) {
      return { verifier, certificate };
    }
  }
  return null;
}

// When a signature says it was made, as its signed properties give it; null
// when they give no time.
function signingTimeOf(properties: Element | null): Date | null {
  const created = signedPropertyText(properties, WSU_NAMESPACE, 'Created');
  const time = created === null ? null : new Date(created);
  return time === null || Number.isNaN(time.getTime()) ? null : time;
}

// The text of an element that the signed properties hold, null without one.
function signedPropertyText(properties: Element | null, namespace: string, localName: string): string | null {
  return properties?.getElementsByTagNameNS(namespace, localName)[0]?.textContent ?? null;
}

// A signature's value, as its SignatureValue element holds it, without the
// line breaks a serialiser may add.
function signatureValueOf(signature: Element): string {
  return (childrenNamed(signature, SIGNATURE_NAMESPACE, 'SignatureValue')[0]?.textContent ?? '').replace(/\s/g, '');
}

// The element of that name, in the signature's namespace, among the
// references a verified signature covers, as signed.
function signedElement(signedReferences: readonly string[], localName: string): Element | null {
  for (const xml of signedReferences) {
    const parsed = parseXml(xml);
    if (parsed.ok && parsed.root.namespaceURI === SIGNATURE_NAMESPACE && parsed.root.localName === localName) {
      return parsed.root;
    }
  }
  return null;
}
