import 'reflect-metadata';
import { execFileSync } from 'node:child_process';
import { createPrivateKey, sign, webcrypto } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as x509 from '@peculiar/x509';
import type { BindingSigner } from '../src/binding-signature.ts';

x509.cryptoProvider.set(webcrypto);

// The tests' clock, around which certificates are valid.
export const NOW: Date = new Date('2026-09-28T09:00:00.000Z');
export const DAY_MS: number = 24 * 60 * 60 * 1000;
// ECDSA P-256 with SHA-256, as ADatP-4778.2 requires of signatures.
const ALGORITHM = { name: 'ECDSA', namedCurve: 'P-256', hash: 'SHA-256' } as const;

// A certificate authority: its keys, its private key as PEM, and its
// self-signed certificate.
export interface Authority {
  keys: webcrypto.CryptoKeyPair;
  privateKey: string;
  certificate: x509.X509Certificate;
  pem: string;
}

// A signing key and the certificate an authority issued for it, as PEM.
export interface Signer {
  privateKey: string;
  certificate: string;
  serialNumber: string;
}

// A signing key the tests keep in memory, and its certificate, as PEM.
export interface PemSigner {
  privateKey: string;
  certificate: string;
}

// The binding signer of a key the tests keep in memory: their stand-in for
// the label authority's token, which the token's own tests open.
export function bindingSigner({ privateKey, certificate }: PemSigner): BindingSigner {
  const key = createPrivateKey(privateKey);
  return { certificate, sign: (data) => sign('sha256', data, { key, dsaEncoding: 'ieee-p1363' }) };
}

export async function authority(name: string): Promise<Authority> {
  const keys = await webcrypto.subtle.generateKey(ALGORITHM, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    notBefore: new Date(NOW.getTime() - 365 * DAY_MS),
    notAfter: new Date(NOW.getTime() + 3650 * DAY_MS),
    signingAlgorithm: ALGORITHM,
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { keys, privateKey, certificate, pem: certificate.toString('pem') };
}

// What a signing certificate is issued with, when not the defaults: its
// validity, and the curve of its key.
export interface Issuance {
  notBefore?: Date;
  notAfter?: Date;
  namedCurve?: 'P-256' | 'P-384';
}

// A signing certificate the authority issues, for a P-256 key valid from a
// month before the tests' clock to a year after it, unless told otherwise.
export async function issued(by: Authority, serialNumber: string, issuance: Issuance = {}): Promise<Signer> {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: issuance.namedCurve ?? 'P-256' }, true, ['sign', 'verify']);
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber,
    subject: `CN=Fictional binding signer ${serialNumber}`,
    issuer: by.certificate.subject,
    notBefore: issuance.notBefore ?? new Date(NOW.getTime() - 30 * DAY_MS),
    notAfter: issuance.notAfter ?? new Date(NOW.getTime() + 365 * DAY_MS),
    signingAlgorithm: ALGORITHM,
    publicKey: keys.publicKey,
    signingKey: by.keys.privateKey,
    extensions: [new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { privateKey, certificate: certificate.toString('pem'), serialNumber };
}

// A signing certificate the authority issues for a public key, PEM, that
// another holds, valid from a day before now to a year after.
export async function issuedFor(by: Authority, publicKey: string): Promise<string> {
  const [spki] = x509.PemConverter.decode(publicKey);
  if (spki === undefined) {
    throw new Error('Expected a public key in PEM');
  }
  const certificate = await x509.X509CertificateGenerator.create({
    serialNumber: '7f01',
    subject: 'CN=Fictional binding signer certified elsewhere',
    issuer: by.certificate.subject,
    notBefore: new Date(Date.now() - DAY_MS),
    notAfter: new Date(Date.now() + 365 * DAY_MS),
    signingAlgorithm: ALGORITHM,
    publicKey: await webcrypto.subtle.importKey('spki', spki, { name: 'ECDSA', namedCurve: 'P-256' }, true, ['verify']),
    signingKey: by.keys.privateKey,
    extensions: [new x509.KeyUsagesExtension(x509.KeyUsageFlags.digitalSignature, true)],
  });
  return certificate.toString('pem');
}

// A certificate revocation list the authority signs, made by OpenSSL's
// certificate authority rather than by the library that the service reads
// lists with.
export async function revocationList(by: Authority, serialNumbers: string[]): Promise<string> {
  const directory = await mkdtemp(path.join(tmpdir(), 'revocation-list-'));
  try {
    await writeFile(path.join(directory, 'authority.key'), by.privateKey);
    await writeFile(path.join(directory, 'authority.pem'), by.pem);
    // The authority's database holds the revoked certificates, with a far
    // expiry and the tests' clock as their revocation time.
    await writeFile(path.join(directory, 'index.txt'), serialNumbers.map((serialNumber) => `R\t491231235959Z\t260928090000Z\t${serialNumber}\tunknown\t/CN=Revoked\n`).join(''));
    await writeFile(path.join(directory, 'crlnumber'), '01\n');
    await writeFile(path.join(directory, 'ca.cnf'), '[ ca ]\ndefault_ca = test\n[ test ]\ndatabase = index.txt\ncrlnumber = crlnumber\ndefault_md = sha256\ndefault_crl_days = 30\n');
    execFileSync('openssl', ['ca', '-config', 'ca.cnf', '-gencrl', '-keyfile', 'authority.key', '-cert', 'authority.pem', '-out', 'list.pem'], {
      cwd: directory,
      stdio: 'pipe',
    });
    return await readFile(path.join(directory, 'list.pem'), 'utf8');
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}
