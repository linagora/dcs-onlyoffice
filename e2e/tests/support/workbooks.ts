import { expect, type Locator, type Page } from '@playwright/test';
import { openNewDocument } from './documents.ts';
import { editorFrame, pluginPanel } from './plugin.ts';
import type { NewPortion } from './portions.ts';
import type { HeaderFooterName } from './xlsx.ts';

const WORKBOOK_TEMPLATE = 'exercise-northwind-logistics.xlsx';
const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';

// Runs in the spreadsheet editor the end of its side menu's setup, which it
// runs once its styles have loaded, possibly after the panel has opened: as for
// a browser that remembers the menu open, it shows its cell settings in place
// of what the menu shows, then lists the menu's buttons anew. A test cannot
// delay the load at that very point, hence the editor's own steps, those of
// RightMenu's createDelayedElements, in its application, SSE.
export async function finishSideMenuSetUp(page: Page): Promise<void> {
  await editorFrame(page).evaluate(() => {
    // SAFETY: the spreadsheet editor's Backbone application, which its app.js
    // names SSE, and the members of its RightMenu controller and view that the
    // setup uses.
    const application = Reflect.get(window, 'SSE') as {
      getController: (name: 'RightMenu') => {
        _openRightMenu: boolean;
        onChangeProtectSheet: () => void;
        rightmenu: { setButtons: () => void; setMoreButton: () => void };
      };
    };
    const rightMenu = application.getController('RightMenu');
    rightMenu._openRightMenu = true;
    rightMenu.onChangeProtectSheet();
    rightMenu.rightmenu.setButtons();
    rightMenu.rightmenu.setMoreButton();
  });
}

// A new DIFFUSION RESTREINTE workbook from the demo template, open in the
// page's editor; its id.
export async function restrictedWorkbook(page: Page): Promise<string> {
  const documentId = await openNewDocument(page, WORKBOOK_TEMPLATE);
  await pluginPanel(page).getByLabel('Base label').selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(pluginPanel(page).getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  return documentId;
}

// The template's last two rows of supplies, already filled, and their
// displayed values, rows of tab-separated cells as a copy from the grid gives
// them: content that went through the Document Server in clear, which tests
// protect, and which therefore carries no portion marker.
export const SUPPLY_ROWS = {
  reference: 'A7:D8',
  text: '2\tLogistics group\tSpare parts (crates)\t40\n3\tExercise control cell\tWater (litres)\t5000',
};

// Selects cells, picks a label and asks the panel to protect the selection:
// the confirmation it shows, with its warning and the content.
export async function openProtectionConfirmation(page: Page, marking: string, reference: string): Promise<Locator> {
  const panel = pluginPanel(page);
  await selectCells(page, reference);
  await panel.getByRole('radio', { name: marking, exact: true }).check();
  await panel.getByRole('button', { name: 'Protect the selection' }).click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation).toBeVisible();
  return confirmation;
}

// The id of the first portion the panel lists.
export async function firstPortionId(page: Page): Promise<string> {
  const id = await pluginPanel(page).getByTestId('portion-item').first().getAttribute('data-portion-id');
  if (id === null) {
    throw new Error('The panel lists no portion');
  }
  return id;
}

// The spreadsheet editor's API, on the editor frame's window: the name box's
// search, which selects a cell or a range, and the model of the workbook and
// of its active sheet.
interface SpreadsheetEditorWindow {
  Asc: {
    editor: {
      asc_addWorksheet(name: string): void;
      asc_closeCellEditor(cancel: boolean): void;
      asc_findCell(reference: string): void;
      asc_showWorksheet(index: number): void;
      wbModel: {
        getActiveWs(): {
          getName(): string;
          getRange2(reference: string): { getValue(): string };
          selectionRange: { activeCell: { row: number; col: number } };
        };
        getWorksheetCount(): number;
        getWorksheet(index: number): { headerFooter: EditorHeaderFooter };
      };
    };
  };
}

// A sheet's headers and footers in the editor's model; a getter gives null
// where the sheet has none.
interface EditorHeaderFooter {
  getOddHeader(): EditorHeaderFooterString | null;
  getOddFooter(): EditorHeaderFooterString | null;
  getEvenHeader(): EditorHeaderFooterString | null;
  getEvenFooter(): EditorHeaderFooterString | null;
  getFirstHeader(): EditorHeaderFooterString | null;
  getFirstFooter(): EditorHeaderFooterString | null;
}

