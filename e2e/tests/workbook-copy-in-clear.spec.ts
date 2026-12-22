import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { COPY_FOUND } from './support/copy-guard.ts';
import { documentLogEntries, portalLog } from './support/deployment.ts';
import { openDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { chooseLabel, newPortionForm } from './support/labels.ts';
import { markedText } from './support/marker.ts';
import { commentOnCells, pluginFrame, pluginPanel } from './support/plugin.ts';
import { forceSavedXlsx } from './support/portions.ts';
import {
  activeCell,
  activeSheetName,
  addSheet,
  cellValue,
  firstPortionId,
  insertWorkbookPortion,
  leaveCell,
  restrictedWorkbook,
  showSheet,
  startTypingInCell,
  typeIntoCell,
} from './support/workbooks.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const SPECIAL_FRANCE_CODE = 'DEMO-FR:2/1.1';

// What the journal calls the entry that a protection of existing content
// writes.
const EXISTING_CONTENT_PROTECTED = 'Existing content protected in the panel';

const WARNING =
  "The selected content already went through the editor in clear: it is protected from now on only, and copies made before, such as the editor's working files of this session, keep it.";
const CELL_BEING_EDITED = 'You are typing in a cell: press Enter or Esc to leave it, then try again.';

// The words that a portion's text starts with, which a copy retypes, in two
// cells of a row: neither cell holds the forty characters that make a copy, and
// together they hold more, so that the copy is found across the cells only. The
// marker that every portion text of the tests ends with is not among them: the
// tests search everything the Document Server handled for it, and a copy in
// the cells must not be what they find.
const FIRST_HALF = 'Fictional movement order for the northern';
const SECOND_HALF = 'convoy crossing the river at dawn';
const MOVEMENT_ORDER = `${FIRST_HALF} ${SECOND_HALF}`;

// What a protection of the two cells reads: the cells' texts, side by side.
const BOTH_CELLS = `${FIRST_HALF}\t${SECOND_HALF}`;

// The panel looks in the document every three seconds.
const TWO_REREADS_MS = 7_000;

// What the panel warns of a copy in clear in the cells of a row, of a portion
// with this marking, in the plugin's English.
function copyInClearInCells(marking: string): string {
  return `A row of a sheet holds text of a ${marking} portion in clear, where anyone who opens the document can read it.`;
}

// A workbook whose base label, DIFFUSION RESTREINTE, is lower than the label of
// the portion: the portion is more restrictive than the cells that hold its
// copy.
test('the halves of a portion typed into two cells of a row raise a warning, Show selects the cells, and Protect turns them into a portion under the label of the portion copied, which the allied officer cannot read', async ({
  page,
  browser,
}) => {
  const since = new Date();
  const documentId = await restrictedWorkbook(page);
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) }, 'F4:G4');
  const copiedId = await firstPortionId(page);
  await expect(warnings).toHaveCount(0);

  await typeIntoCell(page, 'F12', FIRST_HALF);
  await typeIntoCell(page, 'G12', SECOND_HALF);
  await expect(warnings).toHaveCount(1);
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(copyInClearInCells(SPECIAL_FRANCE));
  // The journal knows the copy by its portion and its row, the first sheet's.
  await expect
    .poll(() => documentLogEntries(since, COPY_FOUND, documentId))
    .toEqual([expect.objectContaining({ portion: copiedId, label: SPECIAL_FRANCE_CODE, row: '1:12', user: 'alice' })]);

  // Show selects the cells that hold the copy, the active cell having stayed
  // where the author typed last, which the panel then reads as the selection
  // to protect, in both cells.
  await warnings.getByRole('button', { name: 'Show', exact: true }).click();
  await expect.poll(() => activeCell(page)).toBe('F12');
  await chooseLabel(newPortionForm(page), DIFFUSION_RESTREINTE);
  await panel.getByRole('button', { name: 'Protect the selection' }).click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation.getByTestId('protection-preview')).toHaveText(BOTH_CELLS);
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
  await expect(confirmation).toHaveCount(0);

  // The author picked another label last: Protect gives the protection the
  // label of the portion that the copy came from, which the confirmation shows
  // with no choice of another.
  await warnings.getByRole('button', { name: 'Protect', exact: true }).click();
  await expect(confirmation.getByTestId('protection-preview')).toHaveText(BOTH_CELLS);
  await expect(confirmation.getByTestId('protection-label-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(confirmation.getByLabel('Classification')).toHaveCount(0);
  await expect(confirmation.getByTestId('protection-warning')).toHaveText(WARNING);
  await confirmation.getByRole('button', { name: 'Protect the selection' }).click();

  // The cells are a portion beside the one they copied, and the warning goes,
  // for good: the next rereads find no copy. Matched as a string, a text has its
  // whitespace collapsed, and the tab between the cells' texts would match the
  // space of the portion copied, the only text shown until the new portion is
  // read.
  await expect(panel.getByTestId('portion-item')).toHaveCount(2);
  await expect(panel.getByTestId('portion-marking')).toHaveText([SPECIAL_FRANCE, SPECIAL_FRANCE]);
  await expect(panel.getByTestId('portion-text').filter({ hasText: new RegExp(`^${BOTH_CELLS}$`) })).toHaveCount(1);
  await expect.poll(() => cellValue(page, 'F12')).toBe(`${SPECIAL_FRANCE} – protected portion`);
  await expect(warnings).toHaveCount(0);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(0);

  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  try {
    await openDocument(bob, documentId);
    await expect(pluginPanel(bob).getByTestId('portion-notice')).toHaveText(['Access denied', 'Access denied']);
  } finally {
    await bob.context().close();
  }

  const saved = await forceSavedXlsx(page, documentId, (xlsx) => xlsx.portionParts.length === 2);
  expect(saved.portionParts).toEqual([
    expect.objectContaining({ label: SPECIAL_FRANCE_CODE, encoding: 'ztdf' }),
    expect.objectContaining({ label: SPECIAL_FRANCE_CODE, encoding: 'ztdf' }),
  ]);
  const protectedId = saved.portionParts.flatMap((part) => (part.id === null || part.id === copiedId ? [] : [part.id]))[0];
  expect(protectedId).toBeDefined();
  expect(saved.worksheets[0]?.userProtectedRanges).toEqual(
    expect.arrayContaining([{ name: protectedId, reference: 'F12:G12', users: [] }]),
  );
  expect(saved.allText).not.toContain(FIRST_HALF);
  expect(saved.allText).not.toContain(SECOND_HALF);

  // The journal holds the entry of the copy, written once whatever the
  // rereads and the protection did since, and that of the protection of
  // existing content, which names the new portion: none holds the text.
  await expect
    .poll(() => documentLogEntries(since, EXISTING_CONTENT_PROTECTED, documentId))
    .toEqual([expect.objectContaining({ portion: protectedId, after: { label: SPECIAL_FRANCE_CODE, version: 1 }, user: 'alice' })]);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([
    expect.objectContaining({ portion: copiedId, label: SPECIAL_FRANCE_CODE, row: '1:12', user: 'alice' }),
  ]);
  expect(portalLog(since)).not.toContain(FIRST_HALF);
  expect(portalLog(since)).not.toContain(SECOND_HALF);

  // The journal page shows the entry in the label changes, with the row.
  const administrator = await signedInPage(browser, DEMO_ACCOUNTS.alice);
  try {
    const row = await journalRow(administrator, { document: documentId, category: 'label' }, COPY_FOUND);
    await expect(row).toHaveCount(1);
    await expect(row).toContainText('Alice Martin');
    await expect(row).not.toContainText('northern');
    expect(await journalFields(row)).toEqual({ portion: copiedId, label: SPECIAL_FRANCE_CODE, row: '1:12', user: 'alice' });
  } finally {
    await administrator.context().close();
  }
});

