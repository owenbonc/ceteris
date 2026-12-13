// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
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
  const answers: Record<string, unknown> = { 'settings:get': { explanations: 'concise', tipsDone: [] }, 'project:recent': [], 'groups:list': [], 'project:recoverable': [] };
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
  expect(menu).toHaveLength(1);
  act(() => {
    menu[0]?.({ command: 'new' });
  });
  expect(screen.getByRole('heading', { name: 'What do you want to find out?' })).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
