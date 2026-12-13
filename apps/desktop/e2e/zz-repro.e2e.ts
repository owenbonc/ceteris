// THROWAWAY repro: a sample clicked in the File menu the moment the app is up, before the window is awaited.
import { _electron as electron, expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

type Doc = { document: { querySelector(s: string): unknown } };

test('repro', async () => {
  test.setTimeout(600_000);
  const outcomes: string[] = [];
  for (let i = 0; i < 6; i++) {
    const dir = await mkdtemp(path.join(tmpdir(), 'ceteris-repro-'));
    const ceteris = await electron.launch({ args: [path.join(import.meta.dirname, '..')], env: { ...process.env, CETERIS_USER_DATA: path.join(dir, 'user-data') } });
    const early = i % 2 === 0;
    const click = () =>
      ceteris.evaluate(async ({ Menu, dialog, BrowserWindow }) => {
        Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) });
        const item = () =>
          Menu.getApplicationMenu()
            ?.items.find((m) => m.label === 'File')
            ?.submenu?.items.find((m) => m.label === 'Open Sample Dataset')
            ?.submenu?.items.find((m) => m.label === 'WAGE1');
        await new Promise<void>((resolve) => {
          const timer = setInterval(() => {
            if (!item()) return;
            clearInterval(timer);
            resolve();
          }, 1);
        });
        const sample = item();
        (sample?.click as () => void)();
        return BrowserWindow.getAllWindows().length;
      });
    let windows = -1;
    if (early) windows = await click();
    const page = await ceteris.firstWindow();
    await page.waitForFunction(() => 'ceteris' in globalThis);
    const mounted = await page.evaluate(() => (globalThis as unknown as Doc).document.querySelector('.app') !== null);
    if (!early) windows = await click();
    const landed = await page.getByText('526 rows × 24 columns').waitFor({ timeout: 25_000 }).then(() => true, () => false);
    outcomes.push(`early=${String(early)} windows=${String(windows)} mountedAfterPreload=${String(mounted)} landed=${String(landed)}`);
    await ceteris.evaluate(({ app }) => { app.exit(0); }).catch(() => undefined);
    console.log(outcomes.at(-1));
    await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }
  console.log(outcomes.join('\n'));
  expect(outcomes.filter((o) => o.includes('landed=false'))).toEqual([]);
});
