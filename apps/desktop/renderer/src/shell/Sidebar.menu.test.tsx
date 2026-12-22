// @vitest-environment jsdom
import type { ProjectGroup, RecentProject } from '@ceteris/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { actions } from '../state';
import { TipProvider } from '../ui/buttons';
import { focusedMenu } from '../ui/menu.testing';
import { Sidebar } from './Sidebar';

const project = (id: string, name: string, daysAgo: number, created: string): RecentProject => ({
  id,
  path: `/p/${id}.ctrs`,
  name,
  openedAt: new Date(Date.now() - daysAgo * 86_400_000).toISOString(),
  createdAt: created,
  stage: 'datasets',
  datasets: [],
  estimands: [],
});
const wages = project('w', 'Returns to education', 0, '2026-12-01T09:00:00.000Z');
const crime = project('c', 'Crime and police', 1, '2026-12-03T09:00:00.000Z');
const houses = project('h', 'House prices', 2, '2026-12-02T09:00:00.000Z');
// Never saved: it lives as its working copy (5.11).
const draft: RecentProject = { ...project('n', 'Draft question', 3, '2026-12-04T09:00:00.000Z'), path: null };
const groups: ProjectGroup[] = [{ id: 'g', name: 'Dissertation', projects: ['h', 'n'], archived: false }];

const answers: Record<string, unknown> = {};
const invoke = vi.fn((channel: string, _input?: unknown) => Promise.resolve(answers[channel]));
const menuListeners: ((command: unknown) => void)[] = [];
/** A File or View menu command, as main sends it. */
const fromMenu = (command: unknown) => { act(() => { for (const listener of menuListeners) listener(command); }); };

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  Object.assign(answers, {
    'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
    'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
    'project:recent': [wages, crime, houses, draft],
    'project:archived': [],
    'groups:list': groups,
    'project:recoverable': [],
  });
  vi.stubGlobal('ceteris', {
    invoke,
    on: (event: string, listener: (command: unknown) => void) => {
      if (event !== 'app:menu') return () => undefined;
      menuListeners.push(listener);
      return () => menuListeners.splice(menuListeners.indexOf(listener), 1);
    },
  });
  render(
    <TipProvider>
      <Sidebar />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
});

afterEach(async () => {
  cleanup();
  // The store outlives each render: put the layout back as main would have kept it.
  await act(() => actions.setSidebarLayout({ first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }));
  invoke.mockClear();
  vi.restoreAllMocks();
});

const side = () => screen.getByRole('complementary', { name: 'Sidebar' });
const sections = () => [...side().querySelectorAll('[data-section]')].map((s) => s.getAttribute('data-section'));
const loose = () => [...side().querySelectorAll('[data-section="projects"] .sess')].map((b) => b.textContent);
const menuItems = (name: string) => within(screen.getByRole('menu', { name })).getAllByRole('menuitem').map((i) => i.textContent);

test('right-clicking the sidebar’s empty area opens its menu: New project, New group, Sort by, the move, Collapse all, Expand all', async () => {
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  expect(await screen.findByRole('menu', { name: 'Sidebar menu' })).toBeTruthy();
  expect(menuItems('Sidebar menu')).toEqual(['New project', 'New group', 'Sort by', 'Move Groups below Projects', 'Collapse all', 'Expand all']);
  expect(within(screen.getByRole('menu', { name: 'Sidebar menu' })).getByRole('separator')).toBeTruthy();
});

test('right-clicking a section heading opens the sidebar’s menu too, and New group names a group in place', async () => {
  const user = userEvent.setup();
  fireEvent.contextMenu(screen.getByText('Projects'));
  await user.click(await screen.findByRole('menuitem', { name: 'New group' }));
  await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('textbox', { name: 'Name the new group' })); });
});

test('on a project’s or a group’s row the same gesture opens that row’s own menu', async () => {
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Crime and police' }));
  await act(() => Promise.resolve());
  expect(screen.queryByRole('menu', { name: 'Sidebar menu' })).toBeNull();
  expect(screen.queryByRole('menu', { name: 'Project menu' })).not.toBeNull();
  expect(within(await focusedMenu('Project menu')).getByRole('menuitem', { name: /^Archive/ })).toBeTruthy();
  await userEvent.setup().keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  fireEvent.contextMenu(screen.getByRole('button', { name: 'Dissertation' }));
  await act(() => Promise.resolve());
  expect(screen.queryByRole('menu', { name: 'Sidebar menu' })).toBeNull();
  expect(screen.queryByRole('menu', { name: 'Group menu' })).not.toBeNull();
});

