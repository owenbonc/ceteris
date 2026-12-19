// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { Start } from './Start';

test('a project to restore is offered after the question box, which keeps the first focus', async () => {
  const answers: Record<string, unknown> = {
    'settings:get': { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} },
    'project:recent': [],
    'groups:list': [],
    'project:archived': [],
    'sidebar:get': { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } },
    'project:recoverable': [{ projectId: 'p1', name: 'Returns to education', savedAt: '2026-12-13T14:31:00.000Z' }],
  };
  vi.stubGlobal('ceteris', { invoke: (channel: string) => Promise.resolve(answers[channel]), on: () => () => undefined });
  render(<Start groupId={null} />);
  const restore = await screen.findByRole('button', { name: 'Restore' });
  const box = screen.getByRole('textbox', { name: /Research question/ });
  expect(box.compareDocumentPosition(restore) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(document.activeElement).toBe(box);
});
