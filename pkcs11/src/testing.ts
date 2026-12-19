import 'reflect-metadata';
import { webcrypto } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import * as x509 from '@peculiar/x509';

// What tests need to open tokens of their own with SoftHSM, and to have the
// keys of their tokens certified.

x509.cryptoProvider.set(webcrypto);

// SoftHSM's PKCS#11 library where Debian, Ubuntu and Alpine install it, then
// where Homebrew does.
const SOFTHSM_MODULES = [
  '/usr/lib/softhsm/libsofthsm2.so',
  '/usr/lib/x86_64-linux-gnu/softhsm/libsofthsm2.so',
  '/usr/lib/aarch64-linux-gnu/softhsm/libsofthsm2.so',
  '/opt/homebrew/lib/softhsm/libsofthsm2.so',
  '/usr/local/lib/softhsm/libsofthsm2.so',
];

// SoftHSM's PKCS#11 library, which SOFTHSM2_MODULE may name.
export function softHsmModule(): string {
  const found = [process.env.SOFTHSM2_MODULE ?? '', ...SOFTHSM_MODULES].find((candidate) => candidate !== '' && existsSync(candidate));
  if (found === undefined) {
    throw new Error('These tests need SoftHSM: brew install softhsm, or apt-get install softhsm2; SOFTHSM2_MODULE may name its PKCS#11 library');
  }
  return found;
}

// A SoftHSM configuration that keeps its tokens in a folder of its own.
export async function softHsmConfiguration(directory: string): Promise<string> {
  const tokens = path.join(directory, 'tokens');
  await mkdir(tokens);
  const configuration = path.join(directory, 'softhsm2.conf');
  await writeFile(configuration, `directories.tokendir = ${tokens}\nobjectstore.backend = file\nlog.level = ERROR\n`);
  return configuration;
}

// A fictional root authority with an EC P-256 key, as the demo authority
// has, whose certificate is self-signed: its key and its certificate, PEM.
export async function fictionalAuthority(name: string): Promise<{ privateKey: string; certificate: string }> {
  const keys = await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const now = Date.now();
  const certificate = await x509.X509CertificateGenerator.createSelfSigned({
    serialNumber: '01',
    name: `CN=${name}`,
    notBefore: new Date(now - 24 * 60 * 60 * 1000),
    notAfter: new Date(now + 365 * 24 * 60 * 60 * 1000),
    signingAlgorithm: { name: 'ECDSA', hash: 'SHA-256' },
    keys,
    extensions: [new x509.BasicConstraintsExtension(true, undefined, true), new x509.KeyUsagesExtension(x509.KeyUsageFlags.keyCertSign | x509.KeyUsageFlags.cRLSign, true)],
  });
  const privateKey = x509.PemConverter.encode(await webcrypto.subtle.exportKey('pkcs8', keys.privateKey), 'PRIVATE KEY');
  return { privateKey, certificate: certificate.toString('pem') };
}
