import { createHash, verify, X509Certificate } from 'node:crypto';
import { BasicOCSPResponse, CertID, id_kp_OCSPSigning, id_pkix_ocsp_basic, OCSPRequest, OCSPResponse, OCSPResponseStatus, Request, TBSRequest } from '@peculiar/asn1-ocsp';
import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import {
  AlgorithmIdentifier,
  AuthorityInfoAccessSyntax,
  BasicConstraints,
  Certificate,
  CRLDistributionPoints,
  ExtendedKeyUsage,
  type Extension,
  id_ad_ocsp,
  id_ce_basicConstraints,
  id_ce_cRLDistributionPoints,
  id_ce_extKeyUsage,
  id_pe_authorityInfoAccess,
} from '@peculiar/asn1-x509';
import { Client } from 'ldapts';
import { readRevocationList, type RevocationList, SIGNATURE_DIGESTS } from './revocation-lists.ts';

// The sources of certificate status that a certificate names, and what each
// gives: the revocation list at an HTTP, HTTPS or LDAP distribution point,
// and an OCSP responder's answer about the certificate.

// How long one fetch may take, and how many bytes an answer may hold: a
// revocation list of a large authority, an OCSP answer about one
// certificate.
const FETCH_TIMEOUT_MS = 5000;
const MAX_LIST_BYTES = 10 * 1024 * 1024;
const MAX_ANSWER_BYTES = 64 * 1024;

// How long an OCSP answer without a next update holds once given: such an
// answer says that newer status is always at hand (RFC 6960, section 4.2.2.1).
const UNDATED_ANSWER_MS = 5 * 60 * 1000;

const SHA1 = '1.3.14.3.2.26';
const SHA256 = '2.16.840.1.101.3.4.2.1';
const HASHES: ReadonlyMap<string, string> = new Map([
  [SHA1, 'sha1'],
  [SHA256, 'sha256'],
]);
// The DER encoding of NULL, the parameters of SHA-1 in a CertID.
const DER_NULL = new Uint8Array([0x05, 0x00]).buffer;

// What an OCSP responder said of a certificate, as long as it stays fresh.
export interface Answer {
  status: 'good' | 'revoked';
  thisUpdate: Date;
  nextUpdate: Date;
}

