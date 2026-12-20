import { X509Certificate } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import type { Handle } from 'pkcs11js';

// The platform keeps its private keys in PKCS#11 tokens, never in a setting:
// a hardware security module or a smart card in production, SoftHSM for the
// demo. A token generates each key, keeps it, and signs with it; beside it,
// under the same label, it keeps the certificate that says whose key it is:
// the label authority's token (ADR 0012) and the portal's (ADR 0015). This
// module reaches a token, for the services that sign with its keys, and for
// the jobs that ready it.

// Who keeps their keys in a token, as messages name them.
export type TokenHolder = 'label authority' | 'portal' | 'mission authority' | 'endorsing authority';

// Where a token is: the PKCS#11 library that reaches it, the label of the
// token, which designates the slot that holds it whatever number the slot
// has, and the PIN of its user; and who keeps their keys in it.
export interface TokenSettings {
  module: string;
  tokenLabel: string;
  pin: string;
  holder: TokenHolder;
}

// The token that the settings name: PKCS11_MODULE, PKCS11_TOKEN_LABEL and
// PKCS11_PIN, which must all be set.
export function tokenSettingsFrom(environment: NodeJS.ProcessEnv, holder: TokenHolder): TokenSettings {
  const required = (name: string): string => {
    const value = environment[name] ?? '';
    if (value === '') {
      throw new Error(`${name} must be set`);
    }
    return value;
  };
  return { module: required('PKCS11_MODULE'), tokenLabel: required('PKCS11_TOKEN_LABEL'), pin: required('PKCS11_PIN'), holder };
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

// What `use` makes of a session with the token that the settings name,
// logged in as its user, which closes afterwards.
export function withSession<T>(settings: TokenSettings, use: (pkcs11: pkcs11js.PKCS11, session: Handle) => T): T {
  const pkcs11 = loaded(settings.module);
  const slot = slotOf(pkcs11, settings.tokenLabel);
  if (slot === null) {
    throw new Error(`The ${settings.holder}'s token "${settings.tokenLabel}" could not be opened: no token is labelled "${settings.tokenLabel}" in ${settings.module}`);
  }
  const session = loggedIn(pkcs11, slot, settings.pin, 0);
  try {
    return use(pkcs11, session);
  } finally {
    closeSession(pkcs11, session);
  }
}

// Every certificate the token that the settings name keeps, as PEM: those of
// its holder's keys, and those of the authorities that certify them, now and
// before. Certification paths go through them.
export function certificatesInToken(settings: TokenSettings): string[] {
  return withSession(settings, (pkcs11, session) => certificatesKept(pkcs11, session).map((certificate) => certificate.toString()));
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
