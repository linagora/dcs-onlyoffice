import { decodeJwt, errors } from 'jose';
import * as client from 'openid-client';
import type { SessionTokens, UserIdentity } from './sessions.ts';

// How the portal authenticates at the provider's token endpoint, under the
// names of OpenID Connect's client metadata.
export type TokenEndpointAuthMethod = 'client_secret_basic' | 'client_secret_post';

export const TOKEN_ENDPOINT_AUTH_METHODS: readonly TokenEndpointAuthMethod[] = ['client_secret_basic', 'client_secret_post'];

export function isTokenEndpointAuthMethod(value: unknown): value is TokenEndpointAuthMethod {
  const methods: readonly unknown[] = TOKEN_ENDPOINT_AUTH_METHODS;
  return methods.includes(value);
}

export interface OidcSettings {
  issuer: string;
  clientId: string;
  clientSecret: string;
  // HTTP Basic carries the client ID and secret form-encoded, as RFC 6749
  // asks, which some providers do not decode: those take them in the request
  // body instead.
  tokenEndpointAuthMethod: TokenEndpointAuthMethod;
  scopes: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
  // The group of the groups claim whose members are administrators.
  administratorsGroup: string;
}

// What the callback of an authorization request is checked against.
export interface AuthorizationChecks {
  state: string;
  codeVerifier: string;
  nonce: string;
}

export interface AuthorizationRequest {
  url: URL;
  checks: AuthorizationChecks;
}

export interface SignInResult {
  user: UserIdentity;
  tokens: SessionTokens;
}

export class OidcClient {
  #settings: OidcSettings;
  #configuration: Promise<client.Configuration> | null = null;

  constructor(settings: OidcSettings) {
    this.#settings = settings;
  }

  async startAuthorization(): Promise<AuthorizationRequest> {
    const configuration = await this.#getConfiguration();
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const url = client.buildAuthorizationUrl(configuration, {
      redirect_uri: this.#settings.redirectUri,
      scope: this.#settings.scopes,
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: 'S256',
      state,
      nonce,
    });
    return { url, checks: { state, codeVerifier, nonce } };
  }

  async completeAuthorization(callbackUrl: URL, checks: AuthorizationChecks): Promise<SignInResult> {
    const configuration = await this.#getConfiguration();
    const tokens = await client.authorizationCodeGrant(configuration, callbackUrl, {
      pkceCodeVerifier: checks.codeVerifier,
      expectedState: checks.state,
      expectedNonce: checks.nonce,
      idTokenExpected: true,
    });
    const idClaims = tokens.claims();
    if (idClaims === undefined) {
      throw new Error('The IdP returned no ID token');
    }
    const userInfo = await client.fetchUserInfo(configuration, tokens.access_token, idClaims.sub);
    const claims: Record<string, unknown> = { ...idClaims, ...userInfo };
    return {
      user: toUserIdentity(idClaims.sub, claims, this.#settings.administratorsGroup),
      tokens: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        idToken: tokens.id_token ?? null,
        accessTokenExpiresAt: expiryOf(tokens.access_token, tokens.expires_in),
      },
    };
  }

  // The IdP may leave out the refresh token or the ID token when it does not
  // renew them: the previous ones then stay valid.
  async refreshTokens(refreshToken: string, idToken: string | null): Promise<SessionTokens> {
    const configuration = await this.#getConfiguration();
    const tokens = await client.refreshTokenGrant(configuration, refreshToken);
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? refreshToken,
      idToken: tokens.id_token ?? idToken,
      accessTokenExpiresAt: expiryOf(tokens.access_token, tokens.expires_in),
    };
  }

  async endSessionUrl(idToken: string | null): Promise<URL> {
    const configuration = await this.#getConfiguration();
    const parameters: Record<string, string> = { post_logout_redirect_uri: this.#settings.postLogoutRedirectUri };
    if (idToken !== null) {
      parameters.id_token_hint = idToken;
    }
    return client.buildEndSessionUrl(configuration, parameters);
  }

  // Discovery happens on first use and is retried after a failure, so the
  // portal can start before the IdP is reachable.
  async #getConfiguration(): Promise<client.Configuration> {
    if (this.#configuration === null) {
      const discovery = client.discovery(
        new URL(this.#settings.issuer),
        this.#settings.clientId,
        undefined,
        clientAuthentication(this.#settings.tokenEndpointAuthMethod, this.#settings.clientSecret),
      );
      discovery.catch(() => {
        this.#configuration = null;
      });
      this.#configuration = discovery;
    }
    return this.#configuration;
  }
}

function clientAuthentication(method: TokenEndpointAuthMethod, clientSecret: string): client.ClientAuth {
  switch (method) {
    case 'client_secret_basic':
      return client.ClientSecretBasic(clientSecret);
    case 'client_secret_post':
      return client.ClientSecretPost(clientSecret);
  }
}

// When the IdP does not say how long an access token lasts, the token's own
// expiry does, if it is a JWT, as the hosted mode requires.
function expiryOf(accessToken: string, expiresIn: number | undefined): number | null {
  if (expiresIn !== undefined) {
    return Date.now() + expiresIn * 1000;
  }
  try {
    const { exp } = decodeJwt(accessToken);
    return exp === undefined ? null : exp * 1000;
  } catch (error: unknown) {
    if (error instanceof errors.JWTInvalid) {
      return null;
    }
    throw error;
  }
}

function toUserIdentity(subject: string, claims: Record<string, unknown>, administratorsGroup: string): UserIdentity {
  const username = stringClaim(claims, 'preferred_username');
  const email = stringClaim(claims, 'email');
  const groups = groupsClaim(claims.groups);
  return {
    id: subject,
    name: stringClaim(claims, 'name') ?? username ?? email ?? subject,
    email,
    username,
    groups,
    administrator: groups.includes(administratorsGroup),
  };
}

// The local IdP releases groups as a JSON array; some LemonLDAP::NG setups
// release a string holding that array, or a separated list.
function groupsClaim(value: unknown): string[] {
  if (Array.isArray(value)) {
    return value.filter((group): group is string => typeof group === 'string' && group !== '');
  }
  if (typeof value !== 'string') {
    return [];
  }
  const text = value.trim();
  if (text.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(text);
      return groupsClaim(Array.isArray(parsed) ? parsed : []);
    } catch (error: unknown) {
      if (error instanceof SyntaxError) {
        return [];
      }
      throw error;
    }
  }
  return text.split(/[;,]\s*/).filter((group) => group !== '');
}

function stringClaim(claims: Record<string, unknown>, name: string): string | null {
  const value = claims[name];
  return typeof value === 'string' && value !== '' ? value : null;
}
