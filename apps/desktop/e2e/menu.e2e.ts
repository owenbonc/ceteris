// A menu command picked in the app's first moments still arrives: the menu bar is live before the window has loaded.
import { expect, test } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { start } from './support';

test('File › Open Sample Dataset picked the moment the menu exists, before the window has loaded, opens the sample', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ceteris-menu-'));
  const ceteris = await start(path.join(dir, 'user-data'));
  const loaded = await ceteris.evaluate(async ({ Menu, BrowserWindow, dialog }) => {
    Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) });
    // Before the app sets its own menu, Electron's default one also has a File item: wait for the sample itself.
    const item = () =>
      Menu.getApplicationMenu()
        ?.items.find((m) => m.label === 'File')
        ?.submenu?.items.find((m) => m.label === 'Open Sample Dataset')
        ?.submenu?.items.find((m) => m.label === 'WAGE1');
    while (!item()) await new Promise((resolve) => setTimeout(resolve, 1));
    // Electron types click loosely; the menu's handlers ignore their arguments.
    (item()?.click as () => void)();
    return BrowserWindow.getAllWindows().some((window) => !window.webContents.isLoading());
  });
  expect(loaded).toBe(false);
  const page = await ceteris.firstWindow();
  await expect(page.getByRole('region', { name: 'Rows of WAGE1 as loaded' })).toBeVisible({ timeout: 45_000 });
  await ceteris.close();
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});
