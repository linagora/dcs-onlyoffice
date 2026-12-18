import { type KeyObject, X509Certificate } from 'node:crypto';
import {
  type CertificationPath,
  CertificationPaths,
  chainAmong,
  distinguishedName,
  isSelfSigned,
  mayIssueRevocationLists,
  NO_PATH,
  type RevokedReason,
  type SignatureTrust,
  type StatusUnknownReason,
  sameCertificate,
  signatureTrust,
  type UntrustedReason,
} from './certification-paths.ts';
import { FetchedStatuses, type SourceFailure } from './fetched-statuses.ts';
import { expectedPemBlocks, pemBlocks } from './pem.ts';
import { revocationListsFrom } from './revocation-lists.ts';

// What a deployment configures its trust with: the certificates of its trust
// anchors, the revocation lists of the anchors and of the authorities whose
// certificates the token keeps, and the previous certificates of the key
// that signs bound labels, all as PEM, several one after the other, empty
// for none; and how long after it was issued a revocation list is trusted,
// null for as long as its next update allows.
export interface TrustSettings {
  trustAnchors: string;
  revocationLists: string;
  previousCertificates: string;
  statusMaxAgeMs: number | null;
  // Whether the status of a certificate is also fetched from the
  // distribution points and the OCSP responders it names, besides the lists
  // given by hand.
  fetchStatuses: boolean;
}

// The label authority's keys, as its token keeps them: the certificate of
// the key that signs document label bindings, that of the key that signs
// bound labels, and every certificate the token keeps, among which those of
// the authorities above these keys and above earlier ones, all as PEM.
export interface LabelAuthorityKeys {
  binding: string;
  boundLabel: string;
  tokenCertificates: readonly string[];
}

// The label authority's trust: what binding signatures are trusted by; the
// chain that the key information of the bindings it signs carries after its
// certificate, as PEM; its previous certificates for bound labels; the
// certificates of the keys that sign bound labels which readers may check
// bindings with now; and its own certificates whose status was unknown when
// it started.
export interface LabelAuthorityTrust {
  trust: SignatureTrust;
  bindingChain: string[];
  previous: PreviousCertificates;
  // The current certificate first, then the previous ones kept, each only
  // while its certification path holds, its status known: a reader then
  // warns about the bound labels that the others signed, as about any the
  // label authority did not sign.
  vouchedBoundLabelCertificates: () => Promise<X509Certificate[]>;
  unknownStatuses: UnknownOwnStatus[];
  // Fetches again the statuses fetched that are due, null when none is
  // fetched.
  refreshStatuses: (() => Promise<void>) | null;
}

// One of the label authority's own certificates whose certificate status was
// unknown when the service started, the certificate on its path concerned,
// and why: the service starts all the same, and its signatures read as not
// verified until a fresh status comes.
export interface UnknownOwnStatus {
  key: 'binding signing certificate' | 'bound label signing certificate';
  certificate: X509Certificate;
  reason: StatusUnknownReason;
}

