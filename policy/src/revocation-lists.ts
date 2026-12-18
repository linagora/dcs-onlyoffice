import { verify, type X509Certificate } from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import { CertificateList, type Extension } from '@peculiar/asn1-x509';
import type { CertificateStatus, CertificateStatuses, StatusUnknownReason } from './certification-paths.ts';
import { expectedPemBlocks } from './pem.ts';

// How far ahead of the clock a list may be dated and still count as issued:
// the clocks of an authority and of the service drift apart.
const CLOCK_SKEW_MS = 5 * 60 * 1000;

// The digest of each signature algorithm a revocation list may be signed
// with: ECDSA or RSA, with SHA-2.
const REVOCATION_LIST_DIGESTS: ReadonlyMap<string, string> = new Map([
  ['1.2.840.10045.4.3.2', 'sha256'],
  ['1.2.840.10045.4.3.3', 'sha384'],
  ['1.2.840.10045.4.3.4', 'sha512'],
  ['1.2.840.113549.1.1.11', 'sha256'],
  ['1.2.840.113549.1.1.12', 'sha384'],
  ['1.2.840.113549.1.1.13', 'sha512'],
]);

// The certificate status that the revocation lists a deployment gives by hand
// say, as PEM, each list signed by one of the `issuers`, trusted up to
// `maxAgeMs` after it was issued, null for no bound besides its next update.
// It throws on a list that none of them signed, which would revoke nothing,
// and on a list it could not take as complete for its issuer: one without a
// next update, or one that marks critical an extension it does not process,
// such as a delta list's indicator or the issuing distribution point of a
// list that covers part of its issuer's certificates (RFC 5280, section 5).
// The lists are read once: none is fetched.
export function revocationListsFrom(pem: string, issuers: readonly X509Certificate[], maxAgeMs: number | null): CertificateStatuses {
  const lists = new RevocationLists(maxAgeMs);
  for (const der of expectedPemBlocks(pem, 'X509 CRL', 'The binding revocation lists hold no CRL')) {
    const list = readRevocationList(der);
    const issuer = issuers.find((certificate) => list.signedBy(certificate));
    if (issuer === undefined) {
      throw new Error('No trust anchor, and no authority whose certificate the token keeps, signed a binding revocation list');
    }
    lists.add(issuer, list);
  }
  return lists;
}

// The lists of each authority, by the authority's key: a certificate it
// reissued with the same key signs the same lists. Only a list fresh at the
// time asked gives a status, as in RFC 5280, section 6.3.3: a certificate
// that one of them revokes is revoked, and one that they leave out is good.
// Without a fresh list, its status is unknown, and the latest list says why.
class RevocationLists implements CertificateStatuses {
  readonly #lists = new Map<string, RevocationList[]>();
  readonly #maxAgeMs: number | null;

  constructor(maxAgeMs: number | null) {
    this.#maxAgeMs = maxAgeMs;
  }

  add(issuer: X509Certificate, list: RevocationList): void {
    const key = keyIdOf(issuer);
    this.#lists.set(key, [...(this.#lists.get(key) ?? []), list]);
  }

