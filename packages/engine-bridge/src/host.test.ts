// The engine inside real Pyodide, in Node: the worker's request loop and the client, without Electron.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, DatasetMeta, Estimand, FrameKey, ModelSpec, Project, RunView, TermRecipe, TestRequest } from '@ceteris/contracts';
import { requestEnvelope, type Payload, type RequestEnvelope, type RequestType, type RunResults } from '@ceteris/contracts/engine';
import { addDataset, changeClean, changeTerms, createProject, editEstimand, newEstimand, pickDataset, recordRun, setColumnRecipe, setColumnType, setPanel, threadOf, recipesOf } from '@ceteris/project';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { loadPyodide, type PyodideAPI } from 'pyodide';
import type { PyBuffer } from 'pyodide/ffi';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { askPanel, automaticRows, rowsLeftOut } from '../../../apps/desktop/renderer/src/workflows/regression/robustness/alternatives';
import { Bridge } from './bridge';
import { EngineClient, type EngineError, type Restore, type WorkerLike } from './client';
import { bootEngine, type Engine } from './host';
import { largeFile } from './large-file.test-util';

const indexURL = fileURLToPath(new URL('../public/pyodide/', import.meta.url));
const csv = new TextEncoder().encode('wage,educ\n3.10,11\n3.24,12\n3.10,11\n');
const csvHash = createHash('sha256').update(csv).digest('hex');

/** What worker.ts does with each message, in-process. */
class InProcessWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  constructor(private readonly engine: Engine) {}
  postMessage(message: unknown): void {
    const reply = (data: string) => { this.onmessage?.(new MessageEvent('message', { data })); };
    this.engine.handle(requestEnvelope.parse(message), reply).catch(() => { this.onerror?.({} as ErrorEvent); });
  }
  terminate(): void {}
}

/** What the engine answers this envelope with, as text. */
async function answered(by: Engine, envelope: RequestEnvelope): Promise<string> {
  let answer = '';
  await by.handle(envelope, (text) => { answer = text; });
  return answer;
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

afterEach(() => {
  vi.restoreAllMocks();
});

const client = (restore: Restore) => new EngineClient({ restore, onWait: () => undefined, spawn: () => new InProcessWorker(engine) });
/** The next copy of the file into the engine's memory throws. */
function failToCross(file: Uint8Array, message: string): void {
  const set = vi.spyOn(Uint8Array.prototype, 'set').mockImplementation(function (this: Uint8Array, source, offset) {
    set.mockRestore();
    if (source === file) throw new RangeError(message);
    this.set(source, offset);
    failToCross(file, message);
  });
}
const looked = () => Promise.resolve();
const noRestore: Restore = { dataset: () => Promise.reject(new Error('unused')), pipeline: () => Promise.reject(new Error('unused')) };

/** A CEOSAL1 project on the loaded dataset: one estimand on sales, run A with lsales and its square, built by the engine. */
async function ceoProject(engineClient: EngineClient, meta: DatasetMeta): Promise<Project> {
  const terms: TermRecipe[] = [{ id: 'r1', name: 'lsalessq', kind: 'power', inputs: ['lsales'], params: { power: 2 } }];
  const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms });
  const at = '2026-12-13T00:00:00.000Z';
  return {
    id: 'p',
    name: 'CEO pay',
    createdAt: at,
    track: 'data-first',
    workflow: 'regression',
    datasets: [{ meta, clean: [], terms, overlap: [], recipeHistory: [], panel: null }],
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
        robustness: {},
        released: [],
      },
    ],
    reached: {},
    runs: [{ id: 'A', threadId: 't', createdAt: at, spec: { outcome: 'lsalary', regressors: ['sales', 'lsales', 'lsalessq', 'roe'], estimator: { kind: 'ols' }, se: 'HC1' }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests: [] }],
  };
}

/** A request of every type that panels and instruments add, or answer otherwise: each answers without an error. */
async function panelAndInstrumentRequests(): Promise<RequestEnvelope[]> {
  const engineClient = client(noRestore);
  const keyOf = async (name: 'wagepan' | 'mroz') => {
    const { meta } = await engineClient.request('loadSample', { name });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    return { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash };
  };
  const [workers, women] = [await keyOf('wagepan'), await keyOf('mroz')];
  const project = await ceoProject(engineClient, (await engineClient.request('loadSample', { name: 'ceosal1' })).meta);
  const panel = { unit: 'nr', time: 'year' };
  const by = (kind: 'fe' | 're') => ({ key: workers, spec: { outcome: 'lwage', regressors: ['union', 'married', 'exper'], estimator: { kind, unit: 'nr' }, se: 'cluster', clusterBy: 'nr' }, smallSample: false, recipes: {} });
  const spec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc', 'fatheduc'] }, se: 'HC1' };
  const instrumented = { key: women, spec, smallSample: false, recipes: {} };
  const asked: [RequestEnvelope['type'], Record<string, unknown>][] = [
    ['suggestPanel', { dataset: workers.dataset, firstRow: 2, csv: READING.csv }],
    ['panelShape', { key: workers, panel }],
    ['healthCheck', { key: workers, panel }],
    ['fixedEffectsTerms', { key: workers, spec: by('fe').spec, time: 'year' }],
    ['estimate', { ...by('fe'), focus: 'union' }],
    ['estimate', { ...by('re'), focus: 'union' }],
    ['runTest', { ...by('re'), test: { kind: 'hausman', time: 'year' } }],
    ['diagnose', { key: workers, spec: by('fe').spec }],
    ['judgeInstrument', { key: women, spec, recipes: {}, recorded: [], instrument: 'fatheduc' }],
    ['estimate', { ...instrumented, focus: 'educ', recorded: [] }],
    ['runTest', { ...instrumented, test: { kind: 'overid' } }],
    ['runTest', { ...instrumented, test: { kind: 'endogeneity' } }],
    ['exportStata', { project }],
  ];
  return asked.map(([type, payload], i) => ({ id: String(i), type, payload }));
}

