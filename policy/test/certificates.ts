import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, createPublicKey, KeyObject, randomBytes, sign, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { type KeySigner, signingCurveOf } from '@dcs/pkcs11';
import { AsnConvert } from '@peculiar/asn1-schema';
import { GeneralName, GeneralSubtree, GeneralSubtrees, id_ce_nameConstraints, NameConstraints } from '@peculiar/asn1-x509';
import * as x509 from '@peculiar/x509';

x509.cryptoProvider.set(webcrypto);

// The tests' clock, around which certificates are valid.
export const NOW: Date = new Date('2026-09-28T09:00:00.000Z');
export const DAY_MS: number = 24 * 60 * 60 * 1000;

// The keys an authority of these tests may hold, P-256 unless a test says
// otherwise: an EC key, which signs certificates with ECDSA and the digest
// its curve pairs with, or an RSA key, which signs them with PKCS #1 v1.5 and
// SHA-256.
export type AuthorityKey = 'P-256' | 'P-384' | 'P-521' | 'RSA';

// The algorithm an authority signs certificates with.
interface SigningAlgorithm {
  name: string;
  hash: string;
}

const AUTHORITY_KEYS: Readonly<Record<AuthorityKey, { generation: webcrypto.EcKeyGenParams | webcrypto.RsaHashedKeyGenParams; signing: SigningAlgorithm }>> = {
  'P-256': { generation: { name: 'ECDSA', namedCurve: 'P-256' }, signing: { name: 'ECDSA', hash: 'SHA-256' } },
  'P-384': { generation: { name: 'ECDSA', namedCurve: 'P-384' }, signing: { name: 'ECDSA', hash: 'SHA-384' } },
  'P-521': { generation: { name: 'ECDSA', namedCurve: 'P-521' }, signing: { name: 'ECDSA', hash: 'SHA-512' } },
  RSA: {
    generation: { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    signing: { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
  },
};

// The extensions a test certificate may hold besides, marked critical: name
// constraints, which permit the names of one domain only; an extension of a
// private type, which no software knows; and certificate policies, which
// admit any policy.
export type CriticalExtension = 'nameConstraints' | 'privateType' | 'certificatePolicies';

const CRITICAL_EXTENSIONS: Readonly<Record<CriticalExtension, () => x509.Extension>> = {
  nameConstraints: () =>
    new x509.Extension(
      id_ce_nameConstraints,
      true,
      AsnConvert.serialize(new NameConstraints({ permittedSubtrees: new GeneralSubtrees([new GeneralSubtree({ base: new GeneralName({ dNSName: 'example.org' }) })]) })),
    ),
  // A type under the arc of UUIDs (ITU-T X.667), whose value is a DER NULL.
  privateType: () => new x509.Extension('2.25.329800735698586629295641978511506172918', true, new Uint8Array([0x05, 0x00])),
  // anyPolicy (RFC 5280, section [REDACTED-IP-ac5de0ba]).
  certificatePolicies: () => new x509.CertificatePolicyExtension(['2.5.29.32.0'], true),
};

function criticalExtensions(kinds: readonly CriticalExtension[] = []): x509.Extension[] {
  return kinds.map((kind) => CRITICAL_EXTENSIONS[kind]());
}

// A certificate authority: its keys, the algorithm it signs certificates
// with, its private key as PEM, its certificate, and the certificates of the
// authorities above it, as PEM, its issuer's first and the root's last; none
// for a root, whose certificate is self-signed.
export interface Authority {
  keys: webcrypto.CryptoKeyPair;
  signingAlgorithm: SigningAlgorithm;
  privateKey: string;
  certificate: x509.X509Certificate;
  pem: string;
  chain: string[];
}

// A signing key, the certificate an authority issued for it, and the chain
// that authority delivers with it: its own certificate, then those of the
// authorities above it, the root's last; all as PEM.
export interface Signer {
  privateKey: string;
  certificate: string;
  serialNumber: string;
  chain: string[];
}

// A signing key the tests keep in memory, its certificate, and the chain the
// token would keep with it, as PEM; none unless given.
export interface PemSigner {
  privateKey: string;
  certificate: string;
  chain?: string[];
}

// The binding signer of a key the tests keep in memory: their stand-in for
// the label authority's token, which the token's own tests open. It hashes
// with the digest its key's curve pairs with, as the token's signer does.
export function bindingSigner({ privateKey, certificate }: PemSigner): KeySigner {
  const key = createPrivateKey(privateKey);
  const hashOf = (): string => {
    const curve = signingCurveOf(key);
    if (curve === null) {
      throw new Error('The label authority signs with EC P-256, P-384 or P-521 keys only');
    }
    return curve.hash;
  };
  return { certificate, sign: (data) => sign(hashOf(), data, { key, dsaEncoding: 'ieee-p1363' }) };
}

// A key the tests keep in memory, on that curve, and its self-signed
// certificate, valid from a month before the tests' clock to a year after it.
export async function selfSigned(name: string, namedCurve: 'P-256' | 'P-384'): Promise<PemSigner> {
  const algorithm = { name: 'ECDSA', namedCurve, hash: namedCurve === 'P-384' ? 'SHA-384' : 'SHA-256' } as const;
  const keys = await webcrypto.subtle.generateKey(algorithm, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    notBefore: new Date(NOW.getTime() - 30 * DAY_MS),
    notAfter: new Date(NOW.getTime() + 365 * DAY_MS),
    signingAlgorithm: algorithm,
    keys,
    extensions: [new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { privateKey, certificate: certificate.toString('pem') };
}

// A root authority, whose certificate is self-signed, with a key of that kind.
export async function authority(name: string, key: AuthorityKey = 'P-256'): Promise<Authority> {
  const { generation, signing } = AUTHORITY_KEYS[key];
  const keys = await webcrypto.subtle.generateKey(generation, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    notBefore: new Date(NOW.getTime() - 365 * DAY_MS),
    notAfter: new Date(NOW.getTime() + 3650 * DAY_MS),
    signingAlgorithm: signing,
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { keys, signingAlgorithm: signing, privateKey, certificate, pem: certificate.toString('pem'), chain: [] };
}

// The key usages a test certificate may hold, as RFC 5280 names them.
export type KeyUsage = 'digitalSignature' | 'nonRepudiation' | 'keyAgreement' | 'keyCertSign' | 'cRLSign';

function keyUsagesExtension(usages: readonly KeyUsage[]): x509.KeyUsagesExtension {
  return new x509.KeyUsagesExtension(
    usages.reduce((flags, usage) => flags | x509.KeyUsageFlags[usage], 0),
    true,
  );
}

// What an intermediate authority's certificate is issued with, when not the
// defaults: its key, its validity, a path length constraint, basic
// constraints that make it no authority or no basic constraints at all, its
// key usage, and critical extensions besides.
export interface AuthorityIssuance {
  key?: AuthorityKey;
  notBefore?: Date;
  notAfter?: Date;
  pathLength?: number;
  notAuthority?: boolean;
  withoutBasicConstraints?: boolean;
  keyUsage?: KeyUsage[];
  critical?: CriticalExtension[];
}

// An intermediate authority that `by` certifies, valid from half a year
// before the tests' clock to five years after it, which may issue
// certificates and sign revocation lists, unless told otherwise.
export async function intermediate(by: Authority, serialNumber: string, issuance: AuthorityIssuance = {}): Promise<Authority> {
  const { generation, signing } = AUTHORITY_KEYS[issuance.key ?? 'P-256'];
  const keys = await webcrypto.subtle.generateKey(generation, true, ['sign', 'verify']);
  const basicConstraints = issuance.withoutBasicConstraints === true ? [] : [new x509.BasicConstraintsExtension(issuance.notAuthority !== true, issuance.pathLength, true)];
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber,
    subject: `CN=Fictional intermediate authority ${serialNumber}`,
    issuer: by.certificate.subject,
    notBefore: issuance.notBefore ?? new Date(NOW.getTime() - 180 * DAY_MS),
    notAfter: issuance.notAfter ?? new Date(NOW.getTime() + 1825 * DAY_MS),
    signingAlgorithm: by.signingAlgorithm,
    publicKey: keys.publicKey,
    signingKey: by.keys.privateKey,
    extensions: [...basicConstraints, keyUsagesExtension(issuance.keyUsage ?? ['keyCertSign', 'cRLSign']), ...criticalExtensions(issuance.critical)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { keys, signingAlgorithm: signing, privateKey, certificate, pem: certificate.toString('pem'), chain: [by.pem, ...by.chain] };
}

// What a signing certificate is issued with, when not the defaults: its
// validity, the curve of its key, its key usage, critical extensions
// besides, the sources of its status it names: the addresses of its CRL
// distribution points and of its OCSP responders, and its extended key
// usage.
export interface Issuance {
  notBefore?: Date;
  notAfter?: Date;
  namedCurve?: 'P-256' | 'P-384' | 'P-521';
  keyUsage?: KeyUsage[];
  critical?: CriticalExtension[];
  distributionPoints?: string[];
  ocspResponders?: string[];
  extendedKeyUsage?: string[];
}

// The extensions that name the sources of a certificate's status, and its
// extended key usage, none when it has none.
function sourceExtensions(issuance: Issuance): x509.Extension[] {
  const points = issuance.distributionPoints ?? [];
  const responders = issuance.ocspResponders ?? [];
  const usages = issuance.extendedKeyUsage ?? [];
  return [
    ...(points.length === 0 ? [] : [new x509.CRLDistributionPointsExtension(points)]),
    ...(responders.length === 0 ? [] : [new x509.AuthorityInfoAccessExtension({ ocsp: responders })]),
    ...(usages.length === 0 ? [] : [new x509.ExtendedKeyUsageExtension(usages)]),
  ];
}

// A signing certificate the authority issues, for a P-256 key valid from a
// month before the tests' clock to a year after it, for digital signatures,
// unless told otherwise.
export async function issued(by: Authority, serialNumber: string, issuance: Issuance = {}): Promise<Signer> {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: issuance.namedCurve ?? 'P-256' }, true, ['sign', 'verify']);
  const certificate = await certificateFor(by, serialNumber, KeyObject.from(keys.publicKey), issuance);
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { privateKey, certificate, serialNumber, chain: [by.pem, ...by.chain] };
}

// A signing certificate the authority issues for a public key, PEM, on P-256
// or P-384, that another holds, valid from a day before now to a year after.
export async function issuedFor(by: Authority, publicKey: string): Promise<string> {
  const [spki] = x509.PemConverter.decode(publicKey);
  if (spki === undefined) {
    throw new Error('Expected a public key in PEM');
  }
  const namedCurve = createPublicKey(publicKey).asymmetricKeyDetails?.namedCurve === 'secp384r1' ? 'P-384' : 'P-256';
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber: randomBytes(8).toString('hex').replace(/^[89a-f]/, '7'),
    subject: 'CN=Fictional binding signer certified elsewhere',
    issuer: by.certificate.subject,
    notBefore: new Date(Date.now() - DAY_MS),
    notAfter: new Date(Date.now() + 365 * DAY_MS),
    signingAlgorithm: by.signingAlgorithm,
    publicKey: await webcrypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve }, true, ['verify']),
    signingKey: by.keys.privateKey,
    extensions: [new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true)],
  });
  return certificate.toString('pem');
}

