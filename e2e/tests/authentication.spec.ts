import { createHash, randomUUID, X509Certificate } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import { calculateJwkThumbprint, decodeJwt, decodeProtectedHeader } from 'jose';
import { DEMO_ACCOUNTS, fillIdpLoginForm, signedInPage, signIn } from './support/accounts.ts';
import { PORTAL, portalLogEntries, withPortalKeys, withPortalSettings, withSignInSettings } from './support/deployment.ts';
import { editorPageConfig, waitForEditorReady, watchEditorLoads } from './support/documents.ts';
import { arrayField, field } from './support/json.ts';
import { IDP } from './support/opentdf.ts';

test('an anonymous visitor signs in at the IdP and lands on the page they asked for', async ({ page }) => {
  await page.goto('/documents/exercise-northwind/edit');
  await expect(page).toHaveURL(/\/\/idp\./);

  await fillIdpLoginForm(page, DEMO_ACCOUNTS.bob);

  await expect(page).toHaveURL(/\/documents\/exercise-northwind\/edit$/);
});

test('a signed-in user opens a document under their own name', async ({ page }) => {
  watchEditorLoads(page);
  await signIn(page, DEMO_ACCOUNTS.alice);
  await page.getByRole('link', { name: 'exercise-northwind.docx', exact: true }).click();
  await waitForEditorReady(page);

  const { editorConfig } = await editorPageConfig(page);
  expect(editorConfig.user).toEqual({ id: 'alice', name: 'Alice Martin' });
});

// Some providers do not decode the client ID and secret that HTTP Basic
// carries form-encoded, as RFC 6749 asks: the portal can send them in the
// request body instead. The local IdP then refuses any other method.
test('the portal signs in at a provider that takes the client secret in the request body', async ({ page }) => {
  await withSignInSettings({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_post' }, async () => {
    await signIn(page, DEMO_ACCOUNTS.alice);
  });
});

// For a provider that cannot verify a signature, the secret authenticates the
// portal's assertions with an HMAC, and never travels. The local IdP then
// refuses any other method.
test('the portal signs in with assertions that the client secret authenticates', async ({ page }) => {
  await withSignInSettings({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: 'client_secret_jwt' }, async () => {
    await signIn(page, DEMO_ACCOUNTS.alice);
  });
});

// Where an address leads the browser, which does not go there.
async function redirectionOf(page: Page, address: string): Promise<URL> {
  const location = (await page.request.get(address, { maxRedirects: 0 })).headers()['location'] ?? '';
  return new URL(location, PORTAL);
}

// What the IdP answers an authorization request of the portal's client with,
// in the fragment or in the query: the sign-in of the person, whom the IdP
// knows already, or an error.
async function answerTo(page: Page, parameters: Record<string, string>): Promise<'code' | 'error' | null> {
  const callback = await redirectionOf(page, `${IDP}/oauth2/authorize?${new URLSearchParams(parameters)}`);
  const answer = new URLSearchParams(callback.search === '' ? callback.hash.slice(1) : callback.search);
  return answer.has('error') ? 'error' : answer.has('code') ? 'code' : null;
}

test('the IdP refuses an authorization request without its state or its nonce', async ({ page }) => {
  await signIn(page, DEMO_ACCOUNTS.alice);
  const { state, nonce, ...others } = Object.fromEntries((await redirectionOf(page, '/auth/login')).searchParams);

  expect(await answerTo(page, { ...others, state: state ?? '', nonce: nonce ?? '' })).toBe('code');
  expect(await answerTo(page, { ...others, nonce: nonce ?? '' })).toBe('error');
  expect(await answerTo(page, { ...others, state: state ?? '' })).toBe('error');
});

// The JWS with those claims of its payload changed on the way, and its
// signature as it was.
function changedOnTheWay(jws: string, claims: Record<string, string>): string {
  const [header = '', , signature = ''] = jws.split('.');
  return `${header}.${Buffer.from(JSON.stringify({ ...decodeJwt(jws), ...claims })).toString('base64url')}.${signature}`;
}

// The browser carries the authorization request: in a JWS, its parameters
// cannot change on the way. The local IdP then refuses them unsigned, and
// refuses a JWS whose signature no longer matches its payload.
for (const [method, algorithm] of [
  ['private_key_jwt', 'ES256'],
  ['client_secret_jwt', 'HS256'],
] as const) {
  test(`people sign in with the signed authorization requests of a portal that uses ${method}, which the IdP refuses changed or unsigned`, async ({ page }) => {
    await withSignInSettings({ OIDC_TOKEN_ENDPOINT_AUTH_METHOD: method, OIDC_SIGNED_AUTHORIZATION_REQUEST: 'true' }, async () => {
      await signIn(page, DEMO_ACCOUNTS.alice);

      const { request = '', ...query } = Object.fromEntries((await redirectionOf(page, '/auth/login')).searchParams);
      expect(Object.keys(query).toSorted()).toEqual(['client_id', 'response_type', 'scope']);
      expect(decodeProtectedHeader(request).alg).toBe(algorithm);
      const { redirect_uri, state, nonce, code_challenge, code_challenge_method } = decodeJwt(request);
      // Changed on the way, the request gets no code. It goes first, under a
      // jti of its own, so that no refusal of a request already seen can stand
      // in for the check of its signature.
      const changed = changedOnTheWay(request, { state: 'changed-on-the-way', jti: randomUUID() });
      expect(await answerTo(page, { ...query, request: changed })).not.toBe('code');
      expect(await answerTo(page, { ...query, request })).toBe('code');
      const unsigned = Object.entries({ ...query, redirect_uri, state, nonce, code_challenge, code_challenge_method });
      expect(await answerTo(page, Object.fromEntries(unsigned.map(([name, value]) => [name, String(value)])))).toBe('error');
    });
  });
}

