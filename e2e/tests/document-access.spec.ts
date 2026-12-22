import type { Locator, Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { RELEASABLE_TO } from './support/demo-labels.ts';
import { browserFetch, openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { baseLabelButton, baseLabelForm, offeredCategories, offeredClassifications, setBaseLabel } from './support/labels.ts';
import { storedDocx } from './support/portions.ts';

const NON_PROTEGE = 'NON PROTÉGÉ';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

// Gives the open document a base label. The panel has the portal save the
// document at once, so the stored file, which the portal checks, soon
// carries it.
async function storeBaseLabel(page: Page, documentId: string, marking: string, classification: string, category: string | null): Promise<void> {
  await setBaseLabel(page, marking);
  await expect
    .poll(
      async () => {
        const label = (await storedDocx(page, documentId)).bindings[0]?.label;
        return label?.classification === classification && (category === null || label.categories.some((entry) => entry.values.includes(category)));
      },
      { timeout: 30_000, intervals: [1_000] },
    )
    .toBe(true);
}

async function restrictedRows(page: Page, marking: string): Promise<number> {
  await page.goto('/');
  return page.locator('tr.restricted-document', { hasText: marking }).count();
}

// A document opens only for people whose clearance allows its base label,
// which covers its content in clear. The others see it listed with that
// label's marking only, since its name can be sensitive too.
test('a document beyond a clearance is listed without its name, and does not open', async ({ page, browser }) => {
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  const before = await restrictedRows(bob, SPECIAL_FRANCE);

  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await storeBaseLabel(page, documentId, SPECIAL_FRANCE, 'DIFFUSION RESTREINTE', 'SPECIAL FRANCE');

  expect(await restrictedRows(bob, SPECIAL_FRANCE)).toBe(before + 1);
  expect(await bob.content()).not.toContain(documentId);

  for (const address of ['edit', 'view', 'download']) {
    const response = await browserFetch(bob, `/documents/${documentId}/${address}`);
    expect(response.status).toBe(403);
    const refusal = response.body.toString('utf8');
    expect(refusal).toContain(SPECIAL_FRANCE);
    expect(refusal).not.toContain(documentId);
  }
  expect((await browserFetch(bob, `/documents/${documentId}/forcesave`, 'POST')).status).toBe(403);
  // The policy relay answers about it as it answers about a document that
  // does not exist, so that its answers do not tell which documents exist.
  for (const id of [documentId, 'fictional-missing-document']) {
    const locks = await browserFetch(bob, `/api/policy/documents/${id}/locks`);
    expect({ status: locks.status, body: locks.body.toString('utf8') }, id).toEqual({ status: 403, body: '{"error":"Access denied"}' });
  }
  await bob.context().close();
});

// Anyone may raise a base label; lowering it is offered only to
// administrators whose clearance allows the current label.
test('lowering the base label is offered only to administrators cleared for it', async ({ page, browser }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await storeBaseLabel(page, documentId, DIFFUSION_RESTREINTE, 'DIFFUSION RESTREINTE', null);
  const startedForm = async (reader: Page): Promise<Locator> => {
    await baseLabelButton(reader).click();
    const form = baseLabelForm(reader);
    await expect(form.getByTestId('resulting-label')).toHaveText(DIFFUSION_RESTREINTE);
    return form;
  };

  const aliceForm = await startedForm(page);
  expect(await offeredClassifications(aliceForm)).toEqual([NON_PROTEGE, DIFFUSION_RESTREINTE]);
  await expect(aliceForm.getByTestId('raising-only')).toHaveCount(0);

  // A release to nations does not lower a label released to none.
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, documentId);
  const bobForm = await startedForm(bob);
  expect(await offeredClassifications(bobForm)).toEqual([DIFFUSION_RESTREINTE]);
  expect(await offeredCategories(bobForm)).toEqual(['SPÉCIAL FRANCE', ...RELEASABLE_TO]);
  await expect(bobForm.getByTestId('raising-only')).toBeVisible();
  await bob.context().close();
});