// The trust a deployment configures, for the label authority's keys, with
// certificate status taken at the time the clock gives. Certification paths
// go through the certificates a signature carries and those the token keeps.
// It throws rather than trust signatures that the service would make and
// then report: a certificate of either key from which no certification path
// that holds `now` leads to a trust anchor, or that a list revokes. A
// certificate status unknown is no such reason: it may come back, and the
// service, which does more than sign, starts. It throws on a revocation list
// that no trust anchor, and no authority whose certificate the token keeps,
// signed, which would revoke nothing. Without trust anchors, the binding
// signing certificate alone is trusted, and no status is asked. A source of
// status that fails is reported.
export async function labelAuthorityTrust(
  keys: LabelAuthorityKeys,
  settings: TrustSettings,
  now: () => Date,
  reportSourceFailure: (failure: SourceFailure) => void,
): Promise<LabelAuthorityTrust> {
  const binding = new X509Certificate(keys.binding);
  const boundLabel = new X509Certificate(keys.boundLabel);
  const kept = keys.tokenCertificates.map((pem) => new X509Certificate(pem));
  const anchors = expectedPemBlocks(settings.trustAnchors, 'CERTIFICATE', 'The binding trust anchors hold no certificate').map((der) => new X509Certificate(der));
  if (anchors.length === 0) {
    // Without trust anchors, no list can revoke anything.
    revocationListsFrom(settings.revocationLists, [], settings.statusMaxAgeMs);
    return {
      trust: { distrustOf: (certificate) => Promise.resolve(sameCertificate(certificate, binding) ? null : NO_PATH) },
      bindingChain: pemOf(withoutRoots(chainAmong(kept, binding))),
      previous: await previousCertificatesFrom(settings.previousCertificates, () => Promise.resolve('No certificate authority is trusted to have issued it')),
      vouchedBoundLabelCertificates: () => Promise.resolve([boundLabel]),
      unknownStatuses: [],
      refreshStatuses: null,
    };
  }
  const issuers = [...anchors, ...kept.filter(mayIssueRevocationLists)];
  const handLists = revocationListsFrom(settings.revocationLists, issuers, settings.statusMaxAgeMs);
  const fetched = settings.fetchStatuses ? new FetchedStatuses(handLists, anchors, settings.statusMaxAgeMs, now, reportSourceFailure) : null;
  const paths = new CertificationPaths(anchors, fetched ?? handLists, now);
  const unknownStatuses: UnknownOwnStatus[] = [];
  const bindingPath = await ownPath(paths, binding, kept, 'binding signing certificate', now(), unknownStatuses);
  await ownPath(paths, boundLabel, kept, 'bound label signing certificate', now(), unknownStatuses);
  const previous = await previousCertificatesFrom(settings.previousCertificates, async (certificate) => {
    const validated = await paths.validated(certificate, kept, null);
    // A status unknown now may come back: the certificate is kept, and
    // published only while its status is known.
    return validated.ok || validated.distrust.status === 'certificate-status-unknown' ? null : SET_ASIDE_REASONS[validated.distrust.reason];
  });
  return {
    trust: signatureTrust(paths, kept),
    bindingChain: pemOf(carriedChain(bindingPath, [...kept, ...anchors])),
    previous,
    // Bound labels carry no signing time: validity is not checked.
    vouchedBoundLabelCertificates: async () => {
      const certificates = [boundLabel, ...previous.kept];
      const validated = await Promise.all(certificates.map((certificate) => paths.validated(certificate, kept, null)));
      return certificates.filter((_certificate, index) => validated[index]?.ok === true);
    },
    unknownStatuses,
    refreshStatuses: fetched === null ? null : () => fetched.refreshDue(),
  };
}

// The certification path of a key's certificate `now`, through the
// certificates its token keeps. It throws when none holds, saying why,
// unless what fails is a certificate status unknown, which it adds to
// `unknown`.
async function ownPath(
  paths: CertificationPaths,
  certificate: X509Certificate,
  kept: readonly X509Certificate[],
  key: UnknownOwnStatus['key'],
  now: Date,
  unknown: UnknownOwnStatus[],
): Promise<CertificationPath> {
  const validated = await paths.validated(certificate, kept, now);
  if (validated.ok) {
    return validated.path;
  }
  if (!('statusUnknownOn' in validated)) {
    throw new Error(OWN_CERTIFICATE_ERRORS[validated.distrust.reason](key));
  }
  unknown.push({ key, certificate: validated.distrust.certificate, reason: validated.distrust.reason });
  return validated.statusUnknownOn;
}

// What the policy service says when it will not start with one of its own
// certificates, by what fails on its certification path.
const OWN_CERTIFICATE_ERRORS: Readonly<Record<UntrustedReason | RevokedReason, (name: string) => string>> = {
  'The signing certificate is not trusted': (name) => `No certification path leads from the ${name} to a trust anchor, through the certificates its token keeps`,
  'The signing certificate was revoked': (name) => `A binding revocation list revokes the ${name}`,
  "The signature was made outside its certificate's validity": (name) => `The ${name} is outside its validity`,
  'The signing certificate may not sign': (name) => `The ${name} may not sign: its key usage leaves out digital signatures`,
  'An authority on the certification path was revoked': (name) => `A binding revocation list revokes an authority on the certification path of the ${name}`,
  'The signature was made outside the validity of an authority on the certification path': (name) =>
    `An authority on the certification path of the ${name} is outside its validity`,
  'An authority on the certification path may not issue certificates': (name) => `An authority on the certification path of the ${name} may not issue certificates`,
  'A certificate on the certification path holds an unsupported critical extension': (name) =>
    `A certificate on the certification path of the ${name} holds an unsupported critical extension`,
};

// The chain that the bindings carry after the signing certificate, as
// Annex B.8 recommends: its certification path up to the trust anchor, then,
// above an anchor that is not a self-signed root, that anchor and its own
// chain among the `others`, so that a recipient who trusts only an authority
// above it builds a path as well; never a self-signed root, which a
// recipient trusts or not whatever the binding carries.
function carriedChain({ certificates, anchor }: CertificationPath, others: readonly X509Certificate[]): X509Certificate[] {
  const above = isSelfSigned(anchor) ? [] : [anchor, ...chainAmong(others, anchor)];
  const chain = withoutRoots([...certificates.slice(1), ...above]);
  return chain.filter((certificate, index) => chain.findIndex((other) => sameCertificate(other, certificate)) === index);
}

