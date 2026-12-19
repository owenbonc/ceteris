// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, vi } from 'vitest';
import { actions } from '../state';
import { App } from './App';

vi.mock('./Settings', () => ({
  SettingsScreen: () => {
    throw new Error('The page broke.');
  },
}));

test('a step that throws keeps the sidebar and the File menu, and going to another screen shows it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  const menu: ((command: unknown) => void)[] = [];
  const answers: Record<string, unknown> = { 'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }, 'project:recent': [], 'groups:list': [], 'project:archived': [], 'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }, 'project:recoverable': [] };
  vi.stubGlobal('ceteris', {
    invoke: (channel: string) => Promise.resolve(answers[channel]),
    on: (event: string, listener: (command: unknown) => void) => {
      if (event !== 'app:menu') return () => undefined;
      menu.push(listener);
      return () => menu.splice(menu.indexOf(listener), 1);
    },
  });
  render(<App />);
  await act(() => Promise.resolve());
  act(() => {
    actions.navigate({ screen: 'settings', page: 'general' });
  });
  expect(screen.getByRole('alert').textContent).toContain("This screen couldn't be shown: The page broke.");
  expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeTruthy();
  // The app carries out File's commands and the sidebar View's.
  expect(menu).toHaveLength(2);
  act(() => {
    for (const listener of menu) listener({ command: 'new' });
  });
  expect(screen.getByRole('heading', { name: 'What do you want to find out?' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});

test('both sections show before anything exists: the Groups heading open with nothing under it, its plus within reach', () => {
  render(<App />);
  const side = within(screen.getAllByRole('complementary', { name: 'Sidebar' }).at(-1) ?? document.body);
  expect(side.getAllByRole('heading').map((h) => h.textContent)).toEqual(['Groups', 'Projects']);
  expect(side.getByRole('button', { name: 'Groups' }).getAttribute('aria-expanded')).toBe('true');
  expect(side.getByRole('button', { name: 'New group' })).toBeTruthy();
  expect(side.queryAllByRole('button', { name: /project menu|group menu/ })).toEqual([]);
});

test('no label anywhere says Open project, Open file or Open saved work: the control is Import project (4.1)', async () => {
  const desktop = path.join(import.meta.dirname, '../../..');
  const sources = await Promise.all(
    ['renderer/src', 'main', 'preload'].map(async (folder) =>
      (await readdir(path.join(desktop, folder), { recursive: true }))
        .filter((file) => /\.tsx?$/.test(file) && !file.includes('.test.'))
        .map((file) => path.join(desktop, folder, file)),
    ),
  );
  const offending: string[] = [];
  for (const file of sources.flat()) {
    const code = (await readFile(file, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
    if (/open (project|file|saved work)/i.test(code.replace(/the open project/gi, ''))) offending.push(file);
  }
  expect(offending).toEqual([]);
});
