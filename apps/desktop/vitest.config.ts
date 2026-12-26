import { defineConfig } from 'vitest/config';

// Unit tests over the whole app; without this file Vitest would take vite.config.ts, rooted at renderer/.
// Playwright's *.e2e.ts files run separately against the built app.
export default defineConfig({ test: { include: ['{main,preload,renderer,scripts,e2e}/**/*.test.{ts,tsx}'], passWithNoTests: true } });