function withoutRoots(certificates: readonly X509Certificate[]): X509Certificate[] {
  return certificates.filter((certificate) => !isSelfSigned(certificate));
}

function pemOf(certificates: readonly X509Certificate[]): string[] {
  return certificates.map((certificate) => certificate.toString());
}

// The subject of a certificate, given as PEM, as a distinguished name in a
// string, its most specific part first.
export function distinguishedNameOf(certificatePem: string): string {
  return distinguishedName(new X509Certificate(certificatePem).subject);
}

// Why the policy service sets a previous signing certificate aside: readers
// then check no label binding with its key.
export type SetAsideReason =
  | 'It cannot be read'
  | 'No certificate authority is trusted to have issued it'
  | 'No certification path leads from it to a trust anchor'
  | 'A binding revocation list revokes it'
  | 'It may not sign'
  | 'A binding revocation list revokes an authority on its certification path'
  | 'An authority on its certification path may not issue certificates'
  | 'A certificate on its certification path holds an unsupported critical extension'
  | 'Its key is not an EC P-256 key, which ES256 needs';

// Why a previous signing certificate is set aside, by what fails on its
// certification path. Validity is not checked, since a label binding
// carries no signing time: the two reasons of validity never come.
const SET_ASIDE_REASONS: Readonly<Record<UntrustedReason | RevokedReason, SetAsideReason>> = {
  'The signing certificate is not trusted': 'No certification path leads from it to a trust anchor',
  'The signing certificate was revoked': 'A binding revocation list revokes it',
  "The signature was made outside its certificate's validity": 'No certification path leads from it to a trust anchor',
  'The signing certificate may not sign': 'It may not sign',
  'An authority on the certification path was revoked': 'A binding revocation list revokes an authority on its certification path',
  'The signature was made outside the validity of an authority on the certification path': 'No certification path leads from it to a trust anchor',
  'An authority on the certification path may not issue certificates': 'An authority on its certification path may not issue certificates',
  'A certificate on the certification path holds an unsupported critical extension': 'A certificate on its certification path holds an unsupported critical extension',
};

// A previous signing certificate set aside: its place among the previous
// signing certificates, from 1, the certificate, null when it cannot be
// read, and why.
export interface SetAsideCertificate {
  position: number;
  certificate: X509Certificate | null;
  reason: SetAsideReason;
}

// The previous signing certificates a deployment's trust keeps, in their
// order, and those it sets aside.
export interface PreviousCertificates {
  kept: X509Certificate[];
  setAside: SetAsideCertificate[];
}

// The previous signing certificates of a deployment, from PEM, several one
// after the other, empty for none. One is kept when a certification path
// leads from it to a trust anchor, through the certificates the token keeps,
// whatever its validity, since a label binding carries no signing time, and
// when its key is an EC P-256 key, the only one the label authority signs
// label bindings with (ES256). Without trust anchors, none is: the signing
// certificate alone is trusted. One that cannot be read is set aside rather
// than thrown on: a previous signing certificate never stops the policy
// service from starting.
async function previousCertificatesFrom(
  pem: string,
  untrustedBecause: (certificate: X509Certificate) => Promise<SetAsideReason | null>,
): Promise<PreviousCertificates> {
  const blocks = pemBlocks(pem, 'CERTIFICATE');
  // A text without any PEM certificate counts as one that cannot be read.
  const certificates: (X509Certificate | null)[] = blocks.length === 0 && pem.trim() !== '' ? [null] : blocks.map(readableCertificate);
  const previous: PreviousCertificates = { kept: [], setAside: [] };
  for (const [index, certificate] of certificates.entries()) {
    const reason =
      certificate === null ? 'It cannot be read' : ((await untrustedBecause(certificate)) ?? (isP256Key(certificate.publicKey) ? null : 'Its key is not an EC P-256 key, which ES256 needs'));
    if (reason !== null) {
      previous.setAside.push({ position: index + 1, certificate, reason });
    } else if (certificate !== null) {
      previous.kept.push(certificate);
    }
  }
  return previous;
}

// Whether a key is an EC P-256 key, the only one ES256 signs with.
export function isP256Key(key: KeyObject): boolean {
  return key.asymmetricKeyType === 'ec' && key.asymmetricKeyDetails?.namedCurve === 'prime256v1';
}

// A certificate read from DER, null when it cannot be read.
function readableCertificate(der: Buffer): X509Certificate | null {
  try {
    return new X509Certificate(der);
  } catch {
    return null;
  }
}
