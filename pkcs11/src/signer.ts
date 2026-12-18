import { createHash, type KeyObject, randomBytes, verify } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import type { Handle } from 'pkcs11js';
import { certificateLabelled, closeSession, loaded, loggedIn, objectLabelled, slotOf, type TokenSettings } from './token.ts';

// A key, with the certificate, as PEM, that says whose key it is. It signs
// with ECDSA over the digest of what it is given that its key's curve pairs
// with, SHA-256 for P-256, SHA-384 for P-384 and SHA-512 for P-521, and gives
// r and s concatenated, as both XML Signature 1.1 (section 6.4.3) and JWS
// (RFC 7518, section 3.4) carry them. It throws SignerUnavailable when its
// key cannot sign.
export interface KeySigner {
  certificate: string;
  sign(data: Uint8Array): Uint8Array;
}

// Why a signer could not sign, as when its token is out of reach.
export class SignerUnavailable extends Error {
  // A request that ends with this error is answered with this status, and a
  // generic message.
  readonly statusCode = 503;
}

type SigningHash = 'sha256' | 'sha384' | 'sha512';

// The digest that each curve pairs with, by the name Node gives the curve.
const HASHES_BY_CURVE: ReadonlyMap<string, SigningHash> = new Map([
  ['prime256v1', 'sha256'],
  ['secp384r1', 'sha384'],
  ['secp521r1', 'sha512'],
]);

// A key in a PKCS#11 token. It signs the digest that its key's curve pairs
// with. Some tokens drop a session they keep idle: a signature that fails
// opens a new session and tries once more. A token that cannot sign then,
// out of reach, fails the signature with SignerUnavailable.
class TokenKey implements KeySigner {
  readonly certificate: string;
  readonly #pkcs11: pkcs11js.PKCS11;
  readonly #settings: TokenSettings;
  readonly #keyLabel: string;
  readonly #hash: SigningHash;
  #opened: { session: Handle; key: Handle } | null = null;

  constructor(settings: TokenSettings, keyLabel: string) {
    this.#settings = settings;
    this.#keyLabel = keyLabel;
    this.#pkcs11 = loaded(settings.module);
    let session: Handle;
    try {
      ({ session } = this.#open());
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      throw new Error(`The ${settings.holder}'s token "${settings.tokenLabel}" could not be opened: ${reason}`, { cause: error });
    }
    try {
      const found = certificateLabelled(this.#pkcs11, session, keyLabel);
      if (found === null) {
        throw new Error(`The ${settings.holder}'s token holds no certificate for the key "${keyLabel}": store it in the token beside the key, under the same label`);
      }
      this.certificate = found.certificate.toString();
      this.#hash = signingHashOf(found.certificate.publicKey, settings.holder);
      // A key that its certificate does not match would sign what every
      // reader takes for altered.
      const probe = randomBytes(32);
      if (!verify(this.#hash, probe, { key: found.certificate.publicKey, dsaEncoding: 'ieee-p1363' }, this.sign(probe))) {
        throw new Error(`The certificate the ${settings.holder}'s token keeps beside the key "${keyLabel}" is not that key's`);
      }
    } catch (error) {
      this.#close();
      throw error;
    }
  }

  sign(data: Uint8Array): Uint8Array {
    const digest = createHash(this.#hash).update(data).digest();
    try {
      return this.#signed(digest);
    } catch {
      // The token may have dropped the session.
      this.#close();
    }
    try {
      return this.#signed(digest);
    } catch (error) {
      this.#close();
      const reason = error instanceof Error ? error.message : String(error);
      throw new SignerUnavailable(`The ${this.#settings.holder}'s token "${this.#settings.tokenLabel}" could not sign with the key "${this.#keyLabel}": ${reason}`, { cause: error });
    }
  }

  // The token signs the digest: CKM_ECDSA gives r and s concatenated.
  #signed(digest: Buffer): Uint8Array {
    const { session, key } = this.#opened ?? this.#open();
    this.#pkcs11.C_SignInit(session, { mechanism: pkcs11js.CKM_ECDSA }, key);
    return this.#pkcs11.C_Sign(session, digest, Buffer.alloc(132));
  }

  #open(): { session: Handle; key: Handle } {
    const { module, tokenLabel, pin } = this.#settings;
    const slot = slotOf(this.#pkcs11, tokenLabel);
    if (slot === null) {
      throw new Error(`no token is labelled "${tokenLabel}" in ${module}`);
    }
    const session = loggedIn(this.#pkcs11, slot, pin, 0);
    try {
      const key = objectLabelled(this.#pkcs11, session, pkcs11js.CKO_PRIVATE_KEY, this.#keyLabel);
      if (key === null) {
        throw new Error(`it holds no private key labelled "${this.#keyLabel}"`);
      }
      this.#opened = { session, key };
      return this.#opened;
    } catch (error) {
      closeSession(this.#pkcs11, session);
      throw error;
    }
  }

  #close(): void {
    if (this.#opened !== null) {
      closeSession(this.#pkcs11, this.#opened.session);
      this.#opened = null;
    }
  }
}

// The digest a key signs over, as its curve pairs them. It throws for any
// other key, which no holder signs with.
function signingHashOf(key: KeyObject, holder: string): SigningHash {
  const curve = key.asymmetricKeyType === 'ec' ? (key.asymmetricKeyDetails?.namedCurve ?? '') : '';
  const hash = HASHES_BY_CURVE.get(curve) ?? null;
  if (hash === null) {
    throw new Error(`The ${holder} signs with EC P-256, P-384 or P-521 keys only`);
  }
  return hash;
}

// The signer whose key the token keeps under that label, with the
// certificate kept beside it. It throws when the token cannot be opened, holds
// no such key or certificate, holds a certificate of another key, or a key
// on a curve other than P-256, P-384 and P-521.
export function tokenSigner(settings: TokenSettings, keyLabel: string): KeySigner {
  return new TokenKey(settings, keyLabel);
}
