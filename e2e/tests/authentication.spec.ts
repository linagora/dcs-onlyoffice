import { expect, test } from '@playwright/test';
import { DEMO_ACCOUNTS, fillIdpLoginForm, signIn } from './support/accounts.ts';
import { portalLogEntries, withSignInSettings } from './support/deployment.ts';
import { editorPageConfig, waitForEditorReady, watchEditorLoads } from './support/documents.ts';
import { field } from './support/json.ts';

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
  const redirectionOf = async (address: string): Promise<string> => (await page.request.get(address, { maxRedirects: 0 })).headers()['location'] ?? '';
  const callback = new URL(await redirectionOf(await redirectionOf('/auth/login')));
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
