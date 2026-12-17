import { verify, type X509Certificate } from 'node:crypto';
import { AsnConvert } from '@peculiar/asn1-schema';
import { CertificateList } from '@peculiar/asn1-x509';
import type { Revocations } from './certification-paths.ts';
import { expectedPemBlocks } from './pem.ts';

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

// The revocations that the revocation lists a deployment configures say, as
// PEM, each list signed by one of the `issuers`. It throws on a list that
// none of them signed, which would revoke nothing. The lists are read once:
// none is fetched, and no list's next update is checked.
export function revocationsFrom(pem: string, issuers: readonly X509Certificate[]): Revocations {
  const revocations = new RevocationLists();
  for (const der of expectedPemBlocks(pem, 'X509 CRL', 'The binding revocation lists hold no CRL')) {
    const list = readRevocationList(der);
    const issuer = issuers.find((certificate) => list.signedBy(certificate));
    if (issuer === undefined) {
      throw new Error('No trust anchor, and no authority whose certificate the token keeps, signed a binding revocation list');
    }
    revocations.add(issuer, list.serialNumbers);
  }
  return revocations;
}

// The serial numbers that the lists of each authority revoke, by the
// authority's key: a certificate it reissued with the same key signs the
// same lists.
class RevocationLists implements Revocations {
  readonly #revoked = new Map<string, Set<string>>();

  add(issuer: X509Certificate, serialNumbers: readonly string[]): void {
    const key = keyIdOf(issuer);
    const revoked = this.#revoked.get(key) ?? new Set<string>();
    for (const serialNumber of serialNumbers) {
      revoked.add(serialNumber);
    }
    this.#revoked.set(key, revoked);
  }

  revokes(certificate: X509Certificate, issuer: X509Certificate): boolean {
    return this.#revoked.get(keyIdOf(issuer))?.has(serialNumberFrom(certificate.serialNumber)) ?? false;
  }
}

function keyIdOf(certificate: X509Certificate): string {
  return certificate.publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
}

// A serial number in hexadecimal as certificates and revocation lists are
// compared: in upper case, without the leading zeros an encoding may add.
function serialNumberFrom(hex: string): string {
  return hex.toUpperCase().replace(/^0+(?=.)/, '');
}

// What a certificate revocation list says, and a check of who signed it.
interface RevocationList {
  serialNumbers: string[];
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
  const signature = new Uint8Array(list.signature);
  return {
    serialNumbers: (list.tbsCertList.revokedCertificates ?? []).map((entry) => serialNumberFrom(Buffer.from(entry.userCertificate).toString('hex'))),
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