// A source that gave nothing to read: it could not be reached, answered with
// an error, or answered more than allowed. A source whose answer does not
// hold throws another error.
export class SourceUnreachable extends Error {
  constructor(address: string, cause: unknown) {
    super(`${address} could not be reached: ${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    this.name = 'SourceUnreachable';
  }
}

// The sources of status a certificate names: the HTTP addresses of its OCSP
// responders, and the HTTP, HTTPS and LDAP addresses of its distribution
// points that give its issuer's complete list, not one of some revocation
// reasons or that another authority signs.
export function sourcesOf(certificate: X509Certificate): { responders: string[]; distributionPoints: string[] } {
  const access = extensionOf(certificate, id_pe_authorityInfoAccess);
  const points = extensionOf(certificate, id_ce_cRLDistributionPoints);
  const responders = (access === null ? [] : AsnConvert.parse(access.extnValue, AuthorityInfoAccessSyntax))
    .filter((description) => description.accessMethod === id_ad_ocsp)
    .map((description) => description.accessLocation.uniformResourceIdentifier ?? '')
    .filter((uri) => /^http:\/\//i.test(uri));
  const distributionPoints = (points === null ? [] : AsnConvert.parse(points.extnValue, CRLDistributionPoints))
    .filter((point) => point.reasons === undefined && point.cRLIssuer === undefined)
    .flatMap((point) => point.distributionPoint?.fullName ?? [])
    .map((name) => name.uniformResourceIdentifier ?? '')
    .filter((uri) => /^(https?|ldap):\/\//i.test(uri));
  return { responders, distributionPoints };
}

// Whether a certificate is an authority's, by its basic constraints.
export function isAuthority(certificate: X509Certificate): boolean {
  const constraints = extensionOf(certificate, id_ce_basicConstraints);
  return constraints !== null && AsnConvert.parse(constraints.extnValue, BasicConstraints).cA;
}

// The revocation list at a distribution point, which the issuer signed.
export async function listFrom(distributionPoint: string, issuer: X509Certificate): Promise<RevocationList> {
  const der = /^ldap:/i.test(distributionPoint) ? await ldapAttribute(distributionPoint) : await httpBody(distributionPoint, null, MAX_LIST_BYTES);
  // A list may come as PEM, as some authorities publish it.
  const text = Buffer.from(der).toString('latin1');
  const pem = /-----BEGIN X509 CRL-----([\s\S]*?)-----END X509 CRL-----/.exec(text);
  const list = readRevocationList(pem === null ? der : Buffer.from(pem[1] ?? '', 'base64'), distributionPoint);
  if (!list.signedBy(issuer)) {
    throw new Error(`The revocation list at ${distributionPoint} is not signed by the certificate's issuer`);
  }
  return list;
}

// What an OCSP responder answers about a certificate, its issuer having
// signed the answer, or a responder that the issuer certified for it, valid
// at `at`.
export async function answerOf(responder: string, certificate: X509Certificate, issuer: X509Certificate, at: Date): Promise<Answer> {
  const issuerCertificate = AsnConvert.parse(issuer.raw, Certificate);
  const serialNumber = AsnConvert.parse(certificate.raw, Certificate).tbsCertificate.serialNumber;
  const request = new OCSPRequest({
    tbsRequest: new TBSRequest({ requestList: [new Request({ reqCert: certIdOf(issuerCertificate, serialNumber, SHA1) })] }),
  });
  const body = await httpBody(responder, new Uint8Array(AsnConvert.serialize(request)), MAX_ANSWER_BYTES);
  const response = AsnConvert.parse(body, OCSPResponse);
  if (response.responseStatus !== OCSPResponseStatus.successful || response.responseBytes?.responseType !== id_pkix_ocsp_basic) {
    throw new Error(`The OCSP responder at ${responder} gave no answer`);
  }
  const basic = AsnConvert.parse(response.responseBytes.response.buffer, BasicOCSPResponse);
  const signed = new Uint8Array(basic.tbsResponseDataRaw ?? AsnConvert.serialize(basic.tbsResponseData));
  const digest = SIGNATURE_DIGESTS.get(basic.signatureAlgorithm.algorithm);
  const signers = [issuer, ...(basic.certs ?? []).map((candidate) => new X509Certificate(Buffer.from(AsnConvert.serialize(candidate)))).filter((candidate) => isDelegatedResponder(candidate, issuer, at))];
  if (digest === undefined || !signers.some((signer) => verifies(digest, signed, signer, new Uint8Array(basic.signature)))) {
    throw new Error(`The answer of the OCSP responder at ${responder} is not signed by the certificate's issuer`);
  }
  const single = basic.tbsResponseData.responses.find((candidate) => {
    const hash = HASHES.get(candidate.certID.hashAlgorithm.algorithm);
    return hash !== undefined && Buffer.from(AsnConvert.serialize(candidate.certID)).equals(Buffer.from(AsnConvert.serialize(certIdOf(issuerCertificate, serialNumber, candidate.certID.hashAlgorithm.algorithm))));
  });
  if (single === undefined || single.certStatus.unknown !== undefined) {
    throw new Error(`The OCSP responder at ${responder} does not know the certificate`);
  }
  const nextUpdate = single.nextUpdate ?? new Date(single.thisUpdate.getTime() + UNDATED_ANSWER_MS);
  return { status: single.certStatus.revoked === undefined ? 'good' : 'revoked', thisUpdate: single.thisUpdate, nextUpdate };
}

// The extension of a certificate with that identifier, null when it has
// none.
function extensionOf(certificate: X509Certificate, id: string): Extension | null {
  return (AsnConvert.parse(certificate.raw, Certificate).tbsCertificate.extensions ?? []).find((extension) => extension.extnID === id) ?? null;
}

// The identifier of a certificate in an OCSP request, by the digests of its
// issuer's name and key with one hash, and its serial number (RFC 6960).
function certIdOf(issuer: Certificate, serialNumber: ArrayBuffer, hashAlgorithm: string): CertID {
  const hash = HASHES.get(hashAlgorithm) ?? 'sha1';
  const digest = (data: ArrayBuffer): OctetString => new OctetString(createHash(hash).update(new Uint8Array(data)).digest());
  return new CertID({
    hashAlgorithm: new AlgorithmIdentifier({ algorithm: hashAlgorithm, parameters: hashAlgorithm === SHA1 ? DER_NULL : null }),
    issuerNameHash: digest(AsnConvert.serialize(issuer.tbsCertificate.subject)),
    issuerKeyHash: digest(issuer.tbsCertificate.subjectPublicKeyInfo.subjectPublicKey),
    serialNumber,
  });
}

// Whether a certificate that an OCSP answer carries is a responder that the
// issuer certified to sign answers about its certificates, valid at `at`.
function isDelegatedResponder(candidate: X509Certificate, issuer: X509Certificate, at: Date): boolean {
  if (!candidate.checkIssued(issuer) || !candidate.verify(issuer.publicKey)) {
    return false;
  }
  if (at < new Date(candidate.validFrom) || at > new Date(candidate.validTo)) {
    return false;
  }
  const usage = extensionOf(candidate, id_ce_extKeyUsage);
  return usage !== null && AsnConvert.parse(usage.extnValue, ExtendedKeyUsage).includes(id_kp_OCSPSigning);
}

function verifies(digest: string, data: Uint8Array, signer: X509Certificate, signature: Uint8Array): boolean {
  try {
    return verify(digest, data, signer.publicKey, signature);
  } catch {
    // A key of a type the answer's algorithm does not take.
    return false;
  }
}

// The body of an HTTP answer, to a GET, or to a POST of an OCSP request,
// within the time and the size allowed.
async function httpBody(address: string, ocspRequest: Uint8Array | null, maxBytes: number): Promise<Uint8Array> {
  try {
    const response = await fetch(address, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      ...(ocspRequest === null ? {} : { method: 'POST', body: ocspRequest, headers: { 'content-type': 'application/ocsp-request' } }),
    });
    if (!response.ok || response.body === null) {
      throw new Error(`it answered ${response.status}`);
    }
    const chunks: Uint8Array[] = [];
    let size = 0;
    for await (const chunk of response.body) {
      size += chunk.byteLength;
      if (size > maxBytes) {
        throw new Error(`it answered more than ${maxBytes} bytes`);
      }
      chunks.push(chunk);
    }
    return Buffer.concat(chunks);
  } catch (error) {
    throw new SourceUnreachable(address, error);
  }
}

