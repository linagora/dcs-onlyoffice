import { type KeyAgreement, type PortalKeyLabels, portalKeySet, type PublicKeySet, type TokenSettings, tokenKeyAgreement, tokenSigner } from '@dcs/pkcs11';
import { decodeJwt, errors } from 'jose';
import * as client from 'openid-client';
import { signedClientAssertion } from './client-assertion.ts';
import { decryptedJwe, isCompactJwe } from './jwe.ts';
import { type JwtSigner, keyJwtSigner, secretJwtSigner } from './jwt.ts';
import type { SessionTokens, SubjectIdentifier, UserIdentity } from './sessions.ts';
import { signedRequestParameters } from './signed-request.ts';

// How the portal authenticates at the provider's token endpoint, under the
// names of OpenID Connect's client metadata.
export type TokenEndpointAuthMethod = 'private_key_jwt' | 'client_secret_jwt' | 'client_secret_basic' | 'client_secret_post';

export const TOKEN_ENDPOINT_AUTH_METHODS: readonly TokenEndpointAuthMethod[] = ['private_key_jwt', 'client_secret_jwt', 'client_secret_basic', 'client_secret_post'];

export function isTokenEndpointAuthMethod(value: unknown): value is TokenEndpointAuthMethod {
  const methods: readonly unknown[] = TOKEN_ENDPOINT_AUTH_METHODS;
  return methods.includes(value);
}

// What the portal authenticates with at the token endpoint: an assertion
// that its own key signs, which its token keeps under the labels given,
// beside the keys it publishes too, the next one before a change of key, the
// previous one after it; or a secret it shares with the provider. With
// client_secret_jwt, the secret never travels: it keys the HMAC of an
// assertion. The other two methods send it. HTTP Basic carries the client ID
// and secret form-encoded, as RFC 6749 asks, which some providers do not
// decode: those take them in the request body instead. With its keys, the
// portal also decrypts the ID tokens that a provider encrypts to it: with the
// key it publishes for encryption, and with the previous ones, which it no
// longer publishes, until the ID tokens encrypted to them have expired. What
// makes the portal's assertions can also sign its authorization requests.
export type ClientCredentials =
  | { method: 'private_key_jwt'; token: TokenSettings; keys: PortalKeyLabels; signsRequests: boolean }
  | { method: 'client_secret_jwt'; secret: string; signsRequests: boolean }
  | { method: 'client_secret_basic' | 'client_secret_post'; secret: string };

// The names of the claims that give a person's name, e-mail address, user
// name and groups.
export interface ClaimNames {
  name: string;
  email: string;
  username: string;
  groups: string;
}

// The names that OpenID Connect gives them, and the groups claim of the
// local identity provider.
export const STANDARD_CLAIM_NAMES: ClaimNames = { name: 'name', email: 'email', username: 'preferred_username', groups: 'groups' };

// The URIs by which some providers name them, as WS-Federation's claim types.
export const URI_CLAIM_NAMES: ClaimNames = {
  name: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
  email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
  username: 'http://schemas.xmlsoap.org/claims/CommonName',
  groups: 'http://schemas.xmlsoap.org/claims/Group',
};

export interface OidcSettings {
  issuer: string;
  clientId: string;
  credentials: ClientCredentials;
  scopes: string;
  redirectUri: string;
  postLogoutRedirectUri: string;
  // The group of the groups claim whose members are administrators.
  administratorsGroup: string;
  claimNames: ClaimNames;
  // The resource that the portal asks tokens for (RFC 8707), null for none.
  resource: string | null;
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

// Whether the provider verified the person's e-mail address is null when the
// ID token does not say.
export interface SignInResult {
  user: UserIdentity;
  emailVerified: boolean | null;
  tokens: SessionTokens;
}

// The portal's sign-in client. It decrypts an ID token that the provider
// encrypts to it, then checks the signature of every ID token against the
// keys the provider publishes, rather than trusting TLS alone, and takes the
// person from the ID token, never from UserInfo, which it does not ask for.
export class OidcClient {
  readonly #settings: OidcSettings;
  readonly #clientAuth: client.ClientAuth;
  // What signs the authorization requests, null when nothing does.
  readonly #requestSigner: JwtSigner | null;
  readonly #keySet: PublicKeySet;
  readonly #fetch: client.CustomFetch | null;
  #configuration: Promise<client.Configuration> | null = null;

