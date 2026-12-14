import type { AfterPackContext } from 'electron-builder';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import afterPack from './after-pack.mjs';

let appOutDir: string;
beforeEach(async () => {
  appOutDir = await mkdtemp(path.join(tmpdir(), 'ceteris-pack-'));
});
afterEach(async () => {
  await rm(appOutDir, { recursive: true, force: true });
});

/** Writes empty files at these paths under the fake package. */
async function pack(files: string[]) {
  for (const file of files) {
    await mkdir(path.dirname(path.join(appOutDir, file)), { recursive: true });
    await writeFile(path.join(appOutDir, file), '');
  }
}

const context = (electronPlatformName: string, electronDist?: string) =>
  ({ appOutDir, electronPlatformName, packager: { appInfo: { productFilename: 'Ceteris' }, config: { electronDist } } }) as unknown as AfterPackContext;

const LAYOUTS = {
  darwin: ['Ceteris.app/Contents/Resources/web/THIRD-PARTY-NOTICES.txt', 'Ceteris.app/Contents/Resources/LICENSE.electron.txt', 'Ceteris.app/Contents/Resources/LICENSES.chromium.html'],
  win32: ['resources/web/THIRD-PARTY-NOTICES.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html'],
  linux: ['resources/web/THIRD-PARTY-NOTICES.txt', 'LICENSE.electron.txt', 'LICENSES.chromium.html'],
};

describe('afterPack', () => {
  for (const [platform, files] of Object.entries(LAYOUTS)) {
    test(`passes a ${platform} package that holds every notice`, async () => {
      await pack(files);
      await expect(afterPack(context(platform))).resolves.toBeUndefined();
    });

    for (const lacking of files) {
      test(`fails a ${platform} package without ${lacking}, naming it`, async () => {
        await pack(files.filter((f) => f !== lacking));
        await expect(afterPack(context(platform))).rejects.toThrow(`The ${platform} package lacks ${path.normalize(lacking)}`);
      });
    }
  }

  test('asks a test build from a local Electron only for the notices, which carries neither of Electron’s files', async () => {
    await pack(['resources/web/THIRD-PARTY-NOTICES.txt']);
    await expect(afterPack(context('linux', '/local/electron'))).resolves.toBeUndefined();
  });
});
