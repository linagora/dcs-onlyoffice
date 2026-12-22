import type { Locator, Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { RELEASABLE_TO } from './support/demo-labels.ts';
import { portalLog, portionJournal } from './support/deployment.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { pageMarkingTexts, parsedTag } from './support/docx.ts';
import { expect, test } from './support/fixtures.ts';
import { categoryChoice, chooseLabel, offeredCategories, offeredClassifications, setBaseLabel } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { pluginFrame, pluginPanel, relabelPortionPart, watchPanelFor } from './support/plugin.ts';
import { documentWithPortion, forceSavedDocx, insertPortion, placeholderLinks, savedPortion } from './support/portions.ts';

const NON_PROTEGE = 'NON PROTÉGÉ';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const RELEASED_TO_NATO_AND_GBR = 'DIFFUSION RESTREINTE – DIFFUSION OTAN, GBR';
const RELEASED_TO_GBR = 'DIFFUSION RESTREINTE – DIFFUSION GBR';
const WITH_MORE_RESTRICTIVE_PORTIONS = `${DIFFUSION_RESTREINTE} – CONTIENT DES PORTIONS PLUS RESTRICTIVES`;
// The demo SPIF's codes for these labels, which the journal names.
const NON_PROTEGE_CODE = 'DEMO-FR:1';
const DIFFUSION_RESTREINTE_CODE = 'DEMO-FR:2';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
// What a portion says when its label in clear is not the label bound to its
// envelope: never while a changed portion's new envelope opens.
const LABEL_MISMATCH = "The label in clear does not match the label bound to this portion's envelope, shown above.";

// Starts the change of the page's only portion: its place in the panel, which
// holds the form.
async function startChange(page: Page): Promise<Locator> {
  const item = pluginPanel(page).getByTestId('portion-item');
  await item.getByRole('button', { name: 'Change', exact: true }).click();
  await expect(item.getByRole('textbox', { name: 'Portion text' })).toBeVisible();
  return item;
}

async function saveWithLabel(form: Locator, marking: string): Promise<void> {
  await chooseLabel(form, marking);
  await form.getByRole('button', { name: 'Save the change' }).click();
}

test('the French officer raises a portion to SPÉCIAL FRANCE, which the allied officer then cannot read, and neither panel warns of a mismatch meanwhile', async ({
  page,
  browser,
}) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await setBaseLabel(page, DIFFUSION_RESTREINTE);
  const text = markedText('Fictional paragraph raised to SPÉCIAL FRANCE');
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text });
  const portion = await savedPortion(page, documentId);
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, documentId);
  const bobPortion = pluginPanel(bob).getByTestId('portion-item');
  await expect(bobPortion.getByTestId('portion-text')).toHaveText(text);
  const mismatches = await Promise.all([page, bob].map(async (viewer) => watchPanelFor(viewer, LABEL_MISMATCH)));

  await saveWithLabel(await startChange(page), SPECIAL_FRANCE);

  await expect(bobPortion.getByTestId('portion-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(bobPortion.getByTestId('portion-notice')).toHaveText('Access denied');
  const alicePortion = panel.getByTestId('portion-item');
  await expect(alicePortion.getByTestId('portion-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(alicePortion.getByTestId('portion-text')).toHaveText(text);
  expect(await Promise.all(mismatches.map(async (mismatch) => mismatch.shown()))).toEqual([false, false]);
  await expect(panel.getByTestId('document-label-marking')).toHaveText(WITH_MORE_RESTRICTIVE_PORTIONS);
  const docx = await forceSavedDocx(page, documentId, (saved) => saved.portionParts[0]?.label === SPECIAL_FRANCE_CODE);
  expect(docx.portionParts.map((part) => part.version)).toEqual(['2']);
  expect(docx.contentControls.map((control) => ({ ...control, tag: parsedTag(control.tag) }))).toEqual([
    {
      alias: 'Protected portion',
      tag: { v: 1, id: portion.portionId, label: SPECIAL_FRANCE_CODE },
      lock: 'sdtContentLocked',
      text: `${SPECIAL_FRANCE} – protected portion`,
      links: placeholderLinks(portion, `${SPECIAL_FRANCE} – protected portion`),
    },
  ]);
  expect(pageMarkingTexts(docx)).toEqual(Array.from({ length: 6 }, () => WITH_MORE_RESTRICTIVE_PORTIONS));
  await expect
    .poll(() => portionJournal(since, 'Portion changed in the panel', portion.portionId))
    .toEqual([
      expect.objectContaining({
        documentId,
        user: 'alice',
        lowering: false,
        before: { label: DIFFUSION_RESTREINTE_CODE, version: 1 },
        after: { label: SPECIAL_FRANCE_CODE, version: 2 },
      }),
    ]);
  expect(portalLog(since)).not.toContain(text);
  await bob.context().close();
});

test('only an administrator cleared for a portion label is offered a lower one, a lowering warns of no mismatch and is logged as such', async ({
  page,
  browser,
}) => {
  const since = new Date();
  const text = markedText('Fictional paragraph lowered by an administrator');
  const portion = await documentWithPortion(page, { marking: DIFFUSION_RESTREINTE, text });
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, portion.documentId);
  // Bob may only raise the portion, to what his clearance allows: neither NON
  // PROTÉGÉ nor SPÉCIAL FRANCE. Alice, an administrator, may lower it too.
  const bobForm = await startChange(bob);
  expect(await offeredClassifications(bobForm)).toEqual([DIFFUSION_RESTREINTE]);
  expect(await offeredCategories(bobForm)).toEqual(RELEASABLE_TO);
  await expect(bobForm.getByTestId('raising-only')).toHaveText('You may only raise this label: what would lower it is not shown.');
  await bobForm.getByRole('button', { name: 'Cancel' }).click();
  await bob.context().close();

  const aliceForm = await startChange(page);
  expect(await offeredClassifications(aliceForm)).toEqual([NON_PROTEGE, DIFFUSION_RESTREINTE]);
  expect(await offeredCategories(aliceForm)).toEqual(['SPÉCIAL FRANCE', ...RELEASABLE_TO]);
  await expect(aliceForm.getByTestId('raising-only')).toHaveCount(0);
  const mismatch = await watchPanelFor(page, LABEL_MISMATCH);
  await saveWithLabel(aliceForm, NON_PROTEGE);

  const item = pluginPanel(page).getByTestId('portion-item');
  await expect(item.getByTestId('portion-marking')).toHaveText(NON_PROTEGE);
  await expect(item.getByTestId('portion-text')).toHaveText(text);
  expect(await mismatch.shown()).toBe(false);
  await expect
    .poll(() => portionJournal(since, 'Portion label lowered in the panel', portion.portionId))
    .toEqual([
      expect.objectContaining({
        documentId: portion.documentId,
        user: 'alice',
        lowering: true,
        before: { label: DIFFUSION_RESTREINTE_CODE, version: 1 },
        after: { label: NON_PROTEGE_CODE, version: 2 },
      }),
    ]);
  expect(portalLog(since)).not.toContain(text);
});

// The fewer nations a label is released to, the fewer people may read it: a
// change that may only raise it leaves out any of them, but not all.
test('a change that may only raise a portion keeps one of the nations it is released to, and says so', async ({ page, browser }) => {
  const text = markedText('Fictional paragraph released to one more nation');
  const portion = await documentWithPortion(page, { marking: RELEASED_TO_NATO_AND_GBR, text });
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, portion.documentId);

  const form = await startChange(bob);
  expect(await offeredCategories(form)).toEqual(['OTAN', 'GBR']);
  await categoryChoice(form, 'OTAN').uncheck();
  await expect(form.getByTestId('resulting-label')).toHaveText(RELEASED_TO_GBR);
  await categoryChoice(form, 'GBR').uncheck();
  await expect(form.getByTestId('label-missing')).toHaveText('To keep, so as not to lower the label: OTAN or GBR.');
  await expect(form.getByTestId('resulting-label')).toHaveText('No label yet');
  await expect(form.getByRole('button', { name: 'Save the change' })).toBeDisabled();
  await categoryChoice(form, 'GBR').check();
  await expect(form.getByTestId('resulting-label')).toHaveText(RELEASED_TO_GBR);
  await form.getByRole('button', { name: 'Save the change' }).click();

  await expect(pluginPanel(page).getByTestId('portion-marking')).toHaveText(RELEASED_TO_GBR);
  await expect(pluginPanel(bob).getByTestId('portion-text')).toHaveText(text);
  await bob.context().close();
});

