// The renderer. Pyodide and its wheels come from the engine bridge's fetched public folder; main and preload are built
// by scripts/build.mjs.
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';

const here = (relative: string) => fileURLToPath(new URL(relative, import.meta.url));

export default defineConfig({
  root: here('renderer'),
  publicDir: here('../../packages/engine-bridge/public'),
  plugins: [react()],
  worker: { format: 'es' },
  // Nothing inlined as a data: URL, which the CSP refuses (fonts' small unicode-range subsets would be).
  build: { outDir: here('out/web'), emptyOutDir: true, assetsInlineLimit: 0 },
});
