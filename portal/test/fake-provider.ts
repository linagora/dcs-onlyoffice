import { exportJWK, generateKeyPair, type JWK, SignJWT } from 'jose';
import type { CustomFetch, CustomFetchOptions, FetchBody } from 'openid-client';

// A fictional OpenID Connect provider, which the portal's sign-in client
// reaches through the fetch it is given: it publishes its metadata and its
// key, signs a person in at once, and answers token requests with an ID token
// that holds the claims a test gives it, signed with its published key, or,
// when a test asks, with a key it does not publish. It records the token
// requests it receives, and counts the UserInfo requests.

const ISSUER = 'https://idp.fictional.test';
const KEY_ID = 'fictional-provider-key';
// The person the provider signs in.
const SUBJECT = 'alice';

// A token request, as the provider received it.
export interface TokenRequest {
  parameters: URLSearchParams;
  headers: Record<string, string>;
}

type SigningKey = Awaited<ReturnType<typeof generateKeyPair>>['privateKey'];

export class FakeProvider {
  readonly issuer = ISSUER;
  readonly tokenRequests: TokenRequest[] = [];
  userInfoRequests = 0;
  // The claims the ID token holds besides the registered ones.
  claims: Record<string, unknown> = {};
  signsWithUnpublishedKey = false;
  readonly #clientId: string;
  readonly #publishedKey: SigningKey;
  readonly #publicJwk: JWK;
  readonly #unpublishedKey: SigningKey;
  #nonce: string | null = null;

  private constructor(clientId: string, publishedKey: SigningKey, publicJwk: JWK, unpublishedKey: SigningKey) {
    this.#clientId = clientId;
    this.#publishedKey = publishedKey;
    this.#publicJwk = publicJwk;
    this.#unpublishedKey = unpublishedKey;
  }

  static async forClient(clientId: string): Promise<FakeProvider> {
    const published = await generateKeyPair('RS256');
    const unpublished = await generateKeyPair('RS256');
    const publicJwk = { ...(await exportJWK(published.publicKey)), kid: KEY_ID, use: 'sig', alg: 'RS256' };
    return new FakeProvider(clientId, published.privateKey, publicJwk, unpublished.privateKey);
  }

  // Where a browser that follows the authorization request lands: the
  // provider signs the person in at once, and sends them back to the portal
  // with a code.
  authorize(request: URL): URL {
    this.#nonce = request.searchParams.get('nonce');
    const callback = new URL(request.searchParams.get('redirect_uri') ?? '');
    callback.searchParams.set('code', 'fictional-code');
    callback.searchParams.set('state', request.searchParams.get('state') ?? '');
    return callback;
  }

  readonly fetch: CustomFetch = async (url, options) => {
    const { pathname } = new URL(url);
    switch (pathname) {
      case '/.well-known/openid-configuration':
        return Response.json({
          issuer: ISSUER,
          authorization_endpoint: `${ISSUER}/authorize`,
          token_endpoint: `${ISSUER}/token`,
          userinfo_endpoint: `${ISSUER}/userinfo`,
          jwks_uri: `${ISSUER}/jwks`,
          end_session_endpoint: `${ISSUER}/logout`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post', 'private_key_jwt'],
        });
      case '/jwks':
        return Response.json({ keys: [this.#publicJwk] });
      case '/token':
        return this.#tokenAnswer(options);
      case '/userinfo':
        this.userInfoRequests += 1;
        return Response.json({ sub: SUBJECT, email: 'not-from-the-id-token@dcs.test', name: 'Not From The ID Token' });
      default:
        return new Response(null, { status: 404 });
    }
  };

  async #tokenAnswer(options: CustomFetchOptions): Promise<Response> {
    this.tokenRequests.push({ parameters: parametersOf(options.body), headers: options.headers });
    const now = Math.floor(Date.now() / 1000);
    const idToken = await new SignJWT({ ...this.claims, ...(this.#nonce === null ? {} : { nonce: this.#nonce }) })
      .setProtectedHeader({ alg: 'RS256', kid: KEY_ID })
      .setIssuer(ISSUER)
      .setSubject(SUBJECT)
      .setAudience(this.#clientId)
      .setIssuedAt(now)
      .setExpirationTime(now + 300)
      .sign(this.signsWithUnpublishedKey ? this.#unpublishedKey : this.#publishedKey);
    return Response.json({ access_token: 'fictional-access-token', token_type: 'Bearer', expires_in: 300, refresh_token: 'fictional-refresh-token', id_token: idToken });
  }
}

function parametersOf(body: FetchBody): URLSearchParams {
  if (body instanceof URLSearchParams) {
    return body;
  }
  return new URLSearchParams(typeof body === 'string' ? body : '');
}
