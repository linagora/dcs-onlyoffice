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
// lists separate labels with blanks.
export function portalKeyLabelsFrom(environment: NodeJS.ProcessEnv): PortalKeyLabels {
  const assertionKey = environment.CLIENT_ASSERTION_KEY_LABEL || 'portal-client';
  const decryptionKey = environment.TOKEN_DECRYPTION_KEY_LABEL || 'portal-decryption';
  return {
    assertionKey,
    publishedAssertionKeys: labelsBesides(environment.CLIENT_ASSERTION_PUBLISHED_KEY_LABELS, assertionKey),
    decryptionKey,
    previousDecryptionKeys: labelsBesides(environment.TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS, decryptionKey),
  };
}

// The labels that a setting names, separated with blanks, but that one.
function labelsBesides(setting: string | undefined, label: string): string[] {
  return (setting ?? '').split(/\s+/).filter((named) => named !== '' && named !== label);
}

// The public key set that the portal publishes, at its jwks_uri and for the
// identity provider that takes it instead: the keys that verify its client
// assertions, the one it signs with first, then the key that providers
// encrypt to. It throws when the token holds no certificate for one of them.
export function portalKeySet(settings: TokenSettings, labels: PortalKeyLabels): PublicKeySet {
  return {
    keys: [...publicKeySet(settings, [labels.assertionKey, ...labels.publishedAssertionKeys]).keys, ...publicKeySet(settings, [labels.decryptionKey], 'enc').keys],
  };
}
