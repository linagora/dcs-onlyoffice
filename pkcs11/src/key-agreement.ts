import { diffieHellman, generateKeyPairSync, type KeyObject } from 'node:crypto';
import pkcs11js from 'pkcs11js';
import { type EcCurve, ecCurveOf } from './curves.ts';
import { HeldKey } from './held-key.ts';
import { type PublicJwk, publicJwkOf } from './key-set.ts';
import { bufferAttribute, type TokenSettings } from './token.ts';

// A key with which a token agrees on a secret with another party's public
// key, by ECDH on P-256: the certificate, PEM, that says whose key it is, the
// key's curve, and its public key as a key set publishes it for encryption.
// The secret, Z, leaves the token, for the one message whose keys it
// derives: PKCS#11 has no key derivation of JOSE's (RFC 7518, section
// 4.6.2), so the holder derives them itself. The private key never leaves
// the token (ADR 0016).
export interface KeyAgreement {
  certificate: string;
  curve: EcCurve;
  publicJwk: PublicJwk;
  // The secret agreed with that public key, which must be on the key's
  // curve. It throws when the token cannot agree on it.
  agree(publicKey: KeyObject): Uint8Array;
}

// A key in a PKCS#11 token that agrees on a secret with CKM_ECDH1_DERIVE,
// without a key derivation function: the token derives a secret key object
// that holds Z, readable, for that session only, which goes as soon as Z is
// read.
class TokenAgreementKey implements KeyAgreement {
  readonly certificate: string;
  readonly curve: EcCurve;
  readonly publicJwk: PublicJwk;
  readonly #key: HeldKey;

  constructor(settings: TokenSettings, keyLabel: string) {
    this.#key = new HeldKey(settings, keyLabel);
    try {
      const { certificate } = this.#key;
      this.certificate = certificate.toString();
      const curve = ecCurveOf(certificate.publicKey);
      // P-256, the curve of the keys that the job readies, and which the
      // portal's decryption is tested on.
      if (curve?.name !== 'P-256') {
        throw new Error(`The ${settings.holder} decrypts with EC P-256 keys only: the key "${keyLabel}" is on ${curve?.name ?? 'no curve of those'}`);
      }
      this.curve = curve;
      this.publicJwk = publicJwkOf(certificate, 'enc');
      // A key that its certificate does not match would agree on a secret
      // that no sender's matches.
      const probe = generateKeyPairSync('ec', { namedCurve: curve.nodeName });
      const expected = diffieHellman({ privateKey: probe.privateKey, publicKey: certificate.publicKey });
      if (!expected.equals(this.agree(probe.publicKey))) {
        throw new Error(`The certificate the ${settings.holder}'s token keeps beside the key "${keyLabel}" is not that key's`);
      }
    } catch (error) {
      this.#key.close();
      throw error;
    }
  }

  agree(publicKey: KeyObject): Uint8Array {
    const { x, y } = publicKey.export({ format: 'jwk' });
    if (ecCurveOf(publicKey)?.name !== this.curve.name || x === undefined || y === undefined) {
      throw new Error(`The key "${this.#key.label}" agrees on a secret with a public key on ${this.curve.name} only`);
    }
    // The other party's point, uncompressed (SEC 1, section 2.3.3).
    const point = Buffer.concat([Buffer.from([4]), Buffer.from(x, 'base64url'), Buffer.from(y, 'base64url')]);
    const parameter: pkcs11js.ECDH1 = { type: pkcs11js.CK_PARAMS_EC_DH, kdf: pkcs11js.CKD_NULL, publicData: point };
    try {
      return this.#key.use((pkcs11, session, key) => {
        const secret = pkcs11.C_DeriveKey(session, { mechanism: pkcs11js.CKM_ECDH1_DERIVE, parameter }, key, [
          { type: pkcs11js.CKA_CLASS, value: pkcs11js.CKO_SECRET_KEY },
          { type: pkcs11js.CKA_KEY_TYPE, value: pkcs11js.CKK_GENERIC_SECRET },
          { type: pkcs11js.CKA_VALUE_LEN, value: this.curve.coordinateBytes },
          { type: pkcs11js.CKA_TOKEN, value: false },
          { type: pkcs11js.CKA_SENSITIVE, value: false },
          { type: pkcs11js.CKA_EXTRACTABLE, value: true },
        ]);
        try {
          return bufferAttribute(pkcs11, session, secret, pkcs11js.CKA_VALUE);
        } finally {
          pkcs11.C_DestroyObject(session, secret);
        }
      });
    } catch (error) {
      throw new Error(this.#key.failureMessage('agree on a secret', error), { cause: error });
    }
  }
}

// The key agreement whose key the token keeps under that label, with the
// certificate kept beside it. It throws when the token cannot be opened,
// holds no such key or certificate, holds a certificate of another key, a key
// that cannot derive, or a key on a curve other than P-256.
export function tokenKeyAgreement(settings: TokenSettings, keyLabel: string): KeyAgreement {
  return new TokenAgreementKey(settings, keyLabel);
}
