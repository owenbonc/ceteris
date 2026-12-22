// @vitest-environment jsdom
// A project saved between a run's look and its lookedAt reopens with the run looked at on Model (rule 6, 5.11).
import { draftOf } from '@ceteris/project';
import { cleanup, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, ready, setUp, show, state } from '../workflows/regression/result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

afterEach(() => {
  cleanup();
});

test('Model marks the locked run looked at once the reopened log says so, though the file lacks its lookedAt', async () => {
  const kit = await setUp();
  const { Model } = await import('../workflows/regression/model/Model');
  const threadId = await ready(kit);
  const { run } = await kit.store.actions.estimate(threadId, draftOf(MAIN));
  await kit.store.actions.lock(threadId, run.id, []);
  const saved = state.written;
  if (!saved) throw new Error('not written');
  state.opens = { project: { ...saved, runs: saved.runs.map(({ lookedAt: _, ...r }) => r) }, path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };

  await kit.store.actions.openProject('/projects/wages.ctrs');
  show(kit, `${threadId}/model`, <Model threadId={threadId} />);
  await waitFor(() => {
    expect(screen.getByText(/^Locked/)).toBeTruthy();
  });
});
