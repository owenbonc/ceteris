// electron-builder's afterPack, on every platform: a package without the licence texts the app ships with fails.
import { access } from 'node:fs/promises';
import path from 'node:path';

/** @param {import('electron-builder').AfterPackContext} context */
export default async function afterPack({ appOutDir, electronPlatformName, packager }) {
  const mac = electronPlatformName === 'darwin';
  const resources = mac ? path.join(appOutDir, `${packager.appInfo.productFilename}.app`, 'Contents', 'Resources') : path.join(appOutDir, 'resources');
  // electron-builder keeps Electron's licence and Chromium's notices beside the executable, or in Resources on macOS, from
  // the Electron zip every release downloads; a local unpacked electronDist (a test build) carries neither.
  const electron = mac ? resources : appOutDir;
  const kept = packager.config.electronDist ? [] : [path.join(electron, 'LICENSE.electron.txt'), path.join(electron, 'LICENSES.chromium.html')];
  for (const file of [path.join(resources, 'web', 'THIRD-PARTY-NOTICES.txt'), ...kept]) {
    await access(file).catch(() => {
      throw new Error(`The ${electronPlatformName} package lacks ${path.relative(appOutDir, file)}, which every package must ship.`);
    });
  }
}