// A sheet's name is text its author chose, which no report holds: the row is
// named by the sheet's position among the workbook's, and the number of the
// row.
test('a copy on another sheet is known by the position of its sheet and its row, never by the sheet name, and Show brings its sheet up', async ({
  page,
}) => {
  const since = new Date();
  const sheetName = 'Convoy movements';
  const documentId = await restrictedWorkbook(page);
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) }, 'F4:G4');
  const portionId = await firstPortionId(page);
  const firstSheetName = await activeSheetName(page);

  // The editor adds the sheet after the active one, which it makes the active.
  await addSheet(page, sheetName);
  await expect.poll(() => activeSheetName(page)).toBe(sheetName);
  await typeIntoCell(page, 'C7', FIRST_HALF);
  await typeIntoCell(page, 'D7', SECOND_HALF);
  await expect(warnings).toHaveCount(1);
  await expect
    .poll(() => documentLogEntries(since, COPY_FOUND, documentId))
    .toEqual([expect.objectContaining({ portion: portionId, label: SPECIAL_FRANCE_CODE, row: '2:7', user: 'alice' })]);
  expect(JSON.stringify(documentLogEntries(since, COPY_FOUND, documentId))).not.toContain(sheetName);
  expect(portalLog(since)).not.toContain(sheetName);

  // Show selects the cells on the sheet that holds them, whichever sheet shows.
  await showSheet(page, 0);
  await expect.poll(() => activeSheetName(page)).toBe(firstSheetName);
  await warnings.getByRole('button', { name: 'Show', exact: true }).click();
  await expect.poll(() => activeSheetName(page)).toBe(sheetName);
  await expect.poll(() => activeCell(page)).toBe('C7');

  // The copy is still the one of the sheet's second position, found again at
  // each reread and written once.
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(1);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toHaveLength(1);
});

