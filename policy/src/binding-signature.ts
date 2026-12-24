import { type BinaryLike, createPublicKey, type KeyLike, KeyObject, X509Certificate } from 'node:crypto';
import type { KeySigner } from '@dcs/pkcs11';
import { type Element, XMLSerializer } from '@xmldom/xmldom';
import { type HashAlgorithm, type SignatureAlgorithm, SignedXml } from 'xml-crypto';
import { LABEL_NAMESPACE } from './adatp4774.ts';
import { BINDING_NAMESPACE, DOCUMENT_BINDING_ID, packPartName, packUri, serializeAlternativeContainer, serializeDocumentBinding } from './adatp4778.ts';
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
import { childElements, childrenNamed, childrenWithLocalName, escapeXml, parentElementOf, parseXml } from './xml.ts';

// Mission profiles are signed as bindings are (mission-profile/signatures.ts).
export const SIGNATURE_NAMESPACE = 'http://www.w3.org/2000/09/xmldsig#';
export const EXCLUSIVE_C14N = 'http://www.w3.org/2001/10/xml-exc-c14n#';
// The canonicalization methods and transforms that the verifier applies, as
// xml-crypto does: Canonical XML 1.0 and Exclusive XML Canonicalization,
// with or without comments, and the enveloped signature transform. Annex A to
// chapter 1 of ADatP-4778.2 allows more (A.4.4, A.4.8).
export const CANONICALIZATIONS: ReadonlySet<string> = new Set([
  'http://www.w3.org/TR/2001/REC-xml-c14n-20010315',
  'http://www.w3.org/TR/2001/REC-xml-c14n-20010315#WithComments',
  EXCLUSIVE_C14N,
  `${EXCLUSIVE_C14N}WithComments`,
]);
export const TRANSFORMS: ReadonlySet<string> = new Set([...CANONICALIZATIONS, 'http://www.w3.org/2000/09/xmldsig#enveloped-signature']);
// A reference to an element of the binding by its identifier, the one kind
// of reference in the signed info, besides the whole binding's, that the
// verifier dereferences: not an XPointer, and nothing outside the binding.
const SAME_DOCUMENT_REFERENCE = /^#[^()'"\s]+$/;
// The attributes, in any namespace, that identify an element to a
// same-document reference, as xml-crypto takes them.
const ID_ATTRIBUTES: ReadonlySet<string> = new Set(['Id', 'ID', 'id']);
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
  | 'Released under a policy the document is no longer released under'
  | 'The binding holds a label outside its MetadataBinding'
  | 'The package has a base label but no document label binding'
  | 'The package holds several document label bindings, where ADatP-4778.2 allows one';

// Why the verifier does not validate a binding that another tool signed: it
// uses a construct that Annex A to chapter 1 of ADatP-4778.2 allows, or that
// XML Signature defines, and that the verifier does not support, named after
// the colon.
export type NotValidatedReason =
  | `The canonicalization method is not supported: ${string}`
  | `A transform is not supported: ${string}`
  | `A reference is not supported: ${string}`
  | `A transform of a part is not supported: ${string}`
  | `A part reference is not supported: ${string}`
  | 'The signature carries no certificate'
  | 'The binding holds several MetadataBindings'
  | 'The signature envelops its MetadataBinding'
  | 'The signature lies inside its MetadataBinding';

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
// unknown, which counts as not verified, with the certificate concerned; one
// that another tool signed with a construct the verifier does not support,
// which it does not validate either; or none.
export type BindingVerification =
  | { status: 'valid' }
  | { status: 'altered'; reason: AlterationReason; changedParts: string[] }
  | { status: 'signed-by-another-tool'; reason: NotValidatedReason }
  | { status: 'untrusted'; reason: UntrustedReason | AlgorithmReason }
  | { status: 'revoked'; reason: RevokedReason }
  | { status: 'certificate-status-unknown'; reason: StatusUnknownReason; certificate: CertificateName }
  | { status: 'unsigned' };

// The label authority signs with two keys (KeySigner), wherever they are
// kept: the key that signs document label bindings, on P-384 unless the
// algorithm setting says otherwise, and the P-256 key that signs bound
// labels. A key that cannot sign throws SignerUnavailable: the policy service
// answers that it is unavailable, with the binding of a save written
// unsigned, and the portal stores the save with it and logs the failure
// (ADR 0012).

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

