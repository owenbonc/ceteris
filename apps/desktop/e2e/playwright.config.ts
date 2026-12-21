import { defineConfig } from '@playwright/test';

// Drives the packaged app, which pnpm e2e packages from the production build in out/ (pnpm build first): never a dev
// server or the unpackaged build (criterion 25).
export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: '../out/e2e-results',
  timeout: 120_000,
  // A hung suite ends with Playwright's list of what ran inside CI's 15-minute job: green CI suites take up to 8 min, and the
  // stages before this one up to 4.
  globalTimeout: 10 * 60_000,
  workers: 1,
  reporter: 'list',
});
