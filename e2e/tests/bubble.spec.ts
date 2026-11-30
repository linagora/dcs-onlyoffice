import type { Locator, Page } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from './support/accounts.ts';
import { openDocument, openNewDocument } from './support/documents.ts';
import { expect, test } from './support/fixtures.ts';
import { markedText } from './support/marker.ts';
import { bubble, pluginPanel, watchBubbleOpenings } from './support/plugin.ts';
import { insertPortion } from './support/portions.ts';

const SPECIAL_FRANCE = 'DIFFUSION RESTREINTE – SPÉCIAL FRANCE';

// Puts the document's cursor in the document's only portion with the
// keyboard: a click where insertPortion clicked lands in the paragraph the
// portion follows, or in the portion itself.
async function moveCursorIntoPortion(page: Page): Promise<void> {
  await page.frameLocator('iframe[name="frameEditor"]').locator('#editor_sdk').click({ position: { x: 400, y: 300 } });
  const portion = pluginPanel(page).getByTestId('portion-item');
  for (let presses = 0; presses < 10; presses += 1) {
    await page.waitForTimeout(500);
    if ((await portion.getAttribute('aria-current')) === 'true') {
      return;
    }
    await page.keyboard.press('ArrowDown');
  }
  throw new Error('The cursor never reached the portion');
}

// Undocumented behaviour 7: a plugin window opened with `isTargeted` and
// `isCustomWindow` sits next to the cursor, leaves the keyboard to the
// document, and the editor tells the plugin of keys pressed in it.
test('the portion that holds the cursor is shown next to it, to its readers only', async ({ page, browser }) => {
  const documentId = await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional paragraph shown next to the cursor');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });

  // Selecting the portion from the panel puts the document's cursor in it.
  await pluginPanel(page).getByTestId('portion-select').click();
  await expect(bubble(page).getByTestId('bubble-marking')).toHaveText(SPECIAL_FRANCE);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);

  // The document keeps the keyboard: entering the portion opens the window,
  // leaving it closes the window, coming back opens it again, and Escape
  // closes it.
  await moveCursorIntoPortion(page);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);
  await page.keyboard.press('ArrowDown');
  await expect(bubble(page).owner()).toHaveCount(0);
  await page.keyboard.press('ArrowUp');
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);
  await page.keyboard.press('Escape');
  await expect(bubble(page).owner()).toHaveCount(0);

  // bob's clearance does not allow SPECIAL FRANCE: his panel sees the cursor
  // in the portion, and opens no window.
  const bob = await signedInPage(browser, DEMO_ACCOUNTS.bob);
  await openDocument(bob, documentId);
  const bobPortion = pluginPanel(bob).getByTestId('portion-item');
  await expect(bobPortion.getByTestId('portion-notice')).toHaveText('Access denied');
  await bobPortion.getByTestId('portion-select').click();
  await expect(bobPortion).toHaveAttribute('aria-current', 'true');
  await bob.waitForTimeout(3_000);
  await expect(bubble(bob).owner()).toHaveCount(0);
  await bob.context().close();
});

// The bubble opens once, as the cursor enters the portion. The editor reports
// no move as the window opens, but reports one after each of its commands,
// even when the cursor stays, and the panel rereads the document every 3
// seconds through a command.
test('the bubble stays open while the cursor stays in the portion', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional paragraph shown without a blink');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  const openings = watchBubbleOpenings(page);
  await moveCursorIntoPortion(page);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);

  // Two rereads of the document.
  await page.waitForTimeout(7_000);

  expect(openings).toHaveLength(1);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);
});

// The document's cursor: an element the editor draws, and hides in place as
// it blinks, so that it keeps its position.
function documentCursor(page: Page): Locator {
  return page.frameLocator('iframe[name="frameEditor"]').locator('#id_target_cursor');
}

// How far below the document's cursor the bubble sits, or null while either
// has no position.
async function bubbleOffset(page: Page): Promise<number | null> {
  const bubbleBox = await bubble(page).owner().boundingBox();
  const cursorBox = await documentCursor(page).boundingBox();
  return bubbleBox === null || cursorBox === null ? null : bubbleBox.y - cursorBox.y;
}

// A window stays where it opened: the bubble follows the cursor by opening
// again where the cursor stops, however long the document pauses between two
// notches of the wheel, even when it scrolls again just after the bubble
// opened again.
test('the bubble follows the cursor as the document scrolls', async ({ page }) => {
  await openNewDocument(page, 'exercise-northwind.docx');
  const secret = markedText('Fictional paragraph followed as the page scrolls');
  await insertPortion(page, { marking: SPECIAL_FRANCE, text: secret });
  await moveCursorIntoPortion(page);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);
  await expect.poll(() => bubbleOffset(page)).not.toBeNull();
  const offsetBefore = await bubbleOffset(page);
  const cursorBefore = await documentCursor(page).boundingBox();
  if (offsetBefore === null || cursorBefore === null) {
    throw new Error('The cursor or the bubble has no position');
  }

  // The wheel turns left of the cursor, off the bubble's path: over the
  // bubble, it would scroll the bubble's page instead of the document. The
  // bubble opens again 300 ms after a notch (the plugin's SETTLE_MS): the last
  // notch comes just after.
  await page.mouse.move(cursorBefore.x - 40, cursorBefore.y);
  await page.mouse.wheel(0, 100);
  for (const pause of [0, 1_000, 400]) {
    await page.waitForTimeout(pause);
    await page.mouse.wheel(0, 100);
  }

  // The editor scrolls about 45 pixels for each notch of the wheel, and draws
  // its cursor where the last notch left it within a second. A poll retries
  // while a position is null.
  await page.waitForTimeout(1_000);
  await expect.poll(async () => (await documentCursor(page).boundingBox())?.y ?? null).toBeLessThan(cursorBefore.y - 120);
  await expect
    .poll(async () => {
      const offset = await bubbleOffset(page);
      return offset === null ? null : Math.abs(offset - offsetBefore);
    })
    .toBeLessThanOrEqual(1);
  await expect(bubble(page).getByTestId('bubble-text')).toHaveText(secret);
});
