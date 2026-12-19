import { createHash, type X509Certificate } from 'node:crypto';
import { signingCurveOf } from './curves.ts';
import { certificateLabelled, type TokenSettings, withSession } from './token.ts';

// A public key as a key set publishes it (RFC 7517): an EC key that verifies
// signatures, named by the thumbprint of its members (RFC 7638), with the
// certificate that certifies it and that certificate's SHA-256 thumbprint.
export interface PublicJwk {
  kty: 'EC';
  crv: string;
  x: string;
  y: string;
  use: 'sig';
  alg: string;
  kid: string;
  x5c: string[];
  'x5t#S256': string;
}

export interface PublicKeySet {
  keys: PublicJwk[];
}

// The public key that a certificate certifies, as a key set publishes it.
export function publicJwkOf(certificate: X509Certificate): PublicJwk {
  const curve = signingCurveOf(certificate.publicKey);
  const { x, y } = certificate.publicKey.export({ format: 'jwk' });
  if (curve === null || x === undefined || y === undefined) {
    throw new Error('A key set publishes EC P-256, P-384 or P-521 keys only');
  }
  // The required members of an EC key, in lexicographic order, without
  // blanks (RFC 7638, section 3.2).
  const kid = createHash('sha256').update(JSON.stringify({ crv: curve.name, kty: 'EC', x, y })).digest('base64url');
  return {
    kty: 'EC',
    crv: curve.name,
    x,
    y,
    use: 'sig',
    alg: curve.jwsAlgorithm,
    kid,
    x5c: [certificate.raw.toString('base64')],
    'x5t#S256': createHash('sha256').update(certificate.raw).digest('base64url'),
  };
}

// The public keys of the keys that the token that the settings name keeps
// under those labels, by the certificates it keeps beside them: the key its
// holder signs with, and those it publishes beside, as the next key before a
// change of key and the previous one after it. It throws when the token holds
// no certificate under one of the labels.
export function publicKeySet(settings: TokenSettings, keyLabels: readonly string[]): PublicKeySet {
  return withSession(settings, (pkcs11, session) => ({
    keys: keyLabels.map((label) => {
      const found = certificateLabelled(pkcs11, session, label);
      if (found === null) {
        throw new Error(`The ${settings.holder}'s token holds no certificate for the key "${label}", which it is to publish`);
      }
      return publicJwkOf(found.certificate);
    }),
  }));
}
