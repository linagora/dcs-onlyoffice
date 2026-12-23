import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash, createPublicKey, X509Certificate } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { promisify } from 'node:util';
import type { PortalKeyLabels, PublicJwk, TokenSettings } from '@dcs/pkcs11';
import { fictionalAuthority, softHsmConfiguration, softHsmModule } from '@dcs/pkcs11/testing';
import { fastifyCookie } from '@fastify/cookie';
import { fastify, type FastifyInstance } from 'fastify';
import { calculateJwkThumbprint, exportJWK, generateKeyPair, type JWK, type JWTPayload, jwtVerify } from 'jose';
import { type ClaimNames, type ClientCredentials, OidcClient, type OidcSettings, type SignInResult, STANDARD_CLAIM_NAMES } from '../src/auth/oidc.ts';
import { registerAuth, SESSION_COOKIE } from '../src/auth/routes.ts';
import { SessionStore } from '../src/auth/sessions.ts';
import { attachPendingClearances, type ClearanceAttachment } from '../src/clearance-attachment.ts';
import type { JournalEntry } from '../src/journal.ts';
import { PolicyService } from '../src/policy-service.ts';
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
// A secret as long as HS256 requires its key to be.
const SHARED_SECRET = 'fictional-secret-of-32-bytes-ok!';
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
  // readied by default, unless the test names others; it signs its
  // authorization requests when the test asks.
  function keyedCredentials(labels: Partial<PortalKeyLabels> = {}, signsRequests = false): ClientCredentials {
    return {
      method: 'private_key_jwt',
      token,
      keys: { assertionKey: KEY_LABEL, publishedAssertionKeys: [], decryptionKey: DECRYPTION_KEY_LABEL, previousDecryptionKeys: [], ...labels },
      signsRequests,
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

  // The header of a JWS of that type that the portal's key signs, which names
  // the key and its certificate.
  async function headerNamingTheKey(typ: string): Promise<Record<string, unknown>> {
    const { kty, crv, x, y } = certificate.publicKey.export({ format: 'jwk' });
    return {
      alg: 'ES256',
      typ,
      kid: await calculateJwkThumbprint({ kty: kty ?? '', crv: crv ?? '', x: x ?? '', y: y ?? '' }),
      'x5t#S256': Buffer.from(certificate.fingerprint256.replaceAll(':', ''), 'hex').toString('base64url'),
    };
  }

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
    assert.deepEqual(protectedHeader, await headerNamingTheKey('client-authentication+jwt'));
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
  // lines of their log; at each sign-in, they attach clearances when told how.
  async function callbackAnswer(provider: FakeProvider, attachment: ClearanceAttachment | null = null): Promise<{ statusCode: number; type: string; body: string; logLines: string[] }> {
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
      registerAuth(app, {
        oidc: clientFacing(provider),
        sessions: new SessionStore(60_000),
        portalPublicUrl: 'https://portail.fictional.test',
        onSignIn: attachment === null ? null : (signIn, log) => attachPendingClearances(attachment, signIn, log),
      });
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}`, cookies: cookiesOf(login) });
      return { statusCode: answer.statusCode, type: String(answer.headers['content-type']), body: answer.body, logLines };
    } finally {
      await app.close();
    }
  }

  // The cookies an answer sets, as the browser sends them back.
  function cookiesOf(answer: { cookies: { name: string; value: string }[] }): Record<string, string> {
    return Object.fromEntries(answer.cookies.map(({ name, value }) => [name, value]));
  }

  // Runs the test against the portal's sign-in routes, at that provider.
  async function withSignInRoutes(provider: FakeProvider, test: (app: FastifyInstance) => Promise<void>): Promise<void> {
    const app = fastify();
    try {
      await app.register(fastifyCookie);
      registerAuth(app, { oidc: clientFacing(provider), sessions: new SessionStore(60_000), portalPublicUrl: 'https://portail.fictional.test', onSignIn: null });
      await test(app);
    } finally {
      await app.close();
    }
  }

  it('finishes a sign-in only in the browser that started it', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const otherLogin = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}`, cookies: cookiesOf(otherLogin) });

      assert.equal(answer.statusCode, 400);
      assert.equal(cookiesOf(answer)[SESSION_COOKIE], undefined);
      assert.equal(provider.tokenRequests.length, 0, 'the portal does not redeem the code');
    });
  });

  it('still finishes a sign-in in its browser after another one was refused its return', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const otherLogin = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const url = `${callback.pathname}${callback.search}`;
      const [[name = ''] = []] = Object.entries(cookiesOf(login));
      const [otherValue = ''] = Object.values(cookiesOf(otherLogin));
      for (const cookies of [{}, { [name]: otherValue }]) {
        assert.equal((await app.inject({ method: 'GET', url, cookies })).statusCode, 400);
      }

      const answer = await app.inject({ method: 'GET', url, cookies: cookiesOf(login) });
      const replay = await app.inject({ method: 'GET', url, cookies: cookiesOf(login) });

      assert.equal(answer.statusCode, 303);
      assert.notEqual(cookiesOf(answer)[SESSION_COOKIE], undefined);
      assert.equal(replay.statusCode, 400, 'a sign-in finishes once');
    });
  });

  it('removes the cookie of a sign-in it no longer knows, as after a restart', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    let cookies: Record<string, string> = {};
    let url = '';
    await withSignInRoutes(provider, async (app) => {
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      cookies = cookiesOf(login);
      url = `${callback.pathname}${callback.search}`;
    });

    await withSignInRoutes(provider, async (app) => {
      const answer = await app.inject({ method: 'GET', url, cookies });

      assert.equal(answer.statusCode, 400);
      assert.deepEqual(
        answer.cookies.map(({ name, value, expires }) => [name, value, expires?.getTime()]),
        Object.keys(cookies).map((name) => [name, '', 0]),
      );
    });
  });

  it('refuses a state that it cannot have drawn, whatever cookie comes with it', async () => {
    await withSignInRoutes(await FakeProvider.forClient(CLIENT_ID), async (app) => {
      for (const query of ['state=a%20b', 'state=%C3%A9', 'state=a&state=b', '']) {
        const answer = await app.inject({ method: 'GET', url: `/auth/callback?code=fictional&${query}`, headers: { cookie: '__Host-dcs_sign_in_a b=x; __Host-dcs_sign_in_\u00e9=x; __Host-dcs_sign_in_a,b=x' } });

        assert.equal(answer.statusCode, 400, query);
        assert.match(answer.body, /Sign-in expired/);
        assert.deepEqual(answer.cookies, []);
      }
    });
  });

  it('finishes no sign-in after the ten minutes in which it awaits the person', async (context) => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    context.mock.timers.enable({ apis: ['Date'], now: Date.now() });

    await withSignInRoutes(provider, async (app) => {
      const inTime = await app.inject({ method: 'GET', url: '/auth/login' });
      const late = await app.inject({ method: 'GET', url: '/auth/login' });
      const returnOf = (login: typeof inTime): string => {
        const callback = provider.authorize(new URL(String(login.headers.location)));
        return `${callback.pathname}${callback.search}`;
      };

      context.mock.timers.tick(10 * 60 * 1000 - 1);
      const answer = await app.inject({ method: 'GET', url: returnOf(inTime), cookies: cookiesOf(inTime) });
      context.mock.timers.tick(1);
      const lateAnswer = await app.inject({ method: 'GET', url: returnOf(late), cookies: cookiesOf(late) });

      assert.equal(answer.statusCode, 303);
      assert.equal(lateAnswer.statusCode, 400);
      assert.match(lateAnswer.body, /Sign-in expired/);
      assert.equal(provider.tokenRequests.length, 1, 'the portal redeems the code of the sign-in in time only');
    });
  });

  it('refuses the return of a sign-in from a browser that started none', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}` });

      assert.equal(answer.statusCode, 400);
      assert.equal(cookiesOf(answer)[SESSION_COOKIE], undefined);
    });
  });

  it('keeps the session in a cookie that no script reads and no other host sets, which the logout removes', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      const login = await app.inject({ method: 'GET', url: '/auth/login' });
      const callback = provider.authorize(new URL(String(login.headers.location)));
      const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}`, cookies: cookiesOf(login) });
      const logout = await app.inject({ method: 'POST', url: '/auth/logout', cookies: cookiesOf(answer) });

      const [session, removed] = [answer, logout].map(({ cookies }) => cookies.find(({ name }) => name === SESSION_COOKIE));
      for (const cookie of [session, removed]) {
        assert.match(cookie?.name ?? '', /^__Host-/);
        assert.deepEqual([cookie?.path, cookie?.domain, cookie?.httpOnly, cookie?.secure, cookie?.sameSite], ['/', undefined, true, true, 'Lax']);
      }
      assert.deepEqual([removed?.value, removed?.expires?.getTime()], ['', 0]);
    });
  });

  it('finishes sign-ins that the same browser started together, in several tabs', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      const first = await app.inject({ method: 'GET', url: '/auth/login' });
      const second = await app.inject({ method: 'GET', url: '/auth/login' });
      const cookies = { ...cookiesOf(first), ...cookiesOf(second) };

      for (const login of [first, second]) {
        const callback = provider.authorize(new URL(String(login.headers.location)));
        const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}`, cookies });
        assert.equal(answer.statusCode, 303);
        assert.notEqual(cookiesOf(answer)[SESSION_COOKIE], undefined);
      }
    });
  });

  it('ties a sign-in to its browser with a cookie that no script reads and no other host sets, which goes once the person returns', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    await withSignInRoutes(provider, async (app) => {
      for (const refusal of [null, 'access_denied']) {
        const login = await app.inject({ method: 'GET', url: '/auth/login' });
        const [{ name, value, ...attributes } = { name: '', value: '' }, ...others] = login.cookies;
        assert.deepEqual(others, []);
        assert.match(name, /^__Host-/);
        assert.deepEqual(attributes, { path: '/', httpOnly: true, secure: true, sameSite: 'Lax', maxAge: 600 });

        const callback = provider.authorize(new URL(String(login.headers.location)));
        if (refusal !== null) {
          callback.searchParams.set('error', refusal);
        }
        const answer = await app.inject({ method: 'GET', url: `${callback.pathname}${callback.search}`, cookies: { [name]: value } });
        const cleared = answer.cookies.find((cookie) => cookie.name === name);
        assert.equal(cleared?.value, '');
        assert.equal(cleared?.secure, true, 'a browser ignores the removal of such a cookie otherwise');
        assert.equal(cleared?.expires?.getTime(), 0);
      }
    });
  });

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

  // A call the policy service received.
  interface ReceivedCall {
    headers: Record<string, unknown>;
    body: unknown;
  }

  // A policy service that answers each attachment request with that status
  // and body, after that delay, and records what it received.
  async function fakePolicyService(status: number, answer: unknown, delayMs = 0): Promise<{ url: string; received: ReceivedCall[]; close(): Promise<void> }> {
    const received: ReceivedCall[] = [];
    const service = fastify();
    service.post('/directory/attachments', async (request, reply) => {
      received.push({ headers: { ...request.headers }, body: request.body });
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      return reply.code(status).send(answer);
    });
    const url = await service.listen({ host: '127.0.0.1', port: 0 });
    return { url, received, close: () => service.close() };
  }

  // The attachment of clearances at sign-in, through that policy service, to a
  // journal that keeps the entries it records, counting the times it has the
  // changes of derived clearances journaled.
  function attachmentThrough(url: string, timeoutMs = 10_000): { attachment: ClearanceAttachment; journaled: JournalEntry[]; derivedJournaling: { count: number } } {
    const journaled: JournalEntry[] = [];
    const derivedJournaling = { count: 0 };
    return {
      attachment: {
        policyService: new PolicyService(url, 'fictional-policy-client-secret'),
        administrationSecret: ADMINISTRATION_SECRET,
        journal: { record: (entry) => journaled.push(entry) },
        derivedClearances: {
          journalChanges: async () => {
            derivedJournaling.count += 1;
          },
        },
        timeoutMs,
      },
      journaled,
      derivedJournaling,
    };
  }

  const ADMINISTRATION_SECRET = 'fictional-administration-secret';
  // Entries of the clearance directory, as the policy service answers them.
  const ATTACHED = {
    id: '6f9619ff-8b86-4d11-b42d-00c04fc964ff',
    issuer: ALICE.issuer,
    subject: 'alice',
    email: ALICE.email,
    name: ALICE.name,
    nationality: 'FRA',
    policy: 'DEMO-FR',
    classification: 'DIFFUSION RESTREINTE',
    categories: ['Releasable To:NATO'],
    validFrom: '2026-01-01T00:00:00.000Z',
    validUntil: '2036-01-01T00:00:00.000Z',
    source: 'seed',
  };
  const WAITING = { ...ATTACHED, id: '1c3b8d2e-5a77-4f0e-9a51-7d2c4b6e8f10', subject: null, policy: 'DEMO-UK', source: 'administrator' };
  const HOLDER = { role: 'holder', id: 'alice', name: ALICE.name, email: ALICE.email };

  it('asks the policy service at each sign-in to attach the clearances that wait for the person, and journals each one it attaches or leaves waiting, then the changes of derived clearances', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = { ...STANDARD_CLAIMS, email_verified: true };
    const service = await fakePolicyService(200, { attached: [ATTACHED], refused: [{ clearance: WAITING, reason: 'already-held' }] });
    const { attachment, journaled, derivedJournaling } = attachmentThrough(service.url);

    try {
      const answer = await callbackAnswer(provider, attachment);

      assert.equal(answer.statusCode, 303);
      const [call, ...others] = service.received;
      assert.equal(others.length, 0);
      assert.equal(call?.headers.authorization, `Bearer ${ADMINISTRATION_SECRET}`);
      assert.deepEqual([call?.headers['x-user-issuer'], call?.headers['x-user-id']], [encodeURIComponent(ALICE.issuer), 'alice']);
      assert.deepEqual(call?.body, { issuer: ALICE.issuer, subject: 'alice', email: ALICE.email, emailVerified: true });
      assert.deepEqual(journaled, [
        {
          category: 'clearance',
          level: 'info',
          message: 'Clearance attached',
          documentId: null,
          fields: { entry: ATTACHED.id, policy: 'DEMO-FR', issuer: ALICE.issuer, subject: 'alice', source: 'seed' },
          people: [HOLDER],
        },
        {
          category: 'clearance',
          level: 'warn',
          message: 'Clearance not attached',
          documentId: null,
          fields: { entry: WAITING.id, policy: 'DEMO-UK', issuer: ALICE.issuer, subject: 'alice', source: 'administrator', reason: 'already-held' },
          people: [HOLDER],
        },
      ]);
      assert.equal(derivedJournaling.count, 1);
    } finally {
      await service.close();
    }
  });

  it('signs the person in when the policy service cannot attach, which the log says, and the clearances keep waiting', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const service = await fakePolicyService(503, { error: 'The clearance directory is not administered by this service' });
    const { attachment, journaled } = attachmentThrough(service.url);

    try {
      const answer = await callbackAnswer(provider, attachment);

      assert.equal(answer.statusCode, 303);
      // The ID token does not say whether the provider verified the address.
      assert.deepEqual(service.received.map((call) => call.body), [{ issuer: ALICE.issuer, subject: 'alice', email: ALICE.email, emailVerified: null }]);
      assert.deepEqual(journaled, []);
      const logged = answer.logLines.map((line): unknown => JSON.parse(line)).map((entry) => [fieldOf(entry, 'msg'), fieldOf(entry, 'status')]);
      assert.ok(
        logged.some(([message, status]) => message === 'The clearances waiting for the person could not be attached' && status === 503),
        `the log says why: ${JSON.stringify(logged)}`,
      );
    } finally {
      await service.close();
    }
  });

  it('signs the person in when the policy service does not answer in time, which the log says', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const service = await fakePolicyService(200, { attached: [ATTACHED], refused: [] }, 2_000);
    const { attachment, journaled } = attachmentThrough(service.url, 200);

    try {
      const answer = await callbackAnswer(provider, attachment);

      assert.equal(answer.statusCode, 303);
      assert.deepEqual(journaled, []);
      const logged = answer.logLines.map((line): unknown => JSON.parse(line)).map((entry) => [fieldOf(entry, 'msg'), fieldOf(fieldOf(entry, 'err'), 'name')]);
      assert.ok(
        logged.some(([message, name]) => message === 'The clearances waiting for the person could not be attached' && name === 'TimeoutError'),
        `the log says why: ${JSON.stringify(logged)}`,
      );
    } finally {
      await service.close();
    }
  });

  // Some providers give the claim as text.
  it('reads whether the provider verified the address from a claim that gives it as text', async () => {
    const service = await fakePolicyService(200, { attached: [], refused: [] });
    const { attachment } = attachmentThrough(service.url);

    try {
      for (const emailVerified of ['false', 'true']) {
        const provider = await FakeProvider.forClient(CLIENT_ID);
        provider.claims = { ...STANDARD_CLAIMS, email_verified: emailVerified };
        assert.equal((await callbackAnswer(provider, attachment)).statusCode, 303);
      }

      assert.deepEqual(
        service.received.map((call) => fieldOf(call.body, 'emailVerified')),
        [false, true],
      );
    } finally {
      await service.close();
    }
  });

  it('asks for no attachment when the ID token gives no e-mail address', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const { email: _, ...withoutEmail } = STANDARD_CLAIMS;
    provider.claims = withoutEmail;
    const service = await fakePolicyService(200, { attached: [], refused: [] });
    const { attachment } = attachmentThrough(service.url);

    try {
      assert.equal((await callbackAnswer(provider, attachment)).statusCode, 303);
      assert.deepEqual(service.received, []);
    } finally {
      await service.close();
    }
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

  it('signs in with an assertion of its type that the shared secret authenticates, and never sends the secret', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const client = clientFacing(provider, { credentials: { method: 'client_secret_jwt', secret: SHARED_SECRET, signsRequests: false } });

    const { user } = await signIn(client, provider);

    assert.deepEqual(user, ALICE);
    const [request] = provider.tokenRequests;
    assert.equal(request?.parameters.get('client_assertion_type'), ASSERTION_TYPE);
    const { protectedHeader } = await jwtVerify(request?.parameters.get('client_assertion') ?? '', Buffer.from(SHARED_SECRET), {
      algorithms: ['HS256'],
      typ: 'client-authentication+jwt',
      issuer: CLIENT_ID,
      subject: CLIENT_ID,
      audience: provider.issuer,
    });
    assert.deepEqual(protectedHeader, { alg: 'HS256', typ: 'client-authentication+jwt' });
    assert.equal(request?.parameters.get('client_secret'), null);
    assert.equal(request?.headers.authorization, undefined);
  });

  it('sends its authorization request unsigned unless its settings say otherwise', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);

    const { url, checks } = await clientFacing(provider).startAuthorization();

    assert.equal(url.searchParams.get('request'), null);
    assert.deepEqual([url.searchParams.get('state'), url.searchParams.get('nonce')], [checks.state, checks.nonce]);
  });

  // The payload of a request that the portal's key signed, which jose
  // verifies as the provider would.
  async function verifiedRequest(url: URL, provider: FakeProvider): Promise<JWTPayload> {
    const { payload } = await jwtVerify(url.searchParams.get('request') ?? '', certificate.publicKey, { typ: 'oauth-authz-req+jwt', issuer: CLIENT_ID, audience: provider.issuer });
    return payload;
  }

  it('sends the parameters of its authorization request in a JWS that its key signs, which names that key and its certificate', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const resource = 'https://tdf.fictional.test';

    const { url, checks } = await clientFacing(provider, { credentials: keyedCredentials({}, true), resource }).startAuthorization();

    const { protectedHeader } = await jwtVerify(url.searchParams.get('request') ?? '', certificate.publicKey);
    assert.deepEqual(protectedHeader, await headerNamingTheKey('oauth-authz-req+jwt'));
    const { iss, aud, iat, nbf, exp, jti, ...parameters } = await verifiedRequest(url, provider);
    assert.deepEqual(parameters, {
      response_type: 'code',
      client_id: CLIENT_ID,
      redirect_uri: 'https://portail.fictional.test/auth/callback',
      scope: 'openid profile email',
      state: checks.state,
      nonce: checks.nonce,
      // The challenge of the verifier (RFC 7636, section 4.2).
      code_challenge: createHash('sha256').update(checks.codeVerifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource,
    });
    assert.ok(typeof jti === 'string' && jti !== '', 'the request has an identifier of its own');
  });

  // OpenID Connect Core, section 6.1, requires those there too.
  it('leaves in the query of a signed authorization request only the client ID, the response type and the scope', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);

    const { url } = await clientFacing(provider, { credentials: keyedCredentials({}, true), resource: 'https://tdf.fictional.test' }).startAuthorization();

    const { request, ...query } = Object.fromEntries(url.searchParams);
    assert.deepEqual(query, { client_id: CLIENT_ID, response_type: 'code', scope: 'openid profile email' });
  });

  // A provider may check the expiry only after the person has typed their
  // password; the portal awaits them ten minutes.
  it('has a signed authorization request hold for the ten minutes in which it awaits the person', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);

    const { url } = await clientFacing(provider, { credentials: keyedCredentials({}, true) }).startAuthorization();

    const { iat = 0, nbf, exp } = await verifiedRequest(url, provider);
    assert.deepEqual([nbf, exp], [iat, iat + 600]);
  });

  // The request travels through the browser, and names the issuer and the
  // audience of an assertion (RFC 9101, section 10.8).
  it('names no subject in a signed authorization request, which therefore cannot pass for a client assertion', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);

    const { url } = await clientFacing(provider, { credentials: keyedCredentials({}, true) }).startAuthorization();

    assert.equal((await verifiedRequest(url, provider)).sub, undefined);
  });

  it('signs in with a signed authorization request', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;

    const { user } = await signIn(clientFacing(provider, { credentials: keyedCredentials({}, true) }), provider);

    assert.deepEqual(user, ALICE);
  });

  it('refuses a callback whose state is not the one its signed authorization request held', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider, { credentials: keyedCredentials({}, true) });
    const { url, checks } = await client.startAuthorization();
    const callback = provider.authorize(url);
    callback.searchParams.set('state', 'a-state-of-someone-else');

    await assert.rejects(client.completeAuthorization(callback, checks));
    assert.equal(provider.tokenRequests.length, 0, 'the code is not exchanged');
  });

  it('refuses an ID token whose nonce is not the one its signed authorization request held', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider, { credentials: keyedCredentials({}, true) });
    const { url, checks } = await client.startAuthorization();
    const callback = provider.authorize(url);
    // Another sign-in, whose nonce the provider puts in its ID tokens next.
    provider.authorize((await client.startAuthorization()).url);

    await assert.rejects(client.completeAuthorization(callback, checks), (error: unknown) => {
      assert.match(String(fieldOf(fieldOf(error, 'cause'), 'message')), /nonce/);
      return true;
    });
  });

  it('authenticates its authorization request with the shared secret when it has no key', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    provider.claims = STANDARD_CLAIMS;
    const client = clientFacing(provider, { credentials: { method: 'client_secret_jwt', secret: SHARED_SECRET, signsRequests: true } });

    const { url, checks } = await client.startAuthorization();

    const { protectedHeader, payload } = await jwtVerify(url.searchParams.get('request') ?? '', Buffer.from(SHARED_SECRET), { issuer: CLIENT_ID, audience: provider.issuer });
    assert.deepEqual(protectedHeader, { alg: 'HS256', typ: 'oauth-authz-req+jwt' });
    assert.deepEqual([payload.state, payload.nonce], [checks.state, checks.nonce]);
    assert.deepEqual((await client.completeAuthorization(provider.authorize(url), checks)).user, ALICE);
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

    const { user } = await signIn(client, provider);

    assert.deepEqual(user, ALICE);
  });

  it('hints the provider with the ID token at the end of the session', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;

    const { tokens } = await signIn(client, provider);
    const { searchParams } = await client.endSessionUrl(tokens.idToken);

    assert.equal(searchParams.get('id_token_hint')?.split('.').length, 3);
  });

  it('sends no ID token through the browser at the end of the session when it came encrypted', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };

    const { tokens } = await signIn(client, provider);
    const { searchParams } = await client.endSessionUrl(tokens.idToken);

    assert.equal(tokens.idToken, null);
    assert.equal(searchParams.get('id_token_hint'), null);
    assert.equal(searchParams.get('client_id'), CLIENT_ID, 'the provider still knows which client asks');
    assert.equal(searchParams.get('post_logout_redirect_uri'), 'https://portail.fictional.test/');
  });

  it('forgets the ID token of a session once a refresh brings an encrypted one', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    const { tokens } = await signIn(client, provider);

    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };
    const refreshed = await client.refreshTokens(tokens.refreshToken ?? '', tokens.idToken);

    assert.notEqual(tokens.idToken, null);
    assert.equal(refreshed.idToken, null);
  });

  it('keeps the ID token of a session when a refresh brings none', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    const { tokens } = await signIn(client, provider);

    provider.issuesIdTokens = false;
    const refreshed = await client.refreshTokens(tokens.refreshToken ?? '', tokens.idToken);

    assert.notEqual(tokens.idToken, null);
    assert.equal(refreshed.idToken, tokens.idToken);
  });

  it('still sends no ID token at the end of a session whose ID token came encrypted once a refresh brings none', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);
    const client = clientFacing(provider);
    provider.claims = STANDARD_CLAIMS;
    provider.encryption = { key: encryptionKeyOf(client), alg: 'ECDH-ES', enc: 'A256GCM', namesKey: true };
    const { tokens } = await signIn(client, provider);

    provider.issuesIdTokens = false;
    const refreshed = await client.refreshTokens(tokens.refreshToken ?? '', tokens.idToken);
    const { searchParams } = await client.endSessionUrl(refreshed.idToken);

    assert.equal(refreshed.idToken, null);
    assert.equal(searchParams.get('id_token_hint'), null);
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

    // openid-client refuses a response whose ID token is still encrypted.
    assert.equal(refreshed.accessToken, 'fictional-access-token');
  });

  it('refuses a key that signs its assertions as the key it decrypts with', async () => {
    const provider = await FakeProvider.forClient(CLIENT_ID);

    for (const labels of [{ decryptionKey: KEY_LABEL }, { publishedAssertionKeys: [NEXT_KEY_LABEL], decryptionKey: NEXT_KEY_LABEL }]) {
      assert.throws(() => clientFacing(provider, { credentials: keyedCredentials(labels) }), /a key that the portal signs its client assertions with/);
    }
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
