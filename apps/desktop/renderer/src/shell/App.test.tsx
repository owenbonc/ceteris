// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Waiting } from '@ceteris/engine-bridge';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { actions, engine } from '../state';
import { App } from './App';

vi.mock('./Settings', () => ({
  SettingsScreen: () => {
    throw new Error('The page broke.');
  },
}));

const bridge = vi.hoisted(() => {
  const init = Promise.withResolvers<unknown>();
  return { init, onWait: (_: Waiting): void => undefined, cancel: vi.fn(), request: vi.fn((type: string) => (type === 'init' ? init.promise : new Promise(() => undefined))) };
});
vi.mock('@ceteris/engine-bridge', async (original) => ({
  ...(await original<typeof import('@ceteris/engine-bridge')>()),
  createBridge: (options: { onWait: (waiting: Waiting) => void }) => Object.assign(bridge, { onWait: options.onWait }),
}));

const menu: ((command: unknown) => void)[] = [];
beforeEach(() => {
  const answers: Record<string, unknown> = { 'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }, 'project:recent': [], 'groups:list': [], 'project:archived': [], 'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }, 'project:recoverable': [] };
  vi.stubGlobal('ceteris', {
    invoke: (channel: string) => Promise.resolve(answers[channel]),
    on: (event: string, listener: (command: unknown) => void) => {
      if (event !== 'app:menu') return () => undefined;
      menu.push(listener);
      return () => menu.splice(menu.indexOf(listener), 1);
    },
  });
});
afterEach(cleanup);

test('a step that throws keeps the sidebar and the File menu, and going to another screen shows it', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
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

test('a long wait for the engine shows a notice with Stop, over the step and over a dataset being read, until it answers', async () => {
  render(<App />);
  engine.start();
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
  await act(async () => {
    bridge.init.resolve({ versions: {}, loadMs: 1 });
    await Promise.resolve();
  });
  act(() => { bridge.onWait('working'); });
  expect(screen.getByText(/hasn’t answered for 10 seconds/)).toBeTruthy();
  // An engine that took the first one's place starts too, though the first was ready.
  act(() => { bridge.onWait('starting'); });
  expect(screen.getByText(/The engine is still starting/)).toBeTruthy();
  expect(screen.queryByText(/large dataset/)).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Stop' }));
  expect(bridge.cancel).toHaveBeenCalledOnce();

  let loading: Promise<void> | undefined;
  await act(async () => {
    loading = actions.start({ question: '', dataset: { file: { name: 'slow.csv', format: 'csv', bytes: new Uint8Array([1]) } }, groupId: null });
    await Promise.resolve();
  });
  void loading;
  // The one Stop is on the cover that hides the step, where the user is looking.
  expect(screen.getByRole('button', { name: 'Stop' }).closest('.ds-loading')).toBeTruthy();
  act(() => { bridge.onWait(false); });
  expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull();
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