// The warning offers Protect only for cells that the protection of existing
// cells would take: a comment on one of them, which would stay in clear, makes
// it Show only.
test('a copy in cells that hold a comment offers Show only', async ({ page }) => {
  await restrictedWorkbook(page);
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) }, 'F4:G4');
  await typeIntoCell(page, 'F12', FIRST_HALF);
  await typeIntoCell(page, 'G12', SECOND_HALF);
  await expect(warnings).toHaveCount(1);
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toBeVisible();

  await commentOnCells(await pluginFrame(page), 'G12', 'Fictional comment on the convoy');
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toHaveCount(0);
  await expect(warnings.getByRole('button', { name: 'Show', exact: true })).toBeVisible();
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(1);
  await expect(warnings.getByRole('button', { name: 'Protect', exact: true })).toHaveCount(0);
});

// The spreadsheet editor holds back what changes while its author types in a
// cell, and a selection ends their typing: the panel neither reads nor selects
// anything then, and says why when asked to.
test('typing in a cell is never interrupted by the panel, whose Show then selects nothing and says why', async ({ page }) => {
  await restrictedWorkbook(page);
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  const heldBack = panel.getByTestId('copy-selection-held-back');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) }, 'F4:G4');
  await typeIntoCell(page, 'F12', FIRST_HALF);
  await typeIntoCell(page, 'G12', SECOND_HALF);
  await expect(warnings).toHaveCount(1);

  // The author types a note for longer than two rereads of the panel, which
  // reads the workbook as often as ever: the cell stays open, nothing is
  // selected elsewhere, and what they type is what the cell holds.
  const note = 'Fictional note typed while the panel rereads the workbook';
  await startTypingInCell(page, 'A14', note.slice(0, 20));
  await page.waitForTimeout(TWO_REREADS_MS);
  await page.keyboard.type(note.slice(20));
  await page.waitForTimeout(TWO_REREADS_MS);
  await leaveCell(page);
  await expect.poll(() => cellValue(page, 'A14')).toBe(note);
  expect(await activeCell(page)).toBe('A14');
  await expect(warnings).toHaveCount(1);

  // Show, asked for while the author types, leaves the cell as it is, and the
  // panel says why for as long as they type.
  await startTypingInCell(page, 'A16', 'Fictional second note');
  await warnings.getByRole('button', { name: 'Show', exact: true }).click();
  await expect(heldBack).toHaveText(CELL_BEING_EDITED);
  await leaveCell(page);
  await expect.poll(() => cellValue(page, 'A16')).toBe('Fictional second note');
  expect(await activeCell(page)).toBe('A16');
  await expect(heldBack).toHaveCount(0);
  await expect(warnings).toHaveCount(1);

  // Once the author has left the cell, Show selects the cells of the copy.
  await warnings.getByRole('button', { name: 'Show', exact: true }).click();
  await expect.poll(() => activeCell(page)).toBe('F12');
  await expect(heldBack).toHaveCount(0);
});

// Figures that a table of a portion and one of the workbook share are no copy:
// a run made only of digits, punctuation and symbols counts for nothing.
test('cells that hold only the figures of a portion raise nothing, while the words of another portion in a row of their own raise their warning', async ({
  page,
}) => {
  const since = new Date();
  const figures = ['1200 8500 43000 910 2750 66000', '380 7420 51000 2900 14500', '600 3300 870'];
  const documentId = await restrictedWorkbook(page);
  const panel = pluginPanel(page);
  const warnings = panel.getByTestId('copy-in-clear');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(figures.join(' ')) }, 'F4:G4');
  await insertWorkbookPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) }, 'F6:G6');
  const movementOrderId = await panel
    .getByTestId('portion-item')
    .filter({ hasText: MOVEMENT_ORDER })
    .getAttribute('data-portion-id');

  // Fifty-six digits, three cells of a row: more than the forty that make a
  // copy, and not one.
  for (const [index, cell] of ['F12', 'G12', 'H12'].entries()) {
    await typeIntoCell(page, cell, figures[index] ?? '');
  }
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(0);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);

  // The panel does read the rows: the words of the other portion are found,
  // and they alone.
  await typeIntoCell(page, 'F14', MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(1);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([
    expect.objectContaining({ portion: movementOrderId, label: SPECIAL_FRANCE_CODE, row: '1:14', user: 'alice' }),
  ]);
});
