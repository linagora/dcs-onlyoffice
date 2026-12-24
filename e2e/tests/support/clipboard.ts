import type { Locator, Page } from '@playwright/test';

// What the system clipboard holds, as the page reads it: the browser context
// of the test grants the page the clipboard permissions.
export async function clipboardText(page: Page): Promise<string> {
  return page.evaluate(async () => navigator.clipboard.readText());
}

// Empties the clipboard, which the browser contexts of all the tests share: a
// text that an earlier test copied is still there.
export async function emptyClipboard(page: Page): Promise<void> {
  await page.evaluate(async () => navigator.clipboard.writeText(''));
}

// Copies everything an element holds as a person would: the keyboard's focus
// goes to the frame that holds the element, by a click on `anchor`, which
// must do nothing else, since the frame's own selection is the one the shortcut
// copies; the element's contents are selected, and the shortcut is pressed.
export async function copyContentsOf(page: Page, element: Locator, anchor: Locator): Promise<void> {
  await anchor.click();
  await element.evaluate((node) => {
    const range = node.ownerDocument.createRange();
    range.selectNodeContents(node);
    const selection = node.ownerDocument.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  });
  await page.keyboard.press('ControlOrMeta+c');
}
