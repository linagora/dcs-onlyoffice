import { type Browser, expect, type Locator, type Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './accounts.ts';

// What the administration page edits of an entry: its validity period as its
// first and last days.
export interface Terms {
  classification: string;
  categories: string[];
  validFrom: string;
  validThrough: string;
}

// The demo seed's entries (deploy/directory/seeds/demo.json), which every test
// that changes one restores. A provider that gives the demo accounts
// addresses under another domain, as a hosted stack's may, names it in the
// environment's DEMO_MAIL_DOMAIN, and the stack's seed holds the same
// clearances under it.
const MAIL_DOMAIN = process.env.DEMO_MAIL_DOMAIN || 'dcs.test';
export const ALICE = `alice.martin@${MAIL_DOMAIN}`;
export const ALICE_TERMS: Terms = {
  classification: 'DIFFUSION RESTREINTE',
  categories: ['Special Handling:SPECIAL FRANCE', 'Context:NATIONAL', 'Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:FRA'],
  validFrom: '2026-01-01',
  validThrough: '2035-12-31',
};
export const BOB = `bob.walker@${MAIL_DOMAIN}`;
export const BOB_TERMS: Terms = {
  classification: 'DIFFUSION RESTREINTE',
  categories: ['Context:NORTHWIND 26', 'Releasable To:NATO', 'Releasable To:GBR'],
  validFrom: '2026-01-01',
  validThrough: '2035-12-31',
};
export const CHLOE = `chloe.bernard@${MAIL_DOMAIN}`;
export const CHLOE_TERMS: Terms = { classification: 'NON PROTEGE', categories: [], validFrom: '2026-01-01', validThrough: '2035-12-31' };

export const ERIN = `erin.petit@${MAIL_DOMAIN}`;
// Dan holds a clearance under DEMO-ALLIANCE alone in the demo seed, and bob
// one under each demo policy.
export const DAN = `dan.moreau@${MAIL_DOMAIN}`;

// The form of a person's entry under a policy, DEMO-FR unless said otherwise.
export function entryForm(page: Page, email: string, policy = 'DEMO-FR'): Locator {
  return page.getByRole('form', { name: `Clearance of ${email} under ${policy}`, exact: true });
}

// The row of the administration page that holds an entry.
export function entryRow(page: Page, email: string): Locator {
  return page.getByRole('row').filter({ has: entryForm(page, email) });
}

// The columns of the administration page's rows, in their order.
const ENTRY_COLUMNS = ['person', 'identity', 'nationality', 'policy', 'source', 'clearance'] as const;

// A cell of the row that holds an entry.
export function entryCell(page: Page, email: string, column: (typeof ENTRY_COLUMNS)[number]): Locator {
  return entryRow(page, email).getByRole('cell').nth(ENTRY_COLUMNS.indexOf(column));
}

export async function shownTerms(page: Page, email: string): Promise<Terms> {
  const form = entryForm(page, email);
  const categories: string[] = [];
  for (const checkbox of await form.getByRole('checkbox').all()) {
    if (await checkbox.isChecked()) {
      categories.push((await checkbox.getAttribute('value')) ?? '');
    }
  }
  return {
    classification: await form.getByLabel('Highest classification').inputValue(),
    categories,
    validFrom: await form.getByLabel('Valid from').inputValue(),
    validThrough: await form.getByLabel('Valid through').inputValue(),
  };
}

// Saves an entry's terms through the administration page, as an administrator.
export async function saveTerms(page: Page, email: string, terms: Terms): Promise<void> {
  await page.goto('/admin/clearances');
  const form = entryForm(page, email);
  await form.getByLabel('Highest classification').selectOption(terms.classification);
  for (const checkbox of await form.getByRole('checkbox').all()) {
    await checkbox.setChecked(terms.categories.includes((await checkbox.getAttribute('value')) ?? ''));
  }
  await form.getByLabel('Valid from').fill(terms.validFrom);
  await form.getByLabel('Valid through').fill(terms.validThrough);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('status')).toHaveText(`Clearance of ${email} saved.`);
}

// Saves an entry's terms from an administrator's page of its own, which leaves
// the test's other pages as they are, runs `during`, then saves `restored`
// again, whatever happens.
export async function withTerms(browser: Browser, email: string, terms: Terms, restored: Terms, during: () => Promise<void>): Promise<void> {
  const administrator = await signedInPage(browser, DEMO_ACCOUNTS.alice);
  try {
    await saveTerms(administrator, email, terms);
    await during();
  } finally {
    await saveTerms(administrator, email, restored);
    await administrator.context().close();
  }
}

// A last valid day that has passed: an entry that ends on it grants nothing.
export function yesterday(): string {
  return new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

// The current day and the next, UTC, as the portal's date fields take them.
export function today(): string {
  return new Date().toISOString().slice(0, 10);
}

export function tomorrow(): string {
  return new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
}
