// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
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

afterEach(cleanup);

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
    expect(screen.getByRole('alert').textContent).toBe('Ceteris couldn’t read your sidebar layout, even on a second try, so it changed nothing: sidebar.json is unreadable.');
  });
  expect(sections()).toEqual(['groups', 'projects']);
  expect(document.querySelector('.sr-said')?.textContent ?? '').toBe('');
  expect(invoke).not.toHaveBeenCalledWith('sidebar:set', expect.anything());
});

test('a section dragged past the other while the layout is unread stays put and is never announced as moved', async () => {
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ceteris', { invoke, on: () => () => undefined });
  render(
    <TipProvider>
      <Sidebar />
      <Failure />
    </TipProvider>,
  );
  await act(() => Promise.resolve());
  const rect = (top: number, bottom: number) => ({ top, bottom, left: 0, right: 200, width: 200, height: bottom - top, x: 0, y: top, toJSON: () => undefined });
  for (const [section, box] of [['groups', rect(0, 100)], ['projects', rect(100, 300)]] as const) {
    const block = document.querySelector(`[data-section="${section}"]`);
    if (block) block.getBoundingClientRect = () => box;
  }
  const heading = screen.getByRole('button', { name: 'Groups' });
  fireEvent.pointerDown(heading, { button: 0, isPrimary: true, clientX: 20, clientY: 10 });
  fireEvent.pointerMove(document, { clientX: 24, clientY: 20 });
  fireEvent.pointerMove(document, { clientX: 24, clientY: 160 });
  fireEvent.pointerUp(document, { clientX: 24, clientY: 160 });
  await waitFor(() => {
    expect(screen.getByRole('alert').textContent).toMatch(/sidebar layout/);
  });
  expect(document.querySelector('[data-section]')?.getAttribute('data-section')).toBe('groups');
  expect(document.querySelector('.sr-said')?.textContent ?? '').not.toMatch(/moved/);
});
