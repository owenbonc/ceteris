// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { clock } from '../ui/format';

// The store asks for the offers once, as it loads, so each test loads it afresh.
beforeEach(() => {
  vi.resetModules();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const answers = (recoverable: unknown[]): Record<string, unknown> => ({
  'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
  'project:recent': [],
  'groups:list': [],
  'project:archived': [],
  'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
  'project:recoverable': recoverable,
});
async function stub(recoverable: unknown[]) {
  const answered = answers(recoverable);
  vi.stubGlobal('ceteris', { invoke: (channel: string) => Promise.resolve(answered[channel]), on: () => () => undefined });
  return (await import('./Start')).Start;
}

const savedAt = '2026-12-13T14:31:00.000Z';

test('a project to restore is offered after the question box, which keeps the first focus', async () => {
  const Start = await stub([{ projectId: 'p1', name: 'Returns to education', savedAt }]);
  render(<Start groupId={null} />);
  const restore = await screen.findByRole('button', { name: 'Restore' });
  const box = screen.getByRole('textbox', { name: /Research question/ });
  expect(box.compareDocumentPosition(restore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).toBe(box);
});

test.each([
  ['today: the time alone', new Date(savedAt)],
  ['another day: the date with the time', new Date(Date.parse(savedAt) + 2 * 86_400_000)],
])('a save from %s', async (_, now) => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  const Start = await stub([{ projectId: 'p1', name: 'Returns to education', savedAt }]);
  render(<Start groupId={null} />);
  await screen.findByRole('button', { name: 'Restore' });
  expect(screen.getByText(/can be restored/).textContent).toContain(`Its work up to ${clock(savedAt, now)} can be restored.`);
});

test('a working copy an earlier build left says why it can’t open, and offers no Restore', async () => {
  const refused = 'This project was saved by an earlier build of Ceteris and can’t be opened in this one.';
  const Start = await stub([{ projectId: 'p1', name: 'Returns to education', savedAt: '2026-12-13T14:31:00.000Z', refused }]);
  render(<Start groupId={null} />);
  expect(await screen.findByText(/saved by an earlier build/)).toBeTruthy();
  expect(screen.getByText('Returns to education')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Not now' })).toBeTruthy();
});
