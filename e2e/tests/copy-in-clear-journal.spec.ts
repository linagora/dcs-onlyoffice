import { randomUUID } from 'node:crypto';
import type { Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { COPY_FOUND, copyInClear } from './support/copy-guard.ts';
import { documentLogEntries, portalLog } from './support/deployment.ts';
import { browserFetch, moveCursorToStart, openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { chooseLabel, setBaseLabel } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { insertPortion, savedPortion } from './support/portions.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';
// The label that Alice and Bob may both read.
const RELEASABLE_TO_NATO = 'DIFFUSION RESTREINTE – DIFFUSION OTAN';
const RELEASABLE_TO_NATO_CODE = 'DEMO-FR:2/2.1';

// The words that a portion's text starts with, which a copy retypes. The
// marker that every portion text of the tests ends with is not among them: the
// tests search everything the Document Server handled for it, and a copy in
// the body must not be what they find. The words hold more than the forty
// characters that make a copy.
const MOVEMENT_ORDER = 'Fictional movement order for the northern convoy crossing the river at dawn';

// What a panel reports for a copy: the portion's identifier, the code of its
// label, and the editor's identifier of the paragraph, which is the number of
// the editing session and a counter for a paragraph written since the document
// was opened.
const REPORTED_COPY = { portion: randomUUID(), label: SPECIAL_FRANCE_CODE, paragraph: '1_713' };

// What a panel reports for a copy in a workbook: the same, with the row in
// place of the paragraph, named by the position of its sheet in the workbook
// and its own number, both counted from 1.
const REPORTED_COPY_IN_A_ROW = { portion: randomUUID(), label: SPECIAL_FRANCE_CODE, row: '2:14' };

// The panel looks in the document every three seconds.
const TWO_REREADS_MS = 7_000;

// Gives the page's only portion another label, and waits until the panel shows
// it.
async function changePortionLabel(page: Page, marking: string): Promise<void> {
  const item = pluginPanel(page).getByTestId('portion-item');
  await item.getByRole('button', { name: 'Change', exact: true }).click();
  await chooseLabel(item, marking);
  await item.getByRole('button', { name: 'Save the change' }).click();
  await expect(item.getByTestId('portion-marking')).toHaveText(marking);
}

// A document that has no base label counts as the least restrictive: a portion
// with any label is more restrictive than it, and its copy raises a warning.
test('a copy found writes one entry in the journal, with whose panel found it, the portion and its label and none of the text, and the next rereads write nothing more', async ({
  page,
  browser,
}) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  const { portionId } = await savedPortion(page, documentId);

  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  await expect
    .poll(() => documentLogEntries(since, COPY_FOUND, documentId))
    .toEqual([expect.objectContaining({ portion: portionId, label: SPECIAL_FRANCE_CODE, paragraph: expect.any(String), user: 'alice' })]);

  // The panel still finds the copy at each reread, and tells nothing more.
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);
  expect(portalLog(since)).not.toContain(MOVEMENT_ORDER);

  // The journal page shows the entry, in the label changes.
  const administrator = await signedInPage(browser, DEMO_ACCOUNTS.alice);
  try {
    const row = await journalRow(administrator, { document: documentId, category: 'label' }, COPY_FOUND);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Label change');
    await expect(row).toContainText(documentId);
    await expect(row).toContainText('Alice Martin');
    await expect(row).toContainText('alice.martin@dcs.test');
    await expect(row).not.toContainText('northern convoy');
    expect(await journalFields(row)).toEqual({ portion: portionId, label: SPECIAL_FRANCE_CODE, paragraph: expect.any(String), user: 'alice' });
  } finally {
    await administrator.context().close();
  }
});

test('removing the copy and typing it again writes a second entry', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });

  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);
  await expect.poll(() => documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);

  // The cursor stands after the sentence: erasing as many characters as were
  // typed removes it, and the warning with it.
  for (let typed = 0; typed < MOVEMENT_ORDER.length; typed += 1) {
    await page.keyboard.press('Backspace');
  }
  await expect(warnings).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);

  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);
  await expect.poll(() => documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(2);
  await page.waitForTimeout(TWO_REREADS_MS);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(2);
});

