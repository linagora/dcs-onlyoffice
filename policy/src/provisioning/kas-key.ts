import { generateHybridKeyPair, HYBRID_KEY_ALGORITHM, isWrappedWithRootKey, wrapWithRootKey } from './hybrid-key.ts';
import type { OpentdfPlatform, PlatformKasKey, RotatedKey } from './platform.ts';

export interface KasKeySettings {
  // The KAS address that the platform registers and that envelopes name.
  kasUri: string;
  keyId: string;
  // The key registry's root key, which the KAS unwraps private keys with.
  rootKey: Uint8Array;
}

export interface KasKeyChanges {
  kas: number;
  keys: number;
  baseKey: number;
}

export type KasKeyOutcome =
  // With the key that the settings' key replaced, if any.
  | { status: 'applied'; changes: KasKeyChanges; rotatedOut: RotatedKey | null }
  // The settings name a key that the KAS rotated out: the active key stays.
  | { status: 'rotated-out'; activeKeyId: string | null };

// Makes a hybrid post-quantum key the base key of the KAS: the SDK wraps the
// key of every new envelope for it. A key that exists is never replaced, since
// envelopes name it.
export async function applyKasKey(platform: OpentdfPlatform, settings: KasKeySettings): Promise<KasKeyOutcome> {
  const changes: KasKeyChanges = { kas: 0, keys: 0, baseKey: 0 };
  let kasId = await platform.kasId(settings.kasUri);
  if (kasId === null) {
    kasId = await platform.registerKas(settings.kasUri);
    changes.kas += 1;
  }
  let rotatedOut: RotatedKey | null = null;
  const existing = await platform.kasKey(kasId, settings.keyId);
  if (existing === null) {
    const pair = await generateHybridKeyPair();
    const key = {
      kasId,
      keyId: settings.keyId,
      algorithm: HYBRID_KEY_ALGORITHM,
      publicPem: pair.publicPem,
      wrappedPrivateKey: await wrapWithRootKey(pair.privatePem, settings.rootKey),
    };
    const replaced = await platform.baseKey();
    if (replaced !== null && replaced.kasUri === settings.kasUri) {
      // The base key moves to the new key with the rotation.
      rotatedOut = await platform.rotateKey(replaced.keyId, key);
      changes.baseKey += 1;
    } else {
      await platform.createRootKeyWrappedKey(key);
    }
    changes.keys += 1;
  } else {
    await checkKeptKey(existing, settings.rootKey);
    if (existing.rotated) {
      return { status: 'rotated-out', activeKeyId: (await platform.baseKey())?.keyId ?? null };
    }
  }
  const current = await platform.baseKey();
  if (current?.keyId !== settings.keyId || current.kasUri !== settings.kasUri) {
    await platform.setBaseKey(kasId, settings.keyId);
    changes.baseKey += 1;
  }
  return { status: 'applied', changes, rotatedOut };
}

// A key of the KAS, with the period it sealed for: from its creation to its
// rotation, the registry's last change of a key rotated out, since the job
// changes nothing else on a key.
export interface KasKeyPeriod {
  keyId: string;
  status: 'active' | 'rotated';
  createdAt: string | null;
  rotatedAt: string | null;
}

// Every key the registry holds for the KAS at this address, oldest first.
export async function kasKeyPeriods(platform: OpentdfPlatform, kasUri: string): Promise<KasKeyPeriod[]> {
  const kasId = await platform.kasId(kasUri);
  const keys = kasId === null ? [] : await platform.kasKeys(kasId);
  return keys
    .map(({ keyId, rotated, createdAt, updatedAt }): KasKeyPeriod => ({
      keyId,
      status: rotated ? 'rotated' : 'active',
      createdAt,
      rotatedAt: rotated ? updatedAt : null,
    }))
    .sort((first, second) => (first.createdAt ?? '').localeCompare(second.createdAt ?? ''));
}

// A key from an earlier run must still be a hybrid key that the root key
// unwraps: with another root key, the KAS could not read any envelope.
async function checkKeptKey(key: PlatformKasKey, rootKey: Uint8Array): Promise<void> {
  if (key.algorithm !== HYBRID_KEY_ALGORITHM) {
    throw new Error(`the KAS key ${key.keyId} is ${key.algorithm}, not ${HYBRID_KEY_ALGORITHM}`);
  }
  if (key.wrappedPrivateKey === null || !(await isWrappedWithRootKey(key.wrappedPrivateKey, rootKey))) {
    throw new Error(`the root key does not unwrap the KAS key ${key.keyId}: it is not the root key the key was created with`);
  }
}
