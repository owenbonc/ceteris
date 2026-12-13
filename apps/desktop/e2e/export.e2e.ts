// Criterion 19's last clause: a project saved by the built app unzips to an analysis.py that, run natively beside its
// data/, reproduces results.json to a relative 1e-8. The engine is the app's own Pyodide worker.
import type { CeterisApi, Channel, ChannelInput, ChannelOutput, DatasetMeta, ModelSpec, Project, TermRecipe, TestRequest } from '@ceteris/contracts';
import type { EstimateResult, RunResults, TestResult } from '@ceteris/contracts/engine';
import { addDataset, addTest, createProject, editEstimand, newEstimand, recordRun } from '@ceteris/project';
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

const app = path.join(import.meta.dirname, '..');
const engine = path.join(app, '../../engine');
// The page's globals this file uses, typed here since it runs under Node.
type EngineWorker = { onmessage: ((event: { data: string }) => void) | null; postMessage(message: unknown): void };
type PageGlobal = typeof globalThis & {
  ceteris: CeterisApi;
  Worker: new (url: string, options: { type: 'module' }) => EngineWorker;
  ask(type: string, payload: unknown): Promise<unknown>;
};

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) =>
  page.evaluate(
    ([name, value, data]) => {
      const call = [name, data ? { ...(value as object), bytes: new Uint8Array(data) } : value] as Parameters<CeterisApi['invoke']>;
      return (globalThis as PageGlobal).ceteris.invoke(...call);
    },
    [channel, input, input && typeof input === 'object' && 'bytes' in input ? [...input.bytes] : null] as const,
  ) as Promise<ChannelOutput<C>>;

/** One request to the app's engine worker, answered with its result. */
const ask = <T>(type: string, payload: unknown) => page.evaluate(([t, p]) => (globalThis as PageGlobal).ask(t, p), [type, payload] as const) as Promise<T>;

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-export-'));
  ceteris = await electron.launch({ args: [app], env: { ...process.env, CETERIS_USER_DATA: path.join(dir, 'user-data') } });
  page = await ceteris.firstWindow();
  await page.waitForFunction(() => 'ceteris' in globalThis);
  const worker = (await readdir(path.join(app, 'out/web/assets'))).find((name) => name.startsWith('worker-'));
  await page.evaluate((url) => {
    const engineWorker = new (globalThis as PageGlobal).Worker(url, { type: 'module' });
    const pending = new Map<string, (response: { ok: boolean; result?: unknown; error?: unknown }) => void>();
    engineWorker.onmessage = ({ data }) => {
      const response = JSON.parse(data) as { id: string; ok: boolean; result?: unknown; error?: unknown };
      pending.get(response.id)?.(response);
    };
    let next = 0;
    (globalThis as PageGlobal).ask = (type, payload) =>
      new Promise((resolve, reject) => {
        const id = String(next++);
        pending.set(id, (response) => {
          if (response.ok) resolve(response.result);
          else reject(new Error(JSON.stringify(response.error)));
        });
        engineWorker.postMessage({ id, type, payload });
      });
  }, `app://ceteris/assets/${worker ?? 'missing'}`);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const marriage: TermRecipe = {
  id: 'marriage',
  name: 'marital status by sex',
  kind: 'dummies',
  inputs: ['female', 'married'],
  params: {
    dummies: [
      { id: 'mm', name: 'marrmale', values: [0, 1] },
      { id: 'mf', name: 'marrfem', values: [1, 1] },
      { id: 'sf', name: 'singfem', values: [1, 0] },
    ],
    base: [0, 0],
  },
};
// Wooldridge Examples 7.6 and 8.1.
const example76 = ['marrmale', 'marrfem', 'singfem', 'educ', 'exper', 'expersq', 'tenure', 'tenursq'];
// Text that describes a result rather than measuring it.
const words = new Set(['reading', 'hypothesis', 'terms']);

/** Every value results.json holds, the script gives: numbers to a relative 1e-8, everything else exactly. */
function same(rerun: unknown, saved: unknown, where: string): void {
  if (typeof saved === 'number' && !Number.isInteger(saved)) {
    expect(Math.abs((rerun as number) - saved), where).toBeLessThanOrEqual(1e-8 * Math.abs(saved));
  } else if (saved && typeof saved === 'object') {
    for (const [key, value] of Object.entries(saved)) if (!words.has(key)) same((rerun as Record<string, unknown>)[key], value, `${where}.${key}`);
  } else {
    expect(rerun, where).toEqual(saved);
  }
}

