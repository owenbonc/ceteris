// @vitest-environment jsdom
import { act, render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Start } from './Start';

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