// The signing certificate, PEM, that the authority issues for a public key
// of any type, RSA and DSA keys among them, which Web Crypto does not
// import: valid from a month before the tests' clock to a year after it, for
// digital signatures, unless told otherwise.
export async function certificateFor(by: Authority, serialNumber: string, publicKey: KeyObject, issuance: Issuance = {}): Promise<string> {
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber,
    subject: `CN=Fictional binding signer ${serialNumber}`,
    issuer: by.certificate.subject,
    notBefore: issuance.notBefore ?? new Date(NOW.getTime() - 30 * DAY_MS),
    notAfter: issuance.notAfter ?? new Date(NOW.getTime() + 365 * DAY_MS),
    signingAlgorithm: by.signingAlgorithm,
    publicKey: publicKey.export({ type: 'spki', format: 'der' }),
    signingKey: by.keys.privateKey,
    extensions: [keyUsagesExtension(issuance.keyUsage ?? ['digitalSignature']), ...criticalExtensions(issuance.critical), ...sourceExtensions(issuance)],
  });
  return certificate.toString('pem');
}

// When a revocation list was issued and when the next is due.
export interface ListDates {
  thisUpdate?: Date;
  nextUpdate?: Date;
}

// The dates of a list fresh at a time: issued the day before, its next
// update four weeks after.
export function freshAround(at: Date): Required<ListDates> {
  return { thisUpdate: new Date(at.getTime() - DAY_MS), nextUpdate: new Date(at.getTime() + 28 * DAY_MS) };
}