  // The keys in a token are opened now: a token out of reach stops the
  // portal at its start. The fetch, when given, carries every request to the
  // provider.
  constructor(settings: OidcSettings, fetch: client.CustomFetch | null = null) {
    this.#settings = settings;
    const { clientAuth, requestSigner, keySet, decryptionKeys } = clientAuthentication(settings.credentials);
    this.#clientAuth = clientAuth;
    this.#requestSigner = requestSigner;
    this.#keySet = keySet;
    this.#fetch = decryptionKeys.length === 0 ? fetch : decryptingFetch(decryptionKeys, fetch ?? ((url, options) => globalThis.fetch(url, options)));
  }

  // The public keys of the portal's own keys, which a provider that
  // registers the portal by its key set reads at its jwks_uri: the key it
  // signs with, those it publishes beside, and the key it decrypts with;
  // none when the portal authenticates with a shared secret.
  publishedKeySet(): PublicKeySet {
    return this.#keySet;
  }

  async startAuthorization(): Promise<AuthorizationRequest> {
    const configuration = await this.#getConfiguration();
    const codeVerifier = client.randomPKCECodeVerifier();
    const state = client.randomState();
    const nonce = client.randomNonce();
    const parameters = {
      client_id: this.#settings.clientId,
      response_type: 'code',
      redirect_uri: this.#settings.redirectUri,
      scope: this.#settings.scopes,
      code_challenge: await client.calculatePKCECodeChallenge(codeVerifier),
      code_challenge_method: 'S256',
      state,
      nonce,
      ...this.#resourceParameters(),
    };
    const url = client.buildAuthorizationUrl(
      configuration,
      this.#requestSigner === null ? parameters : signedRequestParameters(this.#requestSigner, configuration.serverMetadata().issuer, parameters),
    );
    return { url, checks: { state, codeVerifier, nonce } };
  }

