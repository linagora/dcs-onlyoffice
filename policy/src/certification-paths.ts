import type { X509Certificate } from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import {
  BasicConstraints,
  Certificate,
  id_ce_authorityKeyIdentifier,
  id_ce_basicConstraints,
  id_ce_certificatePolicies,
  id_ce_cRLDistributionPoints,
  id_ce_extKeyUsage,
  id_ce_freshestCRL,
  id_ce_issuerAltName,
  id_ce_keyUsage,
  id_ce_subjectAltName,
  id_ce_subjectDirectoryAttributes,
  id_ce_subjectKeyIdentifier,
  id_pe_authorityInfoAccess,
  id_pe_subjectInfoAccess,
  KeyUsage,
  KeyUsageFlags,
} from '@peculiar/asn1-x509';

// The most certificates a certification path holds below its trust anchor,
// and the most issuers path building tries in all for one certificate: a
// signature that carries certificates meant to slow it down gets no further.
export const MAX_PATH_CERTIFICATES = 8;
const MAX_PATH_STEPS = 64;

// The extensions that a certificate on a path may mark critical: those the
// validation processes, and those that restrict nothing a signature's trust
// rests on, its certificate policies and extended key usage included, which
// any value satisfies. Any other critical extension, such as name
// constraints or policy constraints, which the validation does not apply,
// makes the certificate untrusted (RFC 5280, section 4.2).
const PROCESSED_EXTENSIONS: ReadonlySet<string> = new Set([
  id_ce_basicConstraints,
  id_ce_keyUsage,
  id_ce_certificatePolicies,
  id_ce_extKeyUsage,
  id_ce_subjectAltName,
  id_ce_issuerAltName,
  id_ce_subjectDirectoryAttributes,
  id_ce_subjectKeyIdentifier,
  id_ce_authorityKeyIdentifier,
  id_ce_cRLDistributionPoints,
  id_ce_freshestCRL,
  id_pe_authorityInfoAccess,
  id_pe_subjectInfoAccess,
]);

// Why no certification path that holds leads from the certificate a binding
// signature was made with to a trust anchor (RFC 5280, section 6).
export type UntrustedReason =
  | 'The signing certificate is not trusted'
  | "The signature was made outside its certificate's validity"
  | 'The signing certificate may not sign'
  | 'The signature was made outside the validity of an authority on the certification path'
  | 'An authority on the certification path may not issue certificates'
  | 'A certificate on the certification path holds an unsupported critical extension';

// Which certificate on a certification path its issuer revoked.
export type RevokedReason = 'The signing certificate was revoked' | 'An authority on the certification path was revoked';

// Why the status of a certificate on a certification path is unknown: no
// source gives it, or none fresh enough; or the sources the certificate
// names, its distribution points and OCSP responders, could not be reached
// or gave none.
export type StatusUnknownReason =
  | 'No revocation list gives the certificate status'
  | 'The revocation list that gives the certificate status is not yet valid'
  | 'The revocation list that gives the certificate status is past its next update'
  | 'The revocation list that gives the certificate status is older than the maximum age'
  | 'The source that the certificate names could not be reached'
  | 'No source that the certificate names gives its status';

// Why the certificate a binding signature was made with is not trusted: no
// certification path that holds leads from it to a trust anchor; or its
// issuer, or that of an authority above it, revoked a certificate on the
// path; or the status of a certificate on the path is unknown, which counts
// as not verified.
export type Distrust =
  | { status: 'untrusted'; reason: UntrustedReason }
  | { status: 'revoked'; reason: RevokedReason }
  | { status: 'certificate-status-unknown'; reason: StatusUnknownReason; certificate: X509Certificate };

// What a source of certificate status says of a certificate that `issuer`
// issued, at a time: good, revoked, or unknown and why.
export type CertificateStatus = { status: 'good' } | { status: 'revoked' } | { status: 'unknown'; reason: StatusUnknownReason };

