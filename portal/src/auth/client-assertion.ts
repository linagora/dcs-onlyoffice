import type * as client from 'openid-client';
import { type JwtSigner, signedJwt } from './jwt.ts';

// How long an assertion holds: long enough to reach the token endpoint, as
// openid-client's own do.
const LIFETIME_SECONDS = 60;
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';

// The portal's authentication at the provider's token endpoint with an
// assertion that its key signs (private_key_jwt, RFC 7523, section 2.2), or
// that the shared secret authenticates (client_secret_jwt), of the type
// client-authentication+jwt either way, so that no other JWT of the portal
// passes for one; its audience is the provider's issuer identifier.
export function signedClientAssertion(signer: JwtSigner): client.ClientAuth {
  return (server, { client_id: clientId }, body) => {
    const terms = { clientId, audience: server.issuer, lifetimeSeconds: LIFETIME_SECONDS };
    body.set('client_id', clientId);
    body.set('client_assertion_type', ASSERTION_TYPE);
    body.set('client_assertion', signedJwt(signer, 'client-authentication+jwt', terms, { sub: clientId }));
  };
}
