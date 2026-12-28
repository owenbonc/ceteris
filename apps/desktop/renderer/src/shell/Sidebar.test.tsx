// @vitest-environment jsdom
import type { ProjectGroup, RecentProject } from '@ceteris/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { actions } from '../state';
import { TipProvider } from '../ui/buttons';
import { Sidebar } from './Sidebar';
import { PickDataset } from './Start';
import { createProject, newEstimand } from '@ceteris/project';

const hash = 'a'.repeat(64);
const wages: RecentProject = {
  id: 'w',
  path: '/p/wages.ctrs',
  name: 'Returns to education',
  openedAt: new Date().toISOString(),
  createdAt: '2026-12-01T09:00:00.000Z',
  stage: 'specify',
  datasets: [{ hash, name: 'WAGE1' }],
  estimands: [{ id: 't1', question: 'What is the effect of education on wages?' }],
};
const houses: RecentProject = {
  id: 'h',
  path: '/p/houses.ctrs',
  name: 'House prices',
  openedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
  createdAt: '2026-12-02T09:00:00.000Z',
  stage: 'datasets',
  datasets: [{ hash: 'b'.repeat(64), name: 'HPRICE1' }],
  estimands: [],
};
const groups: ProjectGroup[] = [{ id: 'g', name: 'Dissertation', projects: ['h'], archived: false }];

beforeEach(async () => {
  // jsdom lays nothing out, so it has no scrollIntoView.
  Element.prototype.scrollIntoView = () => undefined;
  const answers: Record<string, unknown> = {
    'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
    'project:recent': [wages, houses],
    'groups:list': groups,
    'project:archived': [],
    'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
    'project:recoverable': [],
  };
  vi.stubGlobal('ceteris', { invoke: (channel: string) => Promise.resolve(answers[channel]), on: () => () => undefined });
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

const palette = () => screen.getByRole('dialog', { name: 'Search' });
const options = () => within(palette()).getAllByRole('option').map((o) => o.textContent);

test('an unopened project’s row shows its stage icon and its dataset chip', () => {
  const row = screen.getByRole('button', { name: 'Returns to education' });
  expect(row.getAttribute('aria-description')).toBe('In Specify, on WAGE1');
  expect(row.textContent).toContain('WAGE1');
});

test('Ctrl+K opens Search over everything, typing filters, the arrows change tab and move, and Enter opens there', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(actions, 'openProject').mockResolvedValue();
  await user.keyboard('{Control>}k{/Control}');
  const field = within(palette()).getByRole('combobox', { name: 'Search' });
  await waitFor(() => { expect(document.activeElement).toBe(field); });
  expect(options()).toEqual([
    expect.stringContaining('Returns to education'),
    expect.stringContaining('What is the effect of education on wages?'),
    expect.stringContaining('WAGE1'),
    expect.stringContaining('House prices'),
    expect.stringContaining('HPRICE1'),
    expect.stringContaining('Dissertation'),
  ]);
  // A project names when it was last opened; an estimand or dataset names its project.
  expect(options()[3]).toContain('3 days ago');
  expect(options()[1]).toContain('Returns to education');

  await user.type(field, 'wage');
  expect(options()).toEqual([expect.stringContaining('What is the effect of education on wages?'), expect.stringContaining('WAGE1')]);
  await user.keyboard('{ArrowRight}{ArrowRight}{ArrowRight}');
  expect(within(palette()).getByRole('tab', { selected: true }).textContent).toBe('Estimands');
  await user.keyboard('{ArrowRight}');
  expect(options()).toEqual([expect.stringContaining('WAGE1')]);
  await user.keyboard('{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowLeft}{ArrowDown}');
  expect(within(palette()).getByRole('option', { selected: true }).textContent).toContain('WAGE1');
  await user.keyboard('{Enter}');
  expect(open).toHaveBeenCalledWith('/p/wages.ctrs', { place: { screen: 'dataset', dataset: hash, step: 'data' } });
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
});

test('Escape closes Search and hands focus back to where it was; the Search row is never selected', async () => {
  const user = userEvent.setup();
  const search = screen.getByRole('button', { name: /^Search/ });
  const settings = screen.getByRole('button', { name: 'Settings' });
  settings.focus();
  await user.keyboard('{Control>}k{/Control}');
  expect(palette()).toBeTruthy();
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
  expect(document.activeElement).toBe(settings);

  await user.click(search);
  expect(palette()).toBeTruthy();
  expect(search.getAttribute('aria-current')).toBeNull();
  expect(search.className).not.toContain('cur');
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(document.activeElement).toBe(search); });
});

