import type { Channel, ChannelInput, ChannelOutput, CeterisApi, LogEntry } from '@ceteris/contracts';
import type { RunResults } from '@ceteris/contracts/engine';
import { addDataset, createProject, newEstimand, recordRun } from '@ceteris/project';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const app = path.join(import.meta.dirname, '..');
type PageGlobal = typeof globalThis & { ceteris: CeterisApi };

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

async function launch() {
  ceteris = await electron.launch({ args: [app], env: { ...process.env, CETERIS_USER_DATA: path.join(dir, 'user-data') } });
  page = await ceteris.firstWindow();
  await page.waitForFunction(() => 'ceteris' in globalThis);
}

/** Through the preload, as the store calls main; bytes cross as a plain array because evaluate serialises JSON-like values. */
const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) =>
  page.evaluate(
    ([name, value, data]) => {
      const call = [name, data ? { ...(value as object), bytes: new Uint8Array(data) } : value] as Parameters<CeterisApi['invoke']>;
      return (globalThis as PageGlobal).ceteris.invoke(...call);
    },
    [channel, input, input && typeof input === 'object' && 'bytes' in input ? [...input.bytes] : null] as const,
  ) as Promise<ChannelOutput<C>>;

const saveTo = (file: string) =>
  ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showSaveDialog: () => Promise.resolve({ canceled: false, filePath: target }) });
  }, file);

const csv = new TextEncoder().encode('wage,educ,exper\n3.10,11,2\n3.24,12,22\n3.00,11,2\n6.00,8,44\n');
const hash = createHash('sha256').update(csv).digest('hex');
const at = (minute: number) => `2026-12-12T14:${String(minute).padStart(2, '0')}:00.000Z`;

function story() {
  const meta = { name: 'synthetic.csv', format: 'csv' as const, rows: 4, hash, columns: [] };
  const added = addDataset(createProject({ id: 'e2e', name: 'Synthetic wages', track: 'data-first', now: at(0) }), {
    dataset: { meta, clean: [], terms: [], overlap: [] },
    now: at(1),
  });
  const created = newEstimand(added.project, { threadId: 't1', text: 'Does schooling raise wages?', dataset: hash, now: at(2) });
  const run = { id: 'A', threadId: 't1', createdAt: at(3), spec: { outcome: 'wage', regressors: ['educ'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
  const recorded = recordRun(created.project, { run, clean: [], terms: [], n: 4, now: at(3) });
  return { project: recorded.project, entries: [...added.entries, ...created.entries, ...recorded.entries] };
}

const results: RunResults = {
  result: {
    n: 4,
    df: 2,
    rowsLost: {},
    coefs: [{ term: 'educ', estimate: 0.5, se: 0.1, classicalSe: 0.1, t: 5, p: 0.04, ci: [0.07, 0.93] }],
    r2: 0.9,
    adjR2: 0.85,
    f: { stat: 25, p: 0.04, robust: true },
    seType: 'HC1',
    mde: 0.28,
  },
  tests: [],
};

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-projects-'));
  await launch();
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a project saves to a .ctrs with its data and the running libraries’ versions, and reopens whole', async () => {
  const { project, entries } = story();
  await invoke('project:create', { project: createProject({ id: 'e2e', name: project.name, track: 'data-first', now: at(0) }), groupId: null });
  await invoke('project:addData', { projectId: 'e2e', hash, name: 'synthetic.csv', bytes: csv });
  await invoke('project:appendLog', { projectId: 'e2e', entries });
  await invoke('project:recordResults', { projectId: 'e2e', runId: 'A', results });
  await invoke('project:write', { project });

  const file = path.join(dir, 'synthetic.ctrs');
  await saveTo(file);
  expect(await invoke('project:save', { projectId: 'e2e', as: false, analysis: 'import statsmodels\n' })).toEqual({ path: file });
  const files = unzipSync(await readFile(file));
  expect(files[`data/${hash}/synthetic.csv`]).toEqual(csv);
  expect(JSON.parse(new TextDecoder().decode(files['versions.json']))).toEqual({ app: '0.1.0', pyodide: '314.0.8', pandas: '3.0.2', statsmodels: '0.14.6' });
  expect(JSON.parse(new TextDecoder().decode(files['results.json']))).toEqual({ A: results });

  expect(await invoke('project:close', { projectId: 'e2e', analysis: '' })).toBe('closed');
  expect(await invoke('project:recoverable')).toEqual([]);
  expect(await invoke('project:open', { path: file })).toEqual({ project, path: file, log: entries, warnings: [] });
  expect(await invoke('project:recent')).toMatchObject([{ id: 'e2e', path: file, name: 'Synthetic wages' }]);
});

test('after the app is killed, the working copy is offered and restores with every entry it had', async () => {
  const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
  await invoke('project:appendLog', { projectId: 'e2e', entries: [look] });
  ceteris.process().kill('SIGKILL');
  await launch();

  expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'e2e', name: 'Synthetic wages' }]);
  const restored = await invoke('project:restore', { projectId: 'e2e' });
  expect(restored.log.at(-1)).toEqual(look);
  expect(restored.project).toEqual(story().project);
  expect(restored.path).toBe(path.join(dir, 'synthetic.ctrs'));
});
