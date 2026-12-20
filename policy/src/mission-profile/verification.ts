import type { X509Certificate } from 'node:crypto';
import { type Element, XMLSerializer } from '@xmldom/xmldom';
import { DIGEST_ALGORITHMS, SIGNATURE_ALGORITHMS } from '../algorithms.ts';
import { carriedCertificatesOf, EXCLUSIVE_C14N, SIGNATURE_NAMESPACE, signingVerifierOf } from '../binding-signature.ts';
import { type CertificateStatuses, CertificationPaths, distinguishedName, signatureTrust } from '../certification-paths.ts';
import { profileDocument } from './document.ts';
import { type ProfileRole, ROLE_SIGNATURES } from './signatures.ts';

// Verifies a mission profile's two signatures: each holds over what it must
// reference, canonicalized in exclusive XML canonicalization, in
// ecdsa-sha384 with SHA-384 digests, and its certificate leads by a
// certification path to an anchor of its own role, with a known status (ADR
// 0014). Profiles carry no signing time: certificates are checked now. A file
// that is not a mission profile throws a ProfileError.

const ROLES: readonly ProfileRole[] = ['mission authority', 'endorsing authority'];

type Verdict<T> = { ok: true; value: T } | { ok: false; reason: string };

export type ProfileVerification = { ok: true; signers: Record<ProfileRole, string> } | { ok: false; reason: string };

export async function profileVerification(
  xml: string,
  anchors: Readonly<Record<ProfileRole, readonly X509Certificate[]>>,
  statuses: CertificateStatuses,
  now: Date,
): Promise<ProfileVerification> {
  const { signatures } = profileDocument(xml);
  const ids = signatures.map((signature) => signature.getAttribute('Id'));
  if (ids.join() !== ROLES.map((role) => ROLE_SIGNATURES[role].id).join()) {
    return { ok: false, reason: "The profile must hold the mission authority's signature, then the endorsement, and no other" };
  }
  const signers: Partial<Record<ProfileRole, string>> = {};
  for (const [index, role] of ROLES.entries()) {
    const signature = signatures[index] as Element; // SAFETY: as many signatures as roles, checked above
    const signer = await signerOf(signature, role, xml, new CertificationPaths(anchors[role], statuses, () => now), now);
    if (!signer.ok) {
      return signer;
    }
    signers[role] = signer.value;
  }
  return { ok: true, signers: signers as Record<ProfileRole, string> }; // SAFETY: one signer per role, set in the loop
}

// The subject of the certificate a signature holds with, or why it does not.
async function signerOf(signature: Element, role: ProfileRole, xml: string, paths: CertificationPaths, now: Date): Promise<Verdict<string>> {
  const fail = (why: string): Verdict<string> => ({ ok: false, reason: `The ${role}'s signature ${why}` });
  const method = descendants(signature, 'SignatureMethod').map((element) => element.getAttribute('Algorithm'));
  const digests = descendants(signature, 'DigestMethod').map((element) => element.getAttribute('Algorithm'));
  if (method.join() !== SIGNATURE_ALGORITHMS['ecdsa-sha384'].uri || digests.some((digest) => digest !== DIGEST_ALGORITHMS.sha384.uri)) {
    return fail('is not made in ecdsa-sha384 with SHA-384 digests');
  }
  const canonicalization = descendants(signature, 'CanonicalizationMethod').map((element) => element.getAttribute('Algorithm'));
  const transforms = descendants(signature, 'Reference').map((reference) =>
    Array.from(reference.getElementsByTagNameNS(SIGNATURE_NAMESPACE, 'Transform'))
      .map((transform) => transform.getAttribute('Algorithm'))
      .join(),
  );
  if (canonicalization.join() !== EXCLUSIVE_C14N || transforms.some((applied) => applied !== EXCLUSIVE_C14N)) {
    return fail('must be canonicalized in exclusive XML canonicalization, the only transform of each of its references');
  }
  const expected = ROLE_SIGNATURES[role].references.map((id) => `#${id}`);
  const references = descendants(signature, 'Reference').map((reference) => reference.getAttribute('URI'));
  if (references.join() !== expected.join()) {
    return fail(`must reference ${expected.join(' and ')}, and nothing else`);
  }
  const carried = carriedCertificatesOf(signature);
  const holding = carried === null ? null : signingVerifierOf(carried, new XMLSerializer().serializeToString(signature), xml);
  if (carried === null || holding === null) {
    return fail('does not hold');
  }
  const distrust = await signatureTrust(paths, []).distrustOf(holding.certificate, carried, now);
  if (distrust !== null) {
    return fail(`is not trusted: ${distrust.reason}`);
  }
  return { ok: true, value: distinguishedName(holding.certificate.subject) };
}

// The certificates of authorities that the profile's signatures carry: they
// may sign revocation lists, which count only for certificates that they
// issued on a path to an anchor.
export function carriedAuthorities(xml: string): X509Certificate[] {
  return profileDocument(xml)
    .signatures.flatMap((signature) => carriedCertificatesOf(signature) ?? [])
    .filter((certificate) => certificate.ca);
}

function descendants(element: Element, localName: string): Element[] {
  return Array.from(element.getElementsByTagNameNS(SIGNATURE_NAMESPACE, localName));
}
