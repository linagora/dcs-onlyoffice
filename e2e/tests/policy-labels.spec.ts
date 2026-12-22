import { DEMO_ACCOUNTS, type DemoAccount } from './support/accounts.ts';
import { RELEASABLE_TO as NATIONS } from './support/demo-labels.ts';
import { openDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { baseLabelButton, baseLabelForm, chooseLabel, newPortionForm, offeredCategories, offeredClassifications } from './support/labels.ts';

const NON_PROTEGE = 'NON PROTÉGÉ';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

// What the panel offers each person for a new portion, up to their highest
// classification: an author never writes what they could not read. A nation
// that their clearance does not hold still goes beside one it holds. The demo
// document lies outside any mission's space: no value of the Context tag set
// is offered there.
const OFFERED: [DemoAccount, { classifications: string[]; highest: string; categories: string[]; readsSpecialFrance: boolean }][] = [
  [
    DEMO_ACCOUNTS.alice,
    { classifications: [NON_PROTEGE, DIFFUSION_RESTREINTE], highest: DIFFUSION_RESTREINTE, categories: ['SPÉCIAL FRANCE', ...NATIONS], readsSpecialFrance: true },
  ],
  [DEMO_ACCOUNTS.bob, { classifications: [NON_PROTEGE, DIFFUSION_RESTREINTE], highest: DIFFUSION_RESTREINTE, categories: NATIONS, readsSpecialFrance: false }],
  [DEMO_ACCOUNTS.chloe, { classifications: [NON_PROTEGE], highest: NON_PROTEGE, categories: [], readsSpecialFrance: false }],
];
for (const [account, { classifications, highest, categories, readsSpecialFrance }] of OFFERED) {
  test.describe(`signed in as ${account.login}`, () => {
    test.use({ account });

    test('a new portion only takes the values that the clearance allows', async ({ page }) => {
      await openDocument(page, 'exercise-northwind');

      const form = newPortionForm(page);
      await expect(form.getByTestId('resulting-label')).toHaveText('No label yet');
      expect(await offeredClassifications(form)).toEqual(['Choose a classification', ...classifications]);
      await chooseLabel(form, highest);
      expect(await offeredCategories(form)).toEqual(categories);
    });

    // The base label describes the document's unprotected content, so it keeps
    // every value: the form warns when the label closes the document to its
    // author.
    test('the base label takes any value outside the missions, with a warning when the clearance does not allow the label', async ({ page }) => {
      await openDocument(page, 'exercise-northwind');

      await baseLabelButton(page).click();
      const form = baseLabelForm(page);
      await expect(form.getByTestId('resulting-label')).toHaveText(NON_PROTEGE);
      expect(await offeredClassifications(form)).toEqual([NON_PROTEGE, DIFFUSION_RESTREINTE]);
      await chooseLabel(form, SPECIAL_FRANCE);
      expect(await offeredCategories(form)).toEqual(['SPÉCIAL FRANCE', ...NATIONS]);
      await expect(form.getByTestId('base-label-closes-document')).toHaveText(
        readsSpecialFrance ? [] : ['Your clearance does not allow this label: once it is saved, you will not be able to open the document again.'],
      );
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
