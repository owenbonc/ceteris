import { defineConfig } from '@playwright/test';
import { e2eFiles, shardFiles } from './shards';

const shard = process.env.CETERIS_E2E_SHARD;

// Drives the packaged app, which pnpm e2e packages from the production build in out/ (pnpm build first): never a dev
// server or the unpackaged build (criterion 25).
export default defineConfig({
  testDir: '.',
  testMatch: shard === undefined ? '*.e2e.ts' : shardFiles(shard, e2eFiles()),
  outputDir: '../out/e2e-results',
  timeout: 120_000,
  // A hung suite ends with Playwright's list of what ran inside its CI job's 20 minutes, where it is one shard of five.
  globalTimeout: 15 * 60_000,
  workers: 1,
  reporter: 'list',
});
