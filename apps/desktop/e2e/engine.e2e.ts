// What the user sees when the engine gives no answer (SPEC §8), and that the app works again after it.
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample, type Launched } from './support';

const STOPPED = 'The engine stopped before it could answer. Try again, or leave this step and come back: it starts afresh, and your work is kept.';
let dir: string;
let app: Launched;

test.beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-'));
  app = await launch(path.join(dir, 'user-data'));
});
test.afterEach(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

const worker = (page: Page) => {
  const [engine] = page.workers();
  if (!engine) throw new Error('The engine has no worker.');
  return engine;
};
/** Keeps the worker busy for ms, or for good, so a request asked meanwhile waits. */
const stall = (page: Page, ms = Infinity) =>
  worker(page).evaluate((time) => {
    setTimeout(() => {
      for (const end = Date.now() + (time ?? Infinity); Date.now() < end; );
    });
  }, Number.isFinite(ms) ? ms : null);
const toClean = (page: Page) => page.getByRole('button', { name: /^Next/ }).click();
const health = (page: Page) => page.getByText('0 missing values');

test('an engine that never answers can be stopped, and the step works when opened again', async () => {
  const { page } = app;
  await openSample(app, 'wage1');
  await stall(page);
  await toClean(page);
  const stop = page.getByRole('main').getByRole('button', { name: 'Stop' });
  await expect(page.getByText('hasn’t answered for 10 seconds')).toBeVisible({ timeout: 20_000 });
  await stop.click();
  await expect(stop).toHaveCount(0);
  await expect(page.getByText('You stopped this before the engine answered.').first()).toBeVisible();
  await openSample(app, 'gpa1');
  await toClean(page);
  await expect(health(page)).toBeVisible({ timeout: 60_000 });
});

test('a slow answer is never cut off: the notice goes and the answer shows', async () => {
  const { page } = app;
  await openSample(app, 'wage1');
  await stall(page, 14_000);
  await toClean(page);
  await expect(page.getByRole('button', { name: 'Stop' })).toBeVisible({ timeout: 20_000 });
  await expect(health(page)).toBeVisible({ timeout: 20_000 });
  await expect(page.getByRole('button', { name: 'Stop' })).toHaveCount(0);
});

for (const [how, breaks] of [
  ['an uncaught error', () => { Object.assign(globalThis, { onmessage: () => { throw new Error('boom'); } }); }],
  ['a rejection nothing handles', () => { Object.assign(globalThis, { postMessage: () => { throw new Error('boom'); } }); }],
] as const)
  test(`an engine that dies of ${how} while a request waits says so in plain words, and the next request works`, async () => {
    const { page } = app;
    await openSample(app, 'wage1');
    // The next request lands on it: taking the message in the one, sending the answer in the other.
    await worker(page).evaluate(breaks);
    await toClean(page);
    await expect(page.getByText(STOPPED).first()).toBeVisible({ timeout: 20_000 });
    await expect(page.getByText('boom')).toHaveCount(0);
    await openSample(app, 'gpa1');
    await toClean(page);
    await expect(health(page)).toBeVisible({ timeout: 60_000 });
  });

for (const file of ['pyodide.mjs', 'pyodide.asm.wasm'])
  test(`an engine that can't start for want of ${file} says so, and starts once it can`, async () => {
    const { ceteris, page } = app;
    await expect(page.getByRole('main')).toBeVisible({ timeout: 60_000 });
    await ceteris.evaluate(({ session }, missing) => {
      session.defaultSession.webRequest.onBeforeRequest((details, answer) => { answer({ cancel: details.url.endsWith(missing) }); });
    }, file);
    await page.reload();
    const failed = page.getByText('The engine couldn’t start, so nothing can be calculated');
    await expect(failed).toBeVisible({ timeout: 30_000 });
    await ceteris.evaluate(({ session }) => {
      session.defaultSession.webRequest.onBeforeRequest((_, answer) => { answer({}); });
    });
    await openSample(app, 'wage1');
    await expect(failed).toHaveCount(0);
  });
