import { type JwtSigner, signedJwt } from './jwt.ts';
import { PENDING_SIGN_IN_LIFETIME_MS } from './sessions.ts';

// How long a signed authorization request holds: as long as the portal awaits
// the person's return, after which it refuses the sign-in anyway. A minute, as
// an assertion holds, would be too short: a provider may verify the request
// only once the person has typed their password, which can take them minutes.
// LemonLDAP::NG 2.24 does so; its core then checks no expiry, but its OIDCJar
// plugin, when loaded, does.
const LIFETIME_SECONDS = PENDING_SIGN_IN_LIFETIME_MS / 1000;

export type AuthorizationParameters = Record<string, string> & { client_id: string; response_type: string; scope: string };

// The parameters of an authorization request, which travels through the
// person's browser, in a JWS that the browser cannot change: the request
// parameter (OpenID Connect Core, section 6.1; RFC 9101). Outside it stay
// only the parameters that OpenID Connect requires there too: the client ID,
// the response type and the scope. The JWS names the portal as its issuer and
// never as its subject, so that nobody who reads it on its way can have it
// taken for a client assertion (RFC 9101, section 10.8).
export function signedRequestParameters(signer: JwtSigner, issuer: string, parameters: AuthorizationParameters): Record<string, string> {
  const { client_id, response_type, scope } = parameters;
  const terms = { clientId: client_id, audience: issuer, lifetimeSeconds: LIFETIME_SECONDS };
  return { client_id, response_type, scope, request: signedJwt(signer, 'oauth-authz-req+jwt', terms, parameters) };
}
