// @vitest-environment jsdom
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { useFailure } from '../state';
import { TipProvider } from '../ui/buttons';
import { Sidebar } from './Sidebar';

const answers: Record<string, unknown> = {
  'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
  'project:recent': [],
  'project:archived': [],
  'groups:list': [],
  'project:recoverable': [],
};
const invoke = vi.fn((channel: string) => (channel === 'sidebar:get' ? Promise.reject(new Error('sidebar.json is unreadable.')) : Promise.resolve(answers[channel])));

function Failure() {
  return <p role="alert">{useFailure()}</p>;
}

test('a sidebar whose layout main couldn’t read moves nothing and says so, never writing the start layout over the stored one', async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ceteris', { invoke, on: () => () => undefined });
  render(
    <TipProvider>
      <Sidebar />
      <Failure />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
  const sections = () => [...document.querySelectorAll('[data-section]')].map((s) => s.getAttribute('data-section'));
  screen.getByRole('button', { name: 'Groups' }).focus();
  await userEvent.setup().keyboard('{Alt>}{ArrowDown}{/Alt}');
  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toBe('Ceteris hasn’t been able to read your sidebar layout, so it left it as it was.');
  });
  expect(sections()).toEqual(['groups', 'projects']);
  expect(document.querySelector('.sr-said')?.textContent ?? '').toBe('');
  expect(invoke).not.toHaveBeenCalledWith('sidebar:set', expect.anything());
});
