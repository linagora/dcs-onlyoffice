import { type Page, test } from '@playwright/test';
import { DEMO_ACCOUNTS, signedInPage } from '../tests/support/accounts.ts';
import { openEditorsIn } from '../tests/support/documents.ts';
import { unmarkedText } from '../tests/support/marker.ts';
import { playDemo } from './scenario.ts';

// Each person's browser, at the size of the videos.
const SIZE = { width: 1280, height: 800 };

// Stays on what the walkthrough pictures at a step: the replay would leave
// some pages, such as a home page, before the video shows them.
async function hold(page: Page): Promise<void> {
  await page.waitForTimeout(1_500);
}

// The demo, replayed as docs/walkthrough.md tells it, with a video of the
// French officer's browser and one of the allied officer's: alice.webm and
// bob.webm, in this test's folder of test-results/demo. A step that fails
// fails the replay, and the videos stop there. The portion texts carry no
// marker, which would show in the videos. The scenario reads the editor's
// English texts: the editors and the portion pages open in English, whatever
// the stack's EDITOR_LANGUAGE.
test('the demo, replayed with a video of each person', async ({ browser }, testInfo) => {
  const recording = { viewport: SIZE, recordVideo: { dir: testInfo.outputPath('recording'), size: SIZE } };
  const people = {
    alice: await signedInPage(browser, DEMO_ACCOUNTS.alice, recording),
    bob: await signedInPage(browser, DEMO_ACCOUNTS.bob, recording),
  };
  for (const page of Object.values(people)) {
    await openEditorsIn(page.context(), 'en');
  }
  try {
    await playDemo(people, { capture: hold, captureTopOfPage: hold, text: unmarkedText });
  } finally {
    for (const [name, page] of Object.entries(people)) {
      await page.context().close();
      const video = page.video();
      await video?.saveAs(testInfo.outputPath(`${name}.webm`));
      await video?.delete();
    }
  }
});
