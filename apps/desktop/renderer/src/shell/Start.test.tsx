// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { actions } from '../state';
import { Start } from './Start';

const answers: Record<string, unknown> = { 'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }, 'groups:list': [], 'project:archived': [], 'project:recent': [], 'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }, 'project:recoverable': [] };

afterEach(cleanup);

test('the samples wait for the recent list, so a returning user never sees them flash', async () => {
  const recent = Promise.withResolvers<unknown[]>();
  const answers: Record<string, unknown> = { 'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }, 'groups:list': [], 'project:archived': [], 'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } }, 'project:recoverable': [] };
  vi.stubGlobal('ceteris', {
    invoke: (channel: string) => (channel === 'project:recent' ? recent.promise : Promise.resolve(answers[channel])),
    on: () => () => undefined,
  });
  render(<Start groupId={null} />);
  expect(screen.queryByRole('button', { name: 'WAGE1' })).toBeNull();
  await act(async () => {
    recent.resolve([]);
    await recent.promise;
  });
  expect(screen.getByRole('button', { name: /WAGE1/ })).toBeTruthy();
});

test.each([
  ['a sample', async () => screen.findByRole('button', { name: /WAGE1/ })],
  ['Start', async () => {
    await userEvent.type(screen.getByRole('textbox', { name: /Research question/ }), 'Does education raise wages?');
    return screen.getByRole('button', { name: 'Start' });
  }],
])('%s keeps focus while it starts, announces that it is busy, starts once however often it is pressed, and still holds focus when starting fails', async (_, find) => {
  vi.stubGlobal('ceteris', { invoke: (channel: string) => Promise.resolve(answers[channel]), on: () => () => undefined });
  const started = Promise.withResolvers<undefined>();
  const start = vi.spyOn(actions, 'start').mockReturnValue(started.promise);
  const user = userEvent.setup();
  render(<Start groupId={null} />);
  const button = await find();
  await user.click(button);
  expect(document.activeElement).toBe(button);
  expect(button.getAttribute('aria-disabled')).toBe('true');
  await user.click(button);
  await user.keyboard('{Enter}');
  await act(async () => {
    started.reject(new Error('The file could not be read.'));
    await started.promise.catch(() => undefined);
  });
  expect(start).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(button);
  start.mockRestore();
});
