// The app menu. File's commands go to the renderer, which carries them out as its own buttons do (4.1, 5.1).
import { SAMPLES, sampleName, type ChannelInput, type ExportKind, type MenuCommand } from '@ceteris/contracts';
import { Menu, type BrowserWindow, type MenuItemConstructorOptions } from 'electron';

// File › Export's items (5.10), enabled once a project is open; this estimand's report only while an estimand is open.
const EXPORTS: { kind: ExportKind; label: string; needs: 'project' | 'estimand' }[] = [
  { kind: 'report', label: 'Report for This Estimand', needs: 'estimand' },
  { kind: 'projectReport', label: 'Combined Project Report', needs: 'project' },
  { kind: 'python', label: 'Python Script', needs: 'project' },
  { kind: 'package', label: 'Replication Package…', needs: 'project' },
];
const exportId = (kind: ExportKind) => `export:${kind}`;

/** Enables File › Export's items for what is open. */
export function setExports(open: ChannelInput<'menu:exports'>): void {
  for (const { kind, needs } of EXPORTS) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(exportId(kind));
    if (item) item.enabled = open[needs];
  }
}

export function appMenu(window: () => BrowserWindow | null): Menu {
  const send = (command: MenuCommand) => () => window()?.webContents.send('ceteris:app:menu', command);
  const file: MenuItemConstructorOptions[] = [
    { label: 'New Project', accelerator: 'CmdOrCtrl+N', click: send({ command: 'new' }) },
    { label: 'Open Project…', accelerator: 'CmdOrCtrl+O', click: send({ command: 'open' }) },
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
    { type: 'separator' },
    {
      label: 'Export',
      submenu: EXPORTS.map(({ kind, label }) => ({ id: exportId(kind), label, enabled: false, click: send({ command: 'export', export: kind }) })),
    },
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
