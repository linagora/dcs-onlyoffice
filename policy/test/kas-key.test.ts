import assert from 'node:assert/strict';
import { createDecipheriv, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { applyKasKey, kasKeyPeriods } from '../src/provisioning/kas-key.ts';
import { OpentdfPlatform } from '../src/provisioning/platform.ts';
import { KeyRegistry } from './key-registry.ts';

const KAS_URI = 'https://tdf.fictional.test/kas';
const NONCE_LENGTH = 12;
const TAG_LENGTH = 16;

// What the KAS reads with its root key: AES-256-GCM, the nonce before the
// ciphertext and its tag, in base64; the registry keeps the private key so.
function unwrapped(wrappedKey: string, rootKey: Uint8Array): string {
  const bytes = Buffer.from(wrappedKey, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', rootKey, bytes.subarray(0, NONCE_LENGTH));
  decipher.setAuthTag(bytes.subarray(bytes.length - TAG_LENGTH));
  return Buffer.concat([decipher.update(bytes.subarray(NONCE_LENGTH, bytes.length - TAG_LENGTH)), decipher.final()]).toString('utf8');
}

describe("the provisioning job's KAS key", () => {
  let registry: KeyRegistry;
  let platform: OpentdfPlatform;
  const rootKey = randomBytes(32);

  beforeEach(async () => {
    registry = await new KeyRegistry().start();
    platform = new OpentdfPlatform(registry.url, 'fictional-provisioning-token');
  });

  afterEach(async () => {
    await registry.close();
  });

  it('registers the KAS and makes its first key the active one', async () => {
    const outcome = await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });

    assert.deepEqual(outcome, { status: 'applied', changes: { kas: 1, keys: 1, baseKey: 1 }, rotatedOut: null });
    assert.deepEqual(
      registry.servers.map((kas) => kas.uri),
      [KAS_URI],
    );
    assert.equal(registry.baseKey?.keyId, 'hybrid-1');
    assert.equal(registry.baseKey?.status, 'KEY_STATUS_ACTIVE');
    assert.match(unwrapped(registry.baseKey?.wrappedKey ?? '', rootKey), /^-----BEGIN PRIVATE KEY-----\n/);
  });

  it('turns to a new key that the settings name, and keeps the key it replaces for the envelopes it sealed', async () => {
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });

    assert.equal(registry.baseKey?.keyId, 'hybrid-2');
    assert.deepEqual(
      registry.keys.map((key) => [key.keyId, key.status]),
      [
        ['hybrid-1', 'KEY_STATUS_ROTATED'],
        ['hybrid-2', 'KEY_STATUS_ACTIVE'],
      ],
    );
    const replacement = registry.key('hybrid-2');
    assert.equal(replacement?.algorithm, 'ALGORITHM_HPQT_SECP384R1_MLKEM1024');
    assert.match(unwrapped(replacement?.wrappedKey ?? '', rootKey), /^-----BEGIN PRIVATE KEY-----\n/);
    assert.notEqual(replacement?.publicPem, registry.key('hybrid-1')?.publicPem);
  });

  // Who reports a compromised key gives the period it sealed for: from its
  // creation to its rotation.
  it('tells which key it rotated out, and since when that key was in the registry', async () => {
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });
    const created = registry.key('hybrid-1')?.createdAt;

    const outcome = await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });

    assert.deepEqual(outcome, {
      status: 'applied',
      changes: { kas: 0, keys: 1, baseKey: 1 },
      rotatedOut: { keyId: 'hybrid-1', createdAt: created },
    });
  });

  // OpenTDF 0.27 would rotate a rotated key again: the job runs at every
  // start, and must not.
  it('changes nothing when it runs again after a rotation', async () => {
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });

    const outcome = await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });

    assert.deepEqual(outcome, { status: 'applied', changes: { kas: 0, keys: 0, baseKey: 0 }, rotatedOut: null });
    assert.deepEqual(
      registry.keys.map((key) => [key.keyId, key.status]),
      [
        ['hybrid-1', 'KEY_STATUS_ROTATED'],
        ['hybrid-2', 'KEY_STATUS_ACTIVE'],
      ],
    );
  });

  it('never asks OpenTDF to delete a key, nor to change one but by a rotation', async () => {
    for (const keyId of ['hybrid-1', 'hybrid-2', 'hybrid-2', 'hybrid-1']) {
      await applyKasKey(platform, { kasUri: KAS_URI, keyId, rootKey });
    }

    const registryCalls = new Set(registry.calls.map((call) => call.replace('policy.kasregistry.KeyAccessServerRegistryService/', '')));
    assert.deepEqual(
      [...registryCalls].sort(),
      ['CreateKey', 'CreateKeyAccessServer', 'GetBaseKey', 'ListKeyAccessServers', 'ListKeys', 'RotateKey', 'SetBaseKey'],
    );
  });

  // The job's log of each run gives them, so that a rotation's line, which a
  // later run's container may no longer show, is not the only one.
  it('gives every key of the KAS with the period it sealed for: from its creation to its rotation', async () => {
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });
    const [first, second] = registry.keys;

    assert.deepEqual(await kasKeyPeriods(platform, KAS_URI), [
      { keyId: 'hybrid-1', status: 'rotated', createdAt: first?.createdAt, rotatedAt: first?.updatedAt },
      { keyId: 'hybrid-2', status: 'active', createdAt: second?.createdAt, rotatedAt: null },
    ]);
  });

  // An earlier copy of the settings must not bring back a key rotated out,
  // which may have been rotated out for being compromised.
  it('stays on the active key when the settings name a key it rotated out', async () => {
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });
    await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-2', rootKey });

    const outcome = await applyKasKey(platform, { kasUri: KAS_URI, keyId: 'hybrid-1', rootKey });

    assert.deepEqual(outcome, { status: 'rotated-out', activeKeyId: 'hybrid-2' });
    assert.equal(registry.baseKey?.keyId, 'hybrid-2');
    assert.deepEqual(
      registry.keys.map((key) => [key.keyId, key.status]),
      [
        ['hybrid-1', 'KEY_STATUS_ROTATED'],
        ['hybrid-2', 'KEY_STATUS_ACTIVE'],
      ],
    );
  });
});
