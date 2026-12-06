import { randomUUID } from 'node:crypto';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { documentLogEntries, portalLog } from './support/deployment.ts';
import { browserFetch, moveCursorToStart, openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { journalFields, journalRow } from './support/journal.ts';
import { markedText } from './support/marker.ts';
import { pluginPanel } from './support/plugin.ts';
import { insertPortion, savedPortion } from './support/portions.ts';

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

// What the journal calls the entry that a panel's report of a copy writes.
const COPY_FOUND = 'Copy in clear found by the panel';

// What a panel reports for a copy: the portion's identifier, the code of its
// label, and the editor's identifier of the paragraph, which is the number of
// the editing session and a counter for a paragraph written since the document
// was opened.
const REPORTED_COPY = { portion: randomUUID(), label: SPECIAL_FRANCE_CODE, paragraph: '1_713' };

// The panel looks in the document every three seconds.
const TWO_REREADS_MS = 7_000;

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

test('the portal refuses a report of a copy that names no portion, label and paragraph, and writes no entry for it', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const { portion, label } = REPORTED_COPY;

  for (const report of [{}, { portion, label }, { portion, label, paragraph: 12 }]) {
    expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', report)).status).toBe(400);
  }
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);
});

test('the portal refuses a report of a copy that holds text in any of its fields, and writes no entry for it', async ({ page }) => {
  const since = new Date();
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const text = markedText(MOVEMENT_ORDER);

  for (const field of ['portion', 'label', 'paragraph'] as const) {
    expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { ...REPORTED_COPY, [field]: text })).status).toBe(400);
  }
  // A label of the right shape, but far longer than any code of the policy.
  const longLabel = `${SPECIAL_FRANCE_CODE}${'/1.1'.repeat(100)}`;
  expect((await browserFetch(page, `/documents/${documentId}/copy-in-clear`, 'POST', { ...REPORTED_COPY, label: longLabel })).status).toBe(400);
  expect(documentLogEntries(since, COPY_FOUND, documentId)).toEqual([]);
  expect(portalLog(since)).not.toContain(text);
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
