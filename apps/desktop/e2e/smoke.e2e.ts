import type { CeterisApi, Settings } from '@ceteris/contracts';
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const app = path.join(import.meta.dirname, '..');
const bundle = `${pathToFileURL(path.join(app, 'out', 'web')).href}/`;
// The page's window.ceteris, typed here since this file runs under Node.
type Page = typeof globalThis & { ceteris: CeterisApi };

test('the built app opens, its engine reports ready, and nothing is requested outside the app', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-'));
  const log = path.join(dir, 'requests.log');
  const launched = performance.now();
  const ceteris = await electron.launch({
    args: [app],
    env: { ...process.env, CETERIS_USER_DATA: path.join(dir, 'user-data'), CETERIS_REQUEST_LOG: log },
  });
  try {
    const page = await ceteris.firstWindow();
    const errors: string[] = [];
    page.on('console', (message) => {
      if (message.type() === 'error') errors.push(message.text());
    });
    await expect(page.getByText('Engine ready: Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6')).toBeVisible({
      timeout: 60_000,
    });
    console.log(`engine ready ${String(Math.round(performance.now() - launched))} ms after launch`);

    // The preload's API reaches main, which parses every message.
    expect(await page.evaluate(() => (globalThis as Page).ceteris.invoke('app:info'))).toMatchObject({ electron: '45.7.0' });
    const settings = { explanations: 'loud', tipsDone: [] } as unknown as Settings;
    const malformed = page.evaluate((input) => (globalThis as Page).ceteris.invoke('settings:set', input), settings);
    await expect(malformed).rejects.toThrow('explanations');

    const requests = (await readFile(log, 'utf8')).split('\n').filter(Boolean);
    expect(requests.some((url) => url.endsWith('/pyodide/pyodide.asm.wasm'))).toBe(true);
    expect(requests.filter((url) => !url.startsWith('app://ceteris/') && !url.startsWith(bundle))).toEqual([]);
    expect(errors).toEqual([]);
  } finally {
    await ceteris.close();
    await rm(dir, { recursive: true, force: true });
  }
});