test('a saved project’s analysis.py reproduces its results.json outside the app', async () => {
  const { meta, bytes } = await ask<{ meta: DatasetMeta; bytes: string }>('loadSample', { name: 'wage1' });
  const data = Buffer.from(bytes, 'base64');
  const built = await ask<{ pipelineHash: string; recipeHash: string }>('applyPipeline', { dataset: meta.hash, clean: [], terms: [marriage] });
  const key = { dataset: meta.hash, pipeline: built.pipelineHash, recipes: built.recipeHash };

  const added = addDataset(createProject({ id: 'export', name: 'Marriage premium', track: 'data-first', now: at(0) }), {
    dataset: { meta: { ...meta, format: 'sample' }, clean: [], terms: [marriage], overlap: [], recipeHistory: [] },
    now: at(1),
  });
  const created = newEstimand(added.project, { threadId: 't1', text: 'Do married women earn less?', dataset: meta.hash, now: at(2) });
  let project: Project = editEstimand(created.project, {
    threadId: 't1',
    estimand: { text: 'Do married women earn less?', outcome: { column: 'lwage' }, focus: { term: 'marriage', dummy: 'mf' }, unit: null, reading: 'causal', expected: { sign: '-', at: at(3) } },
  });
  const entries = [...added.entries, ...created.entries];
  const smaller: ModelSpec = { outcome: 'lwage', regressors: example76.slice(0, 6), se: 'HC1' };
  const nested: TestRequest = { kind: 'nested', against: { runId: 'A', spec: smaller, pipelineHash: built.pipelineHash, recipeHash: built.recipeHash } };
  const runs: { id: string; spec: ModelSpec; tests: TestRequest[] }[] = [
    { id: 'A', spec: smaller, tests: [] },
    { id: 'B', spec: { ...smaller, regressors: example76 }, tests: [{ kind: 'reset' }, { kind: 'breuschPagan' }, { kind: 'joint', terms: ['tenure', 'tenursq'] }, nested] },
    {
      id: 'C',
      spec: { ...smaller, regressors: example76, se: 'classical' },
      tests: [{ kind: 'white' }, { kind: 'jarqueBera' }, { kind: 'linear', combination: [{ term: 'marrfem', weight: 1 }], value: 0, direction: '-' }],
    },
  ];

  const results: Record<string, RunResults> = {};
  for (const [i, { id, spec, tests }] of runs.entries()) {
    const run = { id, threadId: 't1', createdAt: at(4 + i), spec, pipelineHash: built.pipelineHash, recipeHash: built.recipeHash, tests: [] };
    const keyed = { key, spec, smallSample: false };
    const result = await ask<EstimateResult>('estimate', { ...keyed, focus: 'marrfem', recipes: {} });
    const recorded = recordRun(project, { run, clean: [], terms: [marriage], n: result.n, now: at(4 + i) });
    project = tests.reduce((p, request) => addTest(p, { runId: id, test: request }), recorded.project);
    entries.push(...recorded.entries);
    results[id] = { result, tests: await Promise.all(tests.map(async (request) => ({ request, result: await ask<TestResult>('runTest', { ...keyed, test: request }) }))) };
  }
  const { script } = await ask<{ script: string }>('exportPython', { project });

  await invoke('project:create', { project: createProject({ id: 'export', name: project.name, track: 'data-first', now: at(0) }), groupId: null });
  await invoke('project:addData', { projectId: 'export', hash: meta.hash, name: 'wage1.csv', bytes: new Uint8Array(data) });
  await invoke('project:appendLog', { projectId: 'export', entries });
  for (const [runId, held] of Object.entries(results)) await invoke('project:recordResults', { projectId: 'export', runId, results: held });
  await invoke('project:write', { project });
  const file = path.join(dir, 'marriage.ctrs');
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showSaveDialog: () => Promise.resolve({ canceled: false, filePath: target }) });
  }, file);
  const versions = await ask<{ versions: ChannelInput<'project:save'>['versions'] }>('init', {});
  await invoke('project:save', { projectId: 'export', as: false, analysis: script, versions: versions.versions });

  const unzipped = path.join(dir, 'unzipped');
  for (const [name, content] of Object.entries(unzipSync(await readFile(file)))) {
    await mkdir(path.dirname(path.join(unzipped, name)), { recursive: true });
    await writeFile(path.join(unzipped, name), content);
  }
  // The engine's uv environment pins the libraries the app ships, as analysis.py asks; -W error fails on its version warning.
  const code = "import json, runpy; json.dump(runpy.run_path('analysis.py')['results'], open('../rerun.json', 'w'))";
  execFileSync('uv', ['run', '--frozen', '--project', engine, 'python', '-I', '-W', 'error', '-c', code], { cwd: unzipped });
  // The script keeps each run's tests in the order the run lists them, without their requests.
  const rerun = JSON.parse(await readFile(path.join(dir, 'rerun.json'), 'utf8')) as Record<string, { result: EstimateResult; tests: TestResult[] }>;
  const saved = JSON.parse(await readFile(path.join(unzipped, 'results.json'), 'utf8')) as typeof results;

  expect(Object.keys(rerun).sort()).toEqual(['A', 'B', 'C']);
  for (const run of project.runs) {
    same(rerun[run.id]?.result, saved[run.id]?.result, run.id);
    for (const [i, request] of run.tests.entries()) {
      const recorded = saved[run.id]?.tests.find((t) => JSON.stringify(t.request) === JSON.stringify(request));
      same(rerun[run.id]?.tests[i], recorded?.result, `${run.id} ${request.kind}`);
    }
  }
});
