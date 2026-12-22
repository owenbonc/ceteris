// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { actions } from '../state';
import { TipProvider } from '../ui/buttons';
import { App } from './App';
import { Start } from './Start';

const groups = [
  { id: 'g1', name: 'Dissertation', projects: [] },
  { id: 'g2', name: 'Problem sets', projects: [] },
];
let created: string[];

beforeEach(() => {
  created = [];
  vi.stubGlobal('ceteris', {
    invoke: (channel: string, input: { name?: string }) => {
      if (channel === 'groups:create') {
        created.push(input.name ?? '');
        groups.push({ id: 'g3', name: input.name ?? '', projects: [] });
        return Promise.resolve(groups.at(-1));
      }
      const answers: Record<string, unknown> = {
        'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
        'project:recent': [],
        'groups:list': groups,
        'project:archived': [],
        'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
        'project:recoverable': [],
      };
      return Promise.resolve(answers[channel]);
    },
    on: () => () => undefined,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

async function shown(groupId: string | null) {
  render(
    <TipProvider>
      <Start groupId={groupId} />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
}

test('the picker names the group a group’s plus opened the screen from, and a new project is filed there', async () => {
  const user = userEvent.setup();
  const start = vi.spyOn(actions, 'start').mockResolvedValue();
  await shown('g1');
  expect(screen.getByRole('button', { name: 'Group: Dissertation' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: 'Group: Dissertation' }));
  await user.click(await screen.findByRole('menuitemradio', { name: 'Problem sets' }));
  await user.type(screen.getByRole('textbox', { name: /Research question/ }), 'Do problem sets raise grades?{Enter}');
  expect(start).toHaveBeenCalledWith({ question: 'Do problem sets raise grades?', dataset: null, groupId: 'g2' });
});

test('No group shows only once a group is picked, and Import project files the file in the picked group or leaves its group', async () => {
  const user = userEvent.setup();
  const open = vi.spyOn(actions, 'openProject').mockResolvedValue();
  await shown(null);
  const pill = screen.getByRole('button', { name: 'Group: No group' });
  await user.click(pill);
  expect(await screen.findByRole('menuitem', { name: 'New group' })).toBeTruthy();
  expect(screen.queryByRole('menuitem', { name: 'No group' })).toBeNull();
  await user.keyboard('{Escape}');
  await user.click(screen.getByRole('button', { name: 'Import project' }));
  expect(open).toHaveBeenLastCalledWith(null, { groupId: null });

  await user.click(pill);
  await user.click(await screen.findByRole('menuitemradio', { name: 'Dissertation' }));
  await user.click(screen.getByRole('button', { name: 'Import project' }));
  expect(open).toHaveBeenLastCalledWith(null, { groupId: 'g1' });
  await user.click(screen.getByRole('button', { name: 'Group: Dissertation' }));
  await user.click(await screen.findByRole('menuitem', { name: 'No group' }));
  expect(screen.getByRole('button', { name: 'Group: No group' })).toBeTruthy();
});

test('New group is named in place, then picked', async () => {
  const user = userEvent.setup();
  await shown(null);
  await user.click(screen.getByRole('button', { name: 'Group: No group' }));
  await user.click(await screen.findByRole('menuitem', { name: 'New group' }));
  const field = screen.getByRole('textbox', { name: /Name the new group/ });
  await user.clear(field);
  await user.type(field, 'Chapter 3{Enter}');
  expect(created).toEqual(['Chapter 3']);
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Group: Chapter 3' })).toBeTruthy(); });
});

test('the start screen carries no line about data staying on the device', async () => {
  await shown(null);
  expect(screen.queryByText(/never leaves this device/)).toBeNull();
});

test('a group’s plus sets the picker again after another group’s plus', async () => {
  render(<App />);
  await act(() => Promise.resolve());
  act(() => {
    actions.navigate({ screen: 'start', groupId: 'g1' });
  });
  expect(screen.getByRole('button', { name: 'Group: Dissertation' })).toBeTruthy();
  act(() => {
    actions.navigate({ screen: 'start', groupId: 'g2' });
  });
  expect(screen.getByRole('button', { name: 'Group: Problem sets' })).toBeTruthy();
});

test('New group ended by clicking the question box leaves the focus there', async () => {
  const user = userEvent.setup();
  await shown(null);
  await user.click(screen.getByRole('button', { name: 'Group: No group' }));
  await user.click(await screen.findByRole('menuitem', { name: 'New group' }));
  const box = screen.getByRole('textbox', { name: /Research question/ });
  await user.click(box);
  expect(document.activeElement).toBe(box);
});
