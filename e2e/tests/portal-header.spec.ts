import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS } from './support/accounts.ts';
import { expect, test } from './support/fixtures.ts';

// The name of ONLYOFFICE Docs or of one of its forks, which the portal's pages
// do not show.
const DOCUMENT_SERVER_NAME = /ONLYOFFICE|Euro-Office|ElixirOffice/i;

// Bob is no administrator: the administration pages answer with a message
// page.
test.use({ account: DEMO_ACCOUNTS.bob });

test("the portal's pages show DCS in their header and title, and name no Document Server", async ({ page }) => {
  await expectNamedDcs(page);

  await page.goto('/admin/journal');
  await expect(page.getByText('This page is reserved to administrators.')).toBeVisible();
  await expectNamedDcs(page);
});

// The page's header and title name DCS, and no Document Server.
async function expectNamedDcs(page: Page): Promise<void> {
  const header = page.getByRole('banner');
  await expect(header.getByRole('heading', { level: 1 })).toHaveText('DCS');
  await expect(header).not.toContainText(DOCUMENT_SERVER_NAME);
  await expect(page).toHaveTitle(/ - DCS$/);
  await expect(page).not.toHaveTitle(DOCUMENT_SERVER_NAME);
}
