import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { documentLogEntries, portalLog } from './support/deployment.ts';
import { moveCursorToStart, openDocument, openNewDocument, waitForEditorReady } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { insertTable, pluginFrame, pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion, leaveAndWaitForSave } from './support/portions.ts';

const NON_PROTEGE = 'NON PROTÉGÉ';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';

// The words that a portion's text starts with, which a copy retypes. The
// marker that every portion text of the tests ends with is not among them: the
// tests search everything the Document Server handled for it, and a copy in
// the body must not be what they find. The words hold more than the forty
// characters that make a copy.
const MOVEMENT_ORDER = 'Fictional movement order for the northern convoy crossing the river at dawn';

// The last paragraph of the template, by its position among the body's elements.
const CONTACT = 12;

// The panel looks in the document every three seconds.
const TWO_REREADS_MS = 7_000;

const WARNING =
  "The selected content already went through the editor in clear: it is protected from now on only, and copies made before, such as the editor's working files of this session, keep it.";

// Types the words at the end of the document, in a paragraph of their own,
// which the protection of existing content takes whole: the copy is all that
// the paragraph holds, so that what the confirmation shows is only the copy.
async function typeCopyInOwnParagraph(page: Page, words: string): Promise<void> {
  await moveCursorToStart(page);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(words);
}

// A document that has no base label counts as the least restrictive: a SPECIAL
// FRANCE portion is more restrictive than it, and its copy raises a warning.
test('Protect turns the paragraph that holds a copy in clear into a portion under the label of the portion copied, which the allied officer cannot read', async ({
  page,
  browser,
}) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  await typeCopyInOwnParagraph(page, MOVEMENT_ORDER);
  const warnings = panel.getByTestId('copy-in-clear');
  await expect(warnings).toHaveCount(1);

  // The author picked another label last: Protect gives the protection the
  // label of the portion that the copy came from, which the confirmation shows
  // with no choice of another, and leaves the author's pick in the form.
  await panel.getByRole('radio', { name: DIFFUSION_RESTREINTE, exact: true }).check();
  await warnings.getByRole('button', { name: 'Protect', exact: true }).click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation.getByTestId('protection-preview')).toHaveText(MOVEMENT_ORDER);
  await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(confirmation.getByRole('radio')).toHaveCount(0);
  await expect(panel.getByRole('radio', { name: DIFFUSION_RESTREINTE, exact: true })).toBeChecked();
  await expect(panel.getByRole('radio', { name: SPECIAL_FRANCE, exact: true })).not.toBeChecked();
  // A lower label picked in the form meanwhile is not the protection's.
  await panel.getByRole('radio', { name: NON_PROTEGE, exact: true }).check();
  await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(confirmation.getByTestId('protection-warning')).toHaveText(WARNING);
  await confirmation.getByRole('button', { name: 'Protect the selection' }).click();

  // The paragraph is a portion beside the one it copied, and the warning goes,
  // for good: the next rereads find no copy. The protection of existing
  // content takes a paragraph's text with its break.
  await expect(panel.getByTestId('portion-item')).toHaveCount(2);
  await expect(panel.getByTestId('portion-marking')).toHaveText([SPECIAL_FRANCE, SPECIAL_FRANCE]);
  await expect(panel.getByTestId('portion-text').filter({ hasText: new RegExp(`^${MOVEMENT_ORDER}\\s*$`) })).toHaveCount(1);
  await expect(warnings).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(0);
  // The form still holds the author's own pick.
  await expect(panel.getByRole('radio', { name: NON_PROTEGE, exact: true })).toBeChecked();

  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  try {
    await openDocument(bob, documentId);
    await expect(pluginPanel(bob).getByTestId('portion-notice')).toHaveText(['Access denied', 'Access denied']);
  } finally {
    await bob.context().close();
  }

  const saved = await forceSavedDocx(page, documentId, (docx) => docx.portionParts.length === 2);
  expect(saved.portionParts).toEqual([
    expect.objectContaining({ label: SPECIAL_FRANCE_CODE, encoding: 'ztdf' }),
    expect.objectContaining({ label: SPECIAL_FRANCE_CODE, encoding: 'ztdf' }),
  ]);
  expect(saved.allText).not.toContain(MOVEMENT_ORDER);
  // The journal holds the entry of a protection of existing content, which
  // names one of the two portions, and none of the text.
  const portionIds = saved.portionParts.flatMap((part) => (part.id === null ? [] : [part.id]));
  await expect
    .poll(() => documentLogEntries(since, 'Existing content protected in the panel', documentId))
    .toEqual([
      expect.objectContaining({
        portion: expect.stringMatching(new RegExp(`^(${portionIds.join('|')})$`)),
        after: { label: SPECIAL_FRANCE_CODE, version: 1 },
        user: 'alice',
      }),
    ]);
  expect(portalLog(since)).not.toContain(MOVEMENT_ORDER);
});

