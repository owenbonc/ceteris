import { menuCommand } from '@ceteris/contracts';
import type { MenuItemConstructorOptions } from 'electron';
import { EventEmitter } from 'node:events';
import { expect, test, vi } from 'vitest';
import { appMenu, menuListening, setExports } from './menu';

vi.mock('electron', () => ({ Menu: { buildFromTemplate: (template: unknown) => template, getApplicationMenu: () => null } }));

type Item = Omit<MenuItemConstructorOptions, 'submenu'> & { submenu?: Item[] };

/** The View menu as built for this layout, and what each of its items sends to the renderer. */
function view(layout: Parameters<typeof appMenu>[1]) {
  const sent: unknown[] = [];
  const window = { webContents: { send: (_channel: string, command: unknown) => sent.push(command) } };
  const template = appMenu(() => window as never, layout) as unknown as Item[];
  menuListening(window as never);
  const items = template.find((m) => m.label === 'View')?.submenu ?? [];
  const press = (item: Item | undefined) => {
    (item?.click as (() => void) | undefined)?.();
    return menuCommand.parse(sent.at(-1));
  };
  return { items, press };
}

test('a command picked before the renderer listens waits for it, then arrives once, in the order picked', async () => {
  vi.resetModules();
  const fresh = await import('./menu');
  const sent: unknown[] = [];
  const window = { webContents: { send: (_channel: string, command: unknown) => sent.push(command) } };
  const template = fresh.appMenu(() => window as never, { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }) as unknown as Item[];
  const file = template.find((m) => m.label === 'File')?.submenu ?? [];
  const pick = (item: Item | undefined) => {
    (item?.click as (() => void) | undefined)?.();
  };
  pick(file.find((i) => i.label === 'Open Sample Dataset')?.submenu?.find((i) => i.label === 'WAGE1'));
  pick(file.find((i) => i.label === 'Save'));
  expect(sent).toEqual([]);
  fresh.menuListening(window as never);
  expect(sent).toEqual([{ command: 'sample', sample: 'wage1' }, { command: 'save' }]);
  fresh.menuListening(window as never);
  pick(file.find((i) => i.label === 'New Project'));
  expect(sent).toEqual([{ command: 'sample', sample: 'wage1' }, { command: 'save' }, { command: 'new' }]);
});

test.each(['did-start-loading', 'render-process-gone'])('after %s, commands wait for the new page to listen, then arrive once, in order', async (event) => {
  vi.resetModules();
  const fresh = await import('./menu');
  const sent: unknown[] = [];
  const contents = Object.assign(new EventEmitter(), { send: (_channel: string, command: unknown) => sent.push(command) });
  const window = { webContents: contents };
  fresh.holdMenuWhileReloading(contents as never);
  const template = fresh.appMenu(() => window as never, { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }) as unknown as Item[];
  const file = template.find((m) => m.label === 'File')?.submenu ?? [];
  const pick = (label: string) => {
    (file.find((i) => i.label === label)?.click as (() => void) | undefined)?.();
  };
  fresh.menuListening(window as never);
  pick('New Project');
  contents.emit(event);
  pick('Save');
  // The old page's word that it listens, still on its way as the reload began.
  fresh.menuListening(window as never);
  pick('Close Project');
  expect(sent).toEqual([{ command: 'new' }]);
  contents.emit('did-navigate');
  fresh.menuListening(window as never);
  fresh.menuListening(window as never);
  expect(sent).toEqual([{ command: 'new' }, { command: 'save' }, { command: 'close' }]);
});

test('the View menu holds the sidebar menu’s sort, move, Collapse all and Expand all, each sending its command', () => {
  const { items, press } = view({ first: 'groups', sort: 'recent', folded: { groups: false, projects: false } });
  expect(items.map((i) => i.label ?? i.role ?? i.type)).toEqual(['Sort Sidebar By', 'Move Groups below Projects', 'Collapse All', 'Expand All', 'separator', 'togglefullscreen']);
  const sorts = items[0]?.submenu ?? [];
  expect(sorts.map((s) => [s.label, s.type, s.checked])).toEqual([
    ['Recent', 'radio', true],
    ['Name', 'radio', false],
    ['Date created', 'radio', false],
  ]);
  expect(press(sorts[1])).toEqual({ command: 'sort', sort: 'name' });
  expect(press(items[1])).toEqual({ command: 'moveSections' });
  expect(press(items[2])).toEqual({ command: 'collapseAll' });
  expect(press(items[3])).toEqual({ command: 'expandAll' });
});

test('the ticked sort and the move follow the stored layout', () => {
  const { items } = view({ first: 'projects', sort: 'created', folded: { groups: false, projects: false } });
  expect(items[0]?.submenu?.find((s) => s.checked)?.label).toBe('Date created');
  expect(items[1]?.label).toBe('Move Groups above Projects');
});

test('a menu rebuilt for a new sidebar layout keeps File › Export enabled for what is open', () => {
  setExports({ project: true, estimands: true, estimand: false });
  expect(exportsEnabled()).toEqual([
    ['Report for This Estimand', false],
    ['Combined Project Report', true],
    ['Python Script', true],
    ['Stata Do-File', true],
    ['Replication Package…', true],
  ]);
});

test('the combined report stays disabled while the project has no estimand, as in the in-app menu', () => {
  setExports({ project: true, estimands: false, estimand: false });
  expect(exportsEnabled()).toEqual([
    ['Report for This Estimand', false],
    ['Combined Project Report', false],
    ['Python Script', true],
    ['Stata Do-File', true],
    ['Replication Package…', true],
  ]);
});

function exportsEnabled() {
  const template = appMenu(() => null, { first: 'groups', sort: 'name', folded: { groups: false, projects: false } }) as unknown as Item[];
  const file = template.find((m) => m.label === 'File')?.submenu ?? [];
  const exports = file.find((i) => i.label === 'Export')?.submenu ?? [];
  return exports.map((i) => [i.label, i.enabled]);
}
