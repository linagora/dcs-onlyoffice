import { randomBytes, X509Certificate } from 'node:crypto';
import { type KeySigner, publicJwkOf } from '@dcs/pkcs11';
import type * as client from 'openid-client';

// How long an assertion holds: long enough to reach the token endpoint, as
// openid-client's own do.
const LIFETIME_SECONDS = 60;
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

function encoded(value: object): string {
  return Buffer.from(JSON.stringify(value), 'utf8').toString('base64url');
}

// The portal's authentication at the provider's token endpoint with an
// assertion that its key signs (private_key_jwt, RFC 7523, section 2.2). The
// assertion's header gives its type, client-authentication+jwt, the
// identifier of the key in the portal's key set, and the thumbprint of the
// key's certificate, so that a provider finds the key by either; its
// audience is the provider's issuer identifier.
export function signedClientAssertion(signer: KeySigner): client.ClientAuth {
  const { alg, kid, 'x5t#S256': thumbprint } = publicJwkOf(new X509Certificate(signer.certificate));
  const header = encoded({ alg, typ: 'client-authentication+jwt', kid, 'x5t#S256': thumbprint });
  return (server, clientMetadata, body) => {
    const now = Math.floor(Date.now() / 1000);
    const payload = encoded({
      iss: clientMetadata.client_id,
      sub: clientMetadata.client_id,
      aud: server.issuer,
      jti: randomBytes(16).toString('base64url'),
      iat: now,
      nbf: now,
      exp: now + LIFETIME_SECONDS,
    });
    const signingInput = `${header}.${payload}`;
    // The key signs with ECDSA and gives r and s concatenated, as JWS
    // carries them (RFC 7518, section 3.4).
    const signature = Buffer.from(signer.sign(Buffer.from(signingInput, 'ascii'))).toString('base64url');
    body.set('client_id', clientMetadata.client_id);
    body.set('client_assertion_type', ASSERTION_TYPE);
    body.set('client_assertion', `${signingInput}.${signature}`);
  };
}
