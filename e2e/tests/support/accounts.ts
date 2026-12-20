import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { type Browser, type BrowserContextOptions, expect, type Page } from '@playwright/test';
import { PORTAL } from './deployment.ts';
import { watchEditorLoads } from './documents.ts';

export interface DemoAccount {
  login: string;
  password: string;
  name: string;
}

// Fictional accounts of the local IdP (deploy/idp/users.json).
export const DEMO_ACCOUNTS = {
  alice: demoAccount('alice', 'Alice Martin'),
  bob: demoAccount('bob', 'Bob Walker'),
  chloe: demoAccount('chloe', 'Chloe Bernard'),
  // No clearance in the directory.
  dan: demoAccount('dan', 'Dan Moreau'),
  // A clearance whose validity period has ended.
  erin: demoAccount('erin', 'Erin Petit'),
} as const satisfies Record<string, DemoAccount>;

// The local IdP's password of a demo account is its login. A provider that
// holds the accounts with other passwords, as a hosted stack's may, takes
// them from the environment: DEMO_PASSWORD_ALICE for alice, and so on.
function demoAccount(login: string, name: string): DemoAccount {
  return { login, password: process.env[`DEMO_PASSWORD_${login.toUpperCase()}`] || login, name };
}

export async function fillIdpLoginForm(page: Page, account: DemoAccount): Promise<void> {
  await page.locator('input[name="user"]').fill(account.login);
  await page.locator('input[name="password"]').fill(account.password);
  await page.locator('button[type="submit"]').first().click();
}

export async function signIn(page: Page, account: DemoAccount): Promise<void> {
  await page.goto('/');
  const signInAtProvider = await providerSignIn();
  await signInAtProvider(page, account);
  await expect(page.getByText(`Signed in as ${account.name}`)).toBeVisible();
}

// Signs in on the provider's page, to which the portal has led the browser.
type ProviderSignIn = (page: Page, account: DemoAccount) => Promise<void>;

// The local IdP's form, unless the environment's SIGN_IN_MODULE gives the
// absolute path of a module for a provider whose page differs, as a hosted
// stack's may: a module that exports signInAtProvider(page, account).
async function providerSignIn(): Promise<ProviderSignIn> {
  const modulePath = process.env.SIGN_IN_MODULE;
  if (!modulePath) {
    return signInAtLocalIdp;
  }
  const module: unknown = await import(pathToFileURL(path.resolve(modulePath)).href);
  if (!exportsProviderSignIn(module)) {
    throw new Error(`SIGN_IN_MODULE ${modulePath} exports no signInAtProvider function`);
  }
  return module.signInAtProvider;
}

function exportsProviderSignIn(value: unknown): value is { signInAtProvider: ProviderSignIn } {
  return typeof value === 'object' && value !== null && 'signInAtProvider' in value && typeof value.signInAtProvider === 'function';
}

async function signInAtLocalIdp(page: Page, account: DemoAccount): Promise<void> {
  await expect(page).toHaveURL(/\/\/idp\./);
  await fillIdpLoginForm(page, account);
}

// Signs each account in at the portal, in a session of its own that it then
// closes: a clearance that the seed grants by e-mail address waits for that
// sign-in, which attaches it to the account's subject.
export async function signInEach(browser: Browser, accounts: readonly DemoAccount[]): Promise<void> {
  for (const account of accounts) {
    await (await signedInPage(browser, account)).context().close();
  }
}

// A second, independent browser session, for co-editing scenarios, with more
// context options if need be, such as recording a video.
export async function signedInPage(browser: Browser, account: DemoAccount, options: BrowserContextOptions = {}): Promise<Page> {
  const context = await browser.newContext({ ignoreHTTPSErrors: true, baseURL: PORTAL, ...options });
  const page = await context.newPage();
  watchEditorLoads(page);
  await signIn(page, account);
  return page;
}
