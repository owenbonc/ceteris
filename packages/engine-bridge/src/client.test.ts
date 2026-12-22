import type { RequestEnvelope } from '@ceteris/contracts/engine';
import { describe, expect, it, vi } from 'vitest';
import { EngineClient, EngineError, type Restore, type WorkerLike } from './client';

const hash = (c: string) => c.repeat(64);
const key = { dataset: hash('a'), pipeline: hash('b'), recipes: hash('c') };
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const health = { missing: [], codes: [], duplicates: { count: 0, rows: [], handled: false }, constant: [], created: [], repeats: { count: 0, rows: [], handled: false } };

type Answer = (request: RequestEnvelope) => unknown;

/** A worker whose engine is a function of each request; requests it doesn't answer at once wait in `held`. */
class FakeWorker implements WorkerLike {
  onmessage: WorkerLike['onmessage'] = null;
  onerror: WorkerLike['onerror'] = null;
  terminated = false;
  readonly sent: RequestEnvelope[] = [];
  readonly held: RequestEnvelope[] = [];
  constructor(private readonly answer: Answer | null) {}

  postMessage(message: unknown): void {
    const request = message as RequestEnvelope;
    this.sent.push(request);
    if (this.answer) queueMicrotask(() => { this.reply(this.answer?.(request)); });
    else this.held.push(request);
  }

  reply(response: unknown): void {
    this.onmessage?.(new MessageEvent('message', { data: JSON.stringify(response) }));
  }

  terminate(): void {
    this.terminated = true;
  }
}

const restoreNothing: Restore = {
  dataset: () => Promise.reject(new Error('no dataset to restore')),
  pipeline: () => Promise.reject(new Error('no pipeline to restore')),
};

function client(answer: Answer | null, restore = restoreNothing) {
  const workers: FakeWorker[] = [];
  const engine = new EngineClient({
    restore,
    spawn: () => {
      const worker = new FakeWorker(answer);
      workers.push(worker);
      return worker;
    },
  });
  return { engine, workers };
}

const ok = (request: RequestEnvelope, result: unknown) => ({ id: request.id, ok: true, result });
const fail = (request: RequestEnvelope, kind: string) => ({ id: request.id, ok: false, error: { kind, message: `${kind} happened` } });

describe('EngineClient', () => {
  it('matches each response to its request by id, whatever order they come back in', async () => {
    const { engine, workers } = client(null);
    const init = engine.request('init', {});
    const check = engine.request('healthCheck', { key, panel: null });
    const [first, second] = workers[0]?.held ?? [];
    if (!first || !second) throw new Error('both requests should be sent');
    workers[0]?.reply(ok(second, health));
    workers[0]?.reply(ok(first, { versions, loadMs: 2900 }));
    expect(await init).toEqual({ versions, loadMs: 2900 });
    expect(await check).toEqual(health);
  });

  it('turns an engine error into a typed EngineError with its message', async () => {
    const { engine } = client((request) => ({ ...fail(request, 'collinear'), error: { kind: 'collinear', message: 'educ and educ2 move together.', terms: ['educ', 'educ2'] } }));
    const error: unknown = await engine.request('healthCheck', { key, panel: null }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).failure).toEqual({ kind: 'collinear', message: 'educ and educ2 move together.', terms: ['educ', 'educ2'] });
  });

  it('rejects a result that breaks its contract instead of passing it on', async () => {
    const { engine } = client((request) => ok(request, { ...health, duplicates: -1 }));
    await expect(engine.request('healthCheck', { key, panel: null })).rejects.toMatchObject({ failure: { kind: 'internal' } });
  });

  it('refuses a malformed payload before it reaches the engine', async () => {
    const { engine, workers } = client((request) => ok(request, health));
    await expect(engine.request('healthCheck', { key: { ...key, dataset: 'wage1' }, panel: null })).rejects.toThrow();
    expect(workers.flatMap((w) => w.sent)).toEqual([]);
  });

  it('cancels by restarting the worker: pending requests fail as cancelled and the next one gets a new worker', async () => {
    const { engine, workers } = client(null);
    const pending = engine.request('healthCheck', { key, panel: null });
    engine.cancel();
    await expect(pending).rejects.toMatchObject({ failure: { kind: 'cancelled' } });
    expect(workers[0]?.terminated).toBe(true);
    void engine.request('init', {});
    expect(workers).toHaveLength(2);
    expect(workers[1]?.sent.map((r) => r.type)).toEqual(['init']);
  });

  it('fails pending requests when the worker dies, and starts a new one for the next', async () => {
    const { engine, workers } = client(null);
    const pending = engine.request('healthCheck', { key, panel: null });
    workers[0]?.onerror?.({ message: 'out of memory' } as ErrorEvent);
    await expect(pending).rejects.toMatchObject({ failure: { kind: 'internal', message: 'The engine stopped: out of memory' } });
    void engine.request('init', {});
    expect(workers).toHaveLength(2);
  });

  it('re-sends a lost dataset and then its pipeline from the project, and retries', async () => {
    const held = { dataset: false, pipeline: false };
    const answer: Answer = (request) => {
      if (request.type === 'loadDataset') {
        held.dataset = true;
        return ok(request, { name: 'wage1.csv', format: 'csv', rows: 3, hash: hash('a'), columns: [] });
      }
      if (request.type === 'applyPipeline') {
        held.pipeline = held.dataset;
        return ok(request, { meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash: hash('a'), columns: [] }, pipelineHash: hash('b'), recipeHash: hash('c'), effects: [], warnings: [] });
      }
      if (!held.dataset) return fail(request, 'missing-dataset');
      if (!held.pipeline) return fail(request, 'missing-pipeline');
      return ok(request, health);
    };
    const dataset = vi.fn(() => Promise.resolve({ type: 'loadDataset' as const, payload: { name: 'wage1.csv', format: 'csv' as const, bytes: new Uint8Array([1]) } }));
    const pipeline = vi.fn(() => Promise.resolve({ clean: [], terms: [] }));
    const { engine, workers } = client(answer, { dataset, pipeline });
    expect(await engine.request('healthCheck', { key, panel: null })).toEqual(health);
    expect(dataset).toHaveBeenCalledWith(hash('a'));
    expect(pipeline).toHaveBeenCalledWith(key);
    expect(workers[0]?.sent.map((r) => r.type)).toEqual(['healthCheck', 'loadDataset', 'healthCheck', 'applyPipeline', 'healthCheck']);
  });

  it('gives up when the engine still lacks the dataset after one re-send', async () => {
    const restore: Restore = { ...restoreNothing, dataset: () => Promise.resolve({ type: 'loadSample', payload: { name: 'wage1' } }) };
    const { engine, workers } = client((request) => (request.type === 'loadSample' ? ok(request, { meta: { name: 'WAGE1', format: 'sample', rows: 526, hash: hash('d'), columns: [] }, bytes: 'AQ==' }) : fail(request, 'missing-dataset')), restore);
    await expect(engine.request('healthCheck', { key, panel: null })).rejects.toMatchObject({ failure: { kind: 'missing-dataset' } });
    expect(workers[0]?.sent.map((r) => r.type)).toEqual(['healthCheck', 'loadSample', 'healthCheck']);
  });
});
