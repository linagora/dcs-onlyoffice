import type { X509Certificate } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import type { Handle } from 'pkcs11js';
import { certificateLabelled, closeSession, loaded, loggedIn, objectLabelled, slotOf, type TokenSettings } from './token.ts';

// A private key that a token keeps under a label, with the certificate kept
// beside it, reached through a session that it keeps open. Some tokens drop
// a session they keep idle: an operation that fails opens a new session and
// tries once more.
export class HeldKey {
  readonly certificate: X509Certificate;
  readonly settings: TokenSettings;
  readonly label: string;
  readonly #pkcs11: pkcs11js.PKCS11;
  #opened: { session: Handle; key: Handle } | null = null;

  // It throws when the token cannot be opened, or holds no such key or no
  // certificate beside it.
  constructor(settings: TokenSettings, label: string) {
    this.settings = settings;
    this.label = label;
    this.#pkcs11 = loaded(settings.module);
    let session: Handle;
    try {
      ({ session } = this.#open());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The ${settings.holder}'s token "${settings.tokenLabel}" could not be opened: ${reason}`, { cause: error });
    }
    try {
      const found = certificateLabelled(this.#pkcs11, session, label);
      if (found === null) {
        throw new Error(`The ${settings.holder}'s token holds no certificate for the key "${label}": store it in the token beside the key, under the same label`);
      }
      this.certificate = found.certificate;
    } catch (error) {
      this.close();
      throw error;
    }
  }

  // What the operation makes of the key, in a session with the token: in a
  // new session when the first try fails. It throws what the second try
  // throws.
  use<T>(operation: (pkcs11: pkcs11js.PKCS11, session: Handle, key: Handle) => T): T {
    try {
      const { session, key } = this.#opened ?? this.#open();
      return operation(this.#pkcs11, session, key);
    } catch {
      // The token may have dropped the session.
      this.close();
    }
    try {
      const { session, key } = this.#opened ?? this.#open();
      return operation(this.#pkcs11, session, key);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  // What a failure to do that with the key says, with the reason.
  failureMessage(action: string, error: unknown): string {
    const reason = error instanceof Error ? error.message : String(error);
    return `The ${this.settings.holder}'s token "${this.settings.tokenLabel}" could not ${action} with the key "${this.label}": ${reason}`;
  }

  close(): void {
    if (this.#opened !== null) {
      closeSession(this.#pkcs11, this.#opened.session);
      this.#opened = null;
    }
  }

  #open(): { session: Handle; key: Handle } {
    const { module, tokenLabel, pin } = this.settings;
    const slot = slotOf(this.#pkcs11, tokenLabel);
    if (slot === null) {
      throw new Error(`no token is labelled "${tokenLabel}" in ${module}`);
    }
    const session = loggedIn(this.#pkcs11, slot, pin, 0);
    try {
      const key = objectLabelled(this.#pkcs11, session, pkcs11js.CKO_PRIVATE_KEY, this.label);
      if (key === null) {
        throw new Error(`it holds no private key labelled "${this.label}"`);
      }
      this.#opened = { session, key };
      return this.#opened;
    } catch (error) {
      closeSession(this.#pkcs11, session);
      throw error;
    }
  }
}