// The keys that the portal publishes at its jwks_uri for that use: those
// that verify its assertions, or the one that providers encrypt to.
async function publishedKeys(page: Page, use: 'sig' | 'enc'): Promise<unknown[]> {
  const answer = await page.request.get(`${PORTAL}/.well-known/jwks.json`);
  expect(answer.status()).toBe(200);
  return arrayField(await answer.json(), 'keys').filter((key) => field(key, 'use') === use);
}

// A published key as the certificate that it carries certifies it, and the
// members that should match: computed with Node's own export of the key, and
// jose's thumbprint (RFC 7638).
async function certifiedKey(key: unknown): Promise<{ published: Record<string, unknown>; certified: Record<string, unknown> }> {
  const certificate = Buffer.from(String(arrayField(key, 'x5c')[0] ?? ''), 'base64');
  const { x = '', y = '' } = new X509Certificate(certificate).publicKey.export({ format: 'jwk' });
  return {
    published: { kty: field(key, 'kty'), crv: field(key, 'crv'), x: field(key, 'x'), y: field(key, 'y'), kid: field(key, 'kid'), thumbprint: field(key, 'x5t#S256') },
    certified: {
      kty: 'EC',
      crv: 'P-256',
      x,
      y,
      kid: await calculateJwkThumbprint({ kty: 'EC', crv: 'P-256', x, y }),
      thumbprint: createHash('sha256').update(certificate).digest('base64url'),
    },
  };
}

// The portal authenticates at the token endpoint with an assertion that its
// key signs, and the local IdP requires it of the portal, with the key set
// that the job that readies the portal's token wrote: every sign-in shows
// that the IdP checked the assertion.
test('the portal publishes the key it signs its assertions with, which its certificate certifies', async ({ page }) => {
  const [key, ...others] = await publishedKeys(page, 'sig');

  expect(others).toEqual([]);
  expect(field(key, 'alg')).toBe('ES256');
  const { published, certified } = await certifiedKey(key);
  expect(published).toEqual(certified);
  await signIn(page, DEMO_ACCOUNTS.alice);
});

// The portal decrypts the ID tokens that a provider encrypts to it, with a
// key of its token that it publishes for encryption. The local IdP takes the
// key with the rest of the key set, and encrypts nothing unless a setting says
// so: people still sign in.
test('the portal publishes a key of its own that providers encrypt ID tokens to, which its certificate certifies', async ({ page }) => {
  const [key, ...others] = await publishedKeys(page, 'enc');
  const [signingKey] = await publishedKeys(page, 'sig');

  expect(others).toEqual([]);
  expect(field(key, 'alg')).toBe('ECDH-ES');
  const { published, certified } = await certifiedKey(key);
  expect(published).toEqual(certified);
  expect(field(key, 'kid')).not.toBe(field(signingKey, 'kid'));
  await signIn(page, DEMO_ACCOUNTS.alice);
});

// A change of key: the job readies the next key, which the portal publishes
// beside its own, and the local IdP takes at its start, before the portal
// signs with it; then the portal signs with it, still publishing the
// previous one. People sign in all along, each in a browser of their own,
// which the IdP has not signed in yet.
test('the portal publishes its next key before it signs with it, and people sign in all along', async ({ page, browser }) => {
  await withPortalKeys({ CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-client-next' }, async () => {
    expect(await publishedKeys(page, 'sig')).toHaveLength(2);
    await signIn(page, DEMO_ACCOUNTS.alice);
  });
  await withPortalKeys({ CLIENT_ASSERTION_KEY_LABEL: 'portal-client-next', CLIENT_ASSERTION_PUBLISHED_KEY_LABELS: 'portal-client' }, async () => {
    expect(await publishedKeys(page, 'sig')).toHaveLength(2);
    const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
    await bob.context().close();
  });
});

// A change of the key that the portal decrypts with: the job readies the new
// key, which the portal publishes alone, while it still decrypts with the
// previous one. People sign in all along.
test('after a change of the key it decrypts with, the portal publishes the new key alone, and people sign in all along', async ({ page }) => {
  const [previous] = await publishedKeys(page, 'enc');

  await withPortalKeys({ TOKEN_DECRYPTION_KEY_LABEL: 'portal-decryption-next', TOKEN_DECRYPTION_PREVIOUS_KEY_LABELS: 'portal-decryption' }, async () => {
    const [next, ...others] = await publishedKeys(page, 'enc');
    expect(others).toEqual([]);
    expect(field(next, 'kid')).not.toBe(field(previous, 'kid'));
    await signIn(page, DEMO_ACCOUNTS.alice);
  });
});

