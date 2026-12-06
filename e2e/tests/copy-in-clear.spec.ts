import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { withPortalSettings } from './support/deployment.ts';
import { moveCursorToStart, openDocument, openNewDocument, readDocumentText } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { insertTable, pluginFrame, pluginPanel } from './support/plugin.ts';
import { forceSavedDocx, insertPortion } from './support/portions.ts';

const DIFFUSION_RESTREINTE = 'DIFFUSION RESTREINTE';
const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

// The words that a portion's text starts with, which a copy retypes. The
// marker that every portion text of the tests ends with is not among them: the
// tests search everything the Document Server handled for it, and a copy in
// the body must not be what they find. The words hold more than the forty
// characters that make a copy.
const MOVEMENT_ORDER = 'Fictional movement order for the northern convoy crossing the river at dawn';
const SUPPLY_SCHEDULE = 'Fictional supply schedule for the second battalion and its attached units';

// The last paragraph of the template, by its position among the body's elements.
const CONTACT = 12;

// The panel looks in the document every three seconds.
const TWO_REREADS_MS = 7_000;

function copyInClear(marking: string): string {
  return `A paragraph of the document holds text of a ${marking} portion in clear, where anyone who opens the document can read it.`;
}

// A document that has no base label counts as the least restrictive: a SPECIAL
// FRANCE portion is more restrictive than it.
test('a sentence of a portion typed into the body raises a warning that names its marking, Show selects its paragraph, and removing the sentence takes the warning away', async ({
  page,
}) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  const warnings = panel.getByTestId('copy-in-clear');

  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(copyInClear(SPECIAL_FRANCE));

  // The cursor stands after the sentence: erasing as many characters as were
  // typed removes it. The portion's own block, which holds its placeholder,
  // is no copy: no warning stays.
  for (let typed = 0; typed < MOVEMENT_ORDER.length; typed += 1) {
    await page.keyboard.press('Backspace');
  }
  await expect(warnings).toHaveCount(0);
  await expect(panel.getByTestId('portion-item')).toHaveCount(1);

  // Show selects the paragraph that holds the copy, which the panel then reads
  // as the selection to protect.
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(warnings).toHaveCount(1);
  await warnings.getByRole('button', { name: 'Show' }).click();
  await panel.getByRole('button', { name: 'Protect the selection' }).click();
  const confirmation = panel.getByTestId('protection-confirmation');
  await expect(confirmation.getByTestId('protection-preview')).toContainText(MOVEMENT_ORDER);
  await confirmation.getByRole('button', { name: 'Cancel' }).click();
});

test('a copy in a table of the body is found too', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });

  await insertTable(await pluginFrame(page), CONTACT, MOVEMENT_ORDER);

  await expect(pluginPanel(page).getByTestId('copy-in-clear')).toHaveCount(1);
  await expect(pluginPanel(page).getByTestId('copy-in-clear-message')).toHaveText(copyInClear(SPECIAL_FRANCE));
});

test('only a portion more restrictive than the base label is looked for', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const panel = pluginPanel(page);
  await panel.getByLabel('Base label').selectOption({ label: DIFFUSION_RESTREINTE });
  await expect(panel.getByTestId('document-label-marking')).toHaveText(DIFFUSION_RESTREINTE);
  await insertPortion(page, { marking: DIFFUSION_RESTREINTE, text: markedText(SUPPLY_SCHEDULE) });
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });

  await moveCursorToStart(page);
  await page.keyboard.type(`${SUPPLY_SCHEDULE} ${MOVEMENT_ORDER}`);

  // The warning of the SPECIAL FRANCE portion shows that the panel has read the
  // paragraph, which holds the text of the other portion too: that one is as
  // restrictive as the base label, so the document label already covers it.
  const warnings = panel.getByTestId('copy-in-clear');
  await expect(warnings).toHaveCount(1);
  await expect(panel.getByTestId('copy-in-clear-message')).toHaveText(copyInClear(SPECIAL_FRANCE));
  await page.waitForTimeout(TWO_REREADS_MS);
  await expect(warnings).toHaveCount(1);
});

// Bob's clearance does not allow SPECIAL FRANCE: he opens no portion of it,
// and his panel holds no text of one to look for.
test('a panel that cannot read the portion raises no warning, whereas one that can warns of a copy it did not type', async ({ page, browser }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: markedText(MOVEMENT_ORDER) });
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob, { permissions: ['clipboard-read', 'clipboard-write'] });
  try {
    await openDocument(bob, documentId);
    await expect(pluginPanel(bob).getByTestId('portion-notice')).toHaveText('Access denied');

    await moveCursorToStart(page);
    await page.keyboard.type(MOVEMENT_ORDER);
    await expect(pluginPanel(page).getByTestId('copy-in-clear')).toHaveCount(1);

    // The copy reaches Bob's editor, where anyone reads it.
    await expect.poll(async () => readDocumentText(bob), { timeout: 60_000 }).toContain(MOVEMENT_ORDER);
    await bob.waitForTimeout(TWO_REREADS_MS);
    await expect(pluginPanel(bob).getByTestId('copy-in-clear')).toHaveCount(0);

    // A panel that opens the document later finds the copy by itself.
    await openDocument(page, documentId);
    await expect(pluginPanel(page).getByTestId('copy-in-clear')).toHaveCount(1);
  } finally {
    await bob.context().close();
  }
});

test('with the guard off, the panel looks for no copy in clear', async ({ page, browser }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText(MOVEMENT_ORDER);
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await moveCursorToStart(page);
  await page.keyboard.type(MOVEMENT_ORDER);
  await expect(pluginPanel(page).getByTestId('copy-in-clear')).toHaveCount(1);
  await forceSavedDocx(page, documentId, (docx) => docx.bodyText.includes(MOVEMENT_ORDER) && docx.portionParts.length === 1);

  // The portal keeps its sessions in memory: the restart ends the one of
  // `page`, and a new session signs in again.
  await withPortalSettings({ COPY_GUARD: 'false' }, async () => {
    const alice = await signedInPage(browser, DEMO_ACCOUNTS.alice);
    try {
      await openDocument(alice, documentId);
      const panel = pluginPanel(alice);
      // The panel holds the text of the portion, and the document the copy.
      await expect(panel.getByTestId('portion-text')).toHaveText(secret);
      await alice.waitForTimeout(TWO_REREADS_MS);
      await expect(panel.getByTestId('copy-in-clear')).toHaveCount(0);
    } finally {
      await alice.context().close();
    }
  });
});