// Who signs a binding, with which algorithms, when, and for which document:
// the one the portal stores the package as, null when it names none.
export interface SigningContext {
  signer: BindingSigner;
  signWith: SigningAlgorithms;
  now: Date;
  documentId: string | null;
}

// The document the portal serves a package as, the value of the latest
// signature it stored for that document, and the policies it releases the
// document under; null where it does not say.
export interface ServedDocument {
  documentId: string | null;
  latestSignature: string | null;
  releases: readonly string[] | null;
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
export const HASH_ALGORITHMS: Readonly<Record<string, new () => HashAlgorithm>> = Object.fromEntries(
  DIGEST_NAMES.map((name) => [DIGEST_ALGORITHMS[name].uri, hashAlgorithm(name)]),
);
const VERIFYING_ALGORITHMS = Object.fromEntries(SIGNATURE_NAMES.map((name) => [SIGNATURE_ALGORITHMS[name].uri, signatureAlgorithm(name)]));

// The signature algorithm with which xml-crypto has the signer sign: xml-crypto
// creates the algorithm itself, and hands it the private key, which the
// signer keeps instead.
export function signingAlgorithmWith(name: SignatureAlgorithmName, signer: KeySigner): new () => SignatureAlgorithm {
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
  signing: SigningContext,
): SignedBinding {
  return signedWithin(
    serializeDocumentBinding(labelXml, [...parts.keys()], contentTypes),
    { signature: SIGNATURE_ID, manifest: MANIFEST_ID, properties: PROPERTIES_ID },
    `//*[local-name(.)='MetadataBinding' and namespace-uri(.)='${BINDING_NAMESPACE}']`,
    { reference: '/*', action: 'prepend' },
    parts,
    signing,
  );
}

// The two kinds of alternative labels a binding holds: those of a release
// under another policy, and those under the policy that governs the place
// of a document whose labels are under another.
export type AlternativeKind = 'release' | 'governing';

// The alternative labels under one policy that a container holds, each
// with its name in the container and the parts it binds.
export interface AlternativeLabels {
  kind: AlternativeKind;
  labels: readonly { name: string; labelXml: string; parts: readonly string[] }[];
}

// The identifiers of the signature of a container of alternative labels,
// numbered after those the binding holds already, and of what it covers: the
// container's MetadataBindings, named `mb-<kind>-<number>-<name>`, its
// Manifest and its properties.
const ALTERNATIVE_SIGNATURE_ID = /^alternative-signature-(\d+)$/;
const ALTERNATIVE_BINDING_ID = /^mb-(release|governing)-(\d+)-/;

// A signed binding with a container of alternative labels added after those
// it holds, signed by a signature of its own after its others, as
// ADatP-4774.4 §2.4 lays out: the signature covers the container's
// MetadataBindings, a Manifest of the package parts with their digests, and
// its properties, as the originator's does. The signatures already there,
// and what they cover, stay as they are.
export function withAlternativeContainer(
  bindingXml: string,
  alternative: AlternativeLabels,
  parts: ReadonlyMap<string, Uint8Array>,
  contentTypes: ReadonlyMap<string, string>,
  signing: SigningContext,
): string {
  const parsed = parseXml(bindingXml);
  if (!parsed.ok) {
    throw new Error('Alternative labels go into a binding that is well-formed XML');
  }
  const { root } = parsed;
  const numbers = childrenNamed(root, SIGNATURE_NAMESPACE, 'Signature').map((signature) => Number(ALTERNATIVE_SIGNATURE_ID.exec(signature.getAttribute('Id') ?? '')?.[1] ?? 0));
  const number = Math.max(0, ...numbers) + 1;
  const prefix = `mb-${alternative.kind}-${number}-`;
  const container = parseXml(serializeAlternativeContainer(alternative.labels.map(({ name, labelXml, parts: bound }) => ({ id: `${prefix}${name}`, labelXml, parts: bound })), contentTypes));
  const document = root.ownerDocument;
  if (!container.ok || document === null) {
    throw new Error('An alternative label container that is not well-formed XML');
  }
  root.appendChild(document.importNode(container.root, true));
  return signedWithin(
    new XMLSerializer().serializeToString(document),
    { signature: `alternative-signature-${number}`, manifest: `alternative-parts-${number}`, properties: `alternative-signing-time-${number}` },
    `//*[local-name(.)='MetadataBinding' and namespace-uri(.)='${BINDING_NAMESPACE}' and starts-with(@Id, '${prefix}')]`,
    { reference: `/*/*[local-name(.)='Signature' and namespace-uri(.)='${SIGNATURE_NAMESPACE}'][last()]`, action: 'after' },
    parts,
    signing,
  ).xml;
}

// The binding without the container of alternative labels whose
// MetadataBindings carry `ids`, nor the signature that covers it, which goes
// with it.
export function withoutAlternativeContainer(bindingXml: string, ids: readonly string[]): string {
  const parsed = parseXml(bindingXml);
  if (!parsed.ok) {
    throw new Error('Alternative labels leave a binding that is well-formed XML');
  }
  const { root } = parsed;
  const ended = alternativeContainersOf(root).find((container) => container.ids.join(' ') === ids.join(' '));
  for (const signature of childrenNamed(root, SIGNATURE_NAMESPACE, 'Signature')) {
    if (signedInfoReferencesOf(signature).some((reference) => ids.some((id) => reference.getAttribute('URI') === `#${id}`))) {
      root.removeChild(signature);
    }
  }
  if (ended !== undefined) {
    root.removeChild(ended.container);
  }
  return root.ownerDocument === null ? bindingXml : new XMLSerializer().serializeToString(root.ownerDocument);
}

// The identifiers a signature carries, and those of its Manifest and its
// properties, which its references name.
interface SignatureIds {
  signature: string;
  manifest: string;
  properties: string;
}

// A binding signed with a signature that covers the MetadataBindings the
// XPath `metadataBindings` selects, a Manifest of the parts, and its
// properties: the signing time and the document signed for. The signature
// goes where `location` says.
function signedWithin(
  bindingXml: string,
  ids: SignatureIds,
  metadataBindings: string,
  location: { reference: string; action: 'prepend' | 'after' },
  parts: ReadonlyMap<string, Uint8Array>,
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
          `<Manifest Id="${ids.manifest}">${references.join('')}</Manifest>` +
          `<SignatureProperties Id="${ids.properties}"><SignatureProperty Target="#${ids.signature}">` +
          `<wsu:Timestamp xmlns:wsu="${WSU_NAMESPACE}" xmlns:xsd="${XSD_NAMESPACE}"><wsu:Created ValueType="xsd:dateTime">${now.toISOString()}</wsu:Created></wsu:Timestamp>` +
          '</SignatureProperty>' +
          (documentId === null
            ? ''
            : `<SignatureProperty Target="#${ids.signature}"><sig:document xmlns:sig="${SIGNED_DOCUMENT_NAMESPACE}">${escapeXml(documentId)}</sig:document></SignatureProperty>`) +
          '</SignatureProperties>',
      },
    ],
  });
  signature.HashAlgorithms = HASH_ALGORITHMS;
  signature.SignatureAlgorithms = { [signatureMethod]: signingAlgorithmWith(signWith.signature, signer) };
  signature.addReference({ xpath: metadataBindings, transforms: [EXCLUSIVE_C14N], digestAlgorithm: digest });
  signature.addReference({ xpath: `//*[@Id='${ids.manifest}']`, transforms: [EXCLUSIVE_C14N], digestAlgorithm: digest, type: `${SIGNATURE_NAMESPACE}Manifest` });
  signature.addReference({
    xpath: `//*[@Id='${ids.properties}']`,
    transforms: [EXCLUSIVE_C14N],
    digestAlgorithm: digest,
    type: `${SIGNATURE_NAMESPACE}SignatureProperties`,
  });
  signature.computeSignature(bindingXml, { attrs: { Id: ids.signature }, location });
  const xml = signature.getSignedXml();
  const parsed = parseXml(xml);
  const signed = parsed.ok ? childrenNamed(parsed.root, SIGNATURE_NAMESPACE, 'Signature').find((candidate) => candidate.getAttribute('Id') === ids.signature) : undefined;
  if (signed === undefined) {
    throw new Error('A binding signed without its signature');
  }
  return { xml, signatureValue: signatureValueOf(signed) };
}

