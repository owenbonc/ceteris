import { defineConfig } from '@playwright/test';

// Drives the packaged app, which pnpm e2e packages from the production build in out/ (pnpm build first): never a dev
// server or the unpackaged build (criterion 25).
export default defineConfig({
  testDir: '.',
  testMatch: '*.e2e.ts',
  outputDir: '../out/e2e-results',
  timeout: 120_000,
  // A hung suite ends with Playwright's list of what ran inside CI's 25-minute job: whole green CI runs take 8.5 to 12.5
  // min, and this leaves the stages before the suite 10.
  globalTimeout: 15 * 60_000,
  workers: 1,
  reporter: 'list',
});
