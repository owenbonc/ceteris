// The app menu. File's commands go to the renderer, which carries them out as its own buttons do (4.1, 5.1).
import type { MenuCommand, SampleName } from '@ceteris/contracts';
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

// Each sample with a line saying what it holds (5.1).
const SAMPLES: [SampleName, string, string][] = [
  ['wage1', 'WAGE1', '526 workers, 1976: wages, education, experience, tenure'],
  ['wage2', 'WAGE2', '935 men, 1980: monthly earnings, education, IQ'],
  ['gpa1', 'GPA1', '141 students, 1994: college GPA, high school GPA, ACT score'],
  ['hprice1', 'HPRICE1', '88 houses, 1990: price, lot size, floor area, bedrooms'],
  ['ceosal1', 'CEOSAL1', '209 CEOs, 1990: salary, firm sales, return on equity'],
  ['401ksubs', '401KSUBS', '9,275 households, 1991: 401(k) eligibility, participation, income'],
];

export function appMenu(window: () => BrowserWindow | null): Menu {
  const send = (command: MenuCommand) => () => window()?.webContents.send('ceteris:app:menu', command);
  const file: MenuItemConstructorOptions[] = [
    { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send({ command: 'new' }) },
    { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: send({ command: 'open' }) },
    {
      label: 'Open Sample Dataset',
      submenu: SAMPLES.map(([sample, label, sublabel]) => ({ label, sublabel, toolTip: sublabel, click: send({ command: 'sample', sample }) })),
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