// The certificate status that one source gives, behind one interface
// whatever the source: revocation lists given by hand, or those and the
// answers of OCSP responders that the certificates name, fetched.
export interface CertificateStatuses {
  statusOf(certificate: X509Certificate, issuer: X509Certificate, at: Date): Promise<CertificateStatus>;
}

// What binding signatures are trusted by, behind one interface whatever
// gives the trust anchors.
export interface SignatureTrust {
  // Why a signature made at `signingTime` with `certificate` is not trusted,
  // null when it is. The signature carries the `carried` certificates
  // besides, from which a certification path is built. A signature that
  // gives no signing time is made outside every validity.
  distrustOf(certificate: X509Certificate, carried: readonly X509Certificate[], signingTime: Date | null): Promise<Distrust | null>;
}

// A path from a certificate up to and excluding a trust anchor, and that
// anchor.
export interface CertificationPath {
  certificates: X509Certificate[];
  anchor: X509Certificate;
}

// A certification path that holds; or why none holds, as the first path
// built says, or that none leads to a trust anchor; with the path that holds
// but for a certificate status unknown.
export type Validation =
  | { ok: true; path: CertificationPath }
  | { ok: false; distrust: Exclude<Distrust, { status: 'certificate-status-unknown' }> }
  | { ok: false; distrust: Extract<Distrust, { status: 'certificate-status-unknown' }>; statusUnknownOn: CertificationPath };

export const NO_PATH: Extract<Distrust, { status: 'untrusted' }> = { status: 'untrusted', reason: 'The signing certificate is not trusted' };

// A name of a certificate as Node gives it, one part a line, most general
// first, escaped as RFC 2253 asks, written in a string, its most specific
// part first (ADatP-4774 Appendix 1, Table 9).
export function distinguishedName(lines: string): string {
  return lines.split('\n').reverse().join(', ');
}

// The trust that certification paths to a set of trust anchors give a
// signature, through the certificates it carries and the `kept` ones.
export function signatureTrust(paths: CertificationPaths, kept: readonly X509Certificate[]): SignatureTrust {
  return {
    distrustOf: async (certificate, carried, signingTime) => {
      const validated = await paths.validated(certificate, [...carried, ...kept], signingTime);
      if (!validated.ok) {
        return validated.distrust;
      }
      return signingTime === null ? { status: 'untrusted', reason: "The signature was made outside its certificate's validity" } : null;
    },
  };
}

// RFC 5280 path validation from a set of trust anchors: each certificate of
// a path, up to and excluding the anchor, is issued by the next, as its
// issuer's name and the signature over it say, the last by the anchor; it
// marks critical only extensions the validation processes, and is valid at
// the time asked. Each certificate above the signing certificate has basic
// constraints that make it an authority, a key usage that lets it sign
// certificates if it has one, and a path length constraint, if any, that the
// certificates below it keep to. The signing certificate's key usage, if it
// has one, lets it sign. The status of each certificate below the anchor is
// then asked of the statuses, as the clock gives the time: one that its
// issuer revoked fails the path; so does one whose status is unknown, since
// certificate status fails closed. A trust anchor is trusted as configured:
// its own validity, extensions and status are not checked (RFC 5280,
// section 6.1.1). Name constraints are not applied, nor certificate policies
// and extended key usage checked.
export class CertificationPaths {
  readonly #anchors: readonly X509Certificate[];
  readonly #statuses: CertificateStatuses;
  readonly #now: () => Date;

  constructor(anchors: readonly X509Certificate[], statuses: CertificateStatuses, now: () => Date) {
    this.#anchors = anchors;
    this.#statuses = statuses;
    this.#now = now;
  }

  // The certification path of `certificate` through the `pool` of other
  // certificates, at `at`, whatever their validity when null.
  async validated(certificate: X509Certificate, pool: readonly X509Certificate[], at: Date | null): Promise<Validation> {
    let failure: { distrust: Distrust; path: CertificationPath } | null = null;
    for (const path of this.#pathsFrom(certificate, pool)) {
      const distrust = await this.#flawOf(path, at);
      if (distrust === null) {
        return { ok: true, path };
      }
      failure ??= { distrust, path };
    }
    if (failure === null) {
      return { ok: false, distrust: NO_PATH };
    }
    const { distrust, path } = failure;
    return distrust.status === 'certificate-status-unknown' ? { ok: false, distrust, statusUnknownOn: path } : { ok: false, distrust };
  }