  statusOf(certificate: X509Certificate, issuer: X509Certificate, at: Date): CertificateStatus {
    const fresh: RevocationList[] = [];
    let latest: { thisUpdate: Date; reason: StatusUnknownReason } | null = null;
    for (const list of this.#lists.get(keyIdOf(issuer)) ?? []) {
      const reason = whyNotFresh(list, at, this.#maxAgeMs);
      if (reason === null) {
        fresh.push(list);
      } else if (latest === null || list.thisUpdate > latest.thisUpdate) {
        latest = { thisUpdate: list.thisUpdate, reason };
      }
    }
    if (fresh.length === 0) {
      return { status: 'unknown', reason: latest?.reason ?? 'No revocation list gives the certificate status' };
    }
    const serialNumber = serialNumberFrom(certificate.serialNumber);
    return fresh.some((list) => list.serialNumbers.has(serialNumber)) ? { status: 'revoked' } : { status: 'good' };
  }
}

// Why a list is not fresh at a time, null when it is: issued, give or take
// the drift of clocks, before its next update, and within the maximum age.
function whyNotFresh(list: RevocationList, at: Date, maxAgeMs: number | null): StatusUnknownReason | null {
  if (at.getTime() + CLOCK_SKEW_MS < list.thisUpdate.getTime()) {
    return 'The revocation list that gives the certificate status is not yet valid';
  }
  if (at > list.nextUpdate) {
    return 'The revocation list that gives the certificate status is past its next update';
  }
  if (maxAgeMs !== null && at.getTime() - list.thisUpdate.getTime() > maxAgeMs) {
    return 'The revocation list that gives the certificate status is older than the maximum age';
  }
  return null;
}

function keyIdOf(certificate: X509Certificate): string {
  return certificate.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

// A serial number in hexadecimal as certificates and revocation lists are
// compared: in upper case, without the leading zeros an encoding may add.
function serialNumberFrom(hex: string): string {
  return hex.toUpperCase().replace(/^0+(?=.)/, '');
}

// What a certificate revocation list says: the serial numbers it revokes,
// when it was issued and when the next is due; and a check of who signed it.
interface RevocationList {
  serialNumbers: ReadonlySet<string>;
  thisUpdate: Date;
  nextUpdate: Date;
  signedBy: (authority: X509Certificate) => boolean;
}

// A certificate revocation list, read as its issuer signed it: the list is
// written again from what was read and compared with the signed bytes, so
// that nothing the parser missed goes unnoticed. The parser drops the
// revoked certificates of a list without a next update, for one; RFC 5280
// requires the next update of every list.
function readRevocationList(der: Uint8Array): RevocationList {
  const list = AsnConvert.parse(der, CertificateList);
  const signed = firstElementOf(der);
  if (!Buffer.from(AsnConvert.serialize(list.tbsCertList)).equals(signed)) {
    throw new Error('A binding revocation list could not be read as its issuer signed it');
  }
  const digest = REVOCATION_LIST_DIGESTS.get(list.signatureAlgorithm.algorithm);
  if (digest === undefined) {
    throw new Error(`A binding revocation list is signed with an algorithm the policy service does not support: ${list.signatureAlgorithm.algorithm}`);
  }
  const { nextUpdate, revokedCertificates = [], crlExtensions = [] } = list.tbsCertList;
  if (nextUpdate === undefined) {
    throw new Error('A binding revocation list gives no next update, which RFC 5280 requires');
  }
  const critical = [...crlExtensions, ...revokedCertificates.flatMap((entry) => entry.crlEntryExtensions ?? [])].find((extension: Extension) => extension.critical);
  if (critical !== undefined) {
    throw new Error(`A binding revocation list marks critical an extension that the policy service does not process: ${critical.extnID}`);
  }
  const signature = new Uint8Array(list.signature);
  return {
    serialNumbers: new Set(revokedCertificates.map((entry) => serialNumberFrom(Buffer.from(entry.userCertificate).toString('hex')))),
    thisUpdate: list.tbsCertList.thisUpdate.getTime(),
    nextUpdate: nextUpdate.getTime(),
    signedBy: (authority) => {
      try {
        return verify(digest, signed, authority.publicKey, signature);
      } catch {
        // A key of a type the list's algorithm does not take.
        return false;
      }
    },
  };
}

// The first element of a DER SEQUENCE, as encoded: for a revocation list, the
// part its signature covers. Tags are one byte long, and lengths definite.
function firstElementOf(der: Uint8Array): Uint8Array {
  const outer = contentOf(der, 0);
  return der.subarray(outer.start, contentOf(der, outer.start).end);
}

// Where the content of the DER element at `offset` lies.
function contentOf(der: Uint8Array, offset: number): { start: number; end: number } {
  const first = der[offset + 1] ?? 0;
  const count = first < 0x80 ? 0 : first & 0x7f;
  let length = first < 0x80 ? first : 0;
  for (const byte of der.subarray(offset + 2, offset + 2 + count)) {
    length = length * 256 + byte;
  }
  const start = offset + 2 + count;
  return { start, end: start + length };
}
