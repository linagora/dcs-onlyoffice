import { defineConfig } from '@playwright/test';
import demo from './playwright.config.ts';

// Step 22 of the demo, prepared for a demo played by hand on a stack just
// reset, with pnpm --filter @dcs/e2e forged-label (docs/walkthrough.md). The
// replay, whose configuration this one extends, leaves it out.
export default defineConfig(demo, {
  testMatch: 'forged-label.spec.ts',
  outputDir: '../test-results/forged-label',
});
