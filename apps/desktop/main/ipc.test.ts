import type { OpenedProject } from '@ceteris/contracts';
import { describe, expect, it, vi } from 'vitest';
import { call } from './ipc';

vi.mock('electron', () => ({ ipcMain: {} }));

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';
const run = {
  id: 'A',
  threadId: 't1',
  createdAt: at,
  spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' as const },
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  tests: [],
};
const opened: OpenedProject = {
  project: {
    id: 'p1',
    name: 'Returns to education',
    createdAt: at,
    track: 'data-first',
    workflow: 'regression-cross-section',
    datasets: [],
    pipelines: {},
    recipes: {},
    threads: [],
    reached: {},
    runs: [run],
  },
  path: null,
  log: [],
  warnings: [],
};

describe('an IPC answer', () => {
  it('reaches the renderer when it fits its channel', async () => {
    await expect(call({ 'project:open': () => opened }, 'project:open', { path: null })).resolves.toEqual(opened);
  });

  it('is refused in main when a run carries its results, so no hidden number crosses (rule 5)', async () => {
    const leaking = { ...opened, project: { ...opened.project, runs: [{ ...run, result: { coefs: [{ term: 'educ', estimate: 0.0827 }] } }] } };
    await expect(call({ 'project:open': () => leaking }, 'project:open', { path: null })).rejects.toThrow('result');
  });
});
