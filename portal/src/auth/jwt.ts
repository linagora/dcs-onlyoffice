import { createHmac, randomBytes, X509Certificate } from 'node:crypto';
import { type KeySigner, publicJwkOf } from '@dcs/pkcs11';

// What authenticates the JWTs the portal sends the provider: its key, or the
// secret it shares with the provider. The algorithm comes from the key or is
// fixed, never from what the provider says.
export interface JwtSigner {
  // The header's members that name the algorithm and, for a key, the key.
  header: Record<string, string>;
  sign(signingInput: Uint8Array): Uint8Array;
}

// A JWT's claims that name its parties, and how long it holds.
export interface JwtTerms {
  clientId: string;
  // The provider's issuer identifier.
  audience: string;
  lifetimeSeconds: number;
}

// Signs with a key of the portal's token. The header gives the identifier of
// the key in the portal's key set and the thumbprint of its certificate, so
// that a provider finds the key by either. The key signs with ECDSA and gives
// r and s concatenated, as JWS carries them (RFC 7518, section 3.4).
export function keyJwtSigner(signer: KeySigner): JwtSigner {
  const { alg, kid, 'x5t#S256': thumbprint } = publicJwkOf(new X509Certificate(signer.certificate));
  return { header: { alg, kid, 'x5t#S256': thumbprint }, sign: (signingInput) => signer.sign(signingInput) };
}

// Authenticates with an HMAC whose key is the shared secret (HS256).
export function secretJwtSigner(secret: string): JwtSigner {
  return { header: { alg: 'HS256' }, sign: (signingInput) => createHmac('sha256', secret).update(signingInput).digest() };
}

// A JWT of that type that the portal issues to the provider, with those
// claims besides the registered ones, which a claim given never replaces.
export function signedJwt(signer: JwtSigner, type: string, { clientId, audience, lifetimeSeconds }: JwtTerms, claims: Record<string, string>): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    ...claims,
    iss: clientId,
    aud: audience,
    jti: randomBytes(16).toString('base64url'),
    iat: now,
    nbf: now,
    exp: now + lifetimeSeconds,
  };
  const signingInput = `${encoded({ ...signer.header, typ: type })}.${encoded(payload)}`;
  const signature = signer.sign(Buffer.from(signingInput, 'ascii'));
  return `${signingInput}.${Buffer.from(signature).toString('base64url')}`;
}

function encoded(value: object): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}