// The dates of a list ten days past its next update on the tests' clock.
export const STALE: Required<ListDates> = { thisUpdate: new Date(NOW.getTime() - 40 * DAY_MS), nextUpdate: new Date(NOW.getTime() - 10 * DAY_MS) };

// A time the day after the lists fresh on the tests' clock are due again.
export const PAST_NEXT_UPDATE = new Date(freshAround(NOW).nextUpdate.getTime() + DAY_MS);

// The issuing distribution point of a list: the distribution point it names,
// whether it covers some revocation reasons only, and whether it covers the
// certificates of end entities or of authorities only.
export interface ListScope {
  distributionPoint?: string;
  someReasons?: boolean;
  only?: 'end entities' | 'authorities';
}

// The configuration of OpenSSL's certificate authority that writes a list's
// issuing distribution point, none without a scope.
function scopeConfiguration(scope: ListScope | null): string {
  if (scope === null) {
    return '';
  }
  const fields = [
    ...(scope.distributionPoint === undefined ? [] : [`fullname = URI:${scope.distributionPoint}`]),
    ...(scope.someReasons === true ? ['onlysomereasons = keyCompromise'] : []),
    ...(scope.only === 'end entities' ? ['onlyuser = TRUE'] : scope.only === 'authorities' ? ['onlyCA = TRUE'] : []),
  ];
  return `crl_extensions = crl_ext\n[ crl_ext ]\nissuingDistributionPoint = critical, @idp\n[ idp ]\n${fields.join('\n')}\n`;
}