interface EditorHeaderFooterString {
  getStr(): string;
}

// Adds a sheet, as the editor's "+" button does: after the active sheet, which
// the new one becomes.
export async function addSheet(page: Page, name: string): Promise<void> {
  await editorFrame(page).evaluate((sheet) => {
    (window as unknown as SpreadsheetEditorWindow).Asc.editor.asc_addWorksheet(sheet); // SAFETY: the spreadsheet editor's frame
  }, name);
}

// Shows a sheet by its position among the workbook's, counted from 0, as
// clicking its tab does.
export async function showSheet(page: Page, index: number): Promise<void> {
  await editorFrame(page).evaluate((position) => {
    (window as unknown as SpreadsheetEditorWindow).Asc.editor.asc_showWorksheet(position); // SAFETY: the spreadsheet editor's frame
  }, index);
}

// The name of the sheet that shows.
export async function activeSheetName(page: Page): Promise<string> {
  return editorFrame(page).evaluate(
    () => (window as unknown as SpreadsheetEditorWindow).Asc.editor.wbModel.getActiveWs().getName(), // SAFETY: the spreadsheet editor's frame
  );
}

// Selects a cell or a range, as the name box does.
export async function selectCells(page: Page, reference: string): Promise<void> {
  await editorFrame(page).evaluate((cells) => {
    (window as unknown as SpreadsheetEditorWindow).Asc.editor.asc_findCell(cells); // SAFETY: the spreadsheet editor's frame
  }, reference);
}

// What a cell holds in the editor's model, as the editor shows it.
export async function cellValue(page: Page, reference: string): Promise<string> {
  return editorFrame(page).evaluate(
    (cell) => (window as unknown as SpreadsheetEditorWindow).Asc.editor.wbModel.getActiveWs().getRange2(cell).getValue(), // SAFETY: the spreadsheet editor's frame
    reference,
  );
}

// The active cell of the active sheet, by its A1 reference, such as F4.
export async function activeCell(page: Page): Promise<string> {
  const { row, col } = await editorFrame(page).evaluate(
    () => (window as unknown as SpreadsheetEditorWindow).Asc.editor.wbModel.getActiveWs().selectionRange.activeCell, // SAFETY: the spreadsheet editor's frame
  );
  let column = '';
  for (let rest = col + 1; rest > 0; rest = Math.floor((rest - 1) / 26)) {
    column = String.fromCharCode('A'.charCodeAt(0) + ((rest - 1) % 26)) + column;
  }
  return `${column}${row + 1}`;
}

// Each sheet's six header and footer strings, as an author's editor holds
// them, whether its panel or a co-author's wrote them.
export async function editorHeadersAndFooters(page: Page): Promise<Record<HeaderFooterName, string | null>[]> {
  return editorFrame(page).evaluate(() => {
    const workbook = (window as unknown as SpreadsheetEditorWindow).Asc.editor.wbModel; // SAFETY: the spreadsheet editor's frame
    const text = (data: EditorHeaderFooterString | null): string | null => data?.getStr() ?? null;
    const sheets: Record<HeaderFooterName, string | null>[] = [];
    for (let index = 0; index < workbook.getWorksheetCount(); index += 1) {
      const headerFooter = workbook.getWorksheet(index).headerFooter;
      sheets.push({
        oddHeader: text(headerFooter.getOddHeader()),
        oddFooter: text(headerFooter.getOddFooter()),
        evenHeader: text(headerFooter.getEvenHeader()),
        evenFooter: text(headerFooter.getEvenFooter()),
        firstHeader: text(headerFooter.getFirstHeader()),
        firstFooter: text(headerFooter.getFirstFooter()),
      });
    }
    return sheets;
  });
}