describe('the engine in Pyodide', () => {
  it('boots with the pinned versions and reports them through init', async () => {
    const { versions, loadMs } = await client(noRestore).request('init', {});
    expect(versions).toMatchObject({ python: '3.14.2', pyodide: '314.0.8', pandas: '3.0.2', statsmodels: '0.14.6', numpy: '2.4.6', scipy: '1.18.0' });
    expect(loadMs).toBeGreaterThan(0);
    expect(bootMs).toBeLessThan(60_000);
  });

  it('receives a file’s bytes intact: its hash is the SHA-256 of what was sent', async () => {
    const meta = await client(noRestore).request('loadDataset', { name: 'wage.csv', format: 'csv', firstRow: null, saved: null, bytes: csv });
    expect(meta).toEqual({
      name: 'wage.csv',
      format: 'csv',
      rows: 3,
      hash: csvHash,
      reading: READING,
      columns: [
        { name: 'wage', kind: 'numeric' },
        { name: 'educ', kind: 'numeric' },
      ],
    });
  });

  it('loads an .xls file’s first sheet as its CSV copy loads, error cells and empty cells missing and "None" kept', async () => {
    const engineClient = client(noRestore);
    const xls = new Uint8Array(readFileSync(new URL('../../../engine/tests/fixtures/synthetic.xls', import.meta.url)));
    const copy = 'id,wage,educ,region,note,ratio\n1,12.5,12,north,None,0.25\n2,9.75,10,south,,1.5\n3,20,16,north,x,\n4,7.25,8,west,None,\n5,15,14,south,y,2\n6,11,,west,z,0.5\n';
    const loaded = await engineClient.request('loadDataset', { name: 'synthetic.xls', format: 'xls', firstRow: null, saved: null, bytes: xls });
    const fromCsv = await engineClient.request('loadDataset', { name: 'synthetic.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode(copy) });
    expect(loaded).toEqual({ ...fromCsv, reading: { ...fromCsv.reading, csv: null }, name: 'synthetic.xls', format: 'xls', hash: createHash('sha256').update(xls).digest('hex') });
    const health = async ({ hash: dataset, reading: { csv } }: DatasetMeta) => {
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset, firstRow: 2, csv, clean: [], terms: [] });
      return engineClient.request('healthCheck', { key: { dataset, pipeline: pipelineHash, recipes: recipeHash }, panel: null });
    };
    const report = await health(loaded);
    expect(report).toEqual(await health(fromCsv));
    expect(report.missing.map(({ column, count }) => [column, count])).toEqual([['educ', 1], ['note', 1], ['ratio', 2]]);
  });

  it('reads a workbook’s whole numbers past 2^31 as they are, where Python’s own int is 32 bits', async () => {
    const engineClient = client(noRestore);
    const bytes = new Uint8Array(readFileSync(new URL('../../../engine/tests/fixtures/past-2-31.xlsx', import.meta.url)));
    const { hash } = await engineClient.request('loadDataset', { name: 'past-2-31.xlsx', format: 'xlsx', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: hash, firstRow: 2, csv: null, clean: [], terms: [] });
    const { values } = await engineClient.request('rows', { key: { dataset: hash, pipeline: pipelineHash, recipes: recipeHash }, offset: 0, limit: 3 });
    expect(values).toEqual([[5_000_000_000], [4_155_550_123], [-3_000_000_000]]);
  });

  it('refuses a CSV with column names but no rows, naming what is empty (5.1)', async () => {
    const engineClient = client(noRestore);
    const headers = new TextEncoder().encode('wage,educ\n');
    await expect(engineClient.request('loadDataset', { name: 'headers.csv', format: 'csv', firstRow: null, saved: null, bytes: headers })).rejects.toThrow('The CSV file has column names but no rows.');
  });

  it.each([
    ['as it crosses to Python', (file: Uint8Array) => { failToCross(file, 'Array buffer allocation failed'); }],
    ['in Python', () => undefined],
  ])('blames the file whose reading stops the engine %s, too large or damaged, rather than offer the same try again, and starts afresh (5.1)', async (_, arrange) => {
    const workers: InProcessWorker[] = [];
    const engineClient = new EngineClient({
      restore: noRestore,
      onWait: () => undefined,
      spawn: () => {
        const worker = new InProcessWorker(engine);
        workers.push(worker);
        return worker;
      },
    });
    // 1 kB, but a cell in its last row and column makes a sheet of 17 billion cells.
    const stray = new Uint8Array(readFileSync(new URL('../../../engine/tests/fixtures/stray-cell.xlsx', import.meta.url)));
    arrange(stray);
    const load = engineClient.request('loadDataset', { name: 'stray.xlsx', format: 'xlsx', firstRow: null, saved: null, bytes: stray });
    const other = engineClient.request('init', {}).catch((error: unknown) => error);
    await expect(load).rejects.toMatchObject({
      failure: { kind: 'unreadable-file', message: 'The engine stopped while reading stray.xlsx, which is probably too large for it, or damaged. Try a file with fewer rows or columns.' },
    });
    await other;
    expect(await engineClient.request('loadSample', { name: 'wage1' })).toMatchObject({ meta: { rows: 526 } });
    expect(workers).toHaveLength(2);
  });

  it('ends on a file that stopped it with an error that holds none of Python’s words, which can quote the file', async () => {
    failToCross(csv, 'no room for Ana Secret');
    const ended: unknown = await engine.handle({ id: '1', type: 'loadDataset', payload: { name: 'wages.csv', format: 'csv', firstRow: null, saved: null, bytes: csv } }, () => undefined).catch((error: unknown) => error);
    expect(ended).toEqual(new Error('Reading a file stopped the engine: RangeError'));
    expect((ended as Error).cause).toBeUndefined();
  });

  it('loads a bundled sample whose hash is the SHA-256 of the bytes it returns', async () => {
    const { meta, bytes } = await client(noRestore).request('loadSample', { name: 'wage1' });
    expect(meta).toMatchObject({ name: 'WAGE1', format: 'sample', rows: 526 });
    expect(meta.hash).toBe(createHash('sha256').update(bytes).digest('hex'));
  });

  it('writes a project’s analysis.py and analysis.do, each with the run’s own command', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'ceosal1' });
    const project = await ceoProject(engineClient, meta);
    const [python, stata] = [await engineClient.request('exportPython', { project }), await engineClient.request('exportStata', { project })];
    expect(python.script).toMatch(/^run = fit\(frame_1, 'lsalary', /m);
    expect(python.helper).toContain('import statsmodels');
    expect(stata.script).toMatch(/^regress lsalary sales lsales lsalessq roe, vce\(robust\)$/m);
  });

  it('infers WAGE1’s lwage as the log of wage and reads it as a log in the helpers, with no log built (5.1, 5.5)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wage1' });
    const logs = meta.columns.filter((c) => c.kind === 'log');
    expect(logs).toEqual([{ name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} }, description: 'log(wage)' }]);
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const reading = await engineClient.request('helper', {
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      spec: { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' },
      smallSample: false,
      helper: { kind: 'logs', term: 'educ' },
      recipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} } },
    });
    if (reading.kind !== 'logs' || !reading.exact) throw new Error(`expected a log-level reading, got ${JSON.stringify(reading)}`);
    expect(reading.form).toBe('log-level');
    expect(reading.exact.estimate).toBeCloseTo(100 * Math.expm1(reading.effect.estimate / 100), 10);
  });

  it('hides CEOSAL1’s lsales before the look when the focus is sales, though its type was changed to numeric (rule 5)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'ceosal1' });
    const columns = meta.columns.map((c) => (c.name === 'lsales' ? { name: c.name, kind: 'numeric' as const } : c));
    const project = await ceoProject(engineClient, { ...meta, columns });
    const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
    const view = await bridge.estimate(project, 'A');
    expect(Object.fromEntries(view.coefs.map((c) => [c.term, c.state]))).toEqual({ const: 'shown', sales: 'hidden', lsales: 'hidden', lsalessq: 'hidden', roe: 'shown' });
    expect((await bridge.helper(project, 'A', { kind: 'logs', term: 'lsales' })).state).toBe('withheld');
  });

  describe('a declared log of sales the data can’t confirm, retyped to numeric before the lock (rule 5, 5.1)', () => {
    const at = '2026-12-13T00:00:00.000Z';
    const terms: TermRecipe[] = [{ id: 'r1', name: 'lsalessq', kind: 'power', inputs: ['lsales'], params: { power: 2 } }];
    const about = (column: string): Estimand => ({ text: 'Do sales raise CEO pay?', outcome: { column: 'lsalary' }, focus: { column }, unit: 'firm', reading: 'causal', expected: null });
    let engineClient: EngineClient;
    let cut: DatasetMeta;
    let other: DatasetMeta;

    beforeAll(async () => {
      engineClient = client(noRestore);
      const { bytes } = await engineClient.request('loadSample', { name: 'ceosal1' });
      const [header = '', ...rows] = new TextDecoder().decode(bytes).trimEnd().split('\n');
      const cutRows = rows.map((row) => row.replace(/[^,]+$/, (lsales) => (Math.floor(Number(lsales) * 100) / 100).toFixed(2)));
      cut = await engineClient.request('loadDataset', { name: 'ceosal1-cut.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode([header, ...cutRows, ''].join('\n')) });
      expect(cut.columns.find((c) => c.name === 'lsales')).toEqual({ name: 'lsales', kind: 'numeric' });
      ({ meta: other } = await engineClient.request('loadSample', { name: 'wage1' }));
    });

    /** CEOSAL1 (cut) and WAGE1 loaded, CEOSAL1's recipes set; no estimand yet. */
    function loaded(): Project {
      let project = createProject({ id: 'p', name: 'CEO pay', track: 'data-first', now: at });
      for (const meta of [cut, other]) project = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
      return changeTerms(project, { dataset: cut.hash, terms });
    }
    const estimandOn = (project: Project, threadId: string, focus: string) =>
      editEstimand(newEstimand(project, { threadId, text: 'Do sales raise CEO pay?', dataset: cut.hash, now: at }).project, { threadId, estimand: about(focus), now: at }).project;
    const declaredThenNumeric = (project: Project) => {
      const declared = setColumnType(project, { dataset: cut.hash, column: 'lsales', type: { kind: 'log', of: 'sales' } });
      return setColumnType(declared, { dataset: cut.hash, column: 'lsales', type: { kind: 'numeric' } });
    };

    /** Estimates the estimand on lsales and its square, as the store does, and reads every view of lsales before the look. */
    async function viewsOfLsales(project: Project, threadId: string) {
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: cut.hash, firstRow: 2, csv: cut.reading.csv, clean: [], terms });
      const run = { id: `${threadId}-A`, threadId, createdAt: at, spec: { outcome: 'lsalary', regressors: ['sales', 'lsales', 'lsalessq', 'roe'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(cut.columns), tests: [] };
      const estimated = recordRun(project, { run, clean: [], terms, n: cut.rows, now: at }).project;
      const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
      const view = await bridge.estimate(estimated, run.id);
      return {
        coefs: Object.fromEntries(view.coefs.map((c) => [c.term, c.state])),
        joint: (await bridge.test(estimated, run.id, { kind: 'joint', terms: ['lsales', 'roe'] })).state,
        helper: (await bridge.helper(estimated, run.id, { kind: 'quadratic', term: 'lsales', square: 'lsalessq' })).state,
      };
    }
    const hidden = { coefs: { const: 'shown', sales: 'hidden', lsales: 'hidden', lsalessq: 'hidden', roe: 'shown' }, joint: 'withheld', helper: 'withheld' };

    it('stays hidden after the focus moves to roe and back to sales', async () => {
      const project = declaredThenNumeric(estimandOn(loaded(), 't', 'sales'));
      const back = editEstimand(editEstimand(project, { threadId: 't', estimand: about('roe'), now: at }).project, { threadId: 't', estimand: about('sales'), now: at }).project;
      expect(await viewsOfLsales(back, 't')).toEqual(hidden);
    });

    it('stays hidden after another dataset is picked and then this one again', async () => {
      const project = declaredThenNumeric(estimandOn(loaded(), 't', 'sales'));
      const away = pickDataset(project, { threadId: 't', dataset: other.hash, now: at }).project;
      const back = pickDataset(away, { threadId: 't', dataset: cut.hash, now: at }).project;
      expect(threadOf(back, 't').dataset).toBe(cut.hash);
      expect(await viewsOfLsales(back, 't')).toEqual(hidden);
    });

    it('is hidden in a new estimand on sales on the same dataset', async () => {
      const project = estimandOn(declaredThenNumeric(estimandOn(loaded(), 't1', 'sales')), 't2', 'sales');
      expect(await viewsOfLsales(project, 't2')).toEqual(hidden);
    });

    it('is hidden in an estimand on sales when it was retyped on Data before any estimand had a focus', async () => {
      expect(await viewsOfLsales(estimandOn(declaredThenNumeric(loaded()), 't', 'sales'), 't')).toEqual(hidden);
    });
  });

  describe('WAGE1 with exper as the variable of interest and loaded columns built from it (rule 5, 5.1)', () => {
    const at = '2026-12-13T00:00:00.000Z';
    const regressors = ['educ', 'exper', 'expersq', 'tenure', 'tenursq', 'experbin'];
    let engineClient: EngineClient;
    let wage1: DatasetMeta;

    beforeAll(async () => {
      engineClient = client(noRestore);
      const { bytes } = await engineClient.request('loadSample', { name: 'wage1' });
      // experbin: decades of experience, a form the inference doesn't know, so only naming it by hand records it.
      const [header = '', ...rows] = new TextDecoder().decode(bytes).trimEnd().split('\n');
      const exper = header.split(',').indexOf('exper');
      const binned = rows.map((row) => `${row},${String(Math.floor(Number(row.split(',')[exper]) / 10))}`);
      wage1 = await engineClient.request('loadDataset', { name: 'wage1-bins.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode([`${header},experbin`, ...binned, ''].join('\n')) });
    });

    /** WAGE1 loaded, an estimand on exper, and run A on the regressors, as the store records it. */
    async function estimated(change: (project: Project) => Project = (p) => p): Promise<Project> {
      let project = createProject({ id: 'p', name: 'Wages', track: 'data-first', now: at });
      project = change(addDataset(project, { dataset: { meta: wage1, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project);
      project = newEstimand(project, { threadId: 't', text: 'Does experience raise wages?', dataset: wage1.hash, now: at }).project;
      project = editEstimand(project, { threadId: 't', estimand: { text: 'Does experience raise wages?', outcome: { column: 'lwage' }, focus: { column: 'exper' }, unit: 'worker', reading: 'causal', expected: null }, now: at }).project;
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: wage1.hash, firstRow: 2, csv: wage1.reading.csv, clean: [], terms: [] });
      const run = { id: 'A', threadId: 't', createdAt: at, spec: { outcome: 'lwage', regressors, estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(wage1.columns), tests: [] };
      return recordRun(project, { run, clean: [], terms: [], n: wage1.rows, now: at }).project;
    }
    const bridgeOn = () => new Bridge({ engine: engineClient, record: () => Promise.resolve() });
    const binnedFromExper = (project: Project) => setColumnRecipe(project, { dataset: wage1.hash, column: 'experbin', recipe: { kind: 'other', inputs: ['exper'], params: {} } });

    it('infers expersq as the square of exper and leaves experbin to be named', () => {
      expect(wage1.columns.find((c) => c.name === 'expersq')?.recipe).toEqual({ kind: 'power', inputs: ['exper'], params: { power: 2 } });
      expect(wage1.columns.find((c) => c.name === 'experbin')).toEqual({ name: 'experbin', kind: 'numeric' });
    });

    it('hides the loaded expersq and its conclusion, a joint test on it, its helper and the fit until the lock, and shows tenure’s square', async () => {
      const project = await estimated();
      const bridge = bridgeOn();
      const view = await bridge.estimate(project, 'A');
      const states = Object.fromEntries(view.coefs.map((c) => [c.term, c.state]));
      expect(states).toMatchObject({ exper: 'hidden', expersq: 'hidden', tenure: 'shown', tenursq: 'shown', experbin: 'shown' });
      const expersq = view.coefs.find((c) => c.term === 'expersq');
      for (const field of ['estimate', 't', 'p', 'ci', 'ownSignificant', 'conclusion']) expect(expersq).not.toHaveProperty(field);
      expect(view.fit.state).toBe('hidden');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['expersq'] })).state).toBe('withheld');
      expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'exper', square: 'expersq' })).state).toBe('withheld');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['tenursq'] })).state).toBe('shown');
      const revealed = await bridge.reveal('A', looked);
      expect(revealed.coefs.find((c) => c.term === 'expersq')).toHaveProperty('conclusion.significant');
      expect(revealed.fit.state).toBe('shown');
      expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'exper', square: 'expersq' })).state).toBe('shown');
    });

    it('hides experbin once named as built from exper, and still once its recipe is cleared', async () => {
      const named = await estimated(binnedFromExper);
      const cleared = await estimated((p) => setColumnRecipe(binnedFromExper(p), { dataset: wage1.hash, column: 'experbin', recipe: null }));
      expect(cleared.datasets[0]?.meta.columns.find((c) => c.name === 'experbin')).not.toHaveProperty('recipe');
      for (const project of [named, cleared]) {
        const bridge = bridgeOn();
        const view = await bridge.estimate(project, 'A');
        expect(view.coefs.find((c) => c.term === 'experbin')).toEqual(expect.objectContaining({ state: 'hidden' }));
        expect(view.coefs.find((c) => c.term === 'experbin')).not.toHaveProperty('conclusion');
        expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['experbin', 'tenure'] })).state).toBe('withheld');
      }
    });

    it('shows a looked-at model’s estimate under another SE type after a Rename it doesn’t read, and hides it after one it reads (rule 10, 5.5)', async () => {
      const after = async (from: string, to: string) => {
        let project = await estimated();
        const clean: CleanBlock[] = [{ id: 'r', enabled: true, kind: 'rename', params: { from, to } }];
        const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: wage1.hash, firstRow: 2, csv: wage1.reading.csv, clean, terms: [] });
        project = changeClean(project, { dataset: wage1.hash, clean, pipelineHash, now: at }).project;
        const spec = { outcome: 'lwage', regressors: regressors.map((r) => (r === from ? to : r)), estimator: { kind: 'ols' as const }, se: 'HC3' as const };
        project = recordRun(project, { run: { id: 'B', threadId: 't', createdAt: at, spec, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(wage1.columns), tests: [] }, clean, terms: [], n: wage1.rows, now: at }).project;
        const bridge = bridgeOn();
        await bridge.estimate(project, 'A');
        const seen = await bridge.reveal('A', looked);
        return { seen, view: await bridge.estimate(project, 'B') };
      };
      const exper = (view: RunView) => view.coefs.find((c) => c.term === 'exper');
      const quiet = await after('smsa', 'metro');
      const seen = exper(quiet.seen);
      expect(quiet.view.visibility).toBe('estimate');
      expect(exper(quiet.view)).toMatchObject({ state: 'estimate', estimate: seen?.state === 'shown' && seen.estimate });
      expect(exper(quiet.view)).not.toHaveProperty('t');
      expect(quiet.view.fit).toMatchObject({ state: 'estimate', r2: quiet.seen.fit.state === 'shown' && quiet.seen.fit.r2 });
      const read = await after('tenure', 'ten');
      expect(read.view.visibility).toBe('hidden');
      expect(exper(read.view)).not.toHaveProperty('estimate');
      expect(read.view.fit.state).toBe('hidden');
    });
  });

  describe('WAGE1 with grouping columns blank on a third of the rows, so clustering by one fits fewer rows (rule 5, rule 10)', () => {
    const at = '2026-12-13T00:00:00.000Z';
    const base = { outcome: 'lwage', regressors: ['exper', 'educ', 'tenure'], estimator: { kind: 'ols' as const } };
    const specs = {
      HC1: { ...base, se: 'HC1' },
      HC3: { ...base, se: 'HC3' },
      grpA: { ...base, se: 'cluster', clusterBy: 'grpa' },
      grpB: { ...base, se: 'cluster', clusterBy: 'grpb' },
    } as const;
    let engineClient: EngineClient;
    let wage1: DatasetMeta;

    beforeAll(async () => {
      engineClient = client(noRestore);
      const { bytes } = await engineClient.request('loadSample', { name: 'wage1' });
      const [header = '', ...rows] = new TextDecoder().decode(bytes).trimEnd().split('\n');
      const group = (i: number, blank: number) => (i % 3 === blank ? '' : `g${String(i % 20)}`);
      const grouped = rows.map((row, i) => `${row},${group(i, 0)},${group(i, 1)}`);
      wage1 = await engineClient.request('loadDataset', { name: 'wage1-groups.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode([`${header},grpa,grpb`, ...grouped, ''].join('\n')) });
    });

    /** The runs of one estimand on exper, each on the loaded data; the first is revealed, the second is the one viewed. */
    async function viewed(seen: keyof typeof specs, then: keyof typeof specs) {
      let project = createProject({ id: 'p', name: 'Wages', track: 'data-first', now: at });
      project = addDataset(project, { dataset: { meta: wage1, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
      project = newEstimand(project, { threadId: 't', text: 'Does experience raise wages?', dataset: wage1.hash, now: at }).project;
      project = editEstimand(project, { threadId: 't', estimand: { text: 'Does experience raise wages?', outcome: { column: 'lwage' }, focus: { column: 'exper' }, unit: 'worker', reading: 'causal', expected: null }, now: at }).project;
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: wage1.hash, firstRow: 2, csv: wage1.reading.csv, clean: [], terms: [] });
      for (const [id, spec] of [['A', specs[seen]], ['B', specs[then]]] as const) {
        project = recordRun(project, { run: { id, threadId: 't', createdAt: at, spec, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(wage1.columns), tests: [] }, clean: [], terms: [], n: wage1.rows, now: at }).project;
      }
      const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
      await bridge.estimate(project, 'A');
      return { seen: await bridge.reveal('A', looked), view: await bridge.estimate(project, 'B') };
    }
    const exper = (view: RunView) => view.coefs.find((c) => c.term === 'exper');

    it.each([
      ['HC1', 'grpA'],
      ['grpA', 'HC1'],
      ['grpA', 'grpB'],
    ] as const)('hides the estimate and fit of a model clustered differently from the one seen (%s, then %s), whose sample differs', async (seen, then) => {
      const { seen: shown, view } = await viewed(seen, then);
      expect(view.n).not.toBe(shown.n);
      expect(view.visibility).toBe('hidden');
      expect(exper(view)).toMatchObject({ state: 'hidden' });
      expect(exper(view)).not.toHaveProperty('estimate');
      expect(view.fit).toEqual({ state: 'hidden' });
    });

    it('keeps the estimate and R² seen when only the HC type changes, on the same sample', async () => {
      const { seen, view } = await viewed('HC1', 'HC3');
      const shown = exper(seen);
      expect(view.visibility).toBe('estimate');
      expect(view.n).toBe(seen.n);
      expect(exper(view)).toMatchObject({ state: 'estimate', estimate: shown?.state === 'shown' && shown.estimate });
      expect(view.fit).toMatchObject({ state: 'estimate', r2: seen.fit.state === 'shown' && seen.fit.r2 });
    });
  });

  describe('loaded columns the data show are built from the variable of interest, with no recipe recorded (rule 5, 5.1)', () => {
    const at = '2026-12-13T00:00:00.000Z';
    type Row = Record<string, number | string>;
    let engineClient: EngineClient;
    let wage1Rows: Row[];

    beforeAll(async () => {
      engineClient = client(noRestore);
      const { bytes } = await engineClient.request('loadSample', { name: 'wage1' });
      const [header = '', ...lines] = new TextDecoder().decode(bytes).trimEnd().split('\n');
      const names = header.split(',');
      wage1Rows = lines.map((line) => {
        const cells = line.split(',');
        return Object.fromEntries(names.map((name, i) => [name, Number(cells[i])]));
      });
    });

    const csvOf = (rows: Row[]) => [Object.keys(rows[0] ?? {}).join(','), ...rows.map((row) => Object.values(row).join(',')), ''].join('\n');
    const num = (value: number | string | undefined) => Number(value);
    /** WAGE1 with each row remade, its columns in the order the row's keys give. */
    const wage1 = (remake: (row: Row, i: number) => Row) => csvOf(wage1Rows.map(remake));

    /** Loads the CSV with every recipe the label search found cleared, so only rule 5's own check can tell, and estimates run A. */
    async function estimated(csv: string, focus: string, outcome: string, regressors: string[], released: string[] = []) {
      const loaded = await engineClient.request('loadDataset', { name: 'built.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode(csv) });
      const meta: DatasetMeta = { ...loaded, columns: loaded.columns.map((c) => ({ name: c.name, kind: c.kind === 'log' ? 'numeric' : c.kind })) };
      let project = createProject({ id: 'p', name: 'Built', track: 'data-first', now: at });
      project = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
      project = newEstimand(project, { threadId: 't', text: 'q', dataset: meta.hash, now: at }).project;
      project = editEstimand(project, { threadId: 't', estimand: { text: 'q', outcome: { column: outcome }, focus: { column: focus }, unit: 'u', reading: 'causal', expected: null }, now: at }).project;
      project = { ...project, threads: project.threads.map((t) => ({ ...t, released })) };
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      const run = { id: 'A', threadId: 't', createdAt: at, spec: { outcome, regressors, estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests: [] };
      project = recordRun(project, { run, clean: [], terms: [], n: meta.rows, now: at }).project;
      const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
      const view = await bridge.estimate(project, 'A');
      const states = Object.fromEntries(view.coefs.map((c) => [c.term, c.state]));
      const builtFrom = async (hidden: string[]) =>
        (await engineClient.request('builtFromFocus', { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, focus: hidden, released })).built;
      return { project, bridge, view, states, builtFrom };
    }

    it('hides an interaction with a dummy rare on most rows: its numbers, conclusion, joint test and fit, until the lock', async () => {
      const csv = wage1((r) => ({ ...r, educ_nonwhite: num(r.educ) * num(r.nonwhite) }));
      const { project, bridge, view, states } = await estimated(csv, 'educ', 'lwage', ['educ', 'nonwhite', 'educ_nonwhite', 'exper']);
      expect(states).toEqual({ const: 'shown', educ: 'hidden', nonwhite: 'shown', educ_nonwhite: 'hidden', exper: 'shown' });
      const coef = view.coefs.find((c) => c.term === 'educ_nonwhite');
      for (const field of ['estimate', 't', 'p', 'ci', 'ownSignificant', 'conclusion']) expect(coef).not.toHaveProperty(field);
      expect(view.fit.state).toBe('hidden');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['educ_nonwhite'] })).state).toBe('withheld');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['nonwhite'] })).state).toBe('shown');
      const revealed = await bridge.reveal('A', looked);
      expect(revealed.coefs.find((c) => c.term === 'educ_nonwhite')).toHaveProperty('conclusion.significant');
      expect(revealed.fit.state).toBe('shown');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['educ_nonwhite'] })).state).toBe('shown');
    });

    it('hides both of a mutual pair and what is built from either', async () => {
      const csv = wage1((r) => ({ ...r, male: 1 - num(r.female), femeduc: num(r.female) * num(r.educ) }));
      const { states, builtFrom } = await estimated(csv, 'male', 'lwage', ['male', 'educ', 'femeduc', 'exper']);
      expect(states).toMatchObject({ male: 'hidden', femeduc: 'hidden', educ: 'shown', exper: 'shown' });
      expect(await builtFrom(['male'])).toEqual(['female', 'femeduc']);
    });

    it('hides a square of the focus whatever copy of it comes first, and a combination dummy whatever categorical could name it', async () => {
      const copied = await estimated(wage1((r) => ({ years: r.exper ?? '', ...r })), 'exper', 'lwage', ['exper', 'expersq', 'educ']);
      expect(copied.states).toMatchObject({ exper: 'hidden', expersq: 'hidden', educ: 'shown' });
      expect(await copied.builtFrom(['exper'])).toEqual(['years', 'expersq']);
      const status = (r: Row) => `${num(r.female) ? 'fem' : 'male'}-${num(r.married) ? 'married' : 'single'}`;
      const csv = wage1((r) => ({ ...r, status: status(r), marrfem: num(r.female) * num(r.married) }));
      const { states } = await estimated(csv, 'female', 'lwage', ['female', 'married', 'marrfem', 'educ']);
      expect(states).toMatchObject({ female: 'hidden', marrfem: 'hidden', married: 'shown', educ: 'shown' });
    });

    it('hides the dummies of a status that splits the focus, a product of one, its joint test and the fit, and shows them at the lock', async () => {
      const csv = wage1(({ married, ...r }) => {
        const status = `${num(r.female) ? 'F' : 'M'}${num(married) ? 'm' : 's'}`;
        return { ...r, status, st_Mm: Number(status === 'Mm'), st_Fm: Number(status === 'Fm'), st_Fs: Number(status === 'Fs'), Fs_educ: Number(status === 'Fs') * num(r.educ) };
      });
      const { project, bridge, view, states, builtFrom } = await estimated(csv, 'female', 'lwage', ['female', 'st_Mm', 'st_Fm', 'Fs_educ', 'educ']);
      expect(await builtFrom(['female'])).toEqual(['status', 'st_Mm', 'st_Fm', 'st_Fs', 'Fs_educ']);
      expect(states).toEqual({ const: 'shown', female: 'hidden', st_Mm: 'hidden', st_Fm: 'hidden', Fs_educ: 'hidden', educ: 'shown' });
      expect(view.fit.state).toBe('hidden');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['st_Mm', 'st_Fm'] })).state).toBe('withheld');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['educ'] })).state).toBe('shown');
      const revealed = await bridge.reveal('A', looked);
      expect(revealed.coefs.find((c) => c.term === 'st_Fm')).toHaveProperty('conclusion.significant');
      expect(revealed.fit.state).toBe('shown');
    });

    it('shows an occupation only men hold and its siblings, and the other regions beside a region column', async () => {
      let men = 0;
      const occupation = (r: Row, i: number) => (!num(r.female) && men++ % 5 === 0 ? 'occZ' : `occ${String(i % 3)}`);
      const csv = wage1((r, i) => {
        const occ = occupation(r, i);
        return { ...r, occ, occ1: Number(occ === 'occ1'), occ2: Number(occ === 'occ2'), occZ: Number(occ === 'occZ') };
      });
      const byOccupation = await estimated(csv, 'female', 'lwage', ['female', 'occ1', 'occ2', 'occZ', 'educ']);
      expect(byOccupation.states).toEqual({ const: 'shown', female: 'hidden', occ1: 'shown', occ2: 'shown', occZ: 'shown', educ: 'shown' });
      expect(await byOccupation.builtFrom(['female'])).toEqual([]);
      const region = (r: Row) => (num(r.south) ? 'south' : num(r.west) ? 'west' : num(r.northcen) ? 'northcen' : 'east');
      const byRegion = await estimated(wage1((r) => ({ ...r, region: region(r) })), 'south', 'lwage', ['south', 'west', 'northcen', 'educ']);
      expect(byRegion.states).toEqual({ const: 'shown', south: 'hidden', west: 'shown', northcen: 'shown', educ: 'shown' });
      expect(await byRegion.builtFrom(['south'])).toEqual([]);
    });

    it('shows every control beside a column present on 2 rows, which fits any line there', async () => {
      const csv = wage1((r, i) => ({ ...r, sparse: i === 3 ? 7.5 : i === 100 ? 1.25 : '' }));
      const { states, builtFrom } = await estimated(csv, 'educ', 'lwage', ['educ', 'exper', 'tenure', 'female']);
      expect(states).toEqual({ const: 'shown', educ: 'hidden', exper: 'shown', tenure: 'shown', female: 'shown' });
      expect(await builtFrom(['educ'])).toEqual([]);
    });

    it('shows west beside three regions when south is the focus, and occupations one sex holds beside a mixed one', async () => {
      const region = (r: Row) => (num(r.south) ? 'S' : num(r.west) ? 'W' : 'N');
      const byRegion = await estimated(wage1(({ northcen: _, ...r }) => ({ ...r, region: region(r), reg_N: Number(region(r) === 'N') })), 'south', 'lwage', ['south', 'west', 'educ']);
      expect(byRegion.states).toEqual({ const: 'shown', south: 'hidden', west: 'shown', educ: 'shown' });
      expect(await byRegion.builtFrom(['south'])).toEqual([]);
      const occupation = (r: Row, i: number) => (num(r.female) ? (i % 5 < 2 ? 'nurse' : 'clerk') : i % 2 ? 'clerk' : 'miner');
      const csv = wage1((r, i) => ({ ...r, nurse: Number(occupation(r, i) === 'nurse'), clerk: Number(occupation(r, i) === 'clerk'), miner: Number(occupation(r, i) === 'miner') }));
      const byOccupation = await estimated(csv, 'female', 'lwage', ['female', 'nurse', 'miner', 'educ']);
      expect(byOccupation.states).toEqual({ const: 'shown', female: 'hidden', nurse: 'shown', miner: 'shown', educ: 'shown' });
      expect(await byOccupation.builtFrom(['female'])).toEqual([]);
    });

    it('hides the focus’s square at a tenth rounded to whole numbers, and shows a control’s', async () => {
      const csv = wage1((r) => ({ ...r, esq10: Math.round(num(r.expersq) / 10), tsq10: Math.round(num(r.tenursq) / 10) }));
      const { states, view } = await estimated(csv, 'exper', 'lwage', ['exper', 'esq10', 'tenure', 'tsq10', 'educ']);
      expect(states).toEqual({ const: 'shown', exper: 'hidden', esq10: 'hidden', tenure: 'shown', tsq10: 'shown', educ: 'shown' });
      expect(view.coefs.find((c) => c.term === 'esq10')).not.toHaveProperty('estimate');
    });

    it('hides round(12 × wage) and a 60-category column that splits sex, and shows a control rounded at 2.5 times', async () => {
      const csv = wage1((r, i) => ({ ...r, w12: Math.round(12 * num(r.wage)), e25: Math.round(2.5 * num(r.educ)), cell: `${num(r.female) ? 'F' : 'M'}${String(i % 30)}` }));
      const { states, builtFrom } = await estimated(csv, 'wage', 'educ', ['wage', 'w12', 'e25', 'exper']);
      expect(states).toEqual({ const: 'shown', wage: 'hidden', w12: 'hidden', e25: 'shown', exper: 'shown' });
      expect(await builtFrom(['female'])).toEqual(['cell']);
    });

    it('hides a product with the 65th of 70 number columns', async () => {
      let seed = 7;
      const draw = () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648).toFixed(3);
      const rows = Array.from({ length: 300 }, () => {
        const row: Row = Object.fromEntries(Array.from({ length: 70 }, (_, i) => [`x${String(i)}`, Number(draw())]));
        return { ...row, y: Number(draw()), x0_x64: num(row.x0) * num(row.x64) };
      });
      const { states } = await estimated(csvOf(rows), 'x0', 'y', ['x0', 'x64', 'x0_x64', 'x1']);
      expect(states).toMatchObject({ x0: 'hidden', x0_x64: 'hidden', x64: 'shown', x1: 'shown' });
    });

    it('hides a square of the focus filled only in the last 5 percent of rows', async () => {
      const csv = wage1((r, i) => ({ ...r, expersq: i >= 500 ? (r.expersq ?? '') : '' }));
      const { states } = await estimated(csv, 'exper', 'lwage', ['exper', 'expersq', 'educ']);
      expect(states).toMatchObject({ exper: 'hidden', expersq: 'hidden', educ: 'shown' });
    });

    it('hides what a one-to-one form of the focus is built from: exper under expersq, sales under lsales', async () => {
      expect((await estimated(wage1((r) => r), 'expersq', 'lwage', ['exper', 'expersq', 'educ'])).states).toMatchObject({ exper: 'hidden', expersq: 'hidden', educ: 'shown' });
      const { bytes } = await engineClient.request('loadSample', { name: 'ceosal1' });
      const ceo = new TextDecoder().decode(bytes);
      expect((await estimated(ceo, 'lsales', 'lsalary', ['sales', 'lsales', 'roe'])).states).toMatchObject({ sales: 'hidden', lsales: 'hidden', roe: 'shown' });
      expect((await estimated(ceo, 'sales', 'lsalary', ['sales', 'lsales', 'roe'])).states).toMatchObject({ sales: 'hidden', lsales: 'hidden', roe: 'shown' });
    });

    it('shows a control’s square, a product of two controls, a near miss of the focus’s square and a control that only correlates with it', async () => {
      const last = wage1Rows.length - 1;
      const csv = wage1((r, i) => ({ ...r, tenure_educ: num(r.tenure) * num(r.educ), near: num(r.expersq) + (i === last ? 100 : 0) }));
      const { states } = await estimated(csv, 'exper', 'lwage', ['exper', 'tenure', 'tenursq', 'tenure_educ', 'near', 'educ']);
      expect(states).toMatchObject({ exper: 'hidden', tenure: 'shown', tenursq: 'shown', tenure_educ: 'shown', near: 'shown', educ: 'shown' });
    });

    it('shows a released nested control before the lock, and keeps hiding an unreleased one and a log whose release is ignored', async () => {
      // Twenty states in ten pairs that share a minimum wage: each pair's capital code and each state's population nest in it.
      let seed = 11;
      const draw = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
      const capitals = [7, 2, 9, 4, 1, 10, 5, 3, 8, 6];
      const populations = Array.from({ length: 20 }, () => 500_000 + Math.floor(draw() * 29_500_000));
      const rows = Array.from({ length: 600 }, (_, i) => {
        const state = Math.floor(i / 30);
        const minwage = 7.25 + 0.35 * Math.floor(state / 2);
        return { minwage: minwage.toFixed(2), lminwage: Math.log(minwage).toFixed(6), pop: populations[state] ?? 0, capital: capitals[Math.floor(state / 2)] ?? 0, hours: (30 + 20 * draw()).toFixed(1) };
      });
      const regressors = ['minwage', 'lminwage', 'pop', 'capital'];
      const kept = await estimated(csvOf(rows), 'minwage', 'hours', regressors);
      expect(kept.states).toEqual({ const: 'shown', minwage: 'hidden', lminwage: 'hidden', pop: 'hidden', capital: 'hidden' });
      const { states, view, bridge, project } = await estimated(csvOf(rows), 'minwage', 'hours', regressors, ['pop', 'lminwage']);
      expect(states).toEqual({ const: 'shown', minwage: 'hidden', lminwage: 'hidden', pop: 'shown', capital: 'hidden' });
      expect(view.coefs.find((c) => c.term === 'pop')).toHaveProperty('estimate');
      expect(view.coefs.find((c) => c.term === 'capital')).not.toHaveProperty('estimate');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['pop'] })).state).toBe('shown');
      expect((await bridge.test(project, 'A', { kind: 'joint', terms: ['lminwage'] })).state).toBe('withheld');
      const asked = await engineClient.request('builtFromFocus', { key: { dataset: project.threads[0]?.dataset ?? '', pipeline: project.runs[0]?.pipelineHash ?? '', recipes: project.runs[0]?.recipeHash ?? '' }, focus: ['minwage'], released: ['pop', 'lminwage'] });
      expect(asked).toEqual({ built: ['lminwage', 'capital'], releasable: ['pop', 'capital'] });
    });

    it('answers zero rows for a Clean filter that keeps none', async () => {
      const { meta } = await engineClient.request('loadSample', { name: 'wage1' });
      const nothing = { id: 'b1', enabled: true, kind: 'filter' as const, params: { column: 'educ', op: '>' as const, value: 100 } };
      expect((await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [nothing], terms: [] })).meta.rows).toBe(0);
    });
  });

  it('reads in log points a detectable percentage too large for a number: 400 rows of a rate in [1e-6, 5e-6] under a logged outcome', async () => {
    const engineClient = client(noRestore);
    const draw = (i: number, k: number) => ((Math.sin(i * 12.9898 + k * 78.233) * 43758.5453) % 1 + 1) % 1;
    const lines = Array.from({ length: 400 }, (_, i) => `${String(1e-6 + 4e-6 * draw(i, 1))},${String(draw(i, 2))},${String(draw(i, 3))}`);
    const bytes = new TextEncoder().encode(['rate,z,lwage', ...lines].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'rates.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const result = await engineClient.request('estimate', {
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      spec: { outcome: 'lwage', regressors: ['rate', 'z'], estimator: { kind: 'ols' }, se: 'HC1' },
      smallSample: false,
      focus: 'rate',
      recipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} } },
    });
    if ('unavailable' in result.mde) throw new Error(result.mde.unavailable);
    expect(result.mde.unit).toBe('level');
    expect(Number.isFinite(Math.expm1(result.mde.value))).toBe(false);
    // t(0.975) + t(0.80) at 397 degrees of freedom, as native scipy gives them.
    expect(result.mde.value / result.mde.se).toBeCloseTo(2.80848499137, 10);
  });

  it('gives WAGEPAN’s fixed and random effects and Hausman test the native numbers, to a relative 1e-8 (P2.2)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wagepan' });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const key = { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash };
    const changing = ['expersq', 'married', 'union', 'd81', 'd82', 'd83', 'd84', 'd85', 'd86', 'd87'];
    const model = (kind: 'fe' | 're') => ({
      key,
      spec: { outcome: 'lwage', regressors: kind === 'fe' ? changing : ['educ', 'black', 'hisp', 'exper', ...changing], estimator: { kind, unit: 'nr' }, se: 'cluster' as const, clusterBy: 'nr' },
      smallSample: false,
    });
    const same = (numbers: (number | undefined)[], native: number[]) => {
      expect(numbers).toHaveLength(native.length);
      numbers.forEach((number, i) => { expect(Math.abs((number ?? NaN) / (native[i] ?? NaN) - 1)).toBeLessThan(1e-8); });
    };
    // What the engine gives natively, where pytest checks it: union's estimate, SE, classical SE and p, the overall F, R-squared and the units' share.
    const native = {
      fe: [0.08000185534923385, 0.022743100000618365, 0.01931030683420419, 0.00047181504753820183, 46.58656206998197, 0.18057756890773158, 0.5547281687248348],
      re: [0.10613442851091438, 0.020843974440570564, 0.01785385542453044, 4.894653743955244e-7, 43.64066036021443, 0.18298401492306743, 0.4610021620399626],
    };
    for (const kind of ['fe', 're'] as const) {
      const result = await engineClient.request('estimate', { ...model(kind), focus: 'union', recipes: {} });
      const union = result.coefs.find((c) => c.term === 'union');
      if (!('stat' in result.f) || !union || !('se' in union) || typeof union.classicalSe !== 'number') throw new Error('expected every SE and an overall F');
      same([union.estimate, union.se, union.classicalSe, union.p, result.f.stat, result.r2, result.panel?.unitShare], native[kind]);
      expect(result.panel).toMatchObject({ units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0 });
      const diagnosed = await engineClient.request('diagnose', { key, spec: model(kind).spec });
      expect(diagnosed.residuals).toHaveLength(4360);
    }
    const hausman = await engineClient.request('runTest', { ...model('re'), test: { kind: 'hausman', time: 'year' }, recipes: {} });
    if (!hausman.textbook || 'unavailable' in hausman.textbook) throw new Error('expected the textbook statistic');
    same([hausman.statistic, hausman.textbook.statistic], [9.955297795134998, 28.11890393241346]);
    expect(hausman).toMatchObject({ df: [3, 544], terms: ['expersq', 'married', 'union'], textbook: { df: 3 } });
  });

  it('names what fixed effects can’t hold in Example 14.4, and refuses a clustered F two workers can’t give, by kind (P2.2)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wagepan' });
    const years = ['d81', 'd82', 'd83', 'd84', 'd85', 'd86', 'd87'];
    const byUnit = { se: 'cluster' as const, clusterBy: 'nr' };
    const fixed = (regressors: string[]) => ({ outcome: 'lwage', regressors, estimator: { kind: 'fe' as const, unit: 'nr' }, ...byUnit });
    // The first two workers alone, too few to test RESET's two powers together.
    const two = { id: 'b1', enabled: true, kind: 'filter' as const, params: { column: 'nr', op: '<=' as const, value: 17 } };
    const keyOf = async (clean: CleanBlock[]) => {
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean, terms: [] });
      return { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash };
    };
    const key = await keyOf([]);
    const spec = fixed(['educ', 'black', 'hisp', 'exper', 'expersq', 'married', 'union', ...years]);
    expect(await engineClient.request('fixedEffectsTerms', { key, spec, time: 'year' })).toEqual({
      neverChange: ['educ', 'black', 'hisp'],
      collinear: [{ terms: ['exper', ...years], leaveOut: ['exper'] }],
    });
    // The standard row under pooled OLS on the same equation estimates, without what fixed effects can't hold (P2-10).
    const main = { ...spec, estimator: { kind: 'ols' as const } };
    const panel = await askPanel(engineClient, key, main, { unit: 'nr', time: 'year' });
    const inputs = { main, panel, hc3Shown: false, grouping: null, influential: [], debatable: [], builtFrom: (term: string) => new Set([term]) };
    const row = automaticRows({ ...inputs, focusTerms: new Set(['union']) }, []).find((r) => r.spec.estimator.kind === 'fe');
    if (!row) throw new Error('No fixed effects row.');
    expect(row.spec).toEqual(fixed(['expersq', 'married', 'union', ...years]));
    const { coefs } = await engineClient.request('estimate', { key, spec: row.spec, smallSample: false, focus: 'union', recipes: {} });
    expect(coefs.find((c) => c.term === 'union')?.estimate).toBeCloseTo(0.08000185534923385, 10);
    expect(rowsLeftOut({ ...inputs, focusTerms: new Set(['exper']) })).toEqual([{ estimator: 'fe', why: 'focus-held', terms: ['exper'] }]);
    // In one year alone every worker has one row, so neither panel estimator has a row, with the engine's reason.
    const year = await keyOf([{ id: 'b2', enabled: true, kind: 'filter', params: { column: 'year', op: '==', value: 1980 } }]);
    const single = await askPanel(engineClient, year, main, { unit: 'nr', time: 'year' });
    expect(rowsLeftOut({ ...inputs, panel: single, focusTerms: new Set(['union']) })).toMatchObject([
      { estimator: 'fe', why: 'refused', reason: expect.stringContaining('Every nr has one row') as string },
      { estimator: 're', why: 'refused' },
    ]);
    const model = { spec, smallSample: false };
    await expect(engineClient.request('estimate', { key, ...model, focus: 'union', recipes: {} })).rejects.toMatchObject({ failure: { kind: 'never-changes', terms: ['educ', 'black', 'hisp'] } });
    const nothing = { ...model, spec: fixed(years), test: { kind: 'hausman' as const, time: 'year' } };
    await expect(engineClient.request('runTest', { key, ...nothing, recipes: {} })).rejects.toMatchObject({ failure: { kind: 'nothing-to-compare' } });
    await expect(engineClient.request('panelShape', { key, panel: { unit: 'nr', time: 'lwage' } })).rejects.toMatchObject({ failure: { kind: 'not-a-time', column: 'lwage' } });
    // The first three workers: fixed effects estimates on them, and random effects has none to spare.
    const three = await keyOf([{ id: 'b3', enabled: true, kind: 'filter', params: { column: 'nr', op: '<=', value: 18 } }]);
    const few = { ...model, spec: fixed(['hours', 'exper']) };
    expect((await engineClient.request('estimate', { key: three, ...few, focus: 'hours', recipes: {} })).n).toBe(24);
    await expect(engineClient.request('runTest', { key: three, ...few, test: { kind: 'hausman', time: 'year' }, recipes: {} })).rejects.toMatchObject({
      failure: { kind: 'no-test', message: expect.stringContaining('nr has 3 here') as string },
    });
    const reset = { spec: { outcome: 'lwage', regressors: ['exper'], estimator: { kind: 'ols' as const }, ...byUnit }, smallSample: false, test: { kind: 'reset' as const } };
    await expect(engineClient.request('runTest', { key: await keyOf([two]), ...reset, recipes: {} })).rejects.toMatchObject({ failure: { kind: 'no-test', message: expect.stringContaining('only with more than 2 clusters') as string } });
  });

  it('starts WAGEPAN’s fixed effects run hidden after a look at pooled OLS on the same equation, until its own reveal (rule 5, P2-3)', async () => {
    const at = '2026-12-22T00:00:00.000Z';
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wagepan' });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    let project = createProject({ id: 'p', name: 'Union wages', track: 'data-first', now: at });
    project = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
    project = setPanel(project, { dataset: meta.hash, panel: { unit: 'nr', time: 'year' }, now: at }).project;
    project = newEstimand(project, { threadId: 't', text: 'Do unions raise wages?', dataset: meta.hash, now: at }).project;
    project = editEstimand(project, { threadId: 't', estimand: { text: 'Do unions raise wages?', outcome: { column: 'lwage' }, focus: { column: 'union' }, unit: 'worker', reading: 'causal', expected: null }, now: at }).project;
    const regressors = ['expersq', 'married', 'union', 'd81', 'd82', 'd83', 'd84', 'd85', 'd86', 'd87'];
    for (const [id, estimator] of [['A', { kind: 'ols' }], ['B', { kind: 'fe', unit: 'nr' }]] as const) {
      const spec = { outcome: 'lwage', regressors, estimator, se: 'cluster' as const, clusterBy: 'nr' };
      project = recordRun(project, { run: { id, threadId: 't', createdAt: at, spec, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests: [] }, clean: [], terms: [], n: meta.rows, now: at }).project;
    }
    const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
    const union = (view: RunView) => view.coefs.find((c) => c.term === 'union');
    await bridge.estimate(project, 'A');
    expect(union(await bridge.reveal('A', looked))).toHaveProperty('estimate');

    const hidden = await bridge.estimate(project, 'B');
    expect(hidden).toMatchObject({ visibility: 'hidden', estimator: 'fe', panel: { units: 545, absorbed: 545 } });
    expect(hidden.fit).toEqual({ state: 'hidden' });
    expect(hidden.panel).not.toHaveProperty('unitShare');
    expect(union(hidden)).toMatchObject({ state: 'hidden' });
    for (const field of ['estimate', 't', 'p', 'ci', 'conclusion']) expect(union(hidden)).not.toHaveProperty(field);
    expect((await bridge.test(project, 'B', { kind: 'joint', terms: ['union'] })).state).toBe('withheld');

    const shown = await bridge.reveal('B', looked);
    const coef = union(shown);
    expect(coef?.state === 'shown' && coef.estimate).toBeCloseTo(0.08000185534923385, 10);
    expect(shown.fit).toMatchObject({ state: 'shown', panel: { unitShare: expect.closeTo(0.5547281687248348, 10) as number } });
    expect((await bridge.test(project, 'B', { kind: 'joint', terms: ['union'] })).state).toBe('shown');
  });

  it('judges an instrument as it is dropped, in estimate’s own words, and counts the units that identify a test (P2.2, P2.3)', async () => {
    const engineClient = client(noRestore);
    const keyOf = async (name: 'mroz' | 'wagepan') => {
      const { meta } = await engineClient.request('loadSample', { name });
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      return { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash };
    };
    const key = await keyOf('mroz');
    const recipes = { lwage: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } };
    const recorded = [{ name: 'lwage', inputs: ['wage'] }];
    const asked = (instruments: string[]) => ({
      key,
      spec: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls' as const, endogenous: 'educ', instruments }, se: 'HC1' as const },
      recipes,
      recorded,
    });
    expect(await engineClient.request('judgeInstrument', { ...asked(['motheduc', 'fatheduc']), instrument: 'fatheduc' })).toBeNull();
    const refusal = { failure: { kind: 'bad-instrument', terms: ['wage'], message: 'wage can\'t be an instrument. lwage is the log of wage, so the first stage would show the result that waits for the lock.' } };
    await expect(engineClient.request('judgeInstrument', { ...asked(['motheduc', 'wage']), instrument: 'wage' })).rejects.toMatchObject(refusal);
    await expect(engineClient.request('estimate', { ...asked(['motheduc', 'wage']), focus: 'educ', smallSample: false })).rejects.toMatchObject(refusal);

    const panel = await keyOf('wagepan');
    const clustered = { se: 'cluster' as const, clusterBy: 'nr' };
    const counted = async (kind: 'ols' | 'fe', terms: string[], se: { se: 'classical' } | typeof clustered = clustered) => {
      const estimator = kind === 'fe' ? { kind, unit: 'nr' } : { kind };
      const spec: ModelSpec = { outcome: 'lwage', regressors: ['union', 'married', 'hours'], estimator, ...se };
      return (await engineClient.request('runTest', { key: panel, spec, smallSample: false, test: { kind: 'joint', terms }, recipes: {} })).identifyingUnits;
    };
    // Of 545 workers, 280 are ever in a union and 511 ever out of one, so 246 change; hours isn't a 0/1 term.
    expect(await counted('ols', ['union', 'hours'])).toBe(280);
    expect(await counted('fe', ['union'])).toBe(246);
    expect(await counted('fe', ['hours'])).toBeNull();
    expect(await counted('fe', ['union'], { se: 'classical' })).toBeUndefined();
  });

  it('gives MROZ’s and CARD’s 2SLS the native numbers, to a relative 1e-8, through a bridge that holds the reduced form until reveal (P2.3, P2-15, P2-16)', async () => {
    const at = '2026-12-25T00:00:00.000Z';
    const engineClient = client(noRestore);
    const card = ['exper', 'expersq', 'black', 'smsa', 'south', 'smsa66', ...[2, 3, 4, 5, 6, 7, 8, 9].map((i) => `reg66${String(i)}`)];
    // What the engine gives natively, where pytest checks it: educ's estimate, SE, classical SE and p, the overall F, the first stage's F and partial R-squared, the reduced form's F, and the overidentification and endogeneity statistics.
    const samples = [
      { name: 'mroz', controls: ['exper', 'expersq'], instruments: ['motheduc', 'fatheduc', 'huseduc'], weak: false, native: [0.08039175905502068, 0.021703300657183944, 0.02177397056521017, 0.00024017639235378597, 9.191545155403789, 106.62279716499421, 0.4257587223998478, 4.530980117408461, 1.0421329662593593, 3.21770465890383] },
      { name: 'card', controls: card, instruments: ['nearc2', 'nearc4'], weak: true, native: [0.1570593700242594, 0.052552555713074676, 0.05257824168154602, 0.0028252269144318533, 51.37350602141283, 8.318974740665146, 0.0052466977764312524, 5.284712731591651, 1.2689109340162905, 2.9611285359868367] },
    ] as const;
    for (const { name, controls, instruments, weak, native } of samples) {
      const { meta } = await engineClient.request('loadSample', { name });
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      let project = createProject({ id: 'p', name: 'Returns to education', track: 'data-first', now: at });
      project = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
      project = newEstimand(project, { threadId: 't', text: 'Does education raise wages?', dataset: meta.hash, now: at }).project;
      project = editEstimand(project, { threadId: 't', estimand: { text: 'Does education raise wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: null }, now: at }).project;
      const add = (id: string, own: string[]) => {
        const spec = { outcome: 'lwage', regressors: ['educ', ...controls], estimator: { kind: '2sls' as const, endogenous: 'educ', instruments: own }, se: 'HC1' as const };
        project = recordRun(project, { run: { id, threadId: 't', createdAt: at, spec, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests: [] }, clean: [], terms: [], n: meta.rows, now: at }).project;
      };
      add('A', [...instruments]);
      add('B', ['wage']);
      const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
      const hidden = await bridge.estimate(project, 'A');
      expect(hidden).toMatchObject({ visibility: 'hidden', fit: { state: 'hidden' }, firstStage: { weak } });
      expect(hidden).not.toHaveProperty('reducedForm');
      expect(hidden.coefs.find((c) => c.term === 'educ')).not.toHaveProperty('estimate');
      const statistic = async (kind: 'overid' | 'endogeneity') => {
        const test = await bridge.test(project, 'A', { kind });
        return 'statistic' in test ? test.statistic : NaN;
      };
      const tests = [await statistic('overid'), await statistic('endogeneity')];
      const { coefs, fit, firstStage, reducedForm } = await bridge.reveal('A', looked);
      const educ = coefs.find((c) => c.term === 'educ');
      if (educ?.state !== 'shown' || !('se' in educ) || fit.state !== 'shown' || !('stat' in fit.f)) throw new Error('expected every number');
      if (!firstStage || !('stat' in firstStage.f) || !reducedForm || !('stat' in reducedForm.f)) throw new Error('expected both Fs');
      const numbers = [educ.estimate, educ.se, educ.classicalSe, educ.p, fit.f.stat, firstStage.f.stat, firstStage.partialR2, reducedForm.f.stat, ...tests];
      numbers.forEach((number, i) => { expect(Math.abs(Number(number) / (native[i] ?? NaN) - 1)).toBeLessThan(1e-8); });
      expect(numbers).toHaveLength(native.length);
      await expect(bridge.estimate(project, 'B')).rejects.toMatchObject({ failure: { kind: 'bad-instrument', terms: ['wage'], message: expect.stringContaining('lwage is the log of wage') as string } });
    }
  });

  it('suggests WAGEPAN’s panel and describes it (P2.2)', async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wagepan' });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const key = { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash };
    const panel = await engineClient.request('suggestPanel', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv });
    expect(panel).toEqual({ unit: 'nr', time: 'year' });
    const none = { count: 0, rows: [] };
    expect(await engineClient.request('panelShape', { key, panel: panel ?? { unit: '', time: null } })).toEqual({
      units: 545,
      rowsPerUnit: [8, 8, 8],
      noUnit: none,
      periods: { count: 8, balanced: true, repeats: none, noTime: none },
    });
    expect((await engineClient.request('healthCheck', { key, panel })).repeats).toEqual({ ...none, handled: false });
    const columns = ['educ', 'union'].map((name) => ({ name, kind: 'numeric' as const }));
    const summary = await engineClient.request('summarize', { key, columns, correlate: [], scatter: [], unit: 'nr' });
    expect(summary.columns.map((c) => c.unitConstant)).toEqual([true, false]);
  });

  it('gives Check’s studentized residuals exactly in 200,000 rows beside three huge ones', async () => {
    const engineClient = client(noRestore);
    let state = 1;
    const rows = Array.from({ length: 200_000 }, (_, i) => {
      state = (state * 48271) % 2147483647;
      return { huge: i < 3 ? 1 : 0, y: (i < 3 ? 4.5e10 : 0) + (state % 1001) - 500 };
    });
    const bytes = new TextEncoder().encode(['y,huge', ...rows.map(({ y, huge }) => `${String(y)},${String(huge)}`)].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'huge.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const spec = { outcome: 'y', regressors: ['huge'], estimator: { kind: 'ols' as const }, se: 'classical' as const };
    const { studentized = [] } = await engineClient.request('diagnose', { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec });

    // The fit on one dummy is its two groups' means, and their sums are whole numbers a double holds.
    const groups = [rows.slice(3), rows.slice(0, 3)].map((group) => ({ size: group.length, mean: group.reduce((sum, { y }) => sum + y, 0) / group.length }));
    const misses = rows.map(({ y, huge }) => ({ residual: y - (groups[huge]?.mean ?? NaN), spare: 1 - 1 / (groups[huge]?.size ?? NaN) }));
    const ssr = misses.reduce((sum, { residual }) => sum + residual ** 2, 0);
    const worst = misses.reduce((most, { residual, spare }, i) => {
      const exact = residual / Math.sqrt((spare * (ssr - residual ** 2 / spare)) / (rows.length - 3));
      return Math.max(most, Math.abs((studentized[i] ?? NaN) - exact));
    }, 0);
    expect(worst).toBeLessThan(1e-6);
  });

  it('gives Check everything but the studentized residual of a row without which the model fits exactly, with the reason', async () => {
    const engineClient = client(noRestore);
    const lines = Array.from({ length: 12 }, (_, x) => `${String(2 + 3 * x + (x === 7 ? 5 : 0))},${String(x)}`);
    const meta = await engineClient.request('loadDataset', { name: 'typo.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode(['y,x', ...lines].join('\n')) });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const spec = { outcome: 'y', regressors: ['x'], estimator: { kind: 'ols' as const }, se: 'classical' as const };
    const result = await engineClient.request('diagnose', { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec });
    expect(result.studentized?.map((value) => value === null)).toEqual(lines.map((_, x) => x === 7));
    expect(result.noStudentized).toContain('Without row 8 the model fits every other row exactly, within rounding');
    expect(result.vif).toEqual([{ term: 'x', value: 1, seFactor: 1 }]);
    expect(result.influential?.rows).toContain(7);
    expect(result.cooks?.every(Number.isFinite)).toBe(true);
  });

  it('estimates a 0/1 outcome that never varies in two of four regions, its overall F left out with the reason, and refuses their joint test', async () => {
    const engineClient = client(noRestore);
    const lines = Array.from({ length: 200 }, (_, i) => `${String(i % 4 < 2 && i % 3 === 0 ? 1 : 0)},${[1, 2, 3].map((r) => String(i % 4 === r ? 1 : 0)).join(',')}`);
    const bytes = new TextEncoder().encode(['member,south,east,west', ...lines].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'regions.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const regions = ['south', 'east', 'west'];
    const asked = (se: 'classical' | 'HC1') => ({
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      spec: { outcome: 'member', regressors: regions, estimator: { kind: 'ols' as const }, se },
      smallSample: true,
    });
    const robust = await engineClient.request('estimate', { ...asked('HC1'), focus: 'west', recipes: {} });
    expect(robust.f).toMatchObject({ kind: 'too-little-variation', unavailable: expect.stringContaining('no overall F under HC1 SEs') as unknown });
    expect(robust.coefs.map((c) => c.term)).toEqual(['const', ...regions]);
    const classical = await engineClient.request('estimate', { ...asked('classical'), focus: 'west', recipes: {} });
    expect(classical.f).toMatchObject({ df: [3, 196], hc3: { kind: 'too-little-variation', unavailable: expect.stringContaining('no overall F under HC3 SEs') as unknown } });
    await expect(engineClient.request('runTest', { ...asked('HC1'), test: { kind: 'joint', terms: regions }, recipes: {} })).rejects.toThrow('vary too little for HC1 SEs');
  });

  it('estimates a 0/1 outcome that is 0 for everyone in the base region and the south as a difference of exactly 0, the south’s robust and clustered SEs left out with the reason', async () => {
    const engineClient = client(noRestore);
    const lines = Array.from({ length: 200 }, (_, i) => `${String(i % 4 > 1 && i % 3 === 0 ? 1 : 0)},${[1, 2, 3].map((r) => String(i % 4 === r ? 1 : 0)).join(',')},${String(i % 40)}`);
    const bytes = new TextEncoder().encode(['member,south,east,west,firm', ...lines].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'regions.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const asked = (se: 'classical' | 'HC1' | 'cluster') => ({
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      spec: { outcome: 'member', regressors: ['south', 'east', 'west'], estimator: { kind: 'ols' as const }, ...(se === 'cluster' ? { se, clusterBy: 'firm' } : { se }) },
      smallSample: true,
    });
    const why = (name: string) => ({ unavailable: expect.stringContaining(`There is no ${name} SE, because the outcome doesn't vary`) as unknown });
    const south = async (se: 'classical' | 'HC1' | 'cluster') => {
      const { coefs, mde } = await engineClient.request('estimate', { ...asked(se), focus: 'south', recipes: {} });
      expect(coefs.find((c) => c.term === 'east')).toHaveProperty('conclusion');
      const coef = coefs.find((c) => c.term === 'south');
      expect(coef).toMatchObject({ estimate: 0, classicalSe: expect.any(Number) as unknown });
      expect(coef).not.toHaveProperty('conclusion');
      return { coef, mde };
    };
    expect(await south('HC1')).toMatchObject({ coef: { ...why('HC1'), hc3: why('HC3') }, mde: why('HC3') });
    expect(await south('classical')).toMatchObject({ coef: { se: expect.any(Number) as unknown, hc3: why('HC3') }, mde: why('HC3') });
    expect(await south('cluster')).toMatchObject({ coef: why('clustered'), mde: why('clustered') });
    const logs = await engineClient.request('helper', {
      ...asked('HC1'),
      helper: { kind: 'logs', term: 'south' },
      recipes: { member: { kind: 'log', inputs: ['joined'], params: {} } },
    });
    expect(logs).toMatchObject({ effect: { ...why('HC1'), hc3: why('HC3') }, exact: { ...why('HC1'), hc3: why('HC3') } });
    const zero = { kind: 'linear' as const, combination: [{ term: 'south', weight: 1 }], value: 0 };
    await expect(engineClient.request('runTest', { ...asked('HC1'), test: zero, recipes: {} })).rejects.toThrow('There is no HC1 SE');
  });

  it('says nothing before the look of a square whose coefficient is 0, then gives its marginal effect and why there is no turning point (rule 5, 5.5)', async () => {
    const engineClient = client(noRestore);
    const at = '2026-12-13T00:00:00.000Z';
    // 40 rows at each x, with 25, 50 and 75 percent ones: a straight line of slope 0.25.
    const lines = Array.from({ length: 120 }, (_, i) => `${String(Math.floor(i / 3) < 10 * ((i % 3) + 1) ? 1 : 0)},${String(i % 3)}`);
    const meta = await engineClient.request('loadDataset', { name: 'shares.csv', format: 'csv', firstRow: null, saved: null, bytes: new TextEncoder().encode(['y,x', ...lines].join('\n')) });
    const terms: TermRecipe[] = [{ id: 'r1', name: 'xsq', kind: 'power', inputs: ['x'], params: { power: 2 } }];
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms });
    let project = createProject({ id: 'p', name: 'Shares', track: 'data-first', now: at });
    project = addDataset(project, { dataset: { meta, clean: [], terms, overlap: [], recipeHistory: [], panel: null }, now: at }).project;
    project = newEstimand(project, { threadId: 't', text: 'Does x raise y?', dataset: meta.hash, now: at }).project;
    project = editEstimand(project, { threadId: 't', estimand: { text: 'Does x raise y?', outcome: { column: 'y' }, focus: { column: 'x' }, unit: 'person', reading: 'causal', expected: null }, now: at }).project;
    const run = { id: 'A', threadId: 't', createdAt: at, spec: { outcome: 'y', regressors: ['x', 'xsq'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests: [] };
    project = recordRun(project, { run, clean: [], terms, n: 120, now: at }).project;
    const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
    const square = { kind: 'quadratic', term: 'x', square: 'xsq' } as const;
    expect(await bridge.helper(project, 'A', square)).toStrictEqual({ state: 'withheld', kind: 'quadratic', terms: ['x', 'xsq'] });
    await bridge.reveal('A', looked);
    expect(await bridge.helper(project, 'A', square)).toEqual({
      state: 'shown',
      kind: 'quadratic',
      form: 'level',
      at: 1,
      marginal: {
        estimate: expect.closeTo(0.25, 10) as unknown,
        se: expect.any(Number) as unknown,
        t: expect.any(Number) as unknown,
        p: expect.any(Number) as unknown,
        ci: expect.any(Array) as unknown,
        hc3: expect.any(Object) as unknown,
        ownSignificant: true,
        conclusion: { significant: true, borderline: false },
      },
      turningPoint: { unavailable: 'There is no turning point, because the coefficient on xsq is 0: the effect of x is the same at every value of x.' },
    });
  });

  it('gives 10,000 rows beside three huge ones the exact F and t, and refuses the F of a copy too near to tell', async () => {
    const engineClient = client(noRestore);
    /** Rows 1 to 3 are 1.5e10 above the rest. copy is times the dummy that marks them, plus 1 in the first 1,000 rows. */
    const asked = async (times: number) => {
      let state = 1;
      const lines = Array.from({ length: 10_000 }, (_, i) => {
        state = (state * 48271) % 2147483647;
        const huge = i < 3 ? 1 : 0;
        return `${String(1.5e10 * huge + (state % 1001) - 500)},${String(huge)},${String(times * huge + (i < 1000 ? 1 : 0))}`;
      });
      const bytes = new TextEncoder().encode(['y,huge,copy', ...lines].join('\n'));
      const meta = await engineClient.request('loadDataset', { name: 'huge.csv', format: 'csv', firstRow: null, saved: null, bytes });
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      const spec = { outcome: 'y', regressors: ['huge', 'copy'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
      return { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec, smallSample: false };
    };
    const near = await asked(8);
    const { coefs } = await engineClient.request('estimate', { ...near, focus: 'copy', recipes: {} });
    const joint = async (terms: string[]) => (await engineClient.request('runTest', { ...near, test: { kind: 'joint', terms }, recipes: {} })).statistic;
    // Exact rational arithmetic on the same numbers (engine/tests/regression/exact.py) gives these. A fit that isn't
    // refined is up to 5e-6 off in Pyodide, and right natively.
    const copy = coefs.find((c) => c.term === 'copy');
    expect(Math.abs((copy && 't' in copy ? copy.t : NaN) + 1.1117553374961286)).toBeLessThan(1e-6);
    expect(Math.abs((await joint(['copy'])) - 1.2359999304511309)).toBeLessThan(1e-6);
    expect(Math.abs((await joint(['huge', 'copy'])) / 6030575527010254 - 1)).toBeLessThan(1e-6);

    await expect(engineClient.request('runTest', { ...(await asked(2 ** 20)), test: { kind: 'joint', terms: ['copy'] }, recipes: {} })).rejects.toThrow('vary too little for HC1 SEs');
  });

  it('gives 10,000 rows whose first eight vary a thousand times more the exact t and F of two near copies', async () => {
    const engineClient = client(noRestore);
    let state = 19;
    const lines = Array.from({ length: 10_000 }, (_, i) => {
      state = (state * 48271) % 2147483647;
      const loud = i < 8 ? 1 : 0;
      return `${String(((state % 1001) - 500) * (loud ? 1000 : 1))},${String(loud)},${String(loud + (i >= 8 && i < 28 ? 2 ** -21 : 0))}`;
    });
    const bytes = new TextEncoder().encode(['y,loud,copy', ...lines].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'loud.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const spec = { outcome: 'y', regressors: ['loud', 'copy'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
    const asked = { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec, smallSample: false };
    const { coefs } = await engineClient.request('estimate', { ...asked, focus: 'copy', recipes: {} });
    const joint = async (terms: string[]) => (await engineClient.request('runTest', { ...asked, test: { kind: 'joint', terms }, recipes: {} })).statistic;
    // Exact rational arithmetic on the same numbers (engine/tests/regression/exact.py) gives these.
    const copy = coefs.find((c) => c.term === 'copy');
    expect(Math.abs((copy && 't' in copy ? copy.t : NaN) - 0.4304132530009049)).toBeLessThan(1e-5);
    expect(Math.abs((await joint(['copy'])) - 0.18525556835882095)).toBeLessThan(1e-5);
    expect(Math.abs((await joint(['loud', 'copy'])) - 0.27916965814763967)).toBeLessThan(1e-5);
  });

  it('gives a slope listed before two copies 2 ** -36 apart, and RESET beside them, as exact arithmetic does', async () => {
    const engineClient = client(noRestore);
    let state = 7;
    const draw = () => {
      state = (state * 48271) % 2147483647;
      return ((state % 2049) - 1024) / 256;
    };
    const lines = Array.from({ length: 100 }, () => {
      const [first, own, apart, noise] = [draw(), draw(), draw(), draw()];
      const copied = first + own;
      return [first + copied + apart + noise / 1024, first, copied, copied + 2 ** -36 * apart].map(String).join(',');
    });
    const bytes = new TextEncoder().encode(['y,first,copied,copy', ...lines].join('\n'));
    const meta = await engineClient.request('loadDataset', { name: 'copies.csv', format: 'csv', firstRow: null, saved: null, bytes });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const spec = { outcome: 'y', regressors: ['first', 'copied', 'copy'], estimator: { kind: 'ols' as const }, se: 'classical' as const };
    const asked = { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec, smallSample: false, recipes: {} };
    const { coefs } = await engineClient.request('estimate', { ...asked, focus: 'first' });
    // Exact rational arithmetic on the same numbers (engine/tests/regression/exact.py) gives these.
    expect(Math.abs((coefs.find((c) => c.term === 'first')?.estimate ?? NaN) - 1.0001777598617683)).toBeLessThan(1e-9);
    const reset = await engineClient.request('runTest', { ...asked, test: { kind: 'reset' } });
    expect(Math.abs(reset.statistic - 0.4380430687594568)).toBeLessThan(1e-9);
    const pagan = await engineClient.request('runTest', { ...asked, test: { kind: 'breuschPagan' } });
    expect(Math.abs(pagan.statistic - 0.33605951878321183)).toBeLessThan(1e-9);
    const white = await engineClient.request('runTest', { ...asked, test: { kind: 'white' } });
    expect(Math.abs(white.statistic - 0.33718476148989157)).toBeLessThan(1e-9);
  });

  it('gives the same fit in any units, though the squares of the numbers leave the range of a double', async () => {
    const engineClient = client(noRestore);
    let state = 11;
    const draw = () => {
      state = (state * 48271) % 2147483647;
      return ((state % 2049) - 1024) / 256;
    };
    const rows = Array.from({ length: 60 }, () => {
      const [x, noise] = [draw(), draw()];
      return [x + noise, x] as const;
    });
    // Powers of two change no digit of a double.
    const fitted = async (outcome: number, regressor: number) => {
      const lines = rows.map(([y, x]) => `${String(y * 2 ** outcome)},${String(x * 2 ** regressor)}`);
      const bytes = new TextEncoder().encode(['y,x', ...lines].join('\n'));
      const meta = await engineClient.request('loadDataset', { name: 'units.csv', format: 'csv', firstRow: null, saved: null, bytes });
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      const spec = { outcome: 'y', regressors: ['x'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
      const asked = { key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash }, spec, smallSample: false, recipes: {} };
      const { r2, coefs } = await engineClient.request('estimate', { ...asked, focus: 'x' });
      const slope = coefs.find((c) => c.term === 'x');
      const white = await engineClient.request('runTest', { ...asked, test: { kind: 'white' } });
      return [r2, slope && 't' in slope ? slope.t : NaN, (slope?.estimate ?? NaN) * 2 ** (regressor - outcome), white.statistic];
    };
    const kept = await fitted(0, 0);
    expect(kept.every(Number.isFinite)).toBe(true);
    for (const [outcome, regressor] of [[-530, 0], [0, 530], [-990, -990], [990, 990]] as const) {
      const found = await fitted(outcome, regressor);
      found.forEach((value, i) => {
        expect(Math.abs((value ?? NaN) / (kept[i] ?? NaN) - 1)).toBeLessThan(1e-12);
      });
    }
  });

  describe('a recorded test the data can’t give under the small-sample rule (section 8, rule 10)', () => {
    const at = '2026-12-13T00:00:00.000Z';
    const regions = ['south', 'east', 'west'];

    /** One estimand on west with run A, the outcome on three of four regions' dummies; small: another model under 250 rows switched the rule on. */
    async function regionsProject(engineClient: EngineClient, rows: number, outcome: (i: number) => number, tests: TestRequest[]) {
      const lines = Array.from({ length: rows }, (_, i) => `${String(outcome(i))},${[1, 2, 3].map((r) => String(i % 4 === r ? 1 : 0)).join(',')}`);
      const bytes = new TextEncoder().encode([`y,${regions.join(',')}`, ...lines].join('\n'));
      const meta = await engineClient.request('loadDataset', { name: 'regions.csv', format: 'csv', firstRow: null, saved: null, bytes });
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
      let project = createProject({ id: 'p', name: 'Regions', track: 'data-first', now: at });
      project = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }).project;
      project = newEstimand(project, { threadId: 't', text: 'Does the west differ?', dataset: meta.hash, now: at }).project;
      project = editEstimand(project, { threadId: 't', estimand: { text: 'Does the west differ?', outcome: { column: 'y' }, focus: { column: 'west' }, unit: 'person', reading: 'causal', expected: null }, now: at }).project;
      const add = (to: Project, id: string, regressors: string[], n: number, tests: TestRequest[]) =>
        recordRun(to, { run: { id, threadId: 't', createdAt: at, spec: { outcome: 'y', regressors, estimator: { kind: 'ols' }, se: 'classical' }, pipelineHash, recipeHash, panel: null, columnRecipes: recipesOf(meta.columns), tests }, clean: [], terms: [], n, now: at }).project;
      const large = add(project, 'A', regions, rows, []);
      const small = add(add(project, 'A', regions, rows, tests), 'B', ['west'], 200, []);
      expect([threadOf(large, 't').smallSample, threadOf(small, 't').smallSample]).toEqual([rows < 250, true]);
      const records: RunResults[] = [];
      const bridge = new Bridge({
        engine: engineClient,
        record: (_, results) => {
          records.push(results);
          return Promise.resolve();
        },
      });
      return { large, small, bridge, records };
    }
    const reason = expect.stringMatching(/\w/) as unknown;

    it('lets a run open whose joint test HC3 can’t give: 300 rows, a 0/1 outcome that is 0 for everyone in two of four regions', async () => {
      const joint: TestRequest = { kind: 'joint', terms: regions };
      const { large, small, bridge, records } = await regionsProject(client(noRestore), 300, (i) => (i % 4 < 2 && i % 3 === 0 ? 1 : 0), [joint]);
      await bridge.estimate(large, 'A');
      await bridge.reveal('A', looked);
      expect(await bridge.test(large, 'A', joint)).toMatchObject({ state: 'shown', test: 'joint', statistic: expect.any(Number) as unknown });
      expect(await bridge.estimate(small, 'A')).toMatchObject({ runId: 'A', n: 300 });
      expect(records.at(-1)?.tests).toEqual([{ request: joint, result: { test: 'joint', unavailable: reason } }]);
      expect(await bridge.test(small, 'A', joint)).toEqual({ state: 'shown', test: 'joint', unavailable: reason, terms: regions });
    });

    it('lets a saved run open whose RESET one category’s dummies can’t give', async () => {
      const reset: TestRequest = { kind: 'reset' };
      const restore = { ...noRestore, pipeline: () => Promise.resolve({ firstRow: 2, csv: READING.csv, clean: [], terms: [] }) };
      const { small, bridge, records } = await regionsProject(client(restore), 200, (i) => Math.sin(i * 12.9898) + (i % 4), [reset]);
      bridge.open(small);
      expect(await bridge.estimate(small, 'A')).toMatchObject({ runId: 'A', n: 200 });
      expect(records.at(-1)?.tests).toEqual([{ request: reset, result: { test: 'reset', unavailable: reason } }]);
      expect(await bridge.test(small, 'A', reset)).toEqual({ state: 'shown', test: 'reset', unavailable: reason, terms: [] });
    });
  });

  it('ends a hidden test in its own words when the engine hits a fault, is stopped or crashes, and never in Python’s, which can hold its number (rule 5, section 8)', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    let end: (worker: WorkerLike, answer: () => void) => void = () => undefined;
    class EndingWorker extends InProcessWorker {
      override postMessage(message: unknown): void {
        const answer = () => { super.postMessage(message); };
        if (requestEnvelope.parse(message).type === 'runTest') end(this, answer);
        else answer();
      }
    }
    const engineClient = new EngineClient({ restore: noRestore, onWait: () => undefined, spawn: () => new EndingWorker(engine) });
    const { meta } = await engineClient.request('loadSample', { name: 'ceosal1' });
    const project = await ceoProject(engineClient, meta);
    const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
    await bridge.estimate(project, 'A');
    const failure = () => bridge.test(project, 'A', { kind: 'joint', terms: ['sales', 'roe'] }).then(
      (view) => view,
      (error: unknown) => (error as EngineError).failure,
    );

    py.runPython(`
from ceteris_engine.regression import refine
answered = refine.run_test
def broken(*args, **kwargs):
    raise ValueError(f"no root near {answered(*args, **kwargs)}")
refine.run_test = broken
`);
    try {
      end = (_, answer) => { answer(); };
      expect(await failure()).toEqual({ kind: 'internal', message: 'The engine couldn’t finish this, so there is no answer. The fault is in the app, not in your data, and your work is kept.' });
    } finally {
      py.runPython('refine.run_test = answered');
    }
    const detail = JSON.stringify(logged.mock.calls);
    expect(detail).toContain('ValueError');
    expect(detail).toContain('in broken');
    expect(detail).not.toMatch(/no root near|statistic|\d\.\d{3}/);

    end = () => { engineClient.cancel(); };
    expect(await failure()).toMatchObject({ kind: 'cancelled', message: expect.stringContaining('You stopped this before the engine answered.') as unknown });
    end = (worker) => { worker.onerror?.({} as ErrorEvent); };
    expect(await failure()).toMatchObject({ kind: 'stopped', message: expect.stringContaining('The engine stopped before it could answer.') as unknown });

    end = (_, answer) => { answer(); };
    expect(await failure()).toEqual({ state: 'withheld', test: 'joint', terms: ['sales', 'roe'] });
  });

  it('answers a request the engine can’t take with a typed error', async () => {
    const replies: unknown[] = [];
    await engine.handle({ id: '9', type: 'rows', payload: { key: {}, offset: 0, limit: 5 } }, (text) => replies.push(JSON.parse(text)));
    expect(replies).toHaveLength(1);
    expect(replies[0]).toMatchObject({ id: '9', ok: false, error: { kind: 'bad-request' } });
  });

  it('gets back what a restarted worker lost, through the project’s restore callbacks', async () => {
    py.runPython('from ceteris_engine import protocol; protocol._datasets.clear(); protocol._frames.clear()');
    const dataset = vi.fn(() => Promise.resolve({ type: 'loadDataset' as const, payload: { name: 'wage.csv', format: 'csv' as const, firstRow: null, saved: null, bytes: csv } }));
    const pipeline = vi.fn(() => Promise.resolve({ firstRow: 2, csv: READING.csv, clean: [], terms: [] }));
    const engineClient = client({ dataset, pipeline });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: csvHash, firstRow: 2, csv: READING.csv, clean: [], terms: [] });
    expect(dataset).toHaveBeenCalledTimes(1);
    py.runPython('from ceteris_engine import protocol; protocol._datasets.clear(); protocol._frames.clear()');
    const report = await engineClient.request('healthCheck', { key: { dataset: csvHash, pipeline: pipelineHash, recipes: recipeHash }, panel: null });
    expect(report).toEqual({ missing: [], codes: [], duplicates: { count: 1, rows: [2], handled: false }, constant: [], created: [], repeats: { count: 0, rows: [], handled: false } });
    expect(dataset).toHaveBeenCalledWith(csvHash);
    expect(pipeline).toHaveBeenCalledWith({ dataset: csvHash, pipeline: pipelineHash, recipes: recipeHash });
  });

  it('never answers for a file as another project reads it: the client sends it again with its own first data row (5.1)', async () => {
    const bytes = new TextEncoder().encode('Table 1,\nwage,educ\n3.1,11\n4,12\n');
    const reads = (firstRow: number) =>
      client({
        dataset: () => Promise.resolve({ type: 'loadDataset', payload: { name: 't.csv', format: 'csv', firstRow, saved: null, bytes } }),
        pipeline: () => Promise.resolve({ firstRow, csv: READING.csv, clean: [], terms: [] }),
      });
    const [titled, plain] = [reads(3), reads(2)];
    const { hash } = await titled.request('loadDataset', { name: 't.csv', format: 'csv', firstRow: 3, saved: null, bytes });
    const frame = async (engineClient: typeof titled, firstRow: number) => {
      const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: hash, firstRow, csv: READING.csv, clean: [], terms: [] });
      return { dataset: hash, pipeline: pipelineHash, recipes: recipeHash };
    };
    const rows = async (engineClient: typeof titled, key: Awaited<ReturnType<typeof frame>>) => (await engineClient.request('rows', { key, offset: 0, limit: 5 })).values;
    const mine = await frame(titled, 3);
    const theirs = await frame(plain, 2);
    expect(await rows(plain, theirs)).toEqual([['wage', 'educ'], ['3.1', '11'], ['4', '12']]);
    expect(await rows(titled, mine)).toEqual([[3.1, 11], [4, 12]]);
  });

  it('never answers for a file as the project open before split it: a project is read as it was when it was loaded (5.1)', async () => {
    const bytes = new TextEncoder().encode('a;b,c\n1;2,3\n4;5,6\n5;7,6\n');
    const dataset = createHash('sha256').update(bytes).digest('hex');
    const split = (separator: ';' | ',', columns: string[]) => {
      const csv = { separator, encoding: 'utf-8-sig' } as const;
      const engineClient = client({
        dataset: () => Promise.resolve({ type: 'loadDataset', payload: { name: 't.csv', format: 'csv', firstRow: 2, saved: { csv, rows: 3, columns }, bytes } }),
        pipeline: () => Promise.resolve({ firstRow: 2, csv, clean: [], terms: [] }),
      });
      const bridge = new Bridge({ engine: engineClient, record: () => Promise.resolve() });
      return async () => {
        bridge.open(createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-01-01T00:00:00.000Z' }));
        const { values } = await bridge.request('rows', { key, offset: 0, limit: 1 });
        return values;
      };
    };
    const [semicolons, commas] = [split(';', ['a', 'b,c']), split(',', ['a;b', 'c'])];
    // The hashes of no steps and no terms, which every file's frame shares.
    const wage = await client(noRestore).request('loadDataset', { name: 'wage.csv', format: 'csv', firstRow: null, saved: null, bytes: csv });
    const { pipelineHash, recipeHash } = await client(noRestore).request('applyPipeline', { dataset: wage.hash, firstRow: 2, csv: wage.reading.csv, clean: [], terms: [] });
    const key = { dataset, pipeline: pipelineHash, recipes: recipeHash };
    expect(await semicolons()).toEqual([[1, '2,3']]);
    expect(await commas()).toEqual([['1;2', 3]]);
    expect(await semicolons()).toEqual([[1, '2,3']]);
  });
});

