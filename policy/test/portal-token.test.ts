import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { generateKeyPairSync, X509Certificate } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import { closeSession, loaded, loggedIn, portalKeySet, slotOf, type TokenSettings, tokenKeyAgreement } from '@dcs/pkcs11';
import { softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import * as x509 from '@peculiar/x509';
import { calculateJwkThumbprint } from 'jose';
import pkcs11js from 'pkcs11js';
import { fieldOf } from '../src/directory/record.ts';
import { provisionedCertificates } from '../src/provisioning/token.ts';
import { type Authority, authority } from './certificates.ts';

const run = promisify(execFile);
const PROVISIONING_JOB = path.join(import.meta.dirname, '..', 'src', 'provision-portal-token.ts');
const TOKEN_LABEL = 'Fictional portal token';
const PIN = 'fictional-portal-user-pin';
const SO_PIN = 'fictional-portal-security-officer-pin';
// The labels of the portal's keys unless the settings name others: the key
// that signs its client assertions, and the key that decrypts its ID tokens.
const DEFAULT_KEY_LABEL = 'portal-client';
const DEFAULT_DECRYPTION_KEY_LABEL = 'portal-decryption';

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
// signatures with ES256, or for encryption with ECDH-ES (RFC 7518, section
// 4.6): computed here with Node's own export of the key and fingerprint of
// the certificate, and jose's thumbprint (RFC 7638).
async function expectedPublicKey(certificatePem: string, use: 'sig' | 'enc' = 'sig'): Promise<PublicKey> {
  const certificate = new X509Certificate(certificatePem);
  const { kty, crv, x, y } = certificate.publicKey.export({ format: 'jwk' });
  return {
    kty,
    crv,
    x,
    y,
    use,
    alg: use === 'sig' ? 'ES256' : 'ECDH-ES',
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

  // Runs the job that readies the portal's token, with the settings given
  // besides those of the token and of the demo authority: the labels of the
  // key it signs with, of the keys it publishes beside, and of the key it
  // decrypts with, the default ones unless given. It gives the certificates
  // it writes, by key label, and the key set it writes.
  async function provisioningJob(settings: Record<string, string> = {}): Promise<{ certificates: Map<string, string>; keySet: { keys: PublicKey[] } }> {
    const { stdout } = await run(process.execPath, [PROVISIONING_JOB], {
      env: {
        ...process.env,
        SOFTHSM2_CONF: configuration,
        PKCS11_MODULE: softHsmModule(),
        PKCS11_TOKEN_LABEL: TOKEN_LABEL,
        PKCS11_PIN: PIN,
        PKCS11_SO_PIN: SO_PIN,
        BINDING_AUTHORITY_KEY: base64(demoAuthority.privateKey),
        BINDING_TRUST_ANCHORS: base64(demoAuthority.pem),
        PUBLIC_KEY_SET: keySetFile,
        ...settings,
      },
    });
    const certificates = new Map(
      Array.from(stdout.matchAll(/^Key "([^"\n]*)", which [^\n]*:\n(-----BEGIN CERTIFICATE-----\n[^-]+-----END CERTIFICATE-----\n)/gm), ([, label = '', certificate = '']) => [label, certificate]),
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

  // The usages that a certificate's key usage extension gives the key.
  function keyUsagesOf(certificatePem: string): number | null {
    return new x509.X509Certificate(certificatePem).getExtension(x509.KeyUsagesExtension)?.usages ?? null;
  }

  it('readies a P-256 key that the demo authority certifies, and writes its public key set', async () => {
    const { certificates, keySet } = await provisioningJob();

    const certificate = certificates.get(DEFAULT_KEY_LABEL) ?? '';
    assert.deepEqual([...certificates.keys()], [DEFAULT_KEY_LABEL, DEFAULT_DECRYPTION_KEY_LABEL]);
    const issued = new X509Certificate(certificate);
    assert.ok(issued.verify(new X509Certificate(demoAuthority.pem).publicKey), 'the demo authority signed the certificate');
    assert.equal(issued.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1');
    assert.equal(keyUsagesOf(certificate), x509.KeyUsageFlags.digitalSignature);
    assert.deepEqual(keySet, { keys: [await expectedPublicKey(certificate), await expectedPublicKey(certificates.get(DEFAULT_DECRYPTION_KEY_LABEL) ?? '', 'enc')] });
  });

  it('readies a P-256 key that decrypts, certified for key agreement, and publishes it for encryption under an identifier of its own', async () => {
    const { certificates, keySet } = await provisioningJob();

    const certificate = certificates.get(DEFAULT_DECRYPTION_KEY_LABEL) ?? '';
    const issued = new X509Certificate(certificate);
    assert.ok(issued.verify(new X509Certificate(demoAuthority.pem).publicKey), 'the demo authority signed the certificate');
    assert.equal(issued.publicKey.asymmetricKeyDetails?.namedCurve, 'prime256v1');
    assert.equal(keyUsagesOf(certificate), x509.KeyUsageFlags.keyAgreement);
    const published = keySet.keys.filter((key) => fieldOf(key, 'use') === 'enc');
    assert.deepEqual(published, [await expectedPublicKey(certificate, 'enc')]);
    assert.notEqual(fieldOf(published[0], 'kid'), fieldOf(await expectedPublicKey(certificates.get(DEFAULT_KEY_LABEL) ?? ''), 'kid'));
  });

  it('changes nothing when it runs again', async () => {
    const first = await provisioningJob();
    const second = await provisioningJob();

    assert.deepEqual(second, first);
  });

  it('readies the keys to publish beside the one the portal signs with, and publishes them all', async () => {
    const before = (await provisioningJob()).certificates;
    const { certificates, keySet } = await provisioningJob({ CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-client-next' });

    const current = before.get(DEFAULT_KEY_LABEL) ?? '';
    const next = certificates.get('portal-client-next') ?? '';
    assert.equal(certificates.get(DEFAULT_KEY_LABEL), current);
    assert.notEqual(new X509Certificate(next).fingerprint256, new X509Certificate(current).fingerprint256);
    assert.deepEqual(
      byKid(keySet.keys),
      byKid([await expectedPublicKey(current), await expectedPublicKey(next), await expectedPublicKey(before.get(DEFAULT_DECRYPTION_KEY_LABEL) ?? '', 'enc')]),
    );
  });

  it('publishes no key that its settings no longer name, after a change of key', async () => {
    await provisioningJob({ CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-client-after' });
    const { certificates, keySet } = await provisioningJob({ CLIENT_ASSERTION_KEY_LABEL: 'portal-client-after' });

    assert.deepEqual(keySet, {
      keys: [await expectedPublicKey(certificates.get('portal-client-after') ?? ''), await expectedPublicKey(certificates.get(DEFAULT_DECRYPTION_KEY_LABEL) ?? '', 'enc')],
    });
  });

  it('readies a new key that decrypts under a new label, publishes it alone, and keeps the previous one', async () => {
    const previous = (await provisioningJob()).certificates.get(DEFAULT_DECRYPTION_KEY_LABEL) ?? '';
    const { certificates, keySet } = await provisioningJob({ TOKEN_DECRYPTION_KEY_LABEL: 'portal-decryption-next' });
    const again = (await provisioningJob()).certificates.get(DEFAULT_DECRYPTION_KEY_LABEL);

    const next = certificates.get('portal-decryption-next') ?? '';
    assert.notEqual(new X509Certificate(next).fingerprint256, new X509Certificate(previous).fingerprint256);
    assert.deepEqual(
      keySet.keys.filter((key) => fieldOf(key, 'use') === 'enc'),
      [await expectedPublicKey(next, 'enc')],
    );
    assert.equal(again, previous, 'the token still holds the previous key, with its certificate');
  });

  // A key that decrypts on P-384, as a token readied by hand may hold.
  it('refuses to decrypt with a key on another curve than P-256', async () => {
    // SoftHSM lists the tokens of its folder when this process opens it.
    process.env.SOFTHSM2_CONF = configuration;
    const token: TokenSettings = { module: softHsmModule(), tokenLabel: TOKEN_LABEL, pin: PIN, holder: 'portal' };
    await provisionedCertificates({
      ...token,
      soPin: SO_PIN,
      authority: { privateKey: demoAuthority.privateKey, certificate: demoAuthority.pem },
      keys: [
        {
          label: 'portal-decryption-p384',
          labelSetting: 'TOKEN_DECRYPTION_KEY_LABEL',
          curve: 'P-384',
          use: 'enc',
          purpose: 'decrypts the ID tokens that providers encrypt to the portal',
          demoSubject: 'CN=Fictional portal decryption on P-384',
          certificate: null,
          heldOnAnotherCurve: null,
        },
      ],
    });

    assert.throws(() => tokenKeyAgreement(token, 'portal-decryption-p384'), { message: 'The portal decrypts with EC P-256 keys only: the key "portal-decryption-p384" is on P-384' });
  });

  it('refuses to decrypt with a key that signs', async () => {
    await provisioningJob({ CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-client-signing' });

    await assert.rejects(provisioningJob({ TOKEN_DECRYPTION_KEY_LABEL: 'portal-client-signing' }), (error: unknown) => {
      assert.match(String(fieldOf(error, 'stderr')), /"portal-client-signing"[^\n]*TOKEN_DECRYPTION_KEY_LABEL/);
      return true;
    });
  });

  it('refuses one label for a key that signs and a key that decrypts', async () => {
    const settings = { CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-both-uses', TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS: 'portal-both-uses' };

    await assert.rejects(provisioningJob(settings), (error: unknown) => {
      assert.match(String(fieldOf(error, 'stderr')), /"portal-both-uses" both to sign its client assertions \(CLIENT_ASSERTION_KEY_LABEL, .* and to decrypt ID tokens \(TOKEN_DECRYPTION_KEY_LABEL, /);
      return true;
    });
  });

  // Keeps one key pair in the token under each of those labels, which the
  // token lets both sign and derive, as a hardware token may hold one.
  function keepOneKeyUnder(token: TokenSettings, labels: string[]): void {
    const { d = '', x = '', y = '' } = generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey.export({ format: 'jwk' });
    const curve = { type: pkcs11js.CKA_EC_PARAMS, value: Buffer.from('06082a8648ce3d030107', 'hex') };
    const point = Buffer.concat([Buffer.from([0x04, 0x41, 0x04]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
    const pkcs11 = loaded(token.module);
    const slot = slotOf(pkcs11, token.tokenLabel);
    assert.ok(slot !== null, 'the job readied the token');
    const session = loggedIn(pkcs11, slot, token.pin, pkcs11js.CKF_RW_SESSION);
    try {
      for (const label of labels) {
        const common = [
          { type: pkcs11js.CKA_KEY_TYPE, value: pkcs11js.CKK_EC },
          { type: pkcs11js.CKA_TOKEN, value: true },
          { type: pkcs11js.CKA_LABEL, value: label },
          { type: pkcs11js.CKA_ID, value: Buffer.from(label) },
          curve,
        ];
        pkcs11.C_CreateObject(session, [{ type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_PUBLIC_KEY }, ...common, { type: pkcs11js.CKA_VERIFY, value: true }, { type: pkcs11js.CKA_EC_POINT, value: point }]);
        pkcs11.C_CreateObject(session, [
          { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_PRIVATE_KEY },
          ...common,
          { type: pkcs11js.CKA_PRIVATE, value: true },
          { type: pkcs11js.CKA_SIGN, value: true },
          { type: pkcs11js.CKA_DERIVE, value: true },
          { type: pkcs11js.CKA_VALUE, value: Buffer.from(d, 'base64url') },
        ]);
      }
    } finally {
      closeSession(pkcs11, session);
    }
  }

  it('refuses one key under two labels, one to sign and one to decrypt, whether or not it writes the key set', async () => {
    await provisioningJob();
    // SoftHSM lists the tokens of its folder when this process opens it.
    process.env.SOFTHSM2_CONF = configuration;
    const token: TokenSettings = { module: softHsmModule(), tokenLabel: TOKEN_LABEL, pin: PIN, holder: 'portal' };
    keepOneKeyUnder(token, ['portal-shared-signing', 'portal-shared-decryption']);
    const settings = { CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-shared-signing', TOKEN_DECRYPTION_KEY_LABEL: 'portal-shared-decryption' };
    const refusal = /under "portal-shared-decryption", a key that the portal signs its client assertions with/;

    for (const file of [keySetFile, '']) {
      await assert.rejects(provisioningJob({ ...settings, PUBLIC_KEY_SET: file }), (error: unknown) => {
        assert.match(String(fieldOf(error, 'stderr')), refusal);
        return true;
      });
    }
    // The portal builds its key set alike when it starts.
    const labels = { assertionKey: DEFAULT_KEY_LABEL, publishedAssertionKeys: ['portal-shared-signing'], decryptionKey: 'portal-shared-decryption', previousDecryptionKeys: [] };
    assert.throws(() => portalKeySet(token, labels), refusal);
  });
});
