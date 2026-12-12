import { defineConfig } from 'vitest/config';

// Named folders only: from the main checkout, a glob over the repo would also run other sessions' worktrees.
export default defineConfig({
  test: {
    projects: ['scripts', 'packages/*', 'apps/*'],
  },
});