describe('a 100,000 by 50 file (criterion 2, P2-1)', () => {
  let file: ReturnType<typeof largeFile>;
  beforeAll(() => {
    file = largeFile(py);
  });

  // Three times P0.3's limits: loose enough for a busy CI machine, tight enough to catch a real slowdown.
  it.each([
    ['csv', 6],
    ['dta', 6],
    ['xlsx', 45],
  ] as const)('loads as %s within %i s', async (format, limit) => {
    const bytes = file(format);
    const started = performance.now();
    const meta = await client(noRestore).request('loadDataset', { name: `large.${format}`, format, firstRow: null, saved: null, bytes });
    const seconds = (performance.now() - started) / 1000;
    expect(meta).toMatchObject({ rows: 100_000, format });
    expect(meta.columns.map((c) => c.kind)).toEqual(expect.arrayContaining(['numeric', 'binary', 'categorical', 'text']));
    expect(meta.columns).toHaveLength(50);
    expect(seconds).toBeLessThan(limit);
  });
});

describe('an answer that did not arrive as the engine wrote it (section 8)', () => {
  type Garble = (written: Uint8Array) => Uint8Array;
  type Answer = { read: PyBuffer; getBuffer(): { data: Uint8Array; release(): void }; destroy(): void };
  // What lies where an answer is read from, given what the engine wrote; null reads it from the right place.
  let garble: Garble | null = null;
  let earlier: Uint8Array;
  // The answers and the views of them not yet let go.
  let held = 0;
  let misreading: Engine;
  beforeAll(async () => {
    const { respond } = py.pyimport('ceteris_engine.protocol') as { respond: (...asked: unknown[]) => PyBuffer };
    const { crc32 } = py.pyimport('zlib') as { crc32: (data: PyBuffer) => number };
    const modules: Record<string, unknown> = {
      builtins: py.runPython(`
import types, weakref
class Sent(bytearray):
    pass
sent = []
def new(length):
    data = Sent(length)
    sent.append(weakref.ref(data))
    return data
types.SimpleNamespace(bytearray=new)
`),
      zlib: { crc32: ({ read }: Answer) => crc32(read) },
      'ceteris_engine.protocol': {
        respond: (...asked: unknown[]): Answer => {
          const read = respond(...asked);
          held++;
          const written = new Uint8Array(read.getBuffer('u8').data);
          const data = garble?.(written.slice()) ?? written;
          if (garble) expect(data).not.toEqual(written);
          else earlier = written;
          return { read, getBuffer: () => { held++; return { data, release: () => { held--; } }; }, destroy: () => { held--; read.destroy(); } };
        },
      },
    };
    misreading = await bootEngine(Object.assign(Object.create(py) as PyodideAPI, { pyimport: (name: string) => modules[name] }));
  });

  // The last one parses, under the right id and by the schema, with a wrong number in it.
  it.each<[string, Garble]>([
    ['zeros', (written) => written.fill(0)],
    ['another object’s bytes', (written) => written.map((byte, i) => (byte * 31 + i) & 255)],
    ['nothing', () => new Uint8Array()],
    ['its own first half', (written) => written.slice(0, written.length / 2)],
    ['its own text a few bytes along', (written) => written.slice(8)],
    ['a whole answer to an earlier request', () => earlier],
    ['its own text with one other digit', (written) => {
      const at = new TextDecoder().decode(written).indexOf('"r2":0.') + 7;
      return written.with(at, written[at] === 0x39 ? 0x38 : 0x39);
    }],
  ])('is never read when what is read is %s: the request says so and can be asked again', async (_, found) => {
    const engineClient = new EngineClient({ restore: noRestore, onWait: () => undefined, spawn: () => new InProcessWorker(misreading) });
    garble = null;
    const { meta } = await engineClient.request('loadSample', { name: 'ceosal1' });
    const project = await ceoProject(engineClient, meta);
    const record = vi.fn(() => Promise.resolve());
    const bridge = new Bridge({ engine: engineClient, record });
    garble = found;
    await expect(bridge.estimate(project, 'A')).rejects.toMatchObject({ failure: { kind: 'stopped', message: expect.stringContaining('Try again') as unknown } });
    expect(record).not.toHaveBeenCalled();
    garble = null;
    expect(await bridge.estimate(project, 'A')).toMatchObject({ n: 209 });
    expect(held).toBe(0);
  });

  /** One of every request the engine takes, each of which it answers without an error. */
  const every: { [T in RequestType]: (asked: Asked) => Payload<T> } = {
    init: () => ({}),
    loadDataset: () => ({ name: 'wage.csv', format: 'csv', firstRow: null, saved: null, bytes: csv }),
    loadSample: () => ({ name: 'wagepan' }),
    compareRows: ({ key: { dataset } }) => ({ a: { dataset, firstRow: 2, csv: READING.csv }, b: { dataset, firstRow: 2, csv: READING.csv } }),
    applyPipeline: ({ key: { dataset } }) => ({ dataset, firstRow: 2, csv: READING.csv, clean: [], terms: [] }),
    suggestPanel: ({ key: { dataset } }) => ({ dataset, firstRow: 2, csv: READING.csv }),
    panelShape: ({ key }) => ({ key, panel: { unit: 'nr', time: 'year' } }),
    fixedEffectsTerms: ({ key, fixed }) => ({ key, spec: fixed, time: 'year' }),
    healthCheck: ({ key }) => ({ key, panel: { unit: 'nr', time: 'year' } }),
    rows: ({ key }) => ({ key, offset: 0, limit: 5 }),
    summarize: ({ key }) => ({ key, columns: [{ name: 'lwage', kind: 'numeric' }], correlate: ['lwage', 'exper'], scatter: [['exper', 'lwage']] }),
    builtFromFocus: ({ key }) => ({ key, focus: ['exper'], released: [] }),
    judgeInstrument: ({ key, twoStage }) => ({ key, spec: twoStage, instrument: 'educ', recipes: {}, recorded: [] }),
    estimate: ({ key, fixed }) => ({ key, spec: fixed, smallSample: false, focus: 'union', recipes: {} }),
    runTest: ({ key, fixed }) => ({ key, spec: fixed, smallSample: false, test: { kind: 'joint', terms: ['married'] }, recipes: {} }),
    helper: ({ key, fixed }) => ({ key, spec: fixed, smallSample: false, helper: { kind: 'logs', term: 'union' }, recipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} } } }),
    diagnose: ({ key, fixed }) => ({ key, spec: fixed }),
    exportPython: ({ project }) => ({ project }),
    exportStata: ({ project }) => ({ project }),
    // Last, since the requests before it ask for frames.
    forgetFrames: () => ({}),
  };
  type Asked = { key: FrameKey; fixed: ModelSpec; twoStage: ModelSpec; project: Project };
  let asked: Asked;
  beforeAll(async () => {
    const engineClient = client(noRestore);
    const { meta } = await engineClient.request('loadSample', { name: 'wagepan' });
    const { pipelineHash, recipeHash } = await engineClient.request('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
    const model = { outcome: 'lwage', regressors: ['union', 'married'], se: 'cluster', clusterBy: 'nr' } as const;
    asked = {
      key: { dataset: meta.hash, pipeline: pipelineHash, recipes: recipeHash },
      fixed: { ...model, regressors: [...model.regressors], estimator: { kind: 'fe', unit: 'nr' } },
      twoStage: { ...model, regressors: [...model.regressors], estimator: { kind: '2sls', endogenous: 'union', instruments: ['educ'] } },
      project: await ceoProject(engineClient, (await engineClient.request('loadSample', { name: 'ceosal1' })).meta),
    };
  });
  it.each(Object.keys(every) as RequestType[])('is never read when it answers %s, which says so and can be asked again', async (type) => {
    const engineClient = new EngineClient({ restore: noRestore, onWait: () => undefined, spawn: () => new InProcessWorker(misreading) });
    const ask = () => engineClient.request(type, every[type](asked));
    // A space for the brace that ends it, and a brace after it: the same answer to a reader of JSON.
    garble = (written) => new Uint8Array([...written.slice(0, -1), 0x20, 0x7d]);
    await expect(ask()).rejects.toMatchObject({ failure: { kind: 'stopped', message: expect.stringContaining('Try again') as unknown } });
    garble = null;
    await expect(ask()).resolves.toBeDefined();
  });

  it('is not blamed on the file it is about', async () => {
    const engineClient = new EngineClient({ restore: noRestore, onWait: () => undefined, spawn: () => new InProcessWorker(misreading) });
    garble = (written) => written.fill(0);
    await expect(engineClient.request('loadDataset', { name: 'wage.csv', format: 'csv', firstRow: null, saved: null, bytes: csv })).rejects.toMatchObject({
      failure: { kind: 'stopped', message: expect.stringContaining('Try again') as unknown },
    });
  });

  it('leaves no copy of the file it is about in the engine’s memory', async () => {
    garble = null;
    await misreading.handle({ id: '1', type: 'loadDataset', payload: { name: 'wage.csv', format: 'csv', firstRow: null, saved: null, bytes: csv } }, () => undefined);
    expect(py.runPython('sent[-1]() is None')).toBe(true);
  });
});