// The value of the attribute that an LDAP address names, by default the
// certificate revocation list, of the entry it names (RFC 4516), read
// anonymously.
async function ldapAttribute(address: string): Promise<Uint8Array> {
  const url = new URL(address);
  const entry = decodeURIComponent(url.pathname.replace(/^\//, ''));
  const attribute = decodeURIComponent(url.search.replace(/^\?/, '').split('?')[0] ?? '') || 'certificateRevocationList;binary';
  const client = new Client({ url: `ldap://${url.host}`, timeout: FETCH_TIMEOUT_MS, connectTimeout: FETCH_TIMEOUT_MS });
  try {
    const { searchEntries } = await client.search(entry, { scope: 'base', attributes: [attribute], explicitBufferAttributes: [attribute], sizeLimit: 1 });
    const found = Object.entries(searchEntries[0] ?? {}).find(([name]) => name.toLowerCase() === attribute.toLowerCase())?.[1];
    const value = Array.isArray(found) ? found[0] : found;
    if (!Buffer.isBuffer(value) || value.length > MAX_LIST_BYTES) {
      throw new Error('its entry holds no revocation list within the size allowed');
    }
    return value;
  } catch (error) {
    throw new SourceUnreachable(address, error);
  } finally {
    await client.unbind();
  }
}