// A certificate revocation list the authority signs, made by OpenSSL's
// certificate authority rather than by the library that the service reads
// lists with, fresh on the tests' clock unless the dates say otherwise, with
// an issuing distribution point when a scope is given.
export async function revocationList(by: Authority, serialNumbers: string[], dates: ListDates = {}, scope: ListScope | null = null): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'revocation-list-'));
  try {
    await writeFile(path.join(directory, 'authority.key'), by.privateKey);
    await writeFile(path.join(directory, 'authority.pem'), by.pem);
    // The authority's database holds the revoked certificates, with a far
    // expiry and the tests' clock as their revocation time.
    await writeFile(path.join(directory, 'index.txt'), serialNumbers.map((serialNumber) => `R\t491231235959Z\t260928090000Z\t${serialNumber}\tunknown\t/CN=Revoked\n`).join(''));
    await writeFile(path.join(directory, 'crlnumber'), '01\n');
    await writeFile(path.join(directory, 'ca.cnf'), `[ ca ]\ndefault_ca = test\n[ test ]\ndatabase = index.txt\ncrlnumber = crlnumber\ndefault_md = sha256\n${scopeConfiguration(scope)}`);
    const fresh = freshAround(NOW);
    const thisUpdate = dates.thisUpdate ?? fresh.thisUpdate;
    const nextUpdate = dates.nextUpdate ?? fresh.nextUpdate;
    execFileSync(
      'openssl',
      ['ca', '-config', 'ca.cnf', '-gencrl', '-keyfile', 'authority.key', '-cert', 'authority.pem', '-crl_lastupdate', generalizedTime(thisUpdate), '-crl_nextupdate', generalizedTime(nextUpdate), '-out', 'list.pem'],
      { cwd: directory, stdio: 'pipe' },
    );
    return await readFile(path.join(directory, 'list.pem'), 'utf8');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

// A revocation list that OpenSSL would not write, revoking nothing: one
// without a next update, or one whose issuing distribution point, marked
// critical as RFC 5280 requires, says it covers only end-entity certificates.
export async function unusualRevocationList(by: Authority, kind: 'without next update' | 'end entities only'): Promise<string> {
  const { thisUpdate, nextUpdate } = freshAround(NOW);
  const list = await x509.X509CrlGenerator.create({
    issuer: by.certificate.subject,
    thisUpdate,
    ...(kind === 'without next update' ? {} : { nextUpdate }),
    // IssuingDistributionPoint ::= SEQUENCE { onlyContainsUserCerts [1] BOOLEAN TRUE }
    extensions: kind === 'end entities only' ? [new x509.Extension('2.5.29.28', true, Buffer.from('30038101ff', 'hex'))] : [],
    signingAlgorithm: by.signingAlgorithm,
    signingKey: by.keys.privateKey,
  });
  // The label that RFC 7468 gives a revocation list, as OpenSSL writes it.
  return x509.PemConverter.encode(list.rawData, 'X509 CRL');
}

// The revocation lists of each authority, revoking nothing, fresh on the
// tests' clock.
export async function freshLists(...authorities: Authority[]): Promise<string> {
  return (await Promise.all(authorities.map((by) => revocationList(by, [])))).join('');
}

// A time as OpenSSL reads it: YYYYMMDDHHMMSSZ.
function generalizedTime(time: Date): string {
  return time.toISOString().replace(/[-:T]|\.\d+/g, '');
}
