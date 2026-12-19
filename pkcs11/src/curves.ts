import type { KeyObject } from 'node:crypto';

// The digest that a key signs over with ECDSA.
export type SigningHash = 'sha256' | 'sha384' | 'sha512';

// A curve of the EC keys that tokens keep: its name, as JWK and people give
// it (RFC 7518, section 6.2.1.1), and as Node does; the bytes of each
// coordinate of its points, which is also the length of the secret that two
// keys on it agree with ECDH; the digest that ECDSA pairs with it; and the
// JWS algorithm of ECDSA on it (RFC 7518, section 3.4).
export interface EcCurve {
  name: 'P-256' | 'P-384' | 'P-521';
  nodeName: string;
  coordinateBytes: 32 | 48 | 66;
  hash: SigningHash;
  jwsAlgorithm: 'ES256' | 'ES384' | 'ES512';
}

const EC_CURVES: readonly EcCurve[] = [
  { name: 'P-256', nodeName: 'prime256v1', coordinateBytes: 32, hash: 'sha256', jwsAlgorithm: 'ES256' },
  { name: 'P-384', nodeName: 'secp384r1', coordinateBytes: 48, hash: 'sha384', jwsAlgorithm: 'ES384' },
  { name: 'P-521', nodeName: 'secp521r1', coordinateBytes: 66, hash: 'sha512', jwsAlgorithm: 'ES512' },
];

// The curve of a key, null for a key on another curve, or for one that is
// no EC key.
export function ecCurveOf(key: KeyObject): EcCurve | null {
  const nodeName = key.asymmetricKeyType === 'ec' ? key.asymmetricKeyDetails?.namedCurve : undefined;
  return EC_CURVES.find((curve) => curve.nodeName === nodeName) ?? null;
}
