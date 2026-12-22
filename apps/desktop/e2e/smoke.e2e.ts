import type { CeterisApi, Settings } from '@ceteris/contracts';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from './support';

// The page's globals this file uses, typed here since it runs under Node.
type PageGlobal = typeof globalThis & {
  ceteris: CeterisApi;
  marker?: string;
  location: { href: string };
  open(url: string): unknown;
  Notification: { requestPermission(): Promise<string> };
};

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
let launched: number;
const errors: string[] = [];

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-'));
  launched = performance.now();
  ({ ceteris, page } = await launch(path.join(dir, 'user-data'), { CETERIS_REQUEST_LOG: path.join(dir, 'requests.log') }));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('the built app opens, its engine reports ready, and nothing is requested outside the app', async () => {
  await page.getByRole('button', { name: 'Settings' }).first().click();
  await page.getByRole('button', { name: 'About' }).click();
  await expect(page.getByText('Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6')).toBeVisible({ timeout: 60_000 });
  console.log(`engine ready ${String(Math.round(performance.now() - launched))} ms after launch`);

  expect(await page.evaluate(() => (globalThis as PageGlobal).ceteris.invoke('app:info'))).toMatchObject({ electron: '45.7.0' });
  // The suite exercises the app as installers ship it (criterion 25).
  expect(await ceteris.evaluate(({ app }) => app.isPackaged)).toBe(true);
  // macOS checks spelling with the OS's own dictionaries; elsewhere a spellchecker left on would fetch them, and any
  // download it starts is in the request log below.
  expect(await ceteris.evaluate(({ session }) => session.defaultSession.isSpellCheckerEnabled())).toBe(process.platform === 'darwin');
  const settings = { explanations: 'loud', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} } as unknown as Settings;
  const malformed = page.evaluate((input) => (globalThis as PageGlobal).ceteris.invoke('settings:set', input), settings);
  await expect(malformed).rejects.toThrow('explanations');

  const requests = (await readFile(path.join(dir, 'requests.log'), 'utf8')).split('\n').filter(Boolean);
  expect(requests.some((url) => url.endsWith('/pyodide/pyodide.asm.wasm'))).toBe(true);
  // Under --test-hooks with no feed, main answers the shell's check without making one.
  await expect.poll(async () => (await readFile(path.join(dir, 'requests.log'), 'utf8')).split('\n').filter((line) => line && !line.startsWith('app://ceteris/'))).toEqual(['answered app:checkUpdate null']);
  expect(errors).toEqual([]);
});

test('the window refuses navigation, new windows and permission requests', async () => {
  // Same-app targets, which the request filter lets through, so only the window's own guards stop them.
  await page.evaluate(() => {
    const global = globalThis as PageGlobal;
    global.marker = 'still here';
    global.location.href = 'app://ceteris/index.html?elsewhere';
  });
  await page.waitForTimeout(1000);
  expect(await page.evaluate(() => (globalThis as PageGlobal).marker)).toBe('still here');
  expect(await page.evaluate(() => (globalThis as PageGlobal).open('app://ceteris/index.html') === null)).toBe(true);
  expect(ceteris.windows()).toHaveLength(1);
  expect(await page.evaluate(() => (globalThis as PageGlobal).Notification.requestPermission())).toBe('denied');
});

test('every app:// answer carries the CSP, a malformed path gets 400, and one outside the web root 404', async () => {
  const answer = (url: string) =>
    page.evaluate(async (target) => {
      const response = await fetch(target);
      return { status: response.status, csp: response.headers.get('content-security-policy') };
    }, url);
  const csp = expect.stringContaining("default-src 'none'");
  expect(await answer('app://ceteris/index.html')).toEqual({ status: 200, csp });
  expect(await answer('app://ceteris/missing.js')).toEqual({ status: 404, csp });
  expect(await answer('app://ceteris/%E0%A4%A')).toEqual({ status: 400, csp });
  // Encoded slashes survive URL parsing, so only the web-root guard stops this reaching /etc/passwd.
  expect(await answer(`app://ceteris/${'..%2f'.repeat(20)}etc%2fpasswd`)).toEqual({ status: 404, csp });
});