test('Shift+F10 opens the menu of what has focus: a row’s own, or the sidebar’s on a heading', async () => {
  const user = userEvent.setup();
  screen.getByRole('button', { name: 'Crime and police' }).focus();
  await user.keyboard('{Shift>}{F10}{/Shift}');
  await focusedMenu('Project menu');
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  screen.getByRole('button', { name: 'Groups' }).focus();
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ContextMenu' });
  expect(await screen.findByRole('menu', { name: 'Sidebar menu' })).toBeTruthy();
});

test('Sort by shows the current choice and orders each group and Projects, kept in the app’s settings', async () => {
  const user = userEvent.setup();
  expect(loose()).toEqual(['Returns to education', 'Crime and police']);
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Sort by' }));
  expect((await screen.findByRole('menuitemradio', { name: 'Recent' })).getAttribute('aria-checked')).toBe('true');
  // jsdom lays nothing out, so the pointer's path to the submenu can't be followed: the choice is clicked where it is.
  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Name' }));
  expect(loose()).toEqual(['Crime and police', 'Returns to education']);
  await waitFor(() => { expect(invoke).toHaveBeenCalledWith('sidebar:set', { first: 'groups', sort: 'name', folded: { groups: false, projects: false } }); });
});

test('Move Groups below Projects swaps the sections, and the menu then offers the way back', async () => {
  const user = userEvent.setup();
  expect(sections()).toEqual(['groups', 'projects']);
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Move Groups below Projects' }));
  expect(sections()).toEqual(['projects', 'groups']);
  await waitFor(() => { expect(invoke).toHaveBeenCalledWith('sidebar:set', { first: 'projects', sort: 'recent', folded: { groups: false, projects: false } }); });
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  expect(await screen.findByRole('menuitem', { name: 'Move Groups above Projects' })).toBeTruthy();
});

test('Alt with the arrows on a focused heading swaps the sections, keeps the focus there and says so', async () => {
  const user = userEvent.setup();
  const heading = screen.getByRole('button', { name: 'Groups' });
  for (const name of ['Groups', 'Projects']) {
    const handle = screen.getByRole('button', { name });
    expect(handle.getAttribute('aria-keyshortcuts')).toBe('Alt+ArrowUp Alt+ArrowDown');
    expect(document.getElementById(handle.getAttribute('aria-describedby') ?? '')?.textContent).toMatch(/^Alt with the up or down arrow moves this section/);
  }
  heading.focus();
  await user.keyboard('{Alt>}{ArrowUp}{/Alt}');
  expect(sections()).toEqual(['groups', 'projects']);
  await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
  expect(sections()).toEqual(['projects', 'groups']);
  expect(document.activeElement).toBe(heading);
  expect(side().querySelector('.sr-said')?.textContent).toBe('Groups moved below Projects.');
  screen.getByRole('button', { name: 'Projects' }).focus();
  await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
  expect(sections()).toEqual(['groups', 'projects']);
  expect(side().querySelector('.sr-said')?.textContent).toBe('Groups moved above Projects.');
});

test('a swap saves the new order before the slide gets its frame, and the sections flip only when it does', async () => {
  const user = userEvent.setup();
  const frames: (() => void)[] = [];
  Object.assign(window, { matchMedia: () => ({ matches: false }) });
  Object.assign(document, { startViewTransition: ({ update }: { update: () => void }) => frames.push(update) });
  try {
    screen.getByRole('button', { name: 'Groups' }).focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    expect(frames).toHaveLength(1);
    expect(invoke).toHaveBeenCalledWith('sidebar:set', { first: 'projects', sort: 'recent', folded: { groups: false, projects: false } });
    expect(sections()).toEqual(['groups', 'projects']);
    act(() => { frames[0]?.(); });
    expect(sections()).toEqual(['projects', 'groups']);
    // A change made while a slide waits builds on the swap, and the late frame never shows an older layout.
    screen.getByRole('button', { name: 'Projects' }).focus();
    await user.keyboard('{Alt>}{ArrowDown}{/Alt}');
    await act(() => actions.setSidebarLayout({ sort: 'name' }));
    expect(invoke).toHaveBeenLastCalledWith('sidebar:set', { first: 'groups', sort: 'name', folded: { groups: false, projects: false } });
    act(() => { frames[1]?.(); });
    expect(sections()).toEqual(['groups', 'projects']);
    expect(loose()).toEqual(['Crime and police', 'Returns to education']);
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition');
    Reflect.deleteProperty(window, 'matchMedia');
  }
});

