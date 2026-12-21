// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { useFailure } from '../state';
import { TipProvider } from '../ui/buttons';
import { SettingsScreen } from './Settings';

const answers: Record<string, unknown> = {
  'settings:get': { explanations: 'concise', tipsDone: ['press-plus'], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
  'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
  'project:recent': [],
  'project:archived': [],
  'groups:list': [],
  'project:recoverable': [],
  'app:info': { version: '0.1.0' },
};
const invoke = vi.fn((channel: string, _input?: unknown) => Promise.resolve(answers[channel]));

function Failure() {
  return <p role="alert">{useFailure()}</p>;
}

test('Show tips again says the tips will show again only once the change is saved', async () => {
  vi.stubGlobal('ceteris', { invoke, on: () => () => undefined });
  render(
    <TipProvider>
      <SettingsScreen page="general" entry={undefined} />
      <Failure />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
  const user = userEvent.setup();
  invoke.mockImplementationOnce(() => Promise.reject(new Error('The disk is full.')));
  await user.click(screen.getByRole('button', { name: 'Show tips again' }));
  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toBe('The disk is full.');
  });
  expect(screen.queryByText('Tips will show again')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Show tips again' }));
  expect(await screen.findByText('Tips will show again')).toBeTruthy();
  expect(invoke).toHaveBeenLastCalledWith('settings:set', expect.objectContaining({ tipsDone: [] }));
});
