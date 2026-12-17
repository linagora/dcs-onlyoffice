import { X509Certificate } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import type { Handle } from 'pkcs11js';

// The label authority keeps its keys in a PKCS#11 token, never in a setting:
// a hardware security module or a smart card in production, SoftHSM for the
// demo. The token generates each key, keeps it, and signs with it; beside it,
// under the same label, it keeps the certificate that says whose key it is
// (ADR 0012). This module reaches the token, for the policy service, which
// signs with its keys, and for the job that readies it.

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

// Where the label authority's token is: the PKCS#11 library that reaches it,
// the label of the token, which designates the slot that holds it whatever
// number the slot has, and the PIN of its user.
export interface TokenSettings {
  module: string;
  tokenLabel: string;
  pin: string;
}

// The token and the keys that the settings name: PKCS11_MODULE,
// PKCS11_TOKEN_LABEL, PKCS11_PIN, then BINDING_SIGNING_KEY_LABEL and
// BOUND_LABEL_SIGNING_KEY_LABEL, which are binding-signer and
// bound-label-signer unless set, and must name two keys.
export function labelAuthorityKeys(environment: NodeJS.ProcessEnv): { token: TokenSettings; keyLabels: KeyLabels } {
  const required = (name: string): string => {
    const value = environment[name] ?? '';
    if (value === '') {
      throw new Error(`${name} must be set`);
    }
    return value;
  };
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
  return {
    token: { module: required('PKCS11_MODULE'), tokenLabel: required('PKCS11_TOKEN_LABEL'), pin: required('PKCS11_PIN') },
    keyLabels,
  };
}

function isPkcs11Error(error: unknown, code: number): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

// The PKCS#11 library at that path, ready to use.
export function loaded(module: string): pkcs11js.PKCS11 {
  const pkcs11 = new pkcs11js.PKCS11();
  pkcs11.load(module);
  try {
    pkcs11.C_Initialize();
  } catch (error) {
    // Another key of this process opened the library first.
    if (!isPkcs11Error(error, pkcs11js.CKR_CRYPTOKI_ALREADY_INITIALIZED)) {
      throw error;
    }
  }
  return pkcs11;
}

// The slot of the token with that label, null when no token has it. PKCS#11
// pads a token's label with blanks, some libraries with NUL bytes. Two tokens
// with the same label would leave the choice of key to the order of their
// slots.
export function slotOf(pkcs11: pkcs11js.PKCS11, tokenLabel: string): Handle | null {
  const slots = pkcs11.C_GetSlotList(true).filter((slot) => pkcs11.C_GetTokenInfo(slot).label.replace(/[ \0]+$/, '') === tokenLabel);
  if (slots.length > 1) {
    throw new Error(`Several tokens are labelled "${tokenLabel}": give each token a label of its own`);
  }
  return slots[0] ?? null;
}

// A session with the token in that slot, logged in as its user.
export function loggedIn(pkcs11: pkcs11js.PKCS11, slot: Handle, pin: string, flags: number): Handle {
  const session = pkcs11.C_OpenSession(slot, pkcs11js.CKF_SERIAL_SESSION | flags);
  try {
    pkcs11.C_Login(session, pkcs11js.CKU_USER, pin);
  } catch (error) {
    // Logging in holds for every session of the process: another one did.
    if (!isPkcs11Error(error, pkcs11js.CKR_USER_ALREADY_LOGGED_IN)) {
      closeSession(pkcs11, session);
      throw error;
    }
  }
  return session;
}

export function closeSession(pkcs11: pkcs11js.PKCS11, session: Handle): void {
  try {
    pkcs11.C_CloseSession(session);
  } catch {
    // A session the token dropped has nothing left to close.
  }
}

// The one object of a class with that label, null when there is none.
export function objectLabelled(pkcs11: pkcs11js.PKCS11, session: Handle, objectClass: number, label: string): Handle | null {
  pkcs11.C_FindObjectsInit(session, [
    { type: pkcs11js.CKA_CLASS, value: objectClass },
    { type: pkcs11js.CKA_LABEL, value: label },
  ]);
  let found: Handle[];
  try {
    found = pkcs11.C_FindObjects(session, 2);
  } finally {
    pkcs11.C_FindObjectsFinal(session);
  }
  if (found.length > 1) {
    throw new Error(`The token holds several objects of the same class labelled "${label}"`);
  }
  return found[0] ?? null;
}

export function bufferAttribute(pkcs11: pkcs11js.PKCS11, session: Handle, object: Handle, type: number): Buffer {
  const [attribute] = pkcs11.C_GetAttributeValue(session, object, [{ type }]);
  const value = attribute?.value;
  if (!Buffer.isBuffer(value)) {
    throw new Error('The token gave no value for an attribute it must hold');
  }
  return value;
}

// The certificate the token keeps under that label, null when it keeps none.
export function certificateLabelled(pkcs11: pkcs11js.PKCS11, session: Handle, label: string): { handle: Handle; certificate: X509Certificate } | null {
  const handle = objectLabelled(pkcs11, session, pkcs11js.CKO_CERTIFICATE, label);
  return handle === null ? null : { handle, certificate: new X509Certificate(bufferAttribute(pkcs11, session, handle, pkcs11js.CKA_VALUE)) };
}

// Every certificate the token that the settings name keeps, as PEM: those of
// the label authority's keys, and those of the authorities that certify
// them, now and before. Certification paths go through them.
export function certificatesInToken(settings: TokenSettings): string[] {
  const pkcs11 = loaded(settings.module);
  const slot = slotOf(pkcs11, settings.tokenLabel);
  if (slot === null) {
    throw new Error(`The label authority's token "${settings.tokenLabel}" could not be opened: no token is labelled "${settings.tokenLabel}" in ${settings.module}`);
  }
  const session = loggedIn(pkcs11, slot, settings.pin, 0);
  try {
    return certificatesKept(pkcs11, session).map((certificate) => certificate.toString());
  } finally {
    closeSession(pkcs11, session);
  }
}

// Every certificate the token keeps, whatever its label; one that does not
// read as a certificate is left out.
export function certificatesKept(pkcs11: pkcs11js.PKCS11, session: Handle): X509Certificate[] {
  pkcs11.C_FindObjectsInit(session, [{ type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_CERTIFICATE }]);
  const handles: Handle[] = [];
  try {
    for (let found = pkcs11.C_FindObjects(session, 16); found.length > 0; found = pkcs11.C_FindObjects(session, 16)) {
      handles.push(...found);
    }
  } finally {
    pkcs11.C_FindObjectsFinal(session);
  }
  return handles.flatMap((handle) => {
    try {
      return [new X509Certificate(bufferAttribute(pkcs11, session, handle, pkcs11js.CKA_VALUE))];
    } catch {
      return [];
    }
  });
}