test('Collapse all folds every group; Expand all opens every group', async () => {
  const user = userEvent.setup();
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Expand all' }));
  expect(screen.getByRole('button', { name: 'Dissertation' }).getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'House prices' })).toBeTruthy();
  fireEvent.contextMenu(screen.getByRole('navigation', { name: 'Projects' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Collapse all' }));
  expect(screen.getByRole('button', { name: 'Dissertation' }).getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('button', { name: 'House prices' })).toBeNull();
});

test('the View menu’s commands do what the sidebar’s menu does: sort, move the sections, collapse and expand all', async () => {
  fromMenu({ command: 'sort', sort: 'created' });
  expect(loose()).toEqual(['Crime and police', 'Returns to education']);
  await waitFor(() => { expect(invoke).toHaveBeenCalledWith('sidebar:set', { first: 'groups', sort: 'created', folded: { groups: false, projects: false } }); });
  fromMenu({ command: 'moveSections' });
  expect(sections()).toEqual(['projects', 'groups']);
  expect(side().querySelector('.sr-said')?.textContent).toBe('Groups moved below Projects.');
  fromMenu({ command: 'expandAll' });
  expect(screen.getByRole('button', { name: 'Dissertation' }).getAttribute('aria-expanded')).toBe('true');
  fromMenu({ command: 'collapseAll' });
  expect(screen.getByRole('button', { name: 'Dissertation' }).getAttribute('aria-expanded')).toBe('false');
});

test('a layout main fails to keep goes back on screen, and the failure reaches the caller', async () => {
  invoke.mockImplementationOnce(() => Promise.reject(new Error('The disk is full.')));
  let saving: Promise<void> = Promise.resolve();
  act(() => { saving = actions.setSidebarLayout({ sort: 'name' }); });
  expect(loose()).toEqual(['Crime and police', 'Returns to education']);
  await act(() => expect(saving).rejects.toThrow('The disk is full.'));
  expect(loose()).toEqual(['Returns to education', 'Crime and police']);
});

test('Archive leaves the sidebar; Search lists the project under Archived, where Shift+Enter restores it and Enter opens it', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(actions, 'openProject').mockResolvedValue();
  fireEvent.contextMenu(screen.getByRole('button', { name: 'Crime and police' }));
  answers['project:archived'] = ['c'];
  await user.click(await screen.findByRole('menuitem', { name: /Archive/ }));
  expect(invoke).toHaveBeenCalledWith('project:archive', { projectId: 'c', archived: true });
  await waitFor(() => { expect(screen.queryByRole('button', { name: 'Crime and police' })).toBeNull(); });

  await user.keyboard('{Control>}k{/Control}');
  const palette = screen.getByRole('dialog', { name: 'Search' });
  await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('combobox'); });
  expect(within(palette).queryByText('Crime and police')).toBeNull();
  await user.keyboard('{ArrowLeft}');
  expect(within(palette).getByRole('tab', { selected: true }).textContent).toBe('Archived');
  expect(within(palette).getAllByRole('option').map((o) => o.textContent)).toEqual([expect.stringContaining('Crime and police')]);
  expect(within(palette).getByText('Restore')).toBeTruthy();

  answers['project:archived'] = [];
  await user.keyboard('{Shift>}{Enter}{/Shift}');
  expect(invoke).toHaveBeenCalledWith('project:archive', { projectId: 'c', archived: false });
  await waitFor(() => { expect(within(palette).queryAllByRole('option')).toEqual([]); });
  expect(open).not.toHaveBeenCalled();
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Crime and police' })).toBeTruthy(); });

  answers['project:archived'] = ['c'];
  await act(() => actions.archiveProject('c', true));
  await user.keyboard('{Control>}k{/Control}');
  await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('combobox'); });
  await user.keyboard('{ArrowLeft}{Enter}');
  expect(open).toHaveBeenCalledWith('/p/c.ctrs', undefined);
});

test('a project with no file offers Delete project… and never Remove from the list; one with a file the other way round', async () => {
  const user = userEvent.setup();
  const remove = vi.spyOn(actions, 'deleteProject').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Dissertation' }));
  await user.click(screen.getByRole('button', { name: 'Draft question: project menu' }));
  await screen.findByRole('menu', { name: 'Project menu' });
  expect(menuItems('Project menu')).toEqual(expect.arrayContaining([expect.stringMatching(/^Archive/), expect.stringMatching(/^Delete project…/)] as unknown[]));
  expect(menuItems('Project menu').some((item) => item.startsWith('Remove from the list'))).toBe(false);
  await user.click(screen.getByRole('menuitem', { name: /^Delete project…/ }));
  expect(remove).toHaveBeenCalledWith('n');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  await user.click(screen.getByRole('button', { name: 'Returns to education: project menu' }));
  await screen.findByRole('menu', { name: 'Project menu' });
  expect(menuItems('Project menu').some((item) => item.startsWith('Remove from the list'))).toBe(true);
  expect(menuItems('Project menu').some((item) => item.startsWith('Delete project'))).toBe(false);
});

test('a project with no file opens from its row through its working copy', async () => {
  const user = userEvent.setup();
  const restore = vi.spyOn(actions, 'restoreProject').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Dissertation' }));
  await user.click(screen.getByRole('button', { name: 'Draft question' }));
  expect(restore).toHaveBeenCalledWith('n', undefined);
});
