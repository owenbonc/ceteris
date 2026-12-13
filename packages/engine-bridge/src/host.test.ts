// The engine inside real Pyodide, in Node: the worker's request loop and the client, without Electron.
import type { Project, TermRecipe } from '@ceteris/contracts';
import { requestEnvelope } from '@ceteris/contracts/engine';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { Bridge } from './bridge';
import { EngineClient, type Restore, type WorkerLike } from './client';
import { bootEngine, type Engine } from './host';

const indexURL = fileURLToPath(new URL('../public/pyodide/', import.meta.url));
const csv = new TextEncoder().encode('wage,educ\n3.10,11\n3.24,12\n3.10,11\n');
const csvHash = createHash('sha256').update(csv).digest('hex');

/** What worker.ts does with each message, in-process. */
class InProcessWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  constructor(private readonly engine: Engine) {}
  postMessage(message: unknown): void {
    void this.engine.handle(requestEnvelope.parse(message)).then((data) => {
      this.onmessage?.(new MessageEvent('message', { data }));
    });
  }
  terminate(): void {}
}

let py: PyodideAPI;
let engine: Engine;
let bootMs: number;

beforeAll(async () => {
  if (!existsSync(`${indexURL}pandas-3.0.2-cp314-cp314-pyemscripten_2026_0_wasm32.whl`)) {
    throw new Error('Pyodide is not fetched: run `pnpm fetch-pyodide` first.');
  }
  const started = performance.now();
  py = await loadPyodide({ indexURL });
  engine = await bootEngine(py);
  bootMs = performance.now() - started;
});

const client = (restore: Restore) => new EngineClient({ restore, spawn: () => new InProcessWorker(engine) });
const noRestore: Restore = { dataset: () => Promise.reject(new Error('unused')), pipeline: () => Promise.reject(new Error('unused')) };

describe('the engine in Pyodide', () => {
  it('boots with the pinned versions and reports them through init', async () => {
    const { versions, loadMs } = await client(noRestore).request('init', {});
    expect(versions).toMatchObject({ python: '3.14.2', pyodide: '314.0.8', pandas: '3.0.2', statsmodels: '0.14.6', numpy: '2.4.6', scipy: '1.18.0' });
    expect(loadMs).toBeGreaterThan(0);
    expect(bootMs).toBeLessThan(60_000);
  });

  it('receives a file’s bytes intact: its hash is the SHA-256 of what was sent', async () => {
    const meta = await client(noRestore).request('loadDataset', { name: 'wage.csv', format: 'csv', bytes: csv });
    expect(meta).toEqual({
      name: 'wage.csv',
      format: 'csv',
      rows: 3,
      hash: csvHash,
      columns: [
        { name: 'wage', kind: 'numeric' },
        { name: 'educ', kind: 'numeric' },
      ],
    });
  });

  it('loads a bundled sample whose hash is the SHA-256 of the bytes it returns', async () => {
    const { meta, bytes } = await client(noRestore).request('loadSample', { name: 'wage1' });
    expect(meta).toMatchObject({ name: 'WAGE1', format: 'sample', rows: 526 });
    expect(meta.hash).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('infers WAGE1’s lwage as the log of wage and reads it as a log in the helpers, with no log built (5.1, 5.5)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wage1' });
    const logs = meta.columns.filter((c) => c.kind === 'log');
    expect(logs).toEqual([{ name: 'lwage', kind: 'log', logOf: 'wage', description: 'log(wage)' }]);
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, clean: [], terms: [] });
    const reading = await engineClient.request('helper', {
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      spec: { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], se: 'HC1' },
      smallSample: false,
      helper: { kind: 'logs', term: 'educ' },
      logs: logs.map((c) => c.name),
    });
    if (reading.kind !== 'logs' || !reading.exact) throw new Error(`expected a log-level reading, got ${JSON.stringify(reading)}`);
    expect(reading.form).toBe('log-level');
    expect(reading.exact.estimate).toBeCloseTo(100 * Math.expm1(reading.effect.estimate / 100), 10);
  });

  it('hides CEOSAL1’s lsales before the look when the focus is sales, though its type was changed to numeric (rule 5)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'ceosal1' });
    const terms: TermRecipe[] = [{ id: 'r1', name: 'lsalessq', kind: 'power', inputs: ['lsales'], params: { power: 2 } }];
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, clean: [], terms });
    const columns = meta.columns.map((c) => (c.name === 'lsales' ? { name: c.name, kind: 'numeric' as const } : c));
    const project: Project = {
      id: 'p',
      name: 'CEO pay',
      createdAt: '2026-12-13T00:00:00.000Z',
      track: 'data-first',
      workflow: 'regression-cross-section',
      datasets: [{ meta: { ...meta, columns }, clean: [], terms, overlap: [] }],
      pipelines: { [pipelineHash]: [] },
      recipes: { [recipeHash]: terms },
      threads: [
        {
          id: 't',
          dataset: meta.hash,
          estimand: { text: 'Do sales raise CEO pay?', outcome: { column: 'lsalary' }, focus: { column: 'sales' }, unit: 'firm', reading: 'causal', expected: null },
          smallSample: false,
          lockedRunId: null,
          reached: [],
          lockLog: [],
          cards: [],
          robustness: [],
        },
      ],
      reached: {},
      runs: [
        {
          id: 'A',
          threadId: 't',
          createdAt: '2026-12-13T00:00:00.000Z',
          spec: { outcome: 'lsalary', regressors: ['sales', 'lsales', 'lsalessq', 'roe'], se: 'HC1' },
          pipelineHash,
          recipeHash,
          tests: [],
        },
      ],
    };
    const bridge = new Bridge({ engine: engineClient, appendLook: () => Promise.resolve(), record: () => Promise.resolve() });
    const view = await bridge.estimate(project, 'A');
    expect(Object.fromEntries(view.coefs.map((c) => [c.term, c.state]))).toEqual({ const: 'shown', sales: 'hidden', lsales: 'hidden', lsalessq: 'hidden', roe: 'shown' });
    expect((await bridge.helper(project, 'A', { kind: 'logs', term: 'lsales' })).state).toBe('withheld');
  });

  it('answers a request the engine can’t take with a typed error', async () => {
    const response: unknown = JSON.parse(await engine.handle({ id: '9', type: 'rows', payload: { key: {}, offset: 0, limit: 5 } }));
    expect(response).toMatchObject({ id: '9', ok: false, error: { kind: 'bad-request' } });
  });

  it('gets back what a restarted worker lost, through the project’s restore callbacks', async () => {
    py.runPython('from ceteris_engine import protocol; protocol._datasets.clear(); protocol._frames.clear()');
    const dataset = vi.fn(() => Promise.resolve({ type: 'loadDataset' as const, payload: { name: 'wage.csv', format: 'csv' as const, bytes: csv } }));
    const pipeline = vi.fn(() => Promise.resolve({ clean: [], terms: [] }));
    const engineClient = client({ dataset, pipeline });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: csvHash, clean: [], terms: [] });
    expect(dataset).toHaveBeenCalledTimes(1);
    py.runPython('from ceteris_engine import protocol; protocol._datasets.clear(); protocol._frames.clear()');
    const report = await engineClient.request('healthCheck', { key: { dataset: csvHash, pipeline: pipelineHash, recipes: recipeHash } });
    expect(report).toEqual({ missing: [], codes: [], duplicates: 1, constant: [] });
    expect(dataset).toHaveBeenCalledWith(csvHash);
    expect(pipeline).toHaveBeenCalledWith({ dataset: csvHash, pipeline: pipelineHash, recipes: recipeHash });
  });
});
