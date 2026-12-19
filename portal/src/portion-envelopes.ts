import JSZip from 'jszip';
import { customXmlParts } from './binding.ts';
import { PORTION_NAMESPACE, portionIdOf } from './document-labels.ts';

// The envelopes that a stored file's portion parts hold, and the KAS keys
// they are sealed for: what a KAS key protects in a stored file, or in the
// file that a sealed copy seals.

// Where a ZTDF object keeps its manifest.
const MANIFEST = '0.manifest.json';

// An envelope, base64 as its portion's part holds it, with that portion's id.
export interface PortionEnvelope {
  portionId: string;
  envelope: string;
}

// Every envelope of the file, even in a part that a later part of the same
// portion replaced: the file still holds it.
export async function portionEnvelopesIn(file: Uint8Array): Promise<PortionEnvelope[]> {
  const envelopes: PortionEnvelope[] = [];
  for (const { document } of await customXmlParts(await JSZip.loadAsync(file))) {
    const portionId = portionIdOf(document);
    if (portionId === null) {
      continue;
    }
    for (const content of Array.from(document.documentElement?.getElementsByTagNameNS(PORTION_NAMESPACE, 'content') ?? [])) {
      if (content.getAttribute('encoding') === 'ztdf') {
        envelopes.push({ portionId, envelope: content.textContent ?? '' });
      }
    }
  }
  return envelopes;
}

// The identifiers of the KAS keys that an envelope's key access objects name;
// throws for an envelope whose manifest cannot be read.
export async function kasKeysOf(envelope: string): Promise<string[]> {
  const archive = await JSZip.loadAsync(Buffer.from(envelope, 'base64'));
  const manifest: unknown = JSON.parse((await archive.file(MANIFEST)?.async('string')) ?? 'null');
  const keyAccess = member(member(manifest, 'encryptionInformation'), 'keyAccess');
  if (!Array.isArray(keyAccess)) {
    throw new Error('The envelope holds no manifest with key access objects');
  }
  return keyAccess.map((access: unknown) => member(access, 'kid')).filter((kid) => typeof kid === 'string');
}

function member(value: unknown, name: string): unknown {
  return typeof value === 'object' && value !== null && name in value ? (value as Record<string, unknown>)[name] : null; // SAFETY: object checked
}