// The local IdP encrypts the ID tokens to the key that the portal publishes
// for encryption when it starts: people sign in as long as the portal holds
// that key, here a new one, and no longer once it holds the previous one
// alone, which shows that the ID tokens come encrypted. The portal's own tests
// cover the algorithms.
for (const [alg, enc] of [
  ['ECDH-ES', 'A256GCM'],
  ['ECDH-ES+A256KW', 'A256CBC-HS512'],
] as const) {
  test(`people sign in with ID tokens that the IdP, set to ${alg} and ${enc}, encrypts to the portal's key`, async ({ page, browser }) => {
    const settings = { IDP_ID_TOKEN_ENCRYPTION_ALG: alg, IDP_ID_TOKEN_ENCRYPTION_ENC: enc, TOKEN_DECRYPTION_KEY_LABEL: 'portal-decryption-next' };
    await withPortalKeys(settings, async () => {
      await signIn(page, DEMO_ACCOUNTS.alice);

      // The portal alone, with the key that deploy/.env names.
      await withPortalSettings({}, async () => {
        const since = new Date();
        const context = await browser.newContext();
        const refused = await context.newPage();
        await refused.goto('/');
        await fillIdpLoginForm(refused, DEMO_ACCOUNTS.bob);
        await expect(refused.getByRole('heading', { name: 'Sign-in failed' })).toBeVisible();
        const failure = portalLogEntries(since).find((entry) => field(entry, 'msg') === 'The sign-in could not be completed');
        expect(JSON.stringify(failure)).toContain('The ID token could not be decrypted');
        await context.close();
      });
    });
  });
}

// A provider may name the claims by URI, as WS-Federation's claim types do:
// the portal reads them under those names when its settings say so.
test('the portal reads the claims under the URIs that a provider names them by', async ({ page }) => {
  await withSignInSettings({ OIDC_CLAIM_NAMES: 'uri' }, async () => {
    await signIn(page, DEMO_ACCOUNTS.alice);

    const me: unknown = await (await page.request.get(`${PORTAL}/api/me`)).json();
    expect({ name: field(me, 'name'), email: field(me, 'email'), groups: arrayField(me, 'groups').toSorted() }).toEqual({
      name: 'Alice Martin',
      email: 'alice.martin@dcs.test',
      groups: ['dcs-maquette', 'dcs-maquette-admin'],
    });
  });
});

test('signing out ends both the portal session and the IdP session', async ({ page }) => {
  await signIn(page, DEMO_ACCOUNTS.alice);

  await page.getByRole('button', { name: 'Sign out' }).click();

  // Back on the portal, the visitor must sign in again: the IdP no longer
  // holds a session that would sign them in silently.
  await expect(page).toHaveURL(/\/\/idp\./);
  await expect(page.locator('input[name="user"]')).toBeVisible();
});

test("the portal knows the signed-in user's groups", async ({ page }) => {
  await signIn(page, DEMO_ACCOUNTS.alice);

  const groups = await page.evaluate(async () => {
    const me: unknown = await (await fetch('/api/me', { credentials: 'same-origin' })).json();
    return typeof me === 'object' && me !== null && 'groups' in me && Array.isArray(me.groups)
      ? me.groups.filter((group): group is string => typeof group === 'string')
      : null;
  });
  // The IdP does not keep the order of groups stable.
  expect(groups?.sort()).toEqual(['dcs-maquette', 'dcs-maquette-admin']);
});

// A code that the provider has already exchanged signs nobody in: the portal
// asks the person to sign in again, and its log alone says why.
test('a sign-in whose code the provider refuses asks the person to sign in again', async ({ page }) => {
  const callbacks: URL[] = [];
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname === '/auth/callback') {
      callbacks.push(url);
    }
  });
  await signIn(page, DEMO_ACCOUNTS.alice);
  const usedCode = callbacks[0]?.searchParams.get('code') ?? '';
  expect(usedCode).not.toBe('');

  // A second sign-in, whose state the portal awaits, comes back with the
  // code that the first one used. Its redirections are followed by hand, the
  // provider's session signing the person in at once.
  const callback = await redirectionOf(page, (await redirectionOf(page, '/auth/login')).href);
  expect(callback.pathname).toBe('/auth/callback');
  callback.searchParams.set('code', usedCode);
  const since = new Date();
  const answer = await page.goto(callback.href);

  expect(answer?.status()).toBe(400);
  await expect(page.getByRole('heading', { name: 'Sign-in failed' })).toBeVisible();
  await expect(page.getByText('Please sign in again.')).toBeVisible();
  // The log says why, with what the provider answered.
  const failure = portalLogEntries(since).find((entry) => field(entry, 'msg') === 'The sign-in could not be completed');
  expect(typeof field(field(failure, 'err'), 'message')).toBe('string');
});
