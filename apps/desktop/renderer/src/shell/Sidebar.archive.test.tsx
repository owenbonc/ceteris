// @vitest-environment jsdom
// Archive at any stage, the open project included; Archive group; Show in Finder (4.1).
import type { ProjectGroup, RecentProject } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { Session } from '../state';

const open = vi.hoisted(() => ({ session: null as Session | null }));
vi.mock('../state', async (original) => ({ ...(await original<typeof import('../state')>()), useSession: () => open.session }));

const { actions } = await import('../state');
const { TipProvider } = await import('../ui/buttons');
const { Sidebar } = await import('./Sidebar');

const project = (id: string, name: string, path: string | null): RecentProject => ({
  id,
  path,
  name,
  openedAt: '2026-12-14T09:00:00.000Z',
  createdAt: '2026-12-01T09:00:00.000Z',
  // The earliest stage: nothing past Datasets reached.
  stage: 'datasets',
  datasets: [],
  estimands: [],
});
const houses = project('h', 'House prices', '/p/h.ctrs');
const rents = project('r', 'Rents', null);
const wages = project('w', 'Returns to education', '/p/w.ctrs');
const groups: ProjectGroup[] = [
  { id: 'g', name: 'Dissertation', projects: ['h', 'r'], archived: false },
  { id: 'k', name: 'Coursework', projects: [], archived: false },
];

const answers: Record<string, unknown> = {
  'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
  'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
  'project:recent': [houses, rents, wages],
  'project:archived': [],
  'groups:list': groups,
  'project:recoverable': [],
};

const working = (recent: RecentProject | null) => {
  open.session = recent && { project: createProject({ id: recent.id, name: recent.name, track: 'data-first', now: recent.createdAt }), path: recent.path, log: [], warnings: [] };
};

beforeEach(async () => {
  Element.prototype.scrollIntoView = () => undefined;
  Object.assign(answers, { 'groups:list': groups, 'project:archived': [] });
  vi.stubGlobal('ceteris', { invoke: (channel: string) => Promise.resolve(answers[channel]), on: () => () => undefined });
  working(houses);
  render(
    <TipProvider>
      <Sidebar />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

const menuOf = async (row: string) => {
  await userEvent.setup().click(screen.getByRole('button', { name: `${row}: project menu` }));
  return within(await screen.findByRole('menu', { name: 'Project menu' }));
};

test('the open project in a group, at its first stage, archives from its menu, as one not open does', async () => {
  const archive = vi.spyOn(actions, 'archiveProject').mockResolvedValue();
  await userEvent.setup().click(await (await menuOf('House prices')).findByRole('menuitem', { name: /^Archive/ }));
  expect(archive).toHaveBeenCalledWith('h', true);
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  await userEvent.setup().click(await (await menuOf('Rents')).findByRole('menuitem', { name: /^Archive/ }));
  expect(archive).toHaveBeenLastCalledWith('r', true);
});

test('a group’s menu archives the whole group, an empty one too', async () => {
  const user = userEvent.setup();
  const archive = vi.spyOn(actions, 'archiveGroup').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: /^Coursework: group menu/ }));
  const items = within(await screen.findByRole('menu', { name: 'Group menu' })).getAllByRole('menuitem').map((i) => i.textContent);
  expect(items).toEqual([expect.stringMatching(/^Rename/), expect.stringMatching(/^Archive group/), expect.stringMatching(/^Delete group…/)]);
  await user.click(screen.getByRole('menuitem', { name: /^Archive group/ }));
  expect(archive).toHaveBeenCalledWith('k', true);
});

test('Show in Finder is in the menu of a project with a file, open or not, and names only the project', async () => {
  const user = userEvent.setup();
  const reveal = vi.spyOn(actions, 'revealProject').mockResolvedValue();
  await user.click(await (await menuOf('House prices')).findByRole('menuitem', { name: /^Show in / }));
  expect(reveal).toHaveBeenCalledWith('h');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  await user.click(await (await menuOf('Returns to education')).findByRole('menuitem', { name: /^Show in / }));
  expect(reveal).toHaveBeenLastCalledWith('w');
  await waitFor(() => { expect(screen.queryByRole('menu')).toBeNull(); });

  expect((await menuOf('Rents')).queryByRole('menuitem', { name: /^Show in / })).toBeNull();
});

test('an archived group leaves the sidebar; Search lists it under Archived with its projects by group, and restoring it brings it back', async () => {
  const user = userEvent.setup();
  working(null);
  answers['groups:list'] = [{ ...groups[0], archived: true }, groups[1]];
  answers['project:archived'] = ['h', 'r'];
  await act(() => actions.moveToGroup('h', 'g'));
  expect(screen.queryByRole('button', { name: 'Dissertation' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'House prices' })).toBeNull();

  await user.keyboard('{Control>}k{/Control}');
  const palette = screen.getByRole('dialog', { name: 'Search' });
  await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('combobox'); });
  expect(within(palette).queryByText('Dissertation')).toBeNull();
  await user.keyboard('{ArrowLeft}');
  expect(within(palette).getAllByRole('option').map((o) => o.textContent)).toEqual([
    expect.stringContaining('Dissertation'),
    expect.stringContaining('House prices'),
    expect.stringContaining('Rents'),
  ]);
  expect(within(palette).getAllByRole('option')[1]?.textContent).toContain('Dissertation');

  const restore = vi.spyOn(actions, 'archiveGroup').mockResolvedValue();
  // The keys of an input method's composition neither press the row nor move from it.
  fireEvent.keyDown(within(palette).getByRole('combobox'), { key: 'Enter', shiftKey: true, isComposing: true });
  for (const key of ['ArrowLeft', 'ArrowDown']) expect(fireEvent.keyDown(within(palette).getByRole('combobox'), { key, isComposing: true })).toBe(true);
  expect(restore).not.toHaveBeenCalled();
  await user.keyboard('{Shift>}{Enter}{/Shift}');
  expect(restore).toHaveBeenCalledWith('g', false);
});
