import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createPublicKey, X509Certificate } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { PortalKeyLabels, PublicJwk, TokenSettings } from '@dcs/pkcs11';
import { fictionalAuthority, softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import { fastifyCookie } from '@fastify/cookie';
import { fastify } from 'fastify';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK, jwtVerify } from 'jose';
import { type ClaimNames, type ClientCredentials, OidcClient, type OidcSettings, type SignInResult, STANDARD_CLAIM_NAMES } from '../src/auth/oidc.ts';
import { registerAuth } from '../src/auth/routes.ts';
import { SessionStore } from '../src/auth/sessions.ts';
import { FakeProvider } from './fake-provider.ts';
import { fieldOf } from './json.ts';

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
// The key the portal decrypts with, which the job readies unless told
// otherwise, and the key it decrypts with after a change of key.
const DECRYPTION_KEY_LABEL = 'portal-decryption';
const NEXT_DECRYPTION_KEY_LABEL = 'portal-decryption-next';
const ASSERTION_TYPE = 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer';
// The person the provider signs in, as the portal should see them: known by
// the issuer of their identity and the subject it names them by.
const ALICE = {
  issuer: 'https://idp.fictional.test',
  id: 'alice',
  name: 'Alice Martin',
  email: 'alice.martin@dcs.test',
  username: 'alice',
  groups: ['dcs-maquette-admin'],
  administrator: true,
};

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
    // The certificates that the job writes, by key label, after it readied
    // the token with those settings besides.
    const job = async (settings: Record<string, string>): Promise<Map<string, string>> => {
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
          ...settings,
        },
      });
      return new Map(Array.from(stdout.matchAll(/^Key "([^"\n]*)"[^\n]*:\n(-----BEGIN CERTIFICATE-----[^-]+-----END CERTIFICATE-----)/gm), ([, label = '', pem = '']) => [label, pem]));
    };
    const written = await job({});
    await job({ TOKEN_DECRYPTION_KEY_LABEL: NEXT_DECRYPTION_KEY_LABEL });
    certificate = new X509Certificate(written.get(KEY_LABEL) ?? '');
    nextCertificate = new X509Certificate(written.get(NEXT_KEY_LABEL) ?? '');
    // SoftHSM lists the tokens of its folder when this process opens it.
    process.env.SOFTHSM2_CONF = configuration;
    token = { module: softHsmModule(), tokenLabel: TOKEN_LABEL, pin: PIN, holder: 'portal' };
    credentials = keyedCredentials();
  });
  after(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  // The portal's credentials with its keys in the token: those the job
  // readied by default, unless the test names others.
  function keyedCredentials(labels: Partial<PortalKeyLabels> = {}): ClientCredentials {
    return {
      method: 'private_key_jwt',
      token,
      keys: { assertionKey: KEY_LABEL, publishedAssertionKeys: [], decryptionKey: DECRYPTION_KEY_LABEL, previousDecryptionKeys: [], ...labels },
    };
  }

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
    assert.equal(client.publishedKeySet().keys.filter((key) => key.use === 'sig').length, 1);
  });

  it('publishes the key it is to sign with next beside its own, and signs with its own', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider, { credentials: keyedCredentials({ publishedAssertionKeys: [NEXT_KEY_LABEL] }) });
    provider.claims = STANDARD_CLAIMS;
    await signIn(client, provider);

    assert.deepEqual(
      client
        .publishedKeySet()
        .keys.filter((key) => key.use === 'sig')
        .map((key) => key.x5c),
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

  // What the portal's sign-in routes, before the portal's own handling of
  // errors, answer to the callback of a sign-in at the provider, and the
  // lines of their log.
  async function callbackAnswer(provider: FakeProvider): Promise<{ statusCode: number; type: string; body: string; logLines: string[] }> {
    const logLines: string[] = [];
    const app = fastify({
      logger: {
        stream: {
          write: (line: string) => {
            logLines.push(line);
          },
        },
      },
    });
    try {
      await app.register(fastifyCookie);
      registerAuth(app, { oidc: clientFacing(provider), sessions: new SessionStore(60_000), portalPublicUrl: 'https://portail.fictional.test' });
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` });
      return { statusCode: answer.statusCode, type: String(answer.headers['content-type']), body: answer.body, logLines };
    } finally {
      await app.close();
    }
  }

  it('asks the person to sign in again when the ID token does not verify', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.signsWithUnpublishedKey = true;

    const answer = await callbackAnswer(provider);

    assert.equal(answer.statusCode, 400);
    assert.match(answer.type, /^text\/html/);
    assert.match(answer.body, /Sign-in failed/);
    assert.match(answer.body, /Please sign in again\./);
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

  // The key that the portal publishes for providers to encrypt to.
  function encryptionKeyOf(client: OidcClient): PublicJwk {
    const [key, ...others] = client.publishedKeySet().keys.filter((published) => published.use === 'enc');
    assert.ok(key !== undefined && others.length === 0, 'the portal publishes one key to encrypt to');
    return key;
  }

  it('decrypts an ID token that the provider encrypts to its published key, then verifies it', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES+A256KW', enc: 'A256GCM', namesKey: true };

    const { user, tokens } = await signIn(client, provider);

    assert.deepEqual(user, ALICE);
    assert.equal(tokens.idToken?.split('.').length, 3, 'the session keeps the signed ID token, which the end of the session hints with');
  });

  it('decrypts with each key management and content encryption algorithm it accepts', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;

    for (const alg of ['ECDH-ES', 'ECDH-ES+A128KW', 'ECDH-ES+A192KW', 'ECDH-ES+A256KW']) {
      for (const enc of ['A128GCM', 'A192GCM', 'A256GCM', 'A128CBC-HS256', 'A192CBC-HS384', 'A256CBC-HS512']) {
        provider.encryption = { key: encryptionKeyOf(client), alg, enc, namesKey: true };
        assert.deepEqual((await signIn(client, provider)).user, ALICE, `${alg} with ${enc}`);
      }
    }
  });

  it('decrypts the ID token that a refresh brings', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A128CBC-HS256', namesKey: true };

    const { tokens } = await signIn(client, provider);
    const refreshed = await client.refreshTokens(tokens.refreshToken ?? '', null);

    assert.equal(refreshed.idToken?.split('.').length, 3);
  });

  it('checks the signature of the ID token it decrypts', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };
    provider.signsWithUnpublishedKey = true;

    await assert.rejects(signIn(client, provider), (error: unknown) => {
      assert.ok(error instanceof Error && !error.message.includes('could not be decrypted'), 'the ID token decrypts, then its signature fails');
      return true;
    });
  });

  // A public key of someone other than the portal, with that identifier.
  async function strangersKey(kid: string): Promise<JWK> {
    const { publicKey } = await generateKeyPair('ECDH-ES', { crv: 'P-256' });
    return { ...(await exportJWK(publicKey)), kid };
  }

  // What a sign-in fails with when its ID token does not decrypt: the
  // failure, with the reason as its cause, which the log joins to it.
  function notDecrypted(reason: string): (error: unknown) => boolean {
    return (error) => {
      assert.equal(fieldOf(error, 'message'), 'The ID token could not be decrypted');
      assert.equal(fieldOf(fieldOf(error, 'cause'), 'message'), reason);
      return true;
    };
  }

  it('refuses an ID token encrypted to a key it does not hold, and says why', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: await strangersKey('a-key-of-someone-else'), alg: 'ECDH-ES+A128KW', enc: 'A128GCM', namesKey: true };

    await assert.rejects(signIn(clientFacing(provider), provider), notDecrypted('it is encrypted to the key "a-key-of-someone-else", which the portal does not hold'));
  });

  it('refuses an ID token that none of its keys decrypts, when the JWE names no key', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: await strangersKey('a-key-of-someone-else'), alg: 'ECDH-ES', enc: 'A128GCM', namesKey: false };

    await assert.rejects(signIn(clientFacing(provider), provider), notDecrypted("it decrypts with none of the portal's keys"));
  });

  it('refuses an ID token whose ciphertext was altered', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    const key = encryptionKeyOf(client);
    provider.encryption = { key, alg: 'ECDH-ES+A256KW', enc: 'A256CBC-HS512', namesKey: true };
    provider.alteration = (jwe) => {
      const parts = jwe.split('.');
      const ciphertext = Buffer.from(parts[3] ?? '', 'base64url');
      ciphertext.writeUInt8(ciphertext.readUInt8(0) ^ 1, 0);
      return [...parts.slice(0, 3), ciphertext.toString('base64url'), ...parts.slice(4)].join('.');
    };

    await assert.rejects(signIn(client, provider), notDecrypted(`it does not decrypt with the key "${key.kid}": its authentication fails`));
  });

  it('refuses an ephemeral public key that is not on its curve', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };
    provider.alteration = (jwe) => {
      const [header = '', ...rest] = jwe.split('.');
      const fields = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as { epk: { y: string } }; // SAFETY: jose writes the ephemeral key's y
      const y = Buffer.from(fields.epk.y, 'base64url');
      y.writeUInt8(y.readUInt8(y.length - 1) ^ 1, y.length - 1);
      fields.epk.y = y.toString('base64url');
      return [Buffer.from(JSON.stringify(fields), 'utf8').toString('base64url'), ...rest].join('.');
    };

    await assert.rejects(signIn(client, provider), notDecrypted('its ephemeral public key is no EC public key on its curve'));
  });

  it('accepts no key management algorithm but ECDH-ES and its variants with AES Key Wrap', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const { publicKey } = await generateKeyPair('RSA-OAEP-256');
    provider.encryption = { key: await exportJWK(publicKey), alg: 'RSA-OAEP-256', enc: 'A256GCM', namesKey: false };

    await assert.rejects(
      signIn(clientFacing(provider), provider),
      notDecrypted('its key management algorithm, RSA-OAEP-256, is none of those the portal accepts: ECDH-ES, ECDH-ES+A128KW, ECDH-ES+A192KW, ECDH-ES+A256KW'),
    );
  });

  it('decrypts with the previous key after a change of key, and publishes only the new one', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const previousKey = encryptionKeyOf(clientFacing(provider));
    const client = clientFacing(provider, { credentials: keyedCredentials({ decryptionKey: NEXT_DECRYPTION_KEY_LABEL, previousDecryptionKeys: [DECRYPTION_KEY_LABEL] }) });
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: previousKey, alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };

    const { user } = await signIn(client, provider);

    assert.deepEqual(user, ALICE);
    assert.notEqual(encryptionKeyOf(client).kid, previousKey.kid);
  });

  it('refuses an encrypted ID token when it signs in with a shared secret, and holds no key then', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: await strangersKey('a-key-of-someone-else'), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };

    await assert.rejects(signIn(clientFacing(provider, { credentials: { method: 'client_secret_basic', secret: 'fictional-secret' } }), provider), (error: unknown) => {
      assert.equal(fieldOf(fieldOf(error, 'cause'), 'message'), 'JWE decryption is not configured');
      return true;
    });
  });

  it('finds the key an ID token is encrypted to when the JWE names none', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const previousKey = encryptionKeyOf(clientFacing(provider));
    const client = clientFacing(provider, { credentials: keyedCredentials({ decryptionKey: NEXT_DECRYPTION_KEY_LABEL, previousDecryptionKeys: [DECRYPTION_KEY_LABEL] }) });
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: previousKey, alg: 'ECDH-ES+A128KW', enc: 'A128GCM', namesKey: false };

    assert.deepEqual((await signIn(client, provider)).user, ALICE);
  });

  // The portal's sign-in routes, before its own handling of errors, which
  // write their log to `logLines`.
  it('asks the person to sign in again when the ID token does not decrypt, and the log says why', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: await strangersKey('a-key-of-someone-else'), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };

    const answer = await callbackAnswer(provider);

    assert.equal(answer.statusCode, 400);
    assert.match(answer.type, /^text\/html/);
    assert.match(answer.body, /Sign-in failed/);
    assert.doesNotMatch(answer.body, /a-key-of-someone-else/);
    const logged = answer.logLines.map((line): unknown => JSON.parse(line)).map((entry) => fieldOf(fieldOf(entry, 'err'), 'message'));
    assert.ok(
      logged.includes('The ID token could not be decrypted: it is encrypted to the key "a-key-of-someone-else", which the portal does not hold'),
      `the log says why the sign-in failed: ${JSON.stringify(logged)}`,
    );
  });
});
