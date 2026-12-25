// The update notice against a stub release feed (criterion 18): a newer release shows once and links to its page, a
// dismissed one stays dismissed, and the same version, a prerelease or an offline feed show nothing.
import { expect, test, type Page } from '@playwright/test';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, type Launched } from './support';

const page = (tag: string) => `https://github.com/owenbonc/ceteris/releases/tag/${tag}`;
const release = (tag: string, extra: object = {}) => ({ tag_name: tag, html_url: page(tag), draft: false, prerelease: false, ...extra });

let dir: string;
let server: Server;
let feed: string;
let answer: object;
let hits = 0;
type MainGlobal = typeof globalThis & { opened?: string[] };

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-update-'));
  server = createServer((_request, response) => {
    hits += 1;
    response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(answer));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  feed = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/repos/owenbonc/ceteris/releases/latest`;
});

test.afterAll(async () => {
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

/** The app on userData, checking feed; answered: main's answer to the shell's check, once main has sent it. */
async function start(userData: string, url = feed): Promise<Launched & { answered: () => Promise<unknown> }> {
  const log = path.join(dir, `${path.basename(userData)}-${String(Date.now())}.log`);
  const launched = await launch(path.join(dir, userData), { CETERIS_UPDATE_FEED: url, CETERIS_REQUEST_LOG: log });
  const answered = async () => {
    const line = () => readFile(log, 'utf8').then((text) => text.split('\n').find((l) => l.startsWith('answered app:checkUpdate ')), () => undefined);
    await expect.poll(line, { timeout: 30_000 }).toBeDefined();
    return JSON.parse((await line())?.slice('answered app:checkUpdate '.length) ?? '') as unknown;
  };
  return { ...launched, answered };
}

const notice = (on: Page) => on.getByRole('status').filter({ hasText: 'is available' });
const about = async (on: Page) => {
  await on.getByRole('button', { name: 'Settings' }).first().click();
  await on.getByRole('button', { name: 'About' }).click();
};

test('a newer release shows the notice, its link asks main to open the release page, and once dismissed it stays dismissed', async () => {
  answer = release('v0.2.0');
  const first = await start('newer');
  await first.ceteris.evaluate(({ shell }) => {
    const opened: string[] = [];
    (globalThis as MainGlobal).opened = opened;
    Object.assign(shell, { openExternal: (url: string) => { opened.push(url); return Promise.resolve(); } });
  });
  await expect(notice(first.page)).toHaveText(/Ceteris 0\.2\.0 is available/, { timeout: 30_000 });
  await notice(first.page).getByRole('button', { name: 'See what’s new' }).click();
  await expect.poll(() => first.ceteris.evaluate(() => (globalThis as MainGlobal).opened)).toEqual([page('v0.2.0')]);
  await notice(first.page).getByRole('button', { name: 'Dismiss' }).click();
  await expect(notice(first.page)).toHaveCount(0);
  // The notice goes before the dismissal is on disk, and closing the app in between would lose it.
  await expect.poll(() => invoke(first.page, 'settings:get')).toMatchObject({ updateDismissed: '0.2.0' });
  await first.ceteris.close();

  const again = await start('newer');
  expect(await again.answered()).toEqual({ version: '0.2.0', url: page('v0.2.0') });
  // About shows the same answer the shell holds, so by then the shell has rendered it too.
  await about(again.page);
  await expect(again.page.getByText('Ceteris 0.2.0 is available')).toBeVisible();
  await expect(notice(again.page)).toHaveCount(0);
  await again.ceteris.close();
});

for (const [name, body, url] of [
  ['the same version', release('v0.1.0'), undefined],
  ['a prerelease', release('v0.2.0', { prerelease: true }), undefined],
  ['an offline feed', release('v0.2.0'), 'http://127.0.0.1:9/repos/owenbonc/ceteris/releases/latest'],
] as const) {
  test(`${name} shows nothing, in the shell or in About`, async () => {
    answer = body;
    const before = hits;
    const app = await start(name.replaceAll(' ', '-'), url);
    expect(await app.answered()).toBeNull();
    expect(hits - before).toBe(url ? 0 : 1);
    await expect(notice(app.page)).toHaveCount(0);
    await about(app.page);
    await expect(app.page.getByText(/is available/)).toHaveCount(0);
    await app.ceteris.close();
  });
}