// Types into a cell through the editor's grid, and closes the warnings the
// editor shows, one per key, when the cell is not allowed for editing. A
// formula typed here holds no letter: a letter opens the editor's list of
// functions, which a slow machine can show after the next keys, and whose
// first function Enter then takes instead of leaving the cell (#134).
export async function typeIntoCell(page: Page, reference: string, text: string): Promise<void> {
  await startTypingInCell(page, reference, text);
  await page.keyboard.press('Enter');
  const warnings = page.frameLocator('iframe[name="frameEditor"]').getByRole('alertdialog').filter({ hasText: 'This range is not allowed for editing.' });
  try {
    await warnings.first().waitFor({ state: 'visible', timeout: 3_000 });
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'TimeoutError') {
      await page.keyboard.press('Escape');
      return;
    }
    throw error;
  }
  while ((await warnings.count()) > 0) {
    await warnings.first().getByRole('button', { name: 'OK' }).click();
  }
}

// Starts typing into a cell through the editor's grid, and stays in the cell:
// its cell editor stays open until leaveCell.
export async function startTypingInCell(page: Page, reference: string, text: string): Promise<void> {
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 200, y: 200 } });
  await selectCells(page, reference);
  await page.keyboard.type(text);
}

// Leaves the cell being typed in, keeping what was typed, as Enter does: a
// test that has clicked the panel since would send Enter to the panel.
export async function leaveCell(page: Page): Promise<void> {
  await editorFrame(page).evaluate(() => {
    (window as unknown as SpreadsheetEditorWindow).Asc.editor.asc_closeCellEditor(false); // SAFETY: the spreadsheet editor's frame
  });
}

// Opens the print preview of the active sheet, from the File menu: the only
// place, with printing and PDF, where the spreadsheet editor draws headers
// and footers.
export async function openPrintPreview(page: Page): Promise<void> {
  const editor = page.frameLocator('iframe[name="frameEditor"]');
  await editor.getByText('File', { exact: true }).first().click();
  await editor.getByText('Print', { exact: true }).first().click();
  await expect(editor.getByText(/^Sheet: /)).toBeVisible();
}

// Leaves the print preview for the grid.
export async function closePrintPreview(page: Page): Promise<void> {
  await page.frameLocator('iframe[name="frameEditor"]').getByText('Back', { exact: true }).first().click();
}

// Undoes the author's last action, as Ctrl+Z does in the grid, away from the
// placeholders the tests write. The grid is shorter under a taller ribbon, as
// ElixirOffice's: the click stays clear of its bottom edge, its scroll bar and
// the status bar below.
export async function undoInWorkbook(page: Page): Promise<void> {
  const grid = page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk');
  const box = await grid.boundingBox();
  if (box === null) {
    throw new Error('The editor shows no grid');
  }
  await grid.click({ position: { x: 700, y: Math.min(450, box.height - 60) } });
  await page.keyboard.press('ControlOrMeta+z');
}

// Fills the panel's form and selects the cells, ready to insert.
export async function fillWorkbookPortionForm(page: Page, portion: NewPortion, cells: string): Promise<void> {
  const panel = pluginPanel(page);
  await panel.getByRole('radio', { name: portion.marking, exact: true }).check();
  await panel.getByRole('textbox', { name: 'Portion text' }).fill(portion.text);
  await selectCells(page, cells);
}

// Inserts a portion into cells from the panel.
export async function insertWorkbookPortion(page: Page, portion: NewPortion, cells: string): Promise<void> {
  const panel = pluginPanel(page);
  const before = await panel.getByTestId('portion-item').count();
  await fillWorkbookPortionForm(page, portion, cells);
  await panel.getByRole('button', { name: 'Insert protected portion' }).click();
  await expect(panel.getByTestId('portion-item')).toHaveCount(before + 1);
}

// The button on the side of the editor that shows the cell settings, in the
// place where the panel docks.
export function cellSettingsButton(page: Page): Locator {
  return page.frameLocator('iframe[name="frameEditor"]').getByRole('button', { name: 'Cell settings', exact: true });
}

// The cell settings, in the panel's place.
export function cellSettings(page: Page): Locator {
  return page.frameLocator('iframe[name="frameEditor"]').locator('#id-cell-settings');
}

// Waits until the editor has finished loading the workbook. It enables its
// cell settings button as it ends, at the moment it may put its cell
// settings in the panel's place; until then, a class alone greys the button
// out.
export async function waitForWorkbookLoaded(page: Page): Promise<void> {
  await expect(cellSettingsButton(page)).not.toHaveClass(/\bdisabled\b/, { timeout: 60_000 });
}
