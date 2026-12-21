import { type Page, test } from '@playwright/test';
import { DEMO_ACCOUNTS, type DemoAccount, signedInPage } from '../tests/support/accounts.ts';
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

// The demo, replayed as docs/walkthrough.md tells it, with a video of each
// person's browser, named after their login, in this test's folder of
// test-results/demo: alice.webm for the French officer, bob.webm for the
// allied officer, and chloe.webm for the person outside the mission, which
// starts when they come in, at the last step. A step that fails fails the
// replay, and the videos stop there. The portion texts carry no marker,
// which would show in the videos. The scenario reads the editor's English
// texts: the editors and the portion pages open in English, whatever the
// stack's EDITOR_LANGUAGE.
test('the demo, replayed with a video of each person', async ({ browser }, testInfo) => {
  const recording = { viewport: SIZE, recordVideo: { dir: testInfo.outputPath('recording'), size: SIZE } };
  const signedIn = new Map<string, Page>();
  const signIn = async (account: DemoAccount): Promise<Page> => {
    const page = await signedInPage(browser, account, recording);
    signedIn.set(account.login, page);
    await openEditorsIn(page.context(), 'en');
    return page;
  };
  const people = { alice: await signIn(DEMO_ACCOUNTS.alice), bob: await signIn(DEMO_ACCOUNTS.bob) };
  try {
    await playDemo(people, {
      capture: hold,
      captureTopOfPage: hold,
      text: unmarkedText,
      signInOutsider: () => signIn(DEMO_ACCOUNTS.chloe),
    });
  } finally {
    for (const [name, page] of signedIn) {
      await page.context().close();
      const video = page.video();
      await video?.saveAs(testInfo.outputPath(`${name}.webm`));
      await video?.delete();
    }
  }
});
