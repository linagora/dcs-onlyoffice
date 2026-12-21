import { DEMO_ACCOUNTS, type DemoAccount } from './support/accounts.ts';
import { markingsAllowedTo, OUTSIDE_MISSIONS_MARKINGS } from './support/demo-labels.ts';
import { openDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { pluginPanel } from './support/plugin.ts';

// The demo document lies outside any mission's space: the panel offers no
// label of a mission's context there.
test("the labelling panel offers alice the labels outside any mission that alice's clearance allows", async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  await expect(pluginPanel(page).getByTestId('label-marking')).toHaveText(markingsAllowedTo(['OTAN', 'FRA'], true));
});

// An author never writes what they could not read; the base label describes
// the document's unprotected content, so it keeps every choice.
const OFFERED: [DemoAccount, string[]][] = [
  [DEMO_ACCOUNTS.bob, markingsAllowedTo(['OTAN', 'GBR'], false)],
  [DEMO_ACCOUNTS.chloe, ['NON PROTÉGÉ']],
];
for (const [account, markings] of OFFERED) {
  test.describe(`signed in as ${account.login}`, () => {
    test.use({ account });

    test('new portions offer only the labels the clearance allows, and the base label every label outside any mission', async ({ page }) => {
      await openDocument(page, 'exercise-northwind');

      const panel = pluginPanel(page);
      await expect(panel.getByTestId('label-marking')).toHaveText(markings);
      await expect(panel.getByLabel('Base label').locator('option')).toHaveText(OUTSIDE_MISSIONS_MARKINGS);
    });
  });
}

test('the portal relays policy requests only for signed-in users', async ({ page }) => {
  await openDocument(page, 'exercise-northwind');

  const status = await page.evaluate(async () => {
    const signedIn = await fetch('/api/policy/policies', { credentials: 'same-origin' });
    const anonymous = await fetch('/api/policy/policies', { credentials: 'omit' });
    return { signedIn: signedIn.status, anonymous: anonymous.status };
  });
  expect(status).toEqual({ signedIn: 200, anonymous: 401 });
});

// A path starting with "//" after the relay prefix would name another host.
test('the policy relay reaches no other host than the policy service', async ({ page }) => {
  const answer = await page.evaluate(async () => {
    const response = await fetch('/api/policy//portal:3000/healthz', { credentials: 'same-origin' });
    return { status: response.status, body: await response.text() };
  });
  expect(answer.body).not.toContain('"status":"ok"');
  expect(answer.status).toBe(404);
});