describe('above 2 GB of the engine’s memory (section 8)', () => {
  // The heap grows past 2 GB without a byte of it being written, so this costs address space and next to no memory.
  let requested: RequestEnvelope[];
  const below: string[] = [];
  beforeAll(async () => {
    requested = await panelAndInstrumentRequests();
    for (const envelope of requested) below.push(await answered(engine, envelope));
    py.runPython(`
import numpy
high = [numpy.empty(2**30, dtype=numpy.uint8), numpy.empty(2**30, dtype=numpy.uint8)]
while id(high[-1]) < 2**31:
    high.append(bytes(2**20))
`);
  });
  afterAll(() => {
    py.runPython('del high');
  });

  it('an answer reaches the client as the engine wrote it', async () => {
    const name = 'a'.repeat(2 ** 21);
    expect(py.runPython('id("b" * 2**21) >= 2**31')).toBe(true);
    const asked = client(noRestore).request('loadDataset', { name, format: 'dta', firstRow: null, saved: null, bytes: new Uint8Array([1]) });
    const { kind, message } = await asked.then(() => { throw new Error('one byte is no file'); }, (error: unknown) => (error as EngineError).failure);
    expect({ kind, names: message.startsWith(`${name} can't be read`) }).toEqual({ kind: 'unreadable-file', names: true });
  });

  it('every panel and instrument request is answered as it is below', async () => {
    // A short answer finds room below 2 GB, so each is written long, with spaces that JSON ignores.
    py.runPython(`
from ceteris_engine import protocol
dumps, lowest = protocol._dumps, 2**32
def long(value):
    global lowest
    answer = dumps(value) + b' ' * 2**21
    lowest = min(lowest, id(answer))
    return answer
protocol._dumps = long
`);
    const above: string[] = [];
    try {
      for (const envelope of requested) above.push((await answered(engine, envelope)).trimEnd());
    } finally {
      py.runPython('protocol._dumps = dumps');
    }
    expect(py.runPython('lowest >= 2**31')).toBe(true);
    expect(above).toEqual(below);
  });

  it('a file reaches the engine as it was sent', async () => {
    const bytes = new TextEncoder().encode(`a,b\n${'1,2\n'.repeat(2 ** 19)}`);
    expect(py.runPython('id(bytes(2**21)) >= 2**31')).toBe(true);
    const meta = await client(noRestore).request('loadDataset', { name: 'two.csv', format: 'csv', firstRow: null, saved: null, bytes }).catch((error: unknown) => (error as EngineError).failure);
    expect(meta).toMatchObject({ rows: 2 ** 19, hash: createHash('sha256').update(bytes).digest('hex') });
  });
});