// A change seals the portion again. While its new envelope opens, the panel
// keeps looking for the text it read, which the copy still holds: the copy,
// which stays, is not told again.
test('changing the text of the copied portion writes no second entry for the copy that stays', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: markedText(MOVEMENT_ORDER) });
  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  await expect.poll(() => documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);

  const item = panel.getByTestId('portion-item');
  await item.getByRole('button', { name: 'Change', exact: true }).click();
  const changed = markedText(`${MOVEMENT_ORDER}, then back to the camp`);
  await item.getByRole('textbox', { name: 'Portion text' }).fill(changed);
  await item.getByRole('button', { name: 'Save the change' }).click();

  await expect(item.getByTestId('portion-text')).toHaveText(changed);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);
});

// The copied portion is the only one that the panel looks for: it keeps looking
// for its text while the policy service answers for the new label, and tells
// the copy, which stays, once.
test('raising the label of the copied portion writes no second entry for the copy that stays', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: markedText(MOVEMENT_ORDER) });
  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  await expect.poll(() => documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);

  await changePortionLabel(page, SPECIAL_FRANCE);
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(copyInClear(SPECIAL_FRANCE));
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(panel.getByTestId('copy-in-clear')).toHaveCount(1);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);
});

test('lowering the label of the copied portion to the base label takes the warning away', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const warnings = pluginPanel(page).getByTestId('copy-in-clear');
  await setBaseLabel(page, DIFFUSION_RESTREINTE);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);

  await changePortionLabel(page, DIFFUSION_RESTREINTE);
  await expect(warnings).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(0);
});

test('the portal refuses a report of a copy that names no portion, label and place, or two places, and writes no entry for it', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const { portion, label } = REPORTED_COPY;

  for (const report of [
    {},
    { portion, label },
    { portion, label, paragraph: 12 },
    { portion, label, row: 12 },
    { portion, label, paragraph: null },
    { portion, label, row: null },
    // A paragraph and a row together name two places for one copy.
    { portion, label, paragraph: '1_713', row: '2:14' },
    { portion, label, paragraph: '1_713', row: null },
  ]) {
    expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', report)).status, JSON.stringify(report)).toBe(400);
  }
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);
});

test('the portal refuses a report of a copy that holds text in any of its fields, and writes no entry for it', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const text = markedText(MOVEMENT_ORDER);
  const { portion, label } = REPORTED_COPY;

  for (const report of [{ ...REPORTED_COPY, portion: text }, { ...REPORTED_COPY, label: text }, { portion, label, paragraph: text }, { portion, label, row: text }]) {
    expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', report)).status).toBe(400);
  }
  // A label of the right shape, but far longer than any code of the policy.
  const longLabel = `${SPECIAL_FRANCE_CODE}${'/1.1'.repeat(100)}`;
  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { ...REPORTED_COPY, label: longLabel })).status).toBe(400);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);
  expect(portalLog(since)).not.toContain(text);
});

// A sheet's name is text that its author chose, and a row is named by the
// sheet's position in the workbook and its own number, never by the name: the
// portal takes nothing else in a row's field, nor anything longer than the
// twelve characters of the largest.
test('the portal refuses a report of a copy in a row that is not the position of a sheet and the number of a row, and writes no entry for it', async ({
  page,
}) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const { portion, label } = REPORTED_COPY_IN_A_ROW;
  const sheetName = 'Northern convoy movement order';

  for (const row of [
    // A sheet's name, in any place of the row's identifier.
    'Logistics:4',
    '1:Logistics',
    `${sheetName}:4`,
    sheetName,
    // Neither the sheet nor the row counts from 0, and neither starts with 0.
    '0:1',
    '1:0',
    '01:2',
    '1:02',
    // Longer than the largest sheet position and row number.
    '12345:1',
    '1:12345678',
    '1234:12345678',
    // Anything else around or in place of the colon.
    '1:',
    ':12',
    '1',
    '12',
    '1-12',
    '1:12:3',
    ' 1:12',
    '1:12 ',
    '1:12\n',
    '-1:12',
    '1:-12',
    '1.5:12',
    '١:١٢',
  ]) {
    expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { portion, label, row })).status, row).toBe(400);
  }
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);
  expect(portalLog(since)).not.toContain(sheetName);
});

