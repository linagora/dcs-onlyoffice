import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createPublicKey, X509Certificate } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { TokenSettings } from '@dcs/pkcs11';
import { fictionalAuthority, softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import { fastifyCookie } from '@fastify/cookie';
import { fastify } from 'fastify';
import { calculateJwkThumbprint, jwtVerify } from 'jose';
import { type ClaimNames, type ClientCredentials, OidcClient, type OidcSettings, type SignInResult, STANDARD_CLAIM_NAMES } from '../src/auth/oidc.ts';
import { registerAuth } from '../src/auth/routes.ts';
import { SessionStore } from '../src/auth/sessions.ts';
import { FakeProvider } from './fake-provider.ts';

const run = promisify(execFile);
// The job that readies the portal's token, which the policy service's image
// runs.
const PORTAL_TOKEN_JOB = path.join(import.meta.dirname, '..', '..', 'policy', 'src', 'provision-portal-token.ts');
const CLIENT_ID = 'fictional-portal';
const TOKEN_LABEL = 'Fictional portal token';
const PIN = 'fictional-portal-user-pin';
const KEY_LABEL = 'portal-client';
// The key the portal is to sign with after a change of key.
const NEXT_KEY_LABEL = 'portal-client-next';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
// The person the provider signs in, as the portal should see them.
const ALICE = { id: 'alice', name: 'Alice Martin', email: 'alice.martin@dcs.test', username: 'alice', groups: ['dcs-maquette-admin'], administrator: true };

function base64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

describe("The portal's sign-in client", () => {
  let directory: string;
  let token: TokenSettings;
  let credentials: ClientCredentials;
  // The certificates of the portal's key, and of the key it is to sign with
  // next, which the job wrote.
  let certificate: X509Certificate;
  let nextCertificate: X509Certificate;

  before(async () => {
    directory = await mkdtemp(path.join(tmpdir(), 'sign-in-client-'));
    const configuration = await softHsmConfiguration(directory);
    const authority = await fictionalAuthority('Fictional demo authority');
    const { stdout } = await run(process.execPath, [PORTAL_TOKEN_JOB], {
      env: {
        ...process.env,
        SOFTHSM2_CONF: configuration,
        PKCS11_MODULE: softHsmModule(),
        PKCS11_TOKEN_LABEL: TOKEN_LABEL,
        PKCS11_PIN: PIN,
        PKCS11_SO_PIN: 'fictional-portal-security-officer-pin',
        CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: NEXT_KEY_LABEL,
        BINDING_AUTHORITY_KEY: base64(authority.privateKey),
        BINDING_TRUST_ANCHORS: base64(authority.certificate),
      },
    });
    const written = new Map(Array.from(stdout.matchAll(/^Key "([^"\n]*)"[^\n]*:\n(-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----)/gm), ([, label = '', pem = '']) => [label, pem]));
    certificate = new X509Certificate(written.get(KEY_LABEL) ?? '');
    nextCertificate = new X509Certificate(written.get(NEXT_KEY_LABEL) ?? '');
    // SoftHSM lists the tokens of its folder when this process opens it.
    process.env.SOFTHSM2_CONF = configuration;
    token = { module: softHsmModule(), tokenLabel: TOKEN_LABEL, pin: PIN, holder: 'portal' };
    credentials = { method: 'private_key_jwt', token, keyLabel: KEY_LABEL, publishedKeyLabels: [] };
  });
  after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  // A sign-in client of the portal, with its key in the token unless the
  // test gives other credentials, facing the provider.
  function clientFacing(provider: FakeProvider, settings: Partial<OidcSettings> = {}): OidcClient {
    return new OidcClient(
      {
        issuer: provider.issuer,
        clientId: CLIENT_ID,
        credentials,
        scopes: 'openid profile email',
        redirectUri: 'https://portail.fictional.test/auth/callback',
        postLogoutRedirectUri: 'https://portail.fictional.test/',
        administratorsGroup: 'dcs-maquette-admin',
        claimNames: STANDARD_CLAIM_NAMES,
        resource: null,
        ...settings,
      },
      provider.fetch,
    );
  }

  // A whole sign-in, the provider signing the person in at once.
  async function signIn(client: OidcClient, provider: FakeProvider): Promise<SignInResult> {
    const { url, checks } = await client.startAuthorization();
    return client.completeAuthorization(provider.authorize(url), checks);
  }

  // The claims of Alice under the standard names.
  const STANDARD_CLAIMS = { name: 'Alice Martin', email: 'alice.martin@dcs.test', preferred_username: 'alice', groups: ['dcs-maquette-admin'] };

  it('signs in with an assertion that its key signs, which names that key and its certificate', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await signIn(clientFacing(provider), provider);

    const [request] = provider.tokenRequests;
    assert.equal(request?.parameters.get('client_id'), CLIENT_ID);
    assert.equal(request?.parameters.get('client_assertion_type'), ASSERTION_TYPE);
    assert.equal(request?.headers.authorization, undefined);
    const { protectedHeader, payload } = await jwtVerify(request?.parameters.get('client_assertion') ?? '', createPublicKey(certificate.publicKey.export({ format: 'pem', type: 'spki' })), {
      issuer: CLIENT_ID,
      subject: CLIENT_ID,
      audience: provider.issuer,
      typ: 'client-authentication+jwt',
    });
    const { kty, crv, x, y } = certificate.publicKey.export({ format: 'jwk' });
    assert.deepEqual(protectedHeader, {
      alg: 'ES256',
      typ: 'client-authentication+jwt',
      kid: await calculateJwkThumbprint({ kty: kty ?? '', crv: crv ?? '', x: x ?? '', y: y ?? '' }),
      'x5t#S256': Buffer.from(certificate.fingerprint256.replaceAll(':', ''), 'hex').toString('base64url'),
    });
    assert.ok(typeof payload.jti === 'string' && payload.jti !== '', 'the assertion has an identifier of its own');
  });

  // The certificate of the published key that an assertion names.
  function certificateNamedBy(assertion: string, client: OidcClient): string[] | null {
    const header: unknown = JSON.parse(Buffer.from(assertion.split('.')[0] ?? '', 'base64url').toString('utf8'));
    const named = typeof header === 'object' && header !== null && 'kid' in header ? header.kid : null;
    return client.publishedKeySet().keys.find((key) => key.kid === named)?.x5c ?? null;
  }

  it('publishes the public key that verifies its assertions, under the identifier they name', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    await signIn(client, provider);

    assert.deepEqual(certificateNamedBy(provider.tokenRequests[0]?.parameters.get('client_assertion') ?? '', client), [certificate.raw.toString('base64')]);
    assert.equal(client.publishedKeySet().keys.length, 1);
  });

  it('publishes the key it is to sign with next beside its own, and signs with its own', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider, { credentials: { method: 'private_key_jwt', token, keyLabel: KEY_LABEL, publishedKeyLabels: [NEXT_KEY_LABEL] } });
    provider.claims = STANDARD_CLAIMS;
    await signIn(client, provider);

    assert.deepEqual(
      client.publishedKeySet().keys.map((key) => key.x5c),
      [[certificate.raw.toString('base64')], [nextCertificate.raw.toString('base64')]],
    );
    assert.deepEqual(certificateNamedBy(provider.tokenRequests[0]?.parameters.get('client_assertion') ?? '', client), [certificate.raw.toString('base64')]);
  });

  it("refuses an ID token that the provider's published keys do not verify", async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.signsWithUnpublishedKey = true;

    await assert.rejects(signIn(clientFacing(provider), provider));
  });

  // The portal's sign-in routes, before its own handling of errors: the
  // callback answers a sign-in that the client refuses.
  it('asks the person to sign in again when the ID token does not verify', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.signsWithUnpublishedKey = true;
    const app = fastify();
    try {
      await app.register(fastifyCookie);
      registerAuth(app, { oidc: clientFacing(provider), sessions: new SessionStore(60_000), portalPublicUrl: 'https://portail.fictional.test' });

      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` });

      assert.equal(answer.statusCode, 400);
      assert.match(String(answer.headers['content-type']), /^text\/html/);
      assert.match(answer.body, /Sign-in failed/);
      assert.match(answer.body, /Please sign in again\./);
    } finally {
      await app.close();
    }
  });

  it('takes the person from the ID token, without asking for UserInfo', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    const { user } = await signIn(clientFacing(provider), provider);

    assert.deepEqual(user, ALICE);
    assert.equal(provider.userInfoRequests, 0);
  });

  it('reads the claims under the names its settings give, such as URIs', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = {
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name': 'Alice Martin',
      'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress': 'alice.martin@dcs.test',
      'http://schemas.xmlsoap.org/claims/CommonName': 'alice',
      'http://schemas.xmlsoap.org/claims/Group': ['dcs-maquette-admin'],
    };
    const claimNames: ClaimNames = {
      name: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/name',
      email: 'http://schemas.xmlsoap.org/ws/2005/05/identity/claims/emailaddress',
      username: 'http://schemas.xmlsoap.org/claims/CommonName',
      groups: 'http://schemas.xmlsoap.org/claims/Group',
    };

    const { user } = await signIn(clientFacing(provider, { claimNames }), provider);

    assert.deepEqual(user, ALICE);
  });

  it('names the resource it asks tokens for, in the authorization request and in every token request', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const resource = 'https://tdf.fictional.test';
    const client = clientFacing(provider, { resource });

    const { url, checks } = await client.startAuthorization();
    const { tokens } = await client.completeAuthorization(provider.authorize(url), checks);
    await client.refreshTokens(tokens.refreshToken ?? '', tokens.idToken);

    assert.equal(url.searchParams.get('resource'), resource);
    assert.deepEqual(
      provider.tokenRequests.map(({ parameters }) => [parameters.get('grant_type'), parameters.get('resource'), parameters.get('client_assertion_type')]),
      [
        ['authorization_code', resource, ASSERTION_TYPE],
        ['refresh_token', resource, ASSERTION_TYPE],
      ],
    );
  });

  it('signs in with a shared secret when its settings give one, and publishes no key then', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const client = clientFacing(provider, { credentials: { method: 'client_secret_basic', secret: 'fictional-secret' } });

    await signIn(client, provider);

    // HTTP Basic carries the client ID and the secret form-encoded (RFC 6749,
    // section 2.3.1).
    const [request] = provider.tokenRequests;
    const [scheme, encoded = ''] = (request?.headers.authorization ?? '').split(' ');
    const sent = Buffer.from(encoded, 'base64')
      .toString('utf8')
      .split(':')
      .map((part) => decodeURIComponent(part.replaceAll('+', ' ')));
    assert.deepEqual([scheme, sent], ['Basic', [CLIENT_ID, 'fictional-secret']]);
    assert.equal(request?.parameters.get('client_assertion'), null);
    assert.deepEqual(client.publishedKeySet(), { keys: [] });
  });
});
