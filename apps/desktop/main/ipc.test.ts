import type { OpenedProject } from '@ceteris/contracts';
import { describe, expect, it, vi } from 'vitest';
import { call, serve, type Handlers } from './ipc';

const ipcMain = vi.hoisted(() => ({ handle: vi.fn() }));
vi.mock('electron', () => ({ ipcMain }));

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';
const run = {
  id: 'A',
  threadId: 't1',
  createdAt: at,
  spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const },
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  panel: null,
  columnRecipes: {},
  tests: [],
};
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const opened: OpenedProject = {
  project: {
    id: 'p1',
    name: 'Returns to education',
    createdAt: at,
    track: 'data-first',
    workflow: 'regression',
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
  place: null,
};

describe('an IPC answer', () => {
  it('reaches the renderer when it fits its channel', async () => {
    await expect(call({ 'project:open': () => opened }, 'project:open', { path: '/projects/returns.ctrs', groupId: null, versions })).resolves.toEqual(opened);
  });

  it('is refused in main when a run carries its results, so no hidden number crosses (rule 5)', async () => {
    const leaking = { ...opened, project: { ...opened.project, runs: [{ ...run, result: { coefs: [{ term: 'educ', estimate: 0.0827 }] } }] } };
    await expect(call({ 'project:open': () => leaking }, 'project:open', { path: '/projects/returns.ctrs', groupId: null, versions })).rejects.toThrow('result');
  });
});

describe('an IPC message', () => {
  const handlers = { 'project:rename': vi.fn(), 'project:open': vi.fn() };

  it.each([
    ['a blank name', { projectId: 'p1', name: '' }],
    ['no project id', { name: 'Wages' }],
    ['a key it doesn’t know', { projectId: 'p1', name: 'Wages', overwrite: true }],
  ])('to rename a project is refused before main acts on it with %s', async (_, input) => {
    await expect(call(handlers, 'project:rename', input)).rejects.toThrow();
    expect(handlers['project:rename']).not.toHaveBeenCalled();
  });

  it('to rename a project reaches main when it fits its channel', async () => {
    await call(handlers, 'project:rename', { projectId: 'p1', name: 'Wages' });
    expect(handlers['project:rename']).toHaveBeenCalledWith({ projectId: 'p1', name: 'Wages' });
  });

  it('to open a project is refused before main acts on it with a blank group', async () => {
    await expect(call(handlers, 'project:open', { path: '/projects/returns.ctrs', groupId: '', versions })).rejects.toThrow();
    expect(handlers['project:open']).not.toHaveBeenCalled();
  });
});

describe('the IPC entry point', () => {
  const info = { version: '0.1.0', electron: '45.7.0', chrome: '1', node: '1' };
  const handlers = { 'app:info': vi.fn(() => info) } as unknown as Handlers;
  serve(handlers);
  const [[, listener]] = ipcMain.handle.mock.calls as [[string, (event: unknown, name: unknown, input: unknown) => Promise<unknown>]];
  const from = (url: string | undefined) => listener({ senderFrame: url === undefined ? null : { url } }, 'app:info', undefined);

  it('answers the app’s own page', async () => {
    await expect(from('app://ceteris/index.html')).resolves.toEqual(info);
  });

  it.each([
    ['another origin', 'https://example.com/'],
    ['another app:// host', 'app://elsewhere/index.html'],
    ['a frame that is gone', undefined],
  ])('refuses %s before any handler runs', (_, url) => {
    vi.mocked(handlers['app:info']).mockClear();
    expect(() => from(url)).toThrow('IPC from outside the app.');
    expect(handlers['app:info']).not.toHaveBeenCalled();
  });
});
