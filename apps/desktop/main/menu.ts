// The app menu. File's and View's commands go to the renderer, which carries them out as its own buttons do (4.1, 5.1).
import { SAMPLES, sampleName, type ChannelInput, type ExportKind, type MenuCommand, type SidebarLayout } from '@ceteris/contracts';
import { Menu, type BrowserWindow, type MenuItemConstructorOptions, type WebContents } from 'electron';

const SORTS = [
  { sort: 'recent', label: 'Recent' },
  { sort: 'name', label: 'Name' },
  { sort: 'created', label: 'Date created' },
] as const;

// File › Export's items (5.10), enabled once a project is open; the combined report once it has an estimand, and this
// estimand's report only while an estimand is open.
const EXPORTS: { kind: ExportKind; label: string; needs: keyof ChannelInput<'menu:exports'> }[] = [
  { kind: 'report', label: 'Report for This Estimand', needs: 'estimand' },
  { kind: 'projectReport', label: 'Combined Project Report', needs: 'estimands' },
  { kind: 'python', label: 'Python Script', needs: 'project' },
  { kind: 'stata', label: 'Stata Do-File', needs: 'project' },
  { kind: 'package', label: 'Replication Package…', needs: 'project' },
];
const exportId = (kind: ExportKind) => `export:${kind}`;

// What is open, kept so a menu rebuilt for the sidebar's layout enables the same Export items.
let open: ChannelInput<'menu:exports'> = { project: false, estimands: false, estimand: false };

export function setExports(now: ChannelInput<'menu:exports'>): void {
  open = now;
  for (const { kind, needs } of EXPORTS) {
    const item = Menu.getApplicationMenu()?.getMenuItemById(exportId(kind));
    if (item) item.enabled = open[needs];
  }
}

// A command given before the renderer has subscribed would be dropped, so it waits here for menuListening.
let listening = false;
// Whether the page in place is the one that will listen: false while a reload has begun and the old page is still there.
let placed = true;
const held: MenuCommand[] = [];

/** Gives the renderer a command: a menu pick, or a file the operating system asked to open; held until it listens. */
export function command(window: BrowserWindow | null, given: MenuCommand): void {
  if (listening) window?.webContents.send('ceteris:app:menu', given);
  else held.push(given);
}

/**
 * The renderer's word that it has subscribed to app:menu: the commands given before then reach it now, in order. The
 * word of a page being replaced can come late, and is ignored: what it was sent would go with it.
 */
export function menuListening(window: BrowserWindow | null): void {
  if (!placed) return;
  listening = true;
  for (const given of held.splice(0)) window?.webContents.send('ceteris:app:menu', given);
}

/** A reloaded or crashed page has no subscriber, so commands wait again until the new page calls menuListening. */
export function holdMenuWhileReloading(contents: WebContents): void {
  const hold = () => {
    listening = placed = false;
  };
  contents.on('did-start-loading', hold);
  contents.on('render-process-gone', hold);
  contents.on('did-navigate', () => {
    placed = true;
  });
}

/** layout: the sidebar's as stored, which the View menu's ticked sort and its move follow; main rebuilds it on each change. */
export function appMenu(window: () => BrowserWindow | null, layout: SidebarLayout): Menu {
  const send = (given: MenuCommand) => () => {
    command(window(), given);
  };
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
    { type: 'separator' },
    {
      label: 'Export',
      submenu: EXPORTS.map(({ kind, label, needs }) => ({ id: exportId(kind), label, enabled: open[needs], click: send({ command: 'export', export: kind }) })),
    },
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
