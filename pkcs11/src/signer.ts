import { createHash, randomBytes, verify } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import { ecCurveOf, type SigningHash } from './curves.ts';
import { HeldKey } from './held-key.ts';
import type { TokenSettings } from './token.ts';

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

// A key in a PKCS#11 token. It signs the digest that its key's curve pairs
// with. A token that cannot sign, out of reach even in a new session, fails
// the signature with SignerUnavailable.
class TokenKey implements KeySigner {
  readonly certificate: string;
  readonly #key: HeldKey;
  readonly #hash: SigningHash;

  constructor(settings: TokenSettings, keyLabel: string) {
    this.#key = new HeldKey(settings, keyLabel);
    try {
      const { certificate } = this.#key;
      this.certificate = certificate.toString();
      const curve = ecCurveOf(certificate.publicKey);
      if (curve === null) {
        throw new Error(`The ${settings.holder} signs with EC P-256, P-384 or P-521 keys only`);
      }
      this.#hash = curve.hash;
      // A key that its certificate does not match would sign what every
      // reader takes for altered.
      const probe = randomBytes(32);
      if (!verify(this.#hash, probe, { key: certificate.publicKey, dsaEncoding: 'ieee-p1363' }, this.sign(probe))) {
        throw new Error(`The certificate the ${settings.holder}'s token keeps beside the key "${keyLabel}" is not that key's`);
      }
    } catch (error) {
      this.#key.close();
      throw error;
    }
  }

  sign(data: Uint8Array): Uint8Array {
    const digest = createHash(this.#hash).update(data).digest();
    try {
      // The token signs the digest: CKM_ECDSA gives r and s concatenated.
      return this.#key.use((pkcs11, session, key) => {
        pkcs11.C_SignInit(session, { mechanism: pkcs11js.CKM_ECDSA }, key);
        return pkcs11.C_Sign(session, digest, Buffer.alloc(132));
      });
    } catch (error) {
      throw new SignerUnavailable(this.#key.failureMessage('sign', error), { cause: error });
    }
  }
}

// The signer whose key the token keeps under that label, with the
// certificate kept beside it. It throws when the token cannot be opened, holds
// no such key or certificate, holds a certificate of another key, or a key
// on a curve other than P-256, P-384 and P-521.
export function tokenSigner(settings: TokenSettings, keyLabel: string): KeySigner {
  return new TokenKey(settings, keyLabel);
}