  // Each path from `certificate` to a trust anchor through the `pool`, as
  // the issuers' names and signatures chain them, no certificate twice; at
  // each step, a trust anchor is tried before the pool.
  #pathsFrom(certificate: X509Certificate, pool: readonly X509Certificate[]): CertificationPath[] {
    const paths: CertificationPath[] = [];
    let steps = 0;
    const extend = (certificates: X509Certificate[]): void => {
      const last = certificates[certificates.length - 1];
      if (last === undefined) {
        return;
      }
      for (const anchor of this.#anchors) {
        if (issues(anchor, last)) {
          paths.push({ certificates, anchor });
        }
      }
      if (certificates.length >= MAX_PATH_CERTIFICATES) {
        return;
      }
      for (const candidate of pool) {
        if (steps >= MAX_PATH_STEPS) {
          return;
        }
        const onPath = certificates.some((certificateOnPath) => sameCertificate(certificateOnPath, candidate));
        if (!onPath && issues(candidate, last)) {
          steps += 1;
          extend([...certificates, candidate]);
        }
      }
    };
    extend([certificate]);
    return paths;
  }

  // What fails on a path, null when nothing does: an extension it does not
  // process, the authorities' right to issue certificates, the signing
  // certificate's to sign, revocation, validity, then a status unknown, the
  // signing certificate's before those of the authorities.
  async #flawOf({ certificates, anchor }: CertificationPath, at: Date | null): Promise<Distrust | null> {
    const [signer, ...authorities] = certificates;
    if (signer === undefined) {
      return NO_PATH;
    }
    if (certificates.some(holdsUnprocessedCriticalExtension)) {
      return { status: 'untrusted', reason: 'A certificate on the certification path holds an unsupported critical extension' };
    }
    if (authorities.some((authority, index) => !mayIssueCertificates(authority, authorities.slice(0, index)))) {
      return { status: 'untrusted', reason: 'An authority on the certification path may not issue certificates' };
    }
    if (!maySign(signer)) {
      return { status: 'untrusted', reason: 'The signing certificate may not sign' };
    }
    const now = this.#now();
    // Each status is asked at once: a source to fetch from is waited for
    // once.
    const statuses = await Promise.all(
      certificates.map(async (certificate, index) => ({ certificate, said: await this.#statuses.statusOf(certificate, certificates[index + 1] ?? anchor, now) })),
    );
    if (statuses[0]?.said.status === 'revoked') {
      return { status: 'revoked', reason: 'The signing certificate was revoked' };
    }
    if (statuses.some(({ said }) => said.status === 'revoked')) {
      return { status: 'revoked', reason: 'An authority on the certification path was revoked' };
    }
    if (at !== null && isOutsideValidity(signer, at)) {
      return { status: 'untrusted', reason: "The signature was made outside its certificate's validity" };
    }
    if (at !== null && authorities.some((authority) => isOutsideValidity(authority, at))) {
      return { status: 'untrusted', reason: 'The signature was made outside the validity of an authority on the certification path' };
    }
    for (const { certificate, said } of statuses) {
      if (said.status === 'unknown') {
        return { status: 'certificate-status-unknown', reason: said.reason, certificate };
      }
    }
    return null;
  }
}

// The chain of a certificate among `certificates`: the one that issued it,
// then the one that issued that one, and so on, up to a self-signed
// certificate or one whose issuer is not among them. It checks no more than
// who issued whom: a certification path checks the rest.
export function chainAmong(certificates: readonly X509Certificate[], certificate: X509Certificate): X509Certificate[] {
  const chain: X509Certificate[] = [];
  for (let current = certificate; ; ) {
    const onChain = [certificate, ...chain];
    const issuer = certificates.find((candidate) => !onChain.some((certificateOnChain) => sameCertificate(certificateOnChain, candidate)) && issues(candidate, current));
    if (issuer === undefined) {
      return chain;
    }
    chain.push(issuer);
    current = issuer;
  }
}

// Whether two certificates are the same, byte for byte.
export function sameCertificate(one: X509Certificate, other: X509Certificate): boolean {
  return one.fingerprint256 === other.fingerprint256;
}

// Whether a certificate signed itself, as a root's does.
export function isSelfSigned(certificate: X509Certificate): boolean {
  return issues(certificate, certificate);
}

// Whether a certificate's holder may sign revocation lists for the
// certificates it issued: an authority whose key usage, if it has one,
// allows it (RFC 5280, section 4.2.1.3).
export function mayIssueRevocationLists(certificate: X509Certificate): boolean {
  const { basicConstraints, keyUsage } = extensionsOf(certificate);
  return basicConstraints?.cA === true && (keyUsage === null || (keyUsage & KeyUsageFlags.cRLSign) !== 0);
}

// Whether `issuer` issued `certificate`, as its name and its signature say.
function issues(issuer: X509Certificate, certificate: X509Certificate): boolean {
  if (certificate.issuer !== issuer.subject) {
    return false;
  }
  try {
    return certificate.verify(issuer.publicKey);
  } catch {
    // A key of a type the signature's algorithm does not take.
    return false;
  }
}

function isOutsideValidity(certificate: X509Certificate, at: Date): boolean {
  return at < certificate.validFromDate || at > certificate.validToDate;
}

// Whether a certificate may issue the certificates `below` it on a path, the
// signing certificate excluded: its basic constraints make it an authority,
// its key usage, if it has one, lets it sign certificates, and its path
// length constraint, if any, counts no fewer intermediate authorities below
// it than there are, self-issued ones aside (RFC 5280, section 4.2.1.9).
function mayIssueCertificates(certificate: X509Certificate, below: readonly X509Certificate[]): boolean {
  const { basicConstraints, keyUsage } = extensionsOf(certificate);
  if (basicConstraints === null || !basicConstraints.cA || (keyUsage !== null && (keyUsage & KeyUsageFlags.keyCertSign) === 0)) {
    return false;
  }
  const limit = basicConstraints.pathLenConstraint;
  return limit === undefined || below.filter((authority) => authority.issuer !== authority.subject).length <= limit;
}

// Whether a certificate may sign a binding: its key usage, if it has one,
// holds digital signatures or non-repudiation (RFC 5280, section 4.2.1.3).
function maySign(certificate: X509Certificate): boolean {
  const { keyUsage } = extensionsOf(certificate);
  return keyUsage === null || (keyUsage & (KeyUsageFlags.digitalSignature | KeyUsageFlags.nonRepudiation)) !== 0;
}

function holdsUnprocessedCriticalExtension(certificate: X509Certificate): boolean {
  return extensionsOf(certificate).critical.some((id) => !PROCESSED_EXTENSIONS.has(id));
}

// A certificate's basic constraints and key usage, null for one it does not
// have, and the identifiers of the extensions it marks critical.
function extensionsOf(certificate: X509Certificate): { basicConstraints: BasicConstraints | null; keyUsage: number | null; critical: string[] } {
  const extensions = AsnConvert.parse(certificate.raw, Certificate).tbsCertificate.extensions ?? [];
  const valueOf = (id: string) => extensions.find((extension) => extension.extnID === id)?.extnValue.buffer ?? null;
  const basicConstraints = valueOf(id_ce_basicConstraints);
  const keyUsage = valueOf(id_ce_keyUsage);
  return {
    basicConstraints: basicConstraints === null ? null : AsnConvert.parse(basicConstraints, BasicConstraints),
    keyUsage: keyUsage === null ? null : AsnConvert.parse(keyUsage, KeyUsage).toNumber(),
    critical: extensions.filter((extension) => extension.critical).map((extension) => extension.extnID),
  };
}