// The parts that a document label binding references at least, those a
// package holds now: every part that the label authority binds, for a binding
// it wrote, whose MetadataBinding carries the identifier it gives; and the
// parts of ADatP-4778.2 Tables 12 and 13, for a binding another tool wrote.
export interface BindableParts {
  labelAuthority: readonly string[];
  tables: readonly string[];
}

// Verifies a document label binding against what the policy service trusts,
// in the layouts of Annex A to chapter 1 of ADatP-4778.2 that the verifier
// supports, its own among them. First the layout: a label outside a
// MetadataBinding, where a reader could take it for the document's, makes the
// binding altered, and so does anything beside the signature and the
// MetadataBinding containers, which hold MetadataBindings only. Then the
// algorithms: a signature that names one that Version 2's Tables 3 and 4 do
// not list as mandatory or optional, or one the deployment's algorithm
// setting leaves out, is not trusted, and its signature is not checked: no
// verifier checks one with an algorithm it does not know. Then the
// constructs: a binding that uses one that Annex A allows and the verifier
// does not support, such as Canonical XML 1.1 or an XPath transform, reads as
// signed by another tool and not validated, never as altered: the verifier
// cannot tell whether its signature holds. The signature must then hold with
// one of the certificates its KeyInfo holds, the others serving to build its
// certification path, and cover every MetadataBinding. The package parts that
// the Manifests it covers name are digested again. A part among those the
// binding references at least, `bindable`, that no Manifest names counts as
// changed too: it was added since signing, or an earlier signature left it
// out. A binding whose signature envelops its MetadataBinding, or that holds
// several, which the verifier cannot tell the document's label among, then
// reads as signed by another tool and not validated, once it holds. A package
// whose parts are unchanged is then checked against the document it is served
// as: the one its signature names, and the latest signature the portal stored
// for it. Only a package that matches its signature is then checked for trust
// in its signing certificate, at the signing time its properties give. A
// package that no longer matches reads as altered, whoever signed it.
export async function verifyDocumentBinding(
  bindingXml: string,
  parts: ReadonlyMap<string, Uint8Array>,
  bindable: BindableParts,
  trust: BindingTrust,
  served: ServedDocument,
): Promise<BindingVerification> {
  const parsed = parseXml(bindingXml);
  if (!parsed.ok) {
    return bindingAltered('The binding is not well-formed XML');
  }
  const { root } = parsed;
  const [signature, ...alternativeSignatures] = childrenNamed(root, SIGNATURE_NAMESPACE, 'Signature');
  if (signature === undefined) {
    const enveloped = Array.from(root.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Signature')).some((nested) => ancestorNamed(nested, BINDING_NAMESPACE, 'MetadataBinding'));
    return enveloped ? signedByAnotherTool('The signature lies inside its MetadataBinding') : { status: 'unsigned' };
  }
  const layoutVerdict = layoutVerdictOf(root, signature, alternativeSignatures);
  if (layoutVerdict?.status === 'altered') {
    return layoutVerdict;
  }
  const checked = checkedSignatureOf(signature, bindingXml, trust.algorithms);
  if (!checked.ok) {
    return checked.verdict;
  }
  // The originator's signature covers every MetadataBinding but those of the
  // containers of alternative labels, wherever it lies.
  const alternatives = alternativeContainersOf(root);
  const originatorBindings = Array.from(root.getElementsByTagNameNS(BINDING_NAMESPACE, 'MetadataBinding')).filter(
    (binding) => !alternatives.some((alternative) => parentElementOf(binding) === alternative.container),
  );
  if (!originatorBindings.every((binding) => isCovered(binding, checked.referencedUris))) {
    return bindingAltered('The binding holds what its signature does not cover');
  }
  const required = metadataBindingOf(root)?.getAttribute('Id') === DOCUMENT_BINDING_ID ? bindable.labelAuthority : bindable.tables;
  const changedParts = changedPartsOf(checked.signed, parts, required);
  if (changedParts.length > 0) {
    return { status: 'altered', reason: 'Parts changed since signing', changedParts };
  }
  if (layoutVerdict !== null) {
    return layoutVerdict;
  }
  const signedFor = signedForVerdict(checked.properties, served);
  if (signedFor !== null) {
    return signedFor;
  }
  if (served.latestSignature !== null && signatureValueOf(signature) !== served.latestSignature) {
    return bindingAltered('Not the latest signed version');
  }
  // Each container of alternative labels has a signature of its own, which
  // must hold, cover it alone, and find the parts unchanged since, as the
  // originator's: any that does not makes the binding altered, as one the
  // portal no longer releases the document under does.
  const alternativeSignings: HeldSignature[] = [];
  for (const alternative of alternatives) {
    const covering = alternativeSignatures.filter((candidate) => alternative.ids.some((id) => signedInfoReferencesOf(candidate).some((reference) => reference.getAttribute('URI') === `#${id}`)));
    const [alternativeSignature, ...others] = covering;
    if (alternativeSignature === undefined || others.length > 0) {
      return bindingAltered('The binding holds what its signature does not cover');
    }
    const alternativeChecked = checkedSignatureOf(alternativeSignature, bindingXml, trust.algorithms);
    if (!alternativeChecked.ok) {
      return alternativeChecked.verdict.status === 'untrusted' ? alternativeChecked.verdict : bindingAltered('The signature does not hold');
    }
    const coveredIds = alternativeChecked.referencedUris.filter((uri) => uri.startsWith('#mb-')).map((uri) => uri.slice(1));
    if (!alternative.ids.every((id) => coveredIds.includes(id)) || !coveredIds.every((id) => alternative.ids.includes(id))) {
      return bindingAltered('The binding holds what its signature does not cover');
    }
    const alternativeChanged = changedPartsOf(alternativeChecked.signed, parts, required);
    if (alternativeChanged.length > 0) {
      return { status: 'altered', reason: 'Parts changed since signing', changedParts: alternativeChanged };
    }
    const alternativeFor = signedForVerdict(alternativeChecked.properties, served);
    if (alternativeFor !== null) {
      return alternativeFor;
    }
    if (served.releases !== null && alternative.kind === 'release' && !served.releases.some((policy) => policy === alternative.policy)) {
      return bindingAltered('Released under a policy the document is no longer released under');
    }
    alternativeSignings.push(alternativeChecked);
  }
  for (const { certificate, carried, properties } of [checked, ...alternativeSignings]) {
    const distrust = await trust.certificates.distrustOf(
      certificate,
      carried.filter((other) => other !== certificate),
      signingTimeOf(properties),
    );
    if (distrust !== null) {
      return verificationOf(distrust);
    }
  }
  return { status: 'valid' };
}

// What checking one signature of a binding finds: the algorithm the
// deployment does not accept, or the construct the verifier does not
// support, that it uses, or that it does not hold; or, once it holds, the
// certificate it holds with among those it carries, what its references
// name, the elements it signed, and its properties.
type CheckedSignature = { ok: false; verdict: BindingVerification } | HeldSignature;
interface HeldSignature {
  ok: true;
  certificate: X509Certificate;
  carried: X509Certificate[];
  referencedUris: string[];
  signed: string[];
  properties: Element | null;
}

function checkedSignatureOf(signature: Element, bindingXml: string, algorithms: AcceptedAlgorithms): CheckedSignature {
  const unaccepted = unacceptedAlgorithmOf(signature, algorithms);
  if (unaccepted !== null) {
    return { ok: false, verdict: { status: 'untrusted', reason: unaccepted } };
  }
  const unsupported = unsupportedConstructOf(signature);
  if (unsupported !== null) {
    return { ok: false, verdict: unsupported };
  }
  const carried = carriedCertificatesOf(signature);
  const signing = carried === null ? null : signingVerifierOf(carried, signature.toString(), bindingXml);
  if (carried === null || signing === null) {
    return { ok: false, verdict: bindingAltered('The signature does not hold') };
  }
  const signed = signing.verifier.getSignedReferences();
  return {
    ok: true,
    certificate: signing.certificate,
    carried,
    referencedUris: signing.verifier.getReferences().map((reference) => reference.uri ?? ''),
    signed,
    properties: signedElementsNamed(signed, 'SignatureProperties')[0] ?? null,
  };
}

// The parts whose digests changed since a signature that holds, among those
// the Manifests it covers name, and those among `required` that no Manifest
// names: added since signing, or left out by an earlier signature.
function changedPartsOf(signed: readonly string[], parts: ReadonlyMap<string, Uint8Array>, required: readonly string[]): string[] {
  const references = signedElementsNamed(signed, 'Manifest').flatMap((manifest) => childrenNamed(manifest, SIGNATURE_NAMESPACE, 'Reference')).map((reference) => {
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
  const unreferenced = required.filter((part) => !named.has(part));
  // A Manifest that the signature covers twice, by itself and by the object
  // that holds it, names its parts twice.
  return [...new Set([...digestChanged, ...unreferenced])].sort();
}

// Why a signature does not match the document the portal serves its binding
// as: it names no document, or another; null when it matches, or when the
// portal does not say.
function signedForVerdict(properties: Element | null, served: ServedDocument): BindingVerification | null {
  const signedDocument = signedPropertyText(properties, SIGNED_DOCUMENT_NAMESPACE, 'document');
  if (served.documentId !== null && signedDocument === null) {
    return bindingAltered('The signature names no document');
  }
  if (served.documentId !== null && signedDocument !== served.documentId) {
    return bindingAltered('Signed for another document');
  }
  return null;
}

// A container of alternative labels: those it holds are alternative labels
// alone, each in a MetadataBinding whose identifier says which kind of
// alternative labels the container holds; with the identifiers of its
// MetadataBindings and the policy of its labels, as the first names it.
export interface AlternativeContainer {
  container: Element;
  kind: AlternativeKind;
  policy: string;
  ids: string[];
}

// The containers of alternative labels that a binding holds, in their order.
export function alternativeContainersOf(root: Element): AlternativeContainer[] {
  return childrenNamed(root, BINDING_NAMESPACE, 'MetadataBindingContainer').flatMap((container) => {
    const bindings = childrenNamed(container, BINDING_NAMESPACE, 'MetadataBinding');
    const labels = bindings.map((binding) => childrenNamed(binding, BINDING_NAMESPACE, 'Metadata').flatMap((metadata) => childElements(metadata)));
    const kinds = bindings.map((binding) => ALTERNATIVE_BINDING_ID.exec(binding.getAttribute('Id') ?? '')?.[1] ?? null);
    const [kind] = kinds;
    const alternativeOnly = labels.every((held) => held.length > 0 && held.every((label) => isElement(label, LABEL_NAMESPACE, 'alternativeConfidentialityLabel')));
    if (bindings.length === 0 || !alternativeOnly || (kind !== 'release' && kind !== 'governing') || !kinds.every((other) => other === kind)) {
      return [];
    }
    const policy = labels[0]?.[0]?.getElementsByTagNameNS(LABEL_NAMESPACE, 'PolicyIdentifier')[0]?.textContent?.trim() ?? '';
    return [{ container, kind, policy, ids: bindings.map((binding) => binding.getAttribute('Id') ?? '') }];
  });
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
  const digests = [
    ...signedInfoReferencesOf(signature).map((reference) => childrenWithLocalName(reference, 'DigestMethod')[0]),
    ...manifestReferencesOf(signature).map((reference) => childrenNamed(reference, SIGNATURE_NAMESPACE, 'DigestMethod')[0]),
  ].map((digestMethod) => digestAlgorithmOf(digestMethod?.getAttribute('Algorithm') ?? ''));
  return digests.every((digest) => digest !== null && accepted.digests.has(digest)) ? null : 'A digest algorithm is not accepted';
}

// Why the verifier cannot validate a signature that uses a construct it does
// not support, null when it supports them all: a canonicalization method or
// a transform other than those it applies; a reference in the signed info to
// anything but an element of the binding, by its identifier, or the whole
// binding; a reference in a Manifest to anything but a part of the package,
// or with a transform; and key information without a certificate. It reads
// them where xml-crypto does, whatever their namespace.
function unsupportedConstructOf(signature: Element): BindingVerification | null {
  const method = Array.from(signature.getElementsByTagName('*'))
    .filter((element) => element.localName === 'CanonicalizationMethod')
    .map((element) => element.getAttribute('Algorithm') ?? '')
    .find((algorithm) => !CANONICALIZATIONS.has(algorithm));
  if (method !== undefined) {
    return signedByAnotherTool(`The canonicalization method is not supported: ${method}`);
  }
  for (const reference of signedInfoReferencesOf(signature)) {
    const uri = reference.getAttribute('URI');
    if (uri === null || (uri !== '' && !SAME_DOCUMENT_REFERENCE.test(uri))) {
      return signedByAnotherTool(`A reference is not supported: ${uri ?? ''}`);
    }
    const transform = transformsOf(reference).find((algorithm) => !TRANSFORMS.has(algorithm));
    if (transform !== undefined) {
      return signedByAnotherTool(`A transform is not supported: ${transform}`);
    }
  }
  for (const reference of manifestReferencesOf(signature)) {
    const uri = reference.getAttribute('URI') ?? '';
    if (packPartName(uri) === null) {
      return signedByAnotherTool(`A part reference is not supported: ${uri}`);
    }
    const [transform] = transformsOf(reference);
    if (transform !== undefined) {
      return signedByAnotherTool(`A transform of a part is not supported: ${transform}`);
    }
  }
  return certificateElementsOf(signature).length === 0 ? signedByAnotherTool('The signature carries no certificate') : null;
}

function signedByAnotherTool(reason: NotValidatedReason): BindingVerification {
  return { status: 'signed-by-another-tool', reason };
}

// The references of a signature's SignedInfo, whatever their namespace, as
// xml-crypto reads them.
export function signedInfoReferencesOf(signature: Element): Element[] {
  return childrenWithLocalName(signature, 'SignedInfo').flatMap((signedInfo) => childrenWithLocalName(signedInfo, 'Reference'));
}

// The references of every Manifest a signature holds.
function manifestReferencesOf(signature: Element): Element[] {
  return Array.from(signature.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Manifest')).flatMap((manifest) => childrenNamed(manifest, SIGNATURE_NAMESPACE, 'Reference'));
}

// The algorithms of a reference's transforms, in their order, whatever their
// namespace, as xml-crypto reads them.
export function transformsOf(reference: Element): string[] {
  return childrenWithLocalName(reference, 'Transforms')
    .flatMap((transforms) => childrenWithLocalName(transforms, 'Transform'))
    .map((transform) => transform.getAttribute('Algorithm') ?? '');
}

// The certificates of a signature's key information, in its X509Data
// elements, in their order.
function certificateElementsOf(signature: Element): Element[] {
  return childrenNamed(signature, SIGNATURE_NAMESPACE, 'KeyInfo')
    .flatMap((keyInfo) => childrenNamed(keyInfo, SIGNATURE_NAMESPACE, 'X509Data'))
    .flatMap((data) => childrenNamed(data, SIGNATURE_NAMESPACE, 'X509Certificate'));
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

// What the layout of a signed binding says before its signature is checked,
// null when the verifier supports it. A label outside a MetadataBinding,
// which a reader could take for the document's, makes the binding altered.
// The signatures lie beside MetadataBinding containers that hold
// MetadataBindings only, and hold only what XML Signature puts in one: the
// originator's first, then one for each container of alternative labels
// (ADatP-4774.4 §2.4). Anything else, which no signature can cover, makes
// the binding altered too. A signature that envelops a MetadataBinding, or
// an originator's container that holds several, reads as signed by another
// tool and not validated, once the signature holds and covers every
// MetadataBinding.
function layoutVerdictOf(root: Element, signature: Element, alternativeSignatures: readonly Element[]): BindingVerification | null {
  const labels = ['originatorConfidentialityLabel', 'alternativeConfidentialityLabel'].flatMap((localName) => Array.from(root.getElementsByTagNameNS(LABEL_NAMESPACE, localName)));
  if (!labels.every((label) => ancestorNamed(label, BINDING_NAMESPACE, 'MetadataBinding') !== null)) {
    return bindingAltered('The binding holds a label outside its MetadataBinding');
  }
  const signatures = [signature, ...alternativeSignatures];
  if (signatures.some((one) => one.getElementsByTagNameNS(BINDING_NAMESPACE, 'MetadataBinding').length > 0)) {
    return signedByAnotherTool('The signature envelops its MetadataBinding');
  }
  const children = childElements(root);
  const containers = children.filter((child) => isElement(child, BINDING_NAMESPACE, 'MetadataBindingContainer'));
  const bindings = containers.flatMap((container) => childElements(container));
  const alternatives = alternativeContainersOf(root);
  const originatorBindings = containers.filter((container) => !alternatives.some((alternative) => alternative.container === container)).flatMap((container) => childElements(container));
  if (
    children.length !== containers.length + signatures.length ||
    containers.some((container) => childElements(container).length === 0) ||
    originatorBindings.length === 0 ||
    !bindings.every((binding) => isElement(binding, BINDING_NAMESPACE, 'MetadataBinding')) ||
    !signatures.every(holdsOnlySignatureElements) ||
    alternativeSignatures.length !== alternatives.length
  ) {
    return bindingAltered('The binding holds what its signature does not cover');
  }
  return originatorBindings.length > 1 ? signedByAnotherTool('The binding holds several MetadataBindings') : null;
}

// Whether a signature holds the elements XML Signature gives it, in their
// order: its signed info, its value, its key information if any, and objects.
function holdsOnlySignatureElements(signature: Element): boolean {
  const [signedInfo, value, ...rest] = childElements(signature);
  const objects = rest[0] !== undefined && isElement(rest[0], SIGNATURE_NAMESPACE, 'KeyInfo') ? rest.slice(1) : rest;
  return (
    isElement(signedInfo, SIGNATURE_NAMESPACE, 'SignedInfo') &&
    isElement(value, SIGNATURE_NAMESPACE, 'SignatureValue') &&
    objects.every((object) => isElement(object, SIGNATURE_NAMESPACE, 'Object'))
  );
}

// The first MetadataBinding of the binding's first container, null when it
// holds none there.
function metadataBindingOf(root: Element): Element | null {
  const [container] = childrenNamed(root, BINDING_NAMESPACE, 'MetadataBindingContainer');
  return container === undefined ? null : (childrenNamed(container, BINDING_NAMESPACE, 'MetadataBinding')[0] ?? null);
}

// Whether the references of a signature that holds cover an element: one
// references the whole binding, or the element or one around it by its
// identifier, which xml-crypto found on that element alone.
function isCovered(element: Element | null, references: readonly string[]): boolean {
  if (references.includes('')) {
    return true;
  }
  for (let node = element; node !== null; node = parentElementOf(node)) {
    if (Array.from(node.attributes).some((attribute) => ID_ATTRIBUTES.has(attribute.localName ?? attribute.name) && references.includes(`#${attribute.value}`))) {
      return true;
    }
  }
  return false;
}

// The closest element around this one of that name, null when none.
export function ancestorNamed(element: Element, namespace: string, localName: string): Element | null {
  for (let node = parentElementOf(element); node !== null; node = parentElementOf(node)) {
    if (isElement(node, namespace, localName)) {
      return node;
    }
  }
  return null;
}

function isElement(element: Element | undefined, namespace: string, localName: string): boolean {
  return element?.namespaceURI === namespace && element.localName === localName;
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

// The certificates a signature's KeyInfo holds, in its X509Data elements, in
// their order, whatever else it holds; null when one does not read as a
// certificate. No more are read than a certification path holds: a
// signature that carries more, to slow the verifier down, gets no further.
export function carriedCertificatesOf(signature: Element): X509Certificate[] | null {
  const elements = certificateElementsOf(signature).slice(0, MAX_PATH_CERTIFICATES);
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
export function signingVerifierOf(carried: readonly X509Certificate[], signatureXml: string, bindingXml: string): { verifier: SignedXml; certificate: X509Certificate } | null {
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

// The elements of that name, in the signature's namespace, that the
// references of a verified signature cover, as signed: those it references,
// and those that an element it references holds, such as an object's
// Manifest.
function signedElementsNamed(signedReferences: readonly string[], localName: string): Element[] {
  return signedReferences.flatMap((xml) => {
    const parsed = parseXml(xml);
    if (!parsed.ok) {
      return [];
    }
    const { root } = parsed;
    return [...(isElement(root, SIGNATURE_NAMESPACE, localName) ? [root] : []), ...Array.from(root.getElementsByTagNameNS(SIGNATURE_NAMESPACE, localName))];
  });
}