// The envelope stays as it was: the panel keeps the text it read, and warns
// that the label in clear no longer matches the label bound to the envelope.
test('a portion label lowered outside the panel keeps its text with a mismatch warning, and its save is logged with the users of its editing session', async ({
  page,
}) => {
  const since = new Date();
  const text = markedText('Fictional paragraph relabelled by hand');
  const portion = await documentWithPortion(page, { marking: DIFFUSION_RESTREINTE, text });

  await relabelPortionPart(await pluginFrame(page), portion.portionId, NON_PROTEGE_CODE);

  const item = pluginPanel(page).getByTestId('portion-item');
  await expect(item.getByTestId('portion-notice')).toHaveText(LABEL_MISMATCH);
  await expect(item.getByTestId('portion-text')).toHaveText(text);
  await forceSavedDocx(page, portion.documentId, (saved) => saved.portionParts[0]?.label === NON_PROTEGE_CODE);
  await expect
    .poll(() => portionJournal(since, 'Portion label lowered', portion.portionId))
    .toEqual([
      expect.objectContaining({
        documentId: portion.documentId,
        before: { part: DIFFUSION_RESTREINTE_CODE, tag: DIFFUSION_RESTREINTE_CODE },
        after: { part: NON_PROTEGE_CODE, tag: DIFFUSION_RESTREINTE_CODE },
        sessionUsers: ['alice'],
      }),
    ]);
});