  async completeAuthorization(callbackUrl: URL, checks: AuthorizationChecks): Promise<SignInResult> {
    const configuration = await this.#getConfiguration();
    const tokens = await client.authorizationCodeGrant(
      configuration,
      callbackUrl,
      {
        pkceCodeVerifier: checks.codeVerifier,
        expectedState: checks.state,
        expectedNonce: checks.nonce,
        idTokenExpected: true,
      },
      this.#resourceParameters(),
    );
    const idClaims = tokens.claims();
    if (idClaims === undefined) {
      throw new Error('The IdP returned no ID token');
    }
    // openid-client has checked that the token's issuer is the provider's.
    return {
      user: toUserIdentity({ issuer: idClaims.iss, subject: idClaims.sub }, idClaims, this.#settings.claimNames, this.#settings.administratorsGroup),
      emailVerified: booleanClaim(idClaims.email_verified),
      tokens: {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token ?? null,
        idToken: logoutHint(tokens, null),
        accessTokenExpiresAt: expiryOf(tokens.access_token, tokens.expires_in),
      },
    };
  }

  // The IdP may leave out the refresh token or the ID token when it does not
  // renew them: the previous ones then stay valid. The ID token given is the
  // one the session keeps as the hint of its logout, null for none.
  async refreshTokens(refreshToken: string, idToken: string | null): Promise<SessionTokens> {
    const configuration = await this.#getConfiguration();
    const tokens = await client.refreshTokenGrant(configuration, refreshToken, this.#resourceParameters());
    return {
      accessToken: tokens.access_token,
      refreshToken: tokens.refresh_token ?? refreshToken,
      idToken: logoutHint(tokens, idToken),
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

  // The resource that the requests name, when the settings give one.
  #resourceParameters(): Record<string, string> {
    return this.#settings.resource === null ? {} : { resource: this.#settings.resource };
  }

  // Discovery happens on first use and is retried after a failure, so the
  // portal can start before the IdP is reachable.
  async #getConfiguration(): Promise<client.Configuration> {
    if (this.#configuration === null) {
      const discovery = client.discovery(new URL(this.#settings.issuer), this.#settings.clientId, undefined, this.#clientAuth, {
        execute: [client.enableNonRepudiationChecks],
        ...(this.#fetch === null ? {} : { [client.customFetch]: this.#fetch }),
      });
      discovery.catch(() => {
        this.#configuration = null;
      });
      this.#configuration = discovery;
    }
    return this.#configuration;
  }
}

// What the portal's credentials give its client.
interface ClientAuthentication {
  clientAuth: client.ClientAuth;
  requestSigner: JwtSigner | null;
  keySet: PublicKeySet;
  // The one the portal publishes first.
  decryptionKeys: KeyAgreement[];
}

function clientAuthentication(credentials: ClientCredentials): ClientAuthentication {
  switch (credentials.method) {
    case 'private_key_jwt': {
      const { token, keys, signsRequests } = credentials;
      const signer = keyJwtSigner(tokenSigner(token, keys.assertionKey));
      return {
        clientAuth: signedClientAssertion(signer),
        requestSigner: signsRequests ? signer : null,
        keySet: portalKeySet(token, keys),
        decryptionKeys: [keys.decryptionKey, ...keys.previousDecryptionKeys].map((label) => tokenKeyAgreement(token, label)),
      };
    }
    case 'client_secret_jwt':
      return {
        clientAuth: signedClientAssertion(secretJwtSigner(credentials.secret)),
        requestSigner: credentials.signsRequests ? secretJwtSigner(credentials.secret) : null,
        keySet: { keys: [] },
        decryptionKeys: [],
      };
    case 'client_secret_basic':
      return { clientAuth: client.ClientSecretBasic(credentials.secret), requestSigner: null, keySet: { keys: [] }, decryptionKeys: [] };
    case 'client_secret_post':
      return { clientAuth: client.ClientSecretPost(credentials.secret), requestSigner: null, keySet: { keys: [] }, decryptionKeys: [] };
  }
}

// The member that the portal adds to a token response whose ID token came
// encrypted, for logoutHint to read.
const CAME_ENCRYPTED = 'dcs_id_token_came_encrypted';

// The ID token that the session keeps for its logout, which sends it to the
// provider in a URL, through the browser: it would then be left, in clear, in
// the browser's history and in the logs on the way. One that the provider
// encrypted, for the portal alone to read, is therefore not kept: the logout
// goes without a hint, and the provider may ask the person to confirm it. The
// previous one stays when the response brings none.
function logoutHint(tokens: client.TokenEndpointResponse, previous: string | null): string | null {
  if (tokens.id_token === undefined) {
    return previous;
  }
  return tokens[CAME_ENCRYPTED] === true ? null : tokens.id_token;
}

// The fetch that carries the requests to the provider, and decrypts the ID
// token of a token response that the provider encrypted to the portal, before
// openid-client checks it as any other: openid-client decrypts with a key it
// holds itself, where the portal's key never leaves its token (ADR 0016). An
// ID token that does not decrypt fails the request, with the reason as the
// cause, which the log joins to the failure.
function decryptingFetch(keys: readonly KeyAgreement[], fetch: client.CustomFetch): client.CustomFetch {
  return async (url, options) => {
    const response = await fetch(url, options);
    const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase();
    if (options.method !== 'POST' || !response.ok || type !== 'application/json') {
      return response;
    }
    let body: unknown;
    try {
      body = await response.clone().json();
    } catch (error) {
      // openid-client says what is wrong with a body that is not JSON.
      if (error instanceof SyntaxError) {
        return response;
      }
      throw error;
    }
    if (typeof body !== 'object' || body === null || !('id_token' in body)) {
      return response;
    }
    const idToken = body.id_token;
    if (typeof idToken !== 'string' || !isCompactJwe(idToken)) {
      return response;
    }
    let signedIdToken: string;
    try {
      signedIdToken = decryptedJwe(idToken, keys);
    } catch (error) {
      throw new client.ClientError('The ID token could not be decrypted', { cause: error });
    }
    const headers = new Headers(response.headers);
    headers.delete('content-length');
    return new Response(JSON.stringify({ ...body, id_token: signedIdToken, [CAME_ENCRYPTED]: true }), { status: response.status, statusText: response.statusText, headers });
  };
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

function toUserIdentity({ issuer, subject }: SubjectIdentifier, claims: Record<string, unknown>, names: ClaimNames, administratorsGroup: string): UserIdentity {
  const username = stringClaim(claims, names.username);
  const email = stringClaim(claims, names.email);
  const groups = groupsClaim(claims[names.groups]);
  return {
    issuer,
    id: subject,
    name: stringClaim(claims, names.name) ?? username ?? email ?? subject,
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

// A boolean claim, which some providers give as text; null when the token
// gives neither.
function booleanClaim(value: unknown): boolean | null {
  if (typeof value === 'boolean') {
    return value;
  }
  return value === 'true' ? true : value === 'false' ? false : null;
}

function stringClaim(claims: Record<string, unknown>, name: string): string | null {
  const value = claims[name];
  return typeof value === 'string' && value !== '' ? value : null;
}
