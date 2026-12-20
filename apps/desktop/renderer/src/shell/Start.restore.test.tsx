// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { dateAndTime } from '../ui/format';

// The store asks for the offers once, as it loads, so each test loads it afresh.
beforeEach(() => {
  vi.resetModules();
});
afterEach(cleanup);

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

test('a project to restore is offered after the question box, which keeps the first focus', async () => {
  const Start = await stub([{ projectId: 'p1', name: 'Returns to education', savedAt: '2026-12-13T14:31:00.000Z' }]);
  render(<Start groupId={null} />);
  const restore = await screen.findByRole('button', { name: 'Restore' });
  const box = screen.getByRole('textbox', { name: /Research question/ });
  expect(box.compareDocumentPosition(restore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).toBe(box);
  // A save from another day gives its date with the time.
  expect(screen.getByText(/can be restored/).textContent).toContain(`Its work up to ${dateAndTime('2026-12-13T14:31:00.000Z')} can be restored.`);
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
