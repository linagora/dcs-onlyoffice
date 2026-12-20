import { publicKeySet, type PublicKeySet } from './key-set.ts';
import type { TokenSettings } from './token.ts';

// The labels of the portal's keys in its token (ADR 0015, ADR 0016), which the
// job that readies the token and the portal read alike: the key that signs
// the portal's client assertions, and those it publishes beside, the next
// key before a change of key, the previous one after it; and the key that
// decrypts the ID tokens that providers encrypt to the portal, which the
// portal publishes for encryption, and those that still decrypt after a
// change of key, which it no longer publishes.
export interface PortalKeyLabels {
  assertionKey: string;
  publishedAssertionKeys: string[];
  decryptionKey: string;
  previousDecryptionKeys: string[];
}

// The labels that the settings give: CLIENT_ASSERTION_KEY_LABEL, portal-client
// unless set, CLIENT_ASSERTION_PUBLISHED_KEY_LABELS, TOKEN_DECRYPTION_KEY_LABEL,
// portal-decryption unless set, and TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS; the
// lists separate labels with blanks. It throws when a label serves both uses,
// to sign and to decrypt.
export function portalKeyLabelsFrom(environment: NodeJS.ProcessEnv): PortalKeyLabels {
  const assertionKey = environment.CLIENT_ASSERTION_KEY_LABEL || 'portal-client';
  const decryptionKey = environment.TOKEN_DECRYPTION_KEY_LABEL || 'portal-decryption';
  const labels: PortalKeyLabels = {
    assertionKey,
    publishedAssertionKeys: labelsBesides(environment.CLIENT_ASSERTION_PUBLISHED_KEY_LABELS, assertionKey),
    decryptionKey,
    previousDecryptionKeys: labelsBesides(environment.TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS, decryptionKey),
  };
  const signing = [labels.assertionKey, ...labels.publishedAssertionKeys];
  const shared = [labels.decryptionKey, ...labels.previousDecryptionKeys].find((label) => signing.includes(label));
  if (shared !== undefined) {
    throw new Error(
      `The portal's settings name the key "${shared}" both to sign its client assertions (CLIENT_ASSERTION_KEY_LABEL, CLIENT_ASSERTION_PUBLISHED_KEY_LABELS) and to decrypt ID tokens (TOKEN_DECRYPTION_KEY_LABEL, TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS): give each use a key of its own`,
    );
  }
  return labels;
}

// The labels that a setting names, separated with blanks, but that one.
function labelsBesides(setting: string | undefined, label: string): string[] {
  return (setting ?? '').split(/\s+/).filter((named) => named !== '' && named !== label);
}

// The public key set that the portal publishes, at its jwks_uri and for the
// identity provider that takes it instead: the keys that verify its client
// assertions, the one it signs with first, then the key that providers
// encrypt to. It throws when the token holds no certificate for one of them,
// or when the key to encrypt to is one of those that verify, whatever their
// labels.
export function portalKeySet(settings: TokenSettings, labels: PortalKeyLabels): PublicKeySet {
  const signing = publicKeySet(settings, [labels.assertionKey, ...labels.publishedAssertionKeys]).keys;
  const encryption = publicKeySet(settings, [labels.decryptionKey], 'enc').keys;
  if (encryption.some(({ kid }) => signing.some((key) => key.kid === kid))) {
    throw new Error(`The portal's token holds, under "${labels.decryptionKey}", a key that the portal signs its client assertions with: give each use a key of its own`);
  }
  return { keys: [...signing, ...encryption] };
}
