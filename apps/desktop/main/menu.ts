// The app menu. File's commands go to the renderer, which carries them out as its own buttons do (4.1, 5.1).
import { SAMPLES, sampleName, type MenuCommand } from '@ceteris/contracts';
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

export function appMenu(window: () => BrowserWindow | null): Menu {
  const send = (command: MenuCommand) => () => window()?.webContents.send('ceteris:app:menu', command);
  const file: MenuItemConstructorOptions[] = [
    { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send({ command: 'new' }) },
    // Opens a saved .ctrs file where it is; never "Open project" beside New project, nor "Open file", since a dataset is a file too (4.1).
    { label: 'Import Project…', accelerator: 'CmdOrCtrl+O', toolTip: 'Open a saved Ceteris file (.ctrs)', click: send({ command: 'import' }) },
    {
      label: 'Open Sample Dataset',
      submenu: sampleName.options.map((sample) => {
        const { label, holds } = SAMPLES[sample];
        return { label, sublabel: holds, toolTip: holds, click: send({ command: 'sample', sample }) };
      }),
    },
    { type: 'separator' },
    { label: 'Save', accelerator: 'CmdOrCtrl+S', click: send({ command: 'save' }) },
    { label: 'Save As…', accelerator: 'Shift+CmdOrCtrl+S', click: send({ command: 'saveAs' }) },
    { label: 'Close Project', click: send({ command: 'close' }) },
  ];
  const mac = process.platform === 'darwin';
  // eslint-disable-next-line @typescript-eslint/no-unsafe-class-instance-assignment -- Electron types the result as Menu but makes it in native code.
  return Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' } as const] : []),
    { label: 'File', submenu: mac ? file : [...file, { type: 'separator' }, { role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'togglefullscreen' }] },
    { role: 'windowMenu' },
  ]);
}