test('a group opens in the sidebar from Search and takes focus there', async () => {
  const user = userEvent.setup();
  await user.keyboard('{Control>}k{/Control}');
  await waitFor(() => { expect(document.activeElement?.getAttribute('role')).toBe('combobox'); });
  await user.keyboard('diss{Enter}');
  await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
  const group = screen.getByRole('button', { name: 'Dissertation' });
  await waitFor(() => { expect(document.activeElement).toBe(group); });
  expect(group.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('button', { name: 'House prices' })).toBeTruthy();
});

test('Ctrl+K does nothing while a dialog or a rename field is open', async () => {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: /Dissertation: group menu/ }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const field = screen.getByRole('textbox', { name: 'Rename the group Dissertation' });
  await waitFor(() => { expect(document.activeElement).toBe(field); });
  await user.keyboard('{Control>}k{/Control}');
  expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
  await user.keyboard('{Escape}');

  await user.click(screen.getByRole('button', { name: /Dissertation: group menu/ }));
  await user.click(await screen.findByRole('menuitem', { name: /Delete group/ }));
  expect(await screen.findByRole('alertdialog')).toBeTruthy();
  await user.keyboard('{Control>}k{/Control}');
  expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
});

test('Ctrl+K does nothing while the question-first screen’s question is being edited', async () => {
  const user = userEvent.setup();
  const created = createProject({ id: 'q', name: 'Class size', track: 'question-first', now: new Date().toISOString() });
  const { project } = newEstimand(created, { threadId: 't', text: 'Does class size matter?', dataset: null, now: new Date().toISOString() });
  const thread = project.threads[0];
  if (!thread) throw new Error('No estimand.');
  render(<PickDataset thread={thread} />);
  await user.click(screen.getByRole('button', { name: 'Edit the question' }));
  await waitFor(() => { expect(document.activeElement?.getAttribute('aria-label')).toMatch(/Your question/); });
  await user.keyboard('{Control>}k{/Control}');
  expect(screen.queryByRole('dialog', { name: 'Search' })).toBeNull();
});

test('Enter that renames an unopened project hands focus to its row without opening it', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(actions, 'openProject').mockResolvedValue();
  const rename = vi.spyOn(actions, 'renameListedProject').mockResolvedValue();
  await user.click(screen.getByRole('button', { name: 'Returns to education: project menu' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const field = screen.getByRole('textbox', { name: 'Rename the project Returns to education' });
  await user.clear(field);
  await user.type(field, 'Wages{Enter}');
  expect(rename).toHaveBeenCalledWith('w', 'Wages');
  await waitFor(() => { expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Returns to education' })); });
  expect(open).not.toHaveBeenCalled();
});

test('the Enter and Escape that end an input method’s composition leave a name being typed', async () => {
  const user = userEvent.setup();
  const rename = vi.spyOn(actions, 'renameListedProject').mockResolvedValue();
  rename.mockClear();
  await user.click(screen.getByRole('button', { name: 'Returns to education: project menu' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Rename' }));
  const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Rename the project Returns to education' });
  await user.clear(field);
  await user.type(field, 'Wages');
  for (const key of ['Enter', 'Escape']) expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
  expect(rename).not.toHaveBeenCalled();
  expect(field.isConnected).toBe(true);
  await user.keyboard('{Enter}');
  expect(rename).toHaveBeenCalledWith('w', 'Wages');
});

test('a press on the resize handle starts no selection and no native drag, and focuses the handle for the arrows', () => {
  const handle = screen.getByRole('separator', { name: 'Resize the sidebar' });
  const selection = window.getSelection();
  selection?.selectAllChildren(document.body);
  const press = new MouseEvent('mousedown', { bubbles: true, cancelable: true, button: 0 });
  handle.dispatchEvent(press);
  expect(press.defaultPrevented).toBe(true);
  expect(selection?.toString()).toBe('');
  expect(document.activeElement).toBe(handle);
  const drag = new Event('dragstart', { bubbles: true, cancelable: true });
  handle.dispatchEvent(drag);
  expect(drag.defaultPrevented).toBe(true);
  expect(handle.getAttribute('draggable')).toBe('false');
});