test('the portal writes the identifiers of a report of a copy in a row and none of the text a client adds', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const text = markedText(MOVEMENT_ORDER);

  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { ...REPORTED_COPY_IN_A_ROW, text, rowText: text })).status).toBe(204);
  const entries = documentLogEntries(since, COPY_FOUND, documentId);
  expect(entries).toEqual([expect.objectContaining({ ...REPORTED_COPY_IN_A_ROW, user: 'alice' })]);
  // The row stands in the place of the paragraph, which the entry does not hold.
  expect(entries[0]).not.toHaveProperty('paragraph');
  expect(portalLog(since)).not.toContain(text);

  // The largest row of the largest sheet position that the portal takes.
  const largest = { ...REPORTED_COPY_IN_A_ROW, row: '9999:1048576' };
  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', largest)).status).toBe(204);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual(
    expect.arrayContaining([expect.objectContaining({ ...largest, user: 'alice' })]),
  );
});

test('the portal writes the three identifiers of a report of a copy and none of the text a client adds', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const text = markedText(MOVEMENT_ORDER);

  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { ...REPORTED_COPY, text, paragraphText: text })).status).toBe(204);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([expect.objectContaining({ ...REPORTED_COPY, user: 'alice' })]);
  expect(portalLog(since)).not.toContain(text);
});

// The editor gives a paragraph read from the file a counter alone for its
// identifier: a copy that the document already held when it was opened.
test('the portal writes a report of a copy in a paragraph read from the file', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const copy = { ...REPORTED_COPY, paragraph: '713' };

  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', copy)).status).toBe(204);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([expect.objectContaining({ ...copy, user: 'alice' })]);
});

test('two co-editing panels that read the portion write one entry each', async ({ page, browser }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText(MOVEMENT_ORDER);
  await insertPortion(page, { marking: RELEASABLE_TO_NATO, text: secret });
  const { portionId } = await savedPortion(page, documentId);
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  try {
    await openDocument(bob, documentId);
    await expect(pluginPanel(bob).getByTestId('portion-text')).toHaveText([secret]);

    await moveCursorToStart(page);
    await page.keyboard.type(MOVEMENT_ORDER);
    // The copy reaches Bob's editor, and each panel finds it by itself.
    await expect(pluginPanel(page).getByTestId('copy-in-clear')).toHaveCount(1);
    await expect(pluginPanel(bob).getByTestId('copy-in-clear')).toHaveCount(1);
    await expect.poll(() => documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(2);
    await page.waitForTimeout(TWO_REREADS_MS);
    const entries = documentLogEntries(since, COPY_FOUND, documentId);
    expect(entries).toHaveLength(2);
    expect(entries).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ portion: portionId, label: RELEASABLE_TO_NATO_CODE, user: 'alice' }),
        expect.objectContaining({ portion: portionId, label: RELEASABLE_TO_NATO_CODE, user: 'bob' }),
      ]),
    );

    // The journal page shows both, each with the person whose panel found it.
    const administrator = await signedInPage(browser, DEMO_ACCOUNTS.alice);
    try {
      const rows = administrator.getByRole('row').filter({ hasText: COPY_FOUND });
      await expect
        .poll(async () => {
          await administrator.goto(`/admin/journal?${new URLSearchParams({ document: documentId, category: 'label' }).toString()}`);
          return rows.count();
        })
        .toBe(2);
      await expect(rows.filter({ hasText: 'Alice Martin' })).toHaveCount(1);
      await expect(rows.filter({ hasText: 'Bob Walker' })).toHaveCount(1);
    } finally {
      await administrator.context().close();
    }
  } finally {
    await bob.context().close();
  }
});
