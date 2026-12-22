import type { X509Certificate } from 'node:crypto';
import type { Element } from '@xmldom/xmldom';
import { digestAlgorithmOf, signatureAlgorithmOf } from '../algorithms.ts';
import { CANONICALIZATIONS, carriedCertificatesOf, SIGNATURE_NAMESPACE, signedInfoReferencesOf, signingVerifierOf, TRANSFORMS, transformsOf } from '../binding-signature.ts';
import { type CertificateStatuses, CertificationPaths, signatureTrust } from '../certification-paths.ts';
import { childrenWithLocalName, parseXml } from '../xml.ts';
import type { SecurityPolicy } from './model.ts';

// The signature of a SPIF, which ADatP-4774.1 section 3.7 recommends without
// saying how it is made: the service accepts one XML signature over the
// whole SPIF, wherever it sits in the file, which carries its certificate
// and uses algorithms that Tables 3 and 4 of ADatP-4778.2 Version 2 list,
// whatever the algorithm setting narrows. Its certificate must lead by a
// certification path to an anchor of the policy authorities, at the
// creation date the SPIF gives, which the signature covers, with a status
// known at the time of the check (ADR 0021).

// The anchors of the policy authorities, and where the status of the
// certificates on a path comes from: the revocation lists that an anchor,
// or an authority whose certificate the signature carries, signed.
export interface PolicyAuthorityTrust {
  anchors: readonly X509Certificate[];
  statusesFor: (carried: readonly X509Certificate[]) => CertificateStatuses;
  now: () => Date;
}

// Why the SPIF of a policy does not carry a signature that the service
// accepts, null when it carries none or one that verifies; without the
// anchors of the policy authorities, no signature verifies.
export async function spifSignatureProblem(policy: SecurityPolicy, trust: PolicyAuthorityTrust | null): Promise<string | null> {
  const parsed = parseXml(policy.issued.xml);
  if (!parsed.ok) {
    throw new Error(`${policy.sourceFile} was loaded, and no longer reads as XML`);
  }
  const [signature, ...others] = Array.from(parsed.root.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Signature'));
  const theSpif = `The SPIF of ${policy.name}, ${policy.sourceFile},`;
  const theSignature = `The signature of the SPIF of ${policy.name}, ${policy.sourceFile},`;
  if (signature === undefined) {
    return null;
  }
  if (trust === null || trust.anchors.length === 0) {
    return `${theSpif} is signed, and the service has no trust anchors of policy authorities to verify it with`;
  }
  if (others.length > 0) {
    return `${theSpif} holds several signatures, where one over the whole SPIF is accepted`;
  }
  const unaccepted = unacceptedConstructOf(signature);
  if (unaccepted !== null) {
    return `${theSignature} ${unaccepted}`;
  }
  const carried = carriedCertificatesOf(signature);
  if (carried === null || carried.length === 0) {
    return `${theSignature} carries no certificate`;
  }
  const holding = signingVerifierOf(carried, signature.toString(), policy.issued.xml);
  if (holding === null) {
    return `${theSignature} does not hold`;
  }
  const created = creationDateOf(parsed.root);
  if (created === null) {
    return `${theSpif} is signed, and gives no creation date that reads as a time`;
  }
  const paths = new CertificationPaths(trust.anchors, trust.statusesFor(carried), trust.now);
  const distrust = await signatureTrust(paths, []).distrustOf(
    holding.certificate,
    carried.filter((certificate) => certificate !== holding.certificate),
    created,
  );
  return distrust === null ? null : `${theSignature} is not trusted: ${distrust.reason}`;
}

// What in a signature the service does not accept for a SPIF's, null when
// it accepts it all: a reference to anything but the whole SPIF, a
// canonicalization or a transform it does not apply, an algorithm that
// Version 2's tables do not list. It reads them whatever their namespace:
// the references in the signed info, as xml-crypto does, and every
// canonicalization and signature method in the signature, of which
// xml-crypto takes the first, wherever it is.
function unacceptedConstructOf(signature: Element): string | null {
  const [signedInfo, ...otherSignedInfo] = childrenWithLocalName(signature, 'SignedInfo');
  const [reference, ...others] = signedInfoReferencesOf(signature);
  if (signedInfo === undefined || otherSignedInfo.length > 0 || reference === undefined || others.length > 0 || reference.getAttribute('URI') !== '') {
    return 'must reference the whole SPIF, and nothing else';
  }
  const canonicalization = algorithmsIn(signature, 'CanonicalizationMethod').find((algorithm) => !CANONICALIZATIONS.has(algorithm));
  if (canonicalization !== undefined) {
    return `uses a canonicalization method that the service does not apply: ${canonicalization}`;
  }
  const transform = transformsOf(reference).find((algorithm) => !TRANSFORMS.has(algorithm));
  if (transform !== undefined) {
    return `uses a transform that the service does not apply: ${transform}`;
  }
  const method = algorithmsIn(signature, 'SignatureMethod').find((algorithm) => signatureAlgorithmOf(algorithm) === null);
  if (method !== undefined) {
    return `uses a signature algorithm that ADatP-4778.2 Version 2 does not list: ${method}`;
  }
  const digest = childrenWithLocalName(reference, 'DigestMethod')[0]?.getAttribute('Algorithm') ?? '';
  return digestAlgorithmOf(digest) === null ? `uses a digest algorithm that ADatP-4778.2 Version 2 does not list: ${digest}` : null;
}

// The algorithms of the elements of a local name in a signature, in their
// order; an empty one when the signature holds none.
function algorithmsIn(signature: Element, localName: string): string[] {
  const algorithms = Array.from(signature.getElementsByTagName('*'))
    .filter((element) => element.localName === localName)
    .map((element) => element.getAttribute('Algorithm') ?? '');
  return algorithms.length === 0 ? [''] : algorithms;
}

// When the SPIF says it was created, as its creationDate gives it, in UTC:
// YYYYMMDDHHMMSS, with fractions of a second or not, then Z.
function creationDateOf(root: Element): Date | null {
  const match = /^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/.exec(root.getAttribute('creationDate') ?? '');
  if (match === null) {
    return null;
  }
  const [, year, month, day, hours, minutes, seconds] = match.map(Number);
  const date = new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day, hours, minutes, seconds));
  return Number.isNaN(date.getTime()) || date.getUTCMonth() !== (month ?? 1) - 1 ? null : date;
}
