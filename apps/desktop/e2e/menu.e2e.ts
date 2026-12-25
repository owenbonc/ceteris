import { expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { openSample, start } from './support';

test('File › Open Sample Dataset picked while the window loads, before its page listens, opens the sample', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ceteris-menu-'));
  const ceteris = await start(path.join(dir, 'user-data'));
  const page = await ceteris.firstWindow();
  // The first load may be over before a test can pick, so the pick is made as a second load puts its new page in place.
  // A first sample opening shows that the first page listens, so from then on only the hold keeps the second pick.
  await openSample({ ceteris, page }, 'wage1');
  const loaded = await ceteris.evaluate(async ({ Menu, BrowserWindow }) => {
    const contents = BrowserWindow.getAllWindows()[0]?.webContents;
    if (!contents) throw new Error('The app has no window.');
    while (contents.isLoading()) await new Promise((resolve) => setTimeout(resolve, 10));
    const placed = new Promise<void>((resolve) => contents.once('did-navigate', () => { resolve(); }));
    contents.reload();
    await placed;
    const item = Menu.getApplicationMenu()
      ?.items.find((m) => m.label === 'File')
      ?.submenu?.items.find((m) => m.label === 'Open Sample Dataset')
      ?.submenu?.items.find((m) => m.label === 'GPA1');
    // Electron types click loosely; the menu's handlers ignore their arguments.
    (item?.click as () => void)();
    return !contents.isLoading();
  });
  expect(loaded).toBe(false);
  await expect(page.getByRole('region', { name: 'Rows of GPA1 as loaded' })).toBeVisible({ timeout: 45_000 });
  await ceteris.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});
