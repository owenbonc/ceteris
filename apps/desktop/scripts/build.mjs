// Builds main (ESM), the sandboxed preload (CommonJS) and the renderer with Vite into out/, then the third-party notices
// for what those bundles hold.
// --watch rebuilds on change and restarts Electron, on the same app:// path and CSP as a release.
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { build } from 'vite';
import { BUNDLES, shipped, UNNOTICED, writeNotices } from './notices.mjs';

// Under Node, the electron package exports the path to its binary.
const electron = /** @type {string} */ (createRequire(import.meta.url)('electron'));

const root = fileURLToPath(new URL('..', import.meta.url));
const watch = process.argv.includes('--watch');
/** @type {Map<string, Set<string>>} */
const bundles = new Map();

/** @param {string} entry @param {string} outDir @param {'es' | 'cjs'} format @param {string} fileName */
const node = (entry, outDir, format, fileName) =>
  build({
    configFile: false,
    root,
    logLevel: 'warn',
    // Bundle everything but Electron, so the packaged app needs no node_modules.
    ssr: { noExternal: true, external: ['electron'] },
    plugins: [shipped(entry, bundles)],
    build: {
      ssr: entry,
      outDir,
      emptyOutDir: true,
      target: 'node22',
      watch: watch ? {} : null,
      rolldownOptions: { output: { format, entryFileNames: fileName } },
    },
  });

const outputs = await Promise.all([
  node('main/index.ts', 'out/main', 'es', 'index.js'),
  node('preload/index.ts', 'out/preload', 'cjs', 'index.cjs'),
  build({
    configFile: `${root}vite.config.ts`,
    logLevel: 'warn',
    plugins: [shipped('renderer', bundles)],
    worker: { plugins: () => [shipped('worker', bundles)] },
    build: { watch: watch ? {} : null },
  }),
]);
if (!watch) {
  await writeNotices(bundles);
  console.warn(`THIRD-PARTY-NOTICES.txt lacks the licence texts of: ${UNNOTICED.join('; ')}.`);
} else {
  /** @type {import('node:child_process').ChildProcess | undefined} */
  let app;
  /** @type {NodeJS.Timeout | undefined} */
  let timer;
  const restart = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      app?.removeAllListeners('exit').kill();
      app = spawn(electron, [root], { stdio: 'inherit' });
      app.on('exit', (code) => process.exit(code ?? 0));
    }, 300);
  };
  for (const watcher of outputs) {
    /** @type {import('vite').Rolldown.RolldownWatcher} */ (watcher).on('event', (event) => {
      // Every bundle has been built once: the renderer's rebuild empties out/web, so the notices are written again.
      if (event.code === 'END' && BUNDLES.every((name) => bundles.has(name))) void writeNotices(bundles).then(restart, console.error);
      else if (event.code === 'END') restart();
      if (event.code === 'ERROR') console.error(event.error);
    });
  }
}
