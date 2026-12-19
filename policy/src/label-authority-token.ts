import { type TokenSettings, tokenSettingsFrom } from '@dcs/pkcs11';

// The label authority keeps its keys in a PKCS#11 token, never in a setting
// (ADR 0012): the policy service signs with them, and a job readies the
// token.

// The labels of the label authority's two keys, unless the settings name
// others: the EC P-384 key that signs document label bindings, and the EC
// P-256 key that signs bound labels (ADR 0013).
const DEFAULT_BINDING_KEY_LABEL = 'binding-signer';
const DEFAULT_BOUND_LABEL_KEY_LABEL = 'bound-label-signer';

// The labels under which the token keeps the label authority's two keys.
export interface KeyLabels {
  binding: string;
  boundLabel: string;
}

// The token and the keys that the settings name: PKCS11_MODULE,
// PKCS11_TOKEN_LABEL, PKCS11_PIN, then BINDING_SIGNING_KEY_LABEL and
// BOUND_LABEL_SIGNING_KEY_LABEL, which are binding-signer and
// bound-label-signer unless set, and must name two keys.
export function labelAuthorityKeys(environment: NodeJS.ProcessEnv): { token: TokenSettings; keyLabels: KeyLabels } {
  const labelOr = (name: string, fallback: string): string => {
    const value = environment[name] ?? '';
    return value === '' ? fallback : value;
  };
  const keyLabels = {
    binding: labelOr('BINDING_SIGNING_KEY_LABEL', DEFAULT_BINDING_KEY_LABEL),
    boundLabel: labelOr('BOUND_LABEL_SIGNING_KEY_LABEL', DEFAULT_BOUND_LABEL_KEY_LABEL),
  };
  if (keyLabels.binding === keyLabels.boundLabel) {
    throw new Error(`BINDING_SIGNING_KEY_LABEL and BOUND_LABEL_SIGNING_KEY_LABEL must name two keys: both name "${keyLabels.binding}"`);
  }
  return { token: tokenSettingsFrom(environment, 'label authority'), keyLabels };
}