test('cancelling the confirmation changes nothing and keeps the warning, which still protects the copy afterwards', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  await typeCopyInOwnParagraph(page, MOVEMENT_ORDER);
  const warnings = panel.getByTestId('copy-in-clear');
  await expect(warnings).toHaveCount(1);
  // The form keeps the label of the portion inserted last: the author picks
  // another one, so that the copy's label cannot pass for the author's pick.
  await panel.getByRole('radio', { name: DIFFUSION_RESTREINTE, exact: true }).check();

  await warnings.getByRole('button', { name: 'Protect', exact: true }).click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation.getByTestId('protection-preview')).toHaveText(MOVEMENT_ORDER);
  await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(SPECIAL_FRANCE);
  await confirmation.getByRole('button', { name: 'Cancel' }).click();

  // The label of that protection did not stay in the form: a protection that
  // the author starts next is under their own pick.
  await panel.getByRole('button', { name: 'Protect the selection' }).click();
  await expect(confirmation.getByTestId('protection-preview')).toHaveText(MOVEMENT_ORDER);
  await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await confirmation.getByRole('button', { name: 'Cancel' }).click();

  // The warning stays through the next rereads, with the paragraph it names,
  // and nothing reached the journal.
  await expect(confirmation).toHaveCount(0);
  await expect(panel.getByTestId('protection-failure')).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(1);
  await expect(panel.getByTestId('portion-item')).toHaveCount(1);
  await forceSavedDocx(page, documentId, (docx) => docx.bodyText.includes(MOVEMENT_ORDER) && docx.portionParts.length === 1);
  expect(documentLogEntries(since, 'Existing content protected in the panel', documentId)).toEqual([]);

  await warnings.getByRole('button', { name: 'Protect', exact: true }).click();
  await panel.getByTestId('protection-confirmation').getByRole('button', { name: 'Protect the selection' }).click();
  await expect(panel.getByTestId('portion-item')).toHaveCount(2);
  await expect(warnings).toHaveCount(0);
});

test('a copy in a table offers Show only', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });

  await insertTable(await pluginFrame(page), CONTACT, MOVEMENT_ORDER);

  // A table's paragraphs do not pass the checks of the protection of existing
  // content, which the panel does not make for them.
  const warnings = panel.getByTestId('copy-in-clear');
  await expect(warnings).toHaveCount(1);
  await expect(warnings.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toHaveCount(0);
});

test('a copy found by a reader who cannot edit offers Show only', async ({ page }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  await typeCopyInOwnParagraph(page, MOVEMENT_ORDER);
  // Its author is offered Protect for the same paragraph.
  await expect(pluginPanel(page).getByTestId('copy-in-clear').getByRole('button', { name: 'Protect', exact: true })).toBeVisible();
  await leaveAndWaitForSave([page], documentId, 1);

  await page.getByRole('link', { name: `Read ${documentId}.docx` }).click();
  await waitForEditorReady(page);
  const warnings = pluginPanel(page).getByTestId('copy-in-clear');
  await expect(warnings).toHaveCount(1);
  await expect(warnings.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toHaveCount(0);
});
