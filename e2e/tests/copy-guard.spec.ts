import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { clipboardText, copyContentsOf } from './support/clipboard.ts';
import { withPortalSettings } from './support/deployment.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { bubble, pluginPanel } from './support/plugin.ts';
import { documentWithPortion, insertPortion, portionPagePath } from './support/portions.ts';

const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';
const COPY_BLOCKED = "Copying is blocked: a copy would hold this portion's text in clear.";
const ALICE = DEMO_ACCOUNTS.alice;
const CLIPBOARD = ['clipboard-read', 'clipboard-write'];

// The clipboard is read from the page, and a copy is made with the shortcut.
test.use({ permissions: CLIPBOARD });

// A copy that the guard refuses leaves the clipboard as it was, which the
// tests show by first copying something the guard does not cover: a name, or
// the signed-in line of the portal's pages. A message stays a few seconds, so
// a test waits for it to go before it attempts another copy: the next message
// is then the one it checks.

test('the panel refuses to copy a portion text out of its list and its fields, and says why', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional paragraph the panel keeps in its list');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  const panel = pluginPanel(page);
  const portionText = panel.getByTestId('portion-text');
  await expect(portionText).toHaveText(secret);
  const copyBlocked = panel.getByTestId('copy-blocked');
  // A click on a heading moves the keyboard to the panel and does nothing else.
  const heading = panel.getByRole('heading', { name: 'Protected portions', exact: true });

  // What the guard does not cover copies as usual.
  await copyContentsOf(page, panel.getByTestId('identity-name'), heading);
  await expect.poll(async () => clipboardText(page)).toContain(ALICE.name);
  const unchanged = await clipboardText(page);

  // The list of portions.
  await copyContentsOf(page, portionText, heading);
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
  expect(await clipboardText(page)).toBe(unchanged);

  // The text field where a new portion is typed: a copy and a cut are
  // refused, and the text stays, whereas typing, selecting and pasting work.
  const typed = markedText('Fictional paragraph typed in the panel');
  const field = panel.getByRole('textbox', { name: 'Portion text' });
  await expect(copyBlocked).toHaveCount(0);
  await field.fill(typed);
  await field.selectText();
  await page.keyboard.press('ControlOrMeta+c');
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
  expect(await clipboardText(page)).toBe(unchanged);

  await expect(copyBlocked).toHaveCount(0);
  await field.selectText();
  await page.keyboard.press('ControlOrMeta+x');
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
  await expect(field).toHaveValue(typed);
  expect(await clipboardText(page)).toBe(unchanged);

  await field.selectText();
  await page.keyboard.press('ControlOrMeta+v');
  await expect(field).toHaveValue(unchanged);

  // A drag of the text out of the list.
  await expect(copyBlocked).toHaveCount(0);
  await portionText.dispatchEvent('dragstart');
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
});

test('the bubble refuses to copy a portion text, and says why', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional paragraph shown in the bubble');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  // Selecting the portion from the panel puts the cursor in it, and opens the bubble.
  await pluginPanel(page).getByTestId('portion-select').click();
  const text = bubble(page).getByTestId('bubble-text');
  await expect(text).toHaveText(secret);

  // The bubble gives the keyboard back to the document when it opens, and a
  // click in it takes the keyboard again. If it closes and opens again
  // meanwhile, the attempt starts over.
  await expect(async () => {
    await copyContentsOf(page, text, bubble(page).getByTestId('bubble-marking'));
    await expect(bubble(page).getByTestId('copy-blocked')).toHaveText(COPY_BLOCKED, { timeout: 3_000 });
  }).toPass({ timeout: 60_000 });
  expect(await clipboardText(page)).not.toContain(secret);
});

test('the portion page refuses to copy a portion text, and says why', async ({ page }) => {
  const secret = markedText('Fictional paragraph the portion page keeps');
  const portion = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await page.goto(portionPagePath(portion));
  const portionText = page.getByTestId('portion-text');
  await expect(portionText).toHaveText(secret);
  const copyBlocked = page.getByTestId('copy-blocked');
  const heading = page.getByRole('heading', { name: 'Protected portion', exact: true });
  const signedIn = `Signed in as ${ALICE.name}`;

  await copyContentsOf(page, page.getByText(signedIn), heading);
  await expect.poll(async () => clipboardText(page)).toContain(signedIn);
  const unchanged = await clipboardText(page);

  await copyContentsOf(page, portionText, heading);
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
  expect(await clipboardText(page)).toBe(unchanged);

  // Selecting the whole page, which the portion's text is part of, copies
  // nothing either.
  await expect(copyBlocked).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+a');
  await page.keyboard.press('ControlOrMeta+c');
  await expect(copyBlocked).toHaveText(COPY_BLOCKED);
  expect(await clipboardText(page)).toBe(unchanged);
});

test('with the guard off, the panel and the portion page let people copy a portion text', async ({ page, browser }) => {
  const secret = markedText('Fictional paragraph copied once the guard is off');
  const portion = await documentWithPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  // The portal keeps its sessions in memory: the restart ends the one of
  // `page`, and a new session signs in again.
  await withPortalSettings({ COPY_GUARD: 'false' }, async () => {
    const alice = await signedInPage(browser, ALICE, { permissions: CLIPBOARD });
    await openDocument(alice, portion.documentId);
    const panel = pluginPanel(alice);
    await expect(panel.getByTestId('portion-text')).toHaveText(secret);
    await copyContentsOf(alice, panel.getByTestId('portion-text'), panel.getByRole('heading', { name: 'Protected portions', exact: true }));
    await expect.poll(async () => clipboardText(alice)).toContain(secret);
    await expect(panel.getByTestId('copy-blocked')).toHaveCount(0);

    const typed = markedText('Fictional paragraph typed once the guard is off');
    const field = panel.getByRole('textbox', { name: 'Portion text' });
    await field.fill(typed);
    await field.selectText();
    await alice.keyboard.press('ControlOrMeta+x');
    await expect(field).toHaveValue('');
    await expect.poll(async () => clipboardText(alice)).toContain(typed);

    await alice.goto(portionPagePath(portion));
    await expect(alice.getByTestId('portion-text')).toHaveText(secret);
    await copyContentsOf(alice, alice.getByTestId('portion-text'), alice.getByRole('heading', { name: 'Protected portion', exact: true }));
    await expect.poll(async () => clipboardText(alice)).toContain(secret);
    await expect(alice.getByTestId('copy-blocked')).toHaveCount(0);
    await alice.context().close();
  });
});
