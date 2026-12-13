// The app menu. File's and View's commands go to the renderer, which carries them out as its own buttons do (4.1, 5.1).
import { SAMPLES, sampleName, type MenuCommand, type SidebarLayout } from '@ceteris/contracts';
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

const SORTS = [
  { sort: 'recent', label: 'Recent' },
  { sort: 'name', label: 'Name' },
  { sort: 'created', label: 'Date created' },
] as const;

/** layout: the sidebar's as stored, which the View menu's ticked sort and its move follow; main rebuilds it on each change. */
export function appMenu(window: () => BrowserWindow | null, layout: SidebarLayout): Menu {
  const send = (command: MenuCommand) => () => window()?.webContents.send('ceteris:app:menu', command);
  const file: MenuItemConstructorOptions[] = [
    { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send({ command: 'new' }) },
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
    {
      label: 'View',
      submenu: [
        { label: 'Sort Sidebar By', submenu: SORTS.map(({ sort, label }) => ({ label, type: 'radio', checked: layout.sort === sort, click: send({ command: 'sort', sort }) })) },
        { label: layout.first === 'groups' ? 'Move Groups below Projects' : 'Move Groups above Projects', click: send({ command: 'moveSections' }) },
        { label: 'Collapse All', click: send({ command: 'collapseAll' }) },
        { label: 'Expand All', click: send({ command: 'expandAll' }) },
        { type: 'separator' },
        { role: 'togglefullscreen' },
      ],
    },
    { role: 'windowMenu' },
  ]);
}
