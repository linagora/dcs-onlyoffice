import type { Page } from '@playwright/test';
import { moveCursorToStart } from './documents.ts';

// What the panel, the bubble and the portion page say when they refuse to copy
// a portion's text, in the plugin's English.
export const COPY_BLOCKED = "Copying is blocked: a copy would hold this portion's text in clear.";

// What the journal calls the entry that a panel's report of a copy in clear
// writes.
export const COPY_FOUND = 'Copy in clear found by the panel';

// What the panel warns of a copy in clear of a portion with this marking, in
// the plugin's English.
export function copyInClear(marking: string): string {
  return `A paragraph of the document holds text of a ${marking} portion in clear, where anyone who opens the document can read it.`;
}

// Types the words at the end of the document, in a paragraph of their own,
// which the protection of existing content takes whole: the copy is all that
// the paragraph holds, so that what the confirmation shows is only the copy.
export async function typeCopyInOwnParagraph(page: Page, words: string): Promise<void> {
  await moveCursorToStart(page);
  await page.keyboard.press('ControlOrMeta+End');
  await page.keyboard.press('Enter');
  await page.keyboard.type(words);
}
