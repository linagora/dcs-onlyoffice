import { test } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from '../tests/support/accounts.ts';
import { PORTAL } from '../tests/support/deployment.ts';
import { openEditorsIn } from '../tests/support/documents.ts';
import { unmarkedText } from '../tests/support/marker.ts';
import { prepareForgedLabel } from './scenario.ts';

// Step 22 of docs/walkthrough.md, prepared for a demo played by hand, on a
// stack just reset: the French officer seals a paragraph at SPECIAL FRANCE in
// a document of her own, and the allied officer copies its envelope into one
// of his, under a lower label that the label authority binds to it for him.
// The French officer's panel refuses the portion, which this test checks; it
// prints the address of the allied officer's document, for the presenter to
// open as the French officer.
test('the forged label of step 22, prepared for a demo played by hand', async ({ browser }) => {
  const people = {
    alice: await signedInPage(browser, DEMO_ACCOUNTS.alice),
    bob: await signedInPage(browser, DEMO_ACCOUNTS.bob),
  };
  for (const page of Object.values(people)) {
    await openEditorsIn(page.context(), 'en');
  }
  try {
    const documentId = await prepareForgedLabel(people, unmarkedText);
    console.log(`Step 22: open ${PORTAL}/documents/${documentId}/edit as the French officer`);
  } finally {
    for (const page of Object.values(people)) {
      await page.context().close();
    }
  }
});
