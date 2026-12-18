import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import { calculateJwkThumbprint } from 'jose';
import { fieldOf } from '../src/directory/record.ts';
import { type Authority, authority } from './certificates.ts';

const run = promisify(execFile);
const PROVISIONING_JOB = path.join(import.meta.dirname, '..', 'src', 'provision-portal-token.ts');
const TOKEN_LABEL = 'Fictional portal token';
const PIN = 'fictional-portal-user-pin';
const SO_PIN = 'fictional-portal-security-officer-pin';
// The label of the portal's key unless the settings name another.
const DEFAULT_KEY_LABEL = 'portal-client';

function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function certificateBody(pem: string): string {
  return pem.replace(/-----(BEGIN|END) CERTIFICATE-----/g, '').replace(/\s/g, '');
}

// A public key of a key set, as RFC 7517 writes it, still unknown until an
// assertion compares it with an expected one.
type PublicKey = unknown;

// The public key that a certificate certifies, as a key set publishes it for
// signatures with ES256: computed here with Node's own export of the key and
// fingerprint of the certificate, and jose's thumbprint (RFC 7638).
async function expectedPublicKey(certificatePem: string): Promise<PublicKey> {
  const certificate = new X509Certificate(certificatePem);
  const { kty, crv, x, y } = certificate.publicKey.export({ format: 'jwk' });
  return {
    kty,
    crv,
    x,
    y,
    use: 'sig',
    alg: 'ES256',
    kid: await calculateJwkThumbprint({ kty: kty ?? '', crv: crv ?? '', x: x ?? '', y: y ?? '' }),
    x5c: [certificateBody(certificatePem)],
    'x5t#S256': Buffer.from(certificate.fingerprint256.replaceAll(':', ''), 'hex').toString('base64url'),
  };
}

describe("The portal's token", () => {
  let directory: string;
  let configuration: string;
  let keySetFile: string;
  let demoAuthority: Authority;

  // Runs the job that readies the portal's token, with the key it signs with
  // under the label given, the default one otherwise, and the keys it
  // publishes beside under the labels given, and gives the certificates it
  // writes, by key label, and the key set it writes.
  async function provisioningJob(keyLabel: string | null = null, publishedKeyLabels = ''): Promise<{ certificates: Map<string, string>; keySet: { keys: PublicKey[] } }> {
    const { stdout } = await run(process.execPath, [PROVISIONING_JOB], {
      env: {
        ...process.env,
        SOFTHSM2_CONF: configuration,
        PKCS11_MODULE: softHsmModule(),
        PKCS11_TOKEN_LABEL: TOKEN_LABEL,
        PKCS11_PIN: PIN,
        PKCS11_SO_PIN: SO_PIN,
        ...(keyLabel === null ? {} : { CLIENT_ASSERTION_KEY_LABEL: keyLabel }),
        CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: publishedKeyLabels,
        BINDING_AUTHORITY_KEY: base64(demoAuthority.privateKey),
        BINDING_TRUST_ANCHORS: base64(demoAuthority.pem),
        PUBLIC_KEY_SET: keySetFile,
      },
    });
    const certificates = new Map(
      Array.from(stdout.matchAll(/^Key "([^"\n]*)", which signs the portal's client assertions:\n(-----BEGIN CERTIFICATE-----\n[^-]+-----END CERTIFICATE-----\n)/gm), ([, label = '', certificate = '']) => [label, certificate]),
    );
    const keys = fieldOf(JSON.parse(await readFile(keySetFile, 'utf8')), 'keys');
    assert.ok(Array.isArray(keys), 'the key set holds an array of keys');
    return { certificates, keySet: { keys } };
  }

  // The public keys of a key set, in the order of their identifiers.
  function byKid(keys: PublicKey[]): PublicKey[] {
    return keys.toSorted((one, other) => String(fieldOf(one, 'kid')).localeCompare(String(fieldOf(other, 'kid'))));
  }

  before(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'portal-token-'));
    configuration = await softHsmConfiguration(directory);
    keySetFile = path.join(directory, 'portal-keys.json');
    demoAuthority = await authority('Fictional demo authority');
  });
  after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it('readies a P-256 key that the demo authority certifies, and writes its public key set', async () => {
    const { certificates, keySet } = await provisioningJob();

    const certificate = certificates.get(DEFAULT_KEY_LABEL) ?? '';
    assert.deepEqual([...certificates.keys()], [DEFAULT_KEY_LABEL]);
    const issued = new X509Certificate(certificate);
    assert.ok(issued.verify(new X509Certificate(demoAuthority.pem).publicKey), 'the demo authority signed the certificate');
    assert.equal(issued.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1');
    assert.deepEqual(keySet, { keys: [await expectedPublicKey(certificate)] });
  });

  it('changes nothing when it runs again', async () => {
    const first = await provisioningJob();
    const second = await provisioningJob();

    assert.deepEqual(second, first);
  });

  it('readies the keys to publish beside the one the portal signs with, and publishes them all', async () => {
    const current = (await provisioningJob()).certificates.get(DEFAULT_KEY_LABEL) ?? '';
    const { certificates, keySet } = await provisioningJob(null, 'portal-client-next');

    const next = certificates.get('portal-client-next') ?? '';
    assert.equal(certificates.get(DEFAULT_KEY_LABEL), current);
    assert.notEqual(new X509Certificate(next).fingerprint256, new X509Certificate(current).fingerprint256);
    assert.deepEqual(byKid(keySet.keys), byKid([await expectedPublicKey(current), await expectedPublicKey(next)]));
  });

  it('publishes no key that its settings no longer name, after a change of key', async () => {
    await provisioningJob(null, 'portal-client-after');
    const { certificates, keySet } = await provisioningJob('portal-client-after');

    assert.deepEqual(keySet, { keys: [await expectedPublicKey(certificates.get('portal-client-after') ?? '')] });
  });
});
