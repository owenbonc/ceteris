// The engine inside real Pyodide, in Node: the worker's request loop and the client, without Electron.
import { requestEnvelope } from '@ceteris/contracts/engine';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import { beforeAll, describe, expect, it, vi } from 'vitest';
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
  // Stand-ins for the reading and cleaning modules, so these tests cover the path a request takes, not the statistics.
  py.runPython(`
import io as bytes_io
import pandas as pd
from ceteris_engine import clean, io, terms
from ceteris_engine.contracts import Table
io.read_file = lambda data, fmt: Table(pd.read_csv(bytes_io.BytesIO(data)), {})
io.column_meta = lambda table: [{"name": c, "kind": "numeric"} for c in table.frame]
clean.apply_pipeline = lambda frame, blocks: (frame, [])
clean.health_check = lambda frame: {"missing": [], "codes": [], "duplicates": int(frame.duplicated().sum()), "constant": []}
terms.build_terms = lambda frame, recipes: (frame, [])
`);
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
    expect(meta).toMatchObject({ name: 'wage.csv', format: 'csv', rows: 3, hash: csvHash });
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
    expect(report.duplicates).toBe(1);
    expect(dataset).toHaveBeenCalledWith(csvHash);
    expect(pipeline).toHaveBeenCalledWith({ dataset: csvHash, pipeline: pipelineHash, recipes: recipeHash });
  });
});
