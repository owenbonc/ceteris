import { READING } from '@ceteris/contracts/reading.test-util';
import type { FrameKey } from '@ceteris/contracts';
import type { RequestEnvelope } from '@ceteris/contracts/engine';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { EngineClient, EngineError, type Restore, type Waiting, type WorkerLike } from './client';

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
  const waits: Waiting[] = [];
  const engine = new EngineClient({
    restore,
    onWait: (waiting) => waits.push(waiting),
    spawn: () => {
      const worker = new FakeWorker(answer);
      workers.push(worker);
      return worker;
    },
  });
  return { engine, workers, waits };
}

const ok = (request: RequestEnvelope, result: unknown) => ({ id: request.id, ok: true, result });
const fail = (request: RequestEnvelope, kind: string) => ({ id: request.id, ok: false, error: { kind, message: `${kind} happened` } });

/** How each request has ended by now: its failure, or 'waiting', so one left unanswered fails an assertion rather than a timeout. */
async function outcomes(requests: Promise<unknown>[]): Promise<unknown[]> {
  const ended: unknown[] = requests.map(() => 'waiting');
  requests.forEach((request, i) => {
    request.then(
      (result) => { ended[i] = result; },
      (error: unknown) => { ended[i] = (error as EngineError).failure; },
    );
  });
  await new Promise((resolve) => { setImmediate(resolve); });
  return ended;
}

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

  it('tells the user in plain words that an answer broke its contract, and the console what broke, never a value', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engine } = client((request) => ok(request, { ...health, duplicates: -61.25, constant: 'wage' }));
    const error: unknown = await engine.request('healthCheck', { key, panel: null }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(EngineError);
    expect((error as EngineError).failure).toEqual({
      kind: 'internal',
      message: 'Ceteris couldn’t read the engine’s answer, so it shows none. The fault is in the app, not in your data, and your work is kept.',
    });
    const detail = JSON.stringify(logged.mock.calls);
    expect(detail).toContain('healthCheck');
    expect(detail).toContain('duplicates');
    expect(detail).not.toContain('61.25');
  });

  it('tells the user in plain words that the engine hit a fault of its own, and only the console which', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const fault = 'ZeroDivisionError\n  File "refine.py", line 88, in restriction_test\n';
    const { engine, workers } = client((request) => ({ id: request.id, ok: false, error: { kind: 'internal', fault } }));
    expect(await outcomes([engine.request('healthCheck', { key, panel: null })])).toEqual([
      { kind: 'internal', message: 'The engine couldn’t finish this, so there is no answer. The fault is in the app, not in your data, and your work is kept.' },
    ]);
    expect(logged.mock.lastCall?.join(' ')).toContain('healthCheck');
    expect(logged.mock.lastCall?.join(' ')).toContain(fault);
    expect(workers.map((w) => w.terminated)).toEqual([false]);
  });

  it('takes no words of the engine’s own about a fault: an answer that carries some breaks its contract, and neither the user nor the console gets them', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engine } = client((request) => ({ id: request.id, ok: false, error: { kind: 'internal', fault: 'ValueError', message: 'no root near 61.25' } }));
    expect(await outcomes([engine.request('healthCheck', { key, panel: null })])).toEqual([
      { kind: 'stopped', message: 'Ceteris couldn’t read the engine’s answer, so it shows none. Try again, or leave this step and come back: the engine starts afresh. The fault is in the app, not in your data, and your work is kept.' },
    ]);
    expect(JSON.stringify(logged.mock.calls)).not.toContain('61.25');
  });

  it('refuses a malformed payload before it reaches the engine, in plain words', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engine, workers } = client((request) => ok(request, health));
    await expect(engine.request('healthCheck', { key: { ...key, dataset: '61.25' }, panel: null })).rejects.toMatchObject({
      failure: { kind: 'internal', message: 'Ceteris couldn’t put this to the engine, so there is no answer. The fault is in the app, not in your data, and your work is kept.' },
    });
    expect(JSON.stringify(logged.mock.calls)).toContain('dataset');
    expect(JSON.stringify(logged.mock.calls)).not.toContain('61.25');
    expect(workers.flatMap((w) => w.sent)).toEqual([]);
  });

  it('names what broke by the message’s own fields, never by a column, which in a CSV without a header row is a value', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logged.mockClear();
    const spec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
    const estimate = { key, spec, smallSample: false, focus: 'educ', recipes: {} };
    const answers: Record<string, unknown>[] = [
      { rowsLost: { 'Ana Secret': -1 }, mde: { value: 1, se: 'x', unit: 'level', at: { 'Ana Secret': 'much' } } },
      { 'Ana Secret': 1 },
    ];
    for (const answer of answers) {
      const { engine } = client((request) => ok(request, answer));
      await expect(engine.request('estimate', estimate)).rejects.toThrow('couldn’t read');
    }
    const { engine } = client(null);
    const inputs = [1] as unknown as [string];
    await expect(engine.request('estimate', { ...estimate, recipes: { 'Ana Secret': { kind: 'log', inputs, params: {} } } })).rejects.toThrow('couldn’t put');
    const detail = JSON.stringify(logged.mock.calls);
    expect(detail).not.toContain('Ana Secret');
    expect(detail).toContain('rowsLost.*');
    expect(detail).toContain('mde.at.*');
    expect(detail).toContain('recipes.*.inputs.0');
    expect(detail).toContain('unrecognized_keys');
  });

  it('keeps why a file can’t be read for the console, and tells the user the engine’s words', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    logged.mockClear();
    const message = 'wages.csv can\'t be read as a CSV file.';
    const { engine } = client((request) => ({ id: request.id, ok: false, error: { kind: 'unreadable-file', message, fault: 'ParserError\n  File "io.py", line 50' } }));
    const refused = engine.request('loadDataset', { name: 'wages.csv', format: 'csv', firstRow: null, saved: null, bytes: new Uint8Array([1]) });
    expect(await outcomes([refused])).toEqual([{ kind: 'unreadable-file', message }]);
    expect(logged.mock.calls).toHaveLength(1);
    const { engine: other } = client((request) => fail(request, 'unreadable-file'));
    await expect(other.request('loadDataset', { name: 'wages.csv', format: 'csv', firstRow: null, saved: null, bytes: new Uint8Array([1]) })).rejects.toThrow('happened');
    expect(logged.mock.calls).toHaveLength(1);
    expect(logged.mock.lastCall?.join(' ')).toContain('ParserError\n  File "io.py", line 50');
  });

  it('fails every request in plain words when a message is no answer at all, and starts afresh', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engine, workers } = client(null);
    const pending = [engine.request('healthCheck', { key, panel: null }), engine.request('init', {})];
    workers[0]?.reply({ id: '1', ok: -61.25 });
    const unread = { kind: 'stopped', message: expect.stringContaining('couldn’t read the engine’s answer') as string };
    expect(await outcomes(pending)).toEqual([unread, unread]);
    expect(JSON.stringify(logged.mock.calls)).toContain('ok');
    expect(JSON.stringify(logged.mock.calls)).not.toContain('61.25');
    expect(workers).toHaveLength(1);
    void engine.request('init', {});
    expect(workers).toHaveLength(2);
  });

  it('stops by restarting the worker at once: every waiting request fails as stopped, and the next goes to the new worker', async () => {
    const { engine, workers } = client(null);
    const pending = [engine.request('healthCheck', { key, panel: null }), engine.request('init', {})];
    engine.cancel();
    const stopped = { kind: 'cancelled', message: 'You stopped this before the engine answered. To run it again, ask again, or leave this step and come back: your work is kept.' };
    expect(await outcomes(pending)).toEqual([stopped, stopped]);
    expect(workers.map((w) => w.terminated)).toEqual([true, false]);
    expect(workers[1]?.sent).toEqual([]);
    void engine.request('init', {});
    expect(workers).toHaveLength(2);
    expect(workers[1]?.sent.map((r) => r.type)).toEqual(['init']);
  });

  it('fails every waiting request in plain words when the worker dies, and starts a new one for the next', async () => {
    const { engine, workers } = client(null);
    const pending = [engine.request('healthCheck', { key, panel: null }), engine.request('init', {})];
    workers[0]?.onerror?.({ message: 'Uncaught RuntimeError: memory access out of bounds' } as ErrorEvent);
    expect(workers[0]?.terminated).toBe(true);
    const stopped = { kind: 'stopped', message: 'The engine stopped before it could answer. Try again, or leave this step and come back: it starts afresh, and your work is kept.' };
    expect(await outcomes(pending)).toEqual([stopped, stopped]);
    expect(workers).toHaveLength(1);
    void engine.request('init', {});
    expect(workers).toHaveLength(2);
  });

  it('never leaves a request waiting behind an answer to one that isn’t: every request fails, and asking again starts afresh', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { engine, workers } = client(null);
    const first = engine.request('healthCheck', { key, panel: null });
    const answered = { id: '1', ok: true, result: health };
    workers[0]?.reply({ id: 'started', ok: true, result: null });
    workers[0]?.reply(answered);
    expect(await first).toEqual(health);
    const pending = [engine.request('healthCheck', { key, panel: null }), engine.request('init', {})];
    workers[0]?.reply(answered);
    const unread = { kind: 'stopped', message: expect.stringContaining('couldn’t read the engine’s answer, so it shows none. Try again') as string };
    expect(await outcomes(pending)).toEqual([unread, unread]);
    expect(JSON.stringify(logged.mock.lastCall)).toContain('no request that waits');
    const again = engine.request('healthCheck', { key, panel: null });
    const [request] = workers[1]?.held ?? [];
    if (!request) throw new Error('the request should be sent to a new worker');
    workers[1]?.reply(ok(request, health));
    expect(await again).toEqual(health);
  });

  it('keeps its worker when a Stop comes just after the answer, with nothing waiting', async () => {
    const { engine, workers } = client((request) => ok(request, health));
    await engine.request('healthCheck', { key, panel: null });
    engine.cancel();
    expect(workers.map((w) => w.terminated)).toEqual([false]);
  });

  it('leaves the new worker alone when the old one’s last messages arrive after it', async () => {
    const { engine, workers } = client(null);
    const lost = engine.request('init', {});
    engine.cancel();
    await expect(lost).rejects.toMatchObject({ failure: { kind: 'cancelled' } });
    const pending = engine.request('healthCheck', { key, panel: null });
    workers[0]?.onerror?.({ message: 'a second failure' } as ErrorEvent);
    workers[0]?.reply('half a message');
    const [request] = workers[1]?.held ?? [];
    if (!request) throw new Error('the request should be sent');
    workers[1]?.reply(ok(request, health));
    await expect(pending).resolves.toEqual(health);
    expect(workers).toHaveLength(2);
  });

  describe('while a request waits', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('says so after 10 seconds without an answer and never ends it itself; the answer takes the word back', async () => {
      vi.useFakeTimers();
      const { engine, workers, waits } = client(null);
      const pending = engine.request('healthCheck', { key, panel: null });
      vi.advanceTimersByTime(9_999);
      expect(waits).toEqual([]);
      vi.advanceTimersByTime(1);
      expect(waits).toEqual(['starting']);
      vi.advanceTimersByTime(3_600_000);
      expect(waits).toEqual(['starting']);
      expect(workers[0]?.terminated).toBe(false);
      const [request] = workers[0]?.held ?? [];
      if (!request) throw new Error('the request should be sent');
      workers[0]?.reply(ok(request, health));
      expect(await pending).toEqual(health);
      expect(waits).toEqual(['starting', false]);
      vi.advanceTimersByTime(60_000);
      expect(waits).toEqual(['starting', false]);
    });

    it('says nothing after an answer that came sooner', () => {
      vi.useFakeTimers();
      const { engine, workers, waits } = client(null);
      void engine.request('healthCheck', { key, panel: null });
      vi.advanceTimersByTime(5_000);
      const [request] = workers[0]?.held ?? [];
      if (!request) throw new Error('the request should be sent');
      workers[0]?.reply(ok(request, health));
      vi.advanceTimersByTime(60_000);
      expect(waits).toEqual([]);
    });

    it('counts from the last answer, not from a request that joins the wait', () => {
      vi.useFakeTimers();
      const { engine, workers, waits } = client(null);
      void engine.request('init', {});
      vi.advanceTimersByTime(6_000);
      void engine.request('healthCheck', { key, panel: null });
      vi.advanceTimersByTime(4_000);
      expect(waits).toEqual(['starting']);
      const [first] = workers[0]?.held ?? [];
      if (!first) throw new Error('the request should be sent');
      workers[0]?.reply(ok(first, { versions, loadMs: 2900 }));
      expect(waits).toEqual(['starting', false]);
      vi.advanceTimersByTime(10_000);
      expect(waits).toEqual(['starting', false, 'working']);
    });

    it('says an engine that took another’s place is starting until it has started, then counts the 10 seconds afresh', () => {
      vi.useFakeTimers();
      const { engine, workers, waits } = client(null);
      const started = { id: 'started', ok: true, result: null };
      engine.request('healthCheck', { key, panel: null }).catch(() => undefined);
      workers[0]?.reply(started);
      vi.advanceTimersByTime(10_000);
      expect(waits).toEqual(['working']);
      engine.cancel();
      void engine.request('healthCheck', { key, panel: null });
      vi.advanceTimersByTime(10_000);
      expect(waits).toEqual(['working', false, 'starting']);
      workers[1]?.reply(started);
      expect(waits).toEqual(['working', false, 'starting', false]);
      vi.advanceTimersByTime(9_999);
      expect(waits).toHaveLength(4);
      vi.advanceTimersByTime(1);
      expect(waits.at(-1)).toBe('working');
    });

    it('takes the word back when the user stops it or the worker dies', async () => {
      vi.useFakeTimers();
      const { engine, workers, waits } = client(null);
      const stopped = engine.request('init', {});
      vi.advanceTimersByTime(10_000);
      engine.cancel();
      await expect(stopped).rejects.toThrow();
      expect(waits).toEqual(['starting', false]);
      const died = engine.request('init', {});
      vi.advanceTimersByTime(10_000);
      workers[1]?.onerror?.({} as ErrorEvent);
      await expect(died).rejects.toThrow();
      vi.advanceTimersByTime(60_000);
      expect(waits).toEqual(['starting', false, 'starting', false]);
    });
  });

  it('re-sends a lost dataset and then its pipeline from the project, and retries', async () => {
    const held = { dataset: false, pipeline: false };
    const answer: Answer = (request) => {
      if (request.type === 'loadDataset') {
        held.dataset = true;
        return ok(request, { name: 'wage1.csv', format: 'csv', rows: 3, hash: hash('a'), reading: READING, columns: [] });
      }
      if (request.type === 'applyPipeline') {
        held.pipeline = held.dataset;
        return ok(request, { meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash: hash('a'), reading: READING, columns: [] }, pipelineHash: hash('b'), recipeHash: hash('c'), effects: [], warnings: [] });
      }
      if (!held.dataset) return fail(request, 'missing-dataset');
      if (!held.pipeline) return fail(request, 'missing-pipeline');
      return ok(request, health);
    };
    const dataset = vi.fn(() => Promise.resolve({ type: 'loadDataset' as const, payload: { name: 'wage1.csv', format: 'csv' as const, firstRow: null, saved: null, bytes: new Uint8Array([1]) } }));
    const pipeline = vi.fn(() => Promise.resolve({ firstRow: 2, csv: READING.csv, clean: [], terms: [] }));
    const { engine, workers } = client(answer, { dataset, pipeline });
    expect(await engine.request('healthCheck', { key, panel: null })).toEqual(health);
    expect(dataset).toHaveBeenCalledWith(hash('a'));
    expect(pipeline).toHaveBeenCalledWith(key);
    expect(workers[0]?.sent.map((r) => r.type)).toEqual(['healthCheck', 'loadDataset', 'healthCheck', 'applyPipeline', 'healthCheck']);
  });

  it('re-sends both runs’ frames for a nested test, which reads the smaller run’s too', async () => {
    const against = { runId: 'S', spec: { outcome: 'y', regressors: ['x'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: hash('d'), recipeHash: hash('e') };
    const smaller = { dataset: key.dataset, pipeline: against.pipelineHash, recipes: against.recipeHash };
    const answered = { test: 'nested', statistic: 4.2, df: [1, 520], p: 0.04, reading: 'z matters at the 5 percent level.', conclusion: { significant: true, borderline: false } };
    const held = new Set<string>();
    const pipeline = vi.fn(({ pipeline: of }: FrameKey) => { held.add(of); return Promise.resolve({ firstRow: 2, csv: READING.csv, clean: [], terms: [] }); });
    const answer: Answer = (request) => {
      if (request.type === 'applyPipeline') return ok(request, { meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash: key.dataset, reading: READING, columns: [] }, pipelineHash: hash('b'), recipeHash: hash('c'), effects: [], warnings: [] });
      return [key, smaller].every((frame) => held.has(frame.pipeline)) ? ok(request, answered) : fail(request, 'missing-pipeline');
    };
    const { engine } = client(answer, { ...restoreNothing, pipeline });
    const asked = engine.request('runTest', { key, spec: { ...against.spec, regressors: ['x', 'z'] }, smallSample: false, recipes: {}, test: { kind: 'nested', against } });
    await asked.catch(() => undefined);
    expect(pipeline.mock.calls.map(([frame]) => frame)).toEqual([key, smaller]);
    expect(await outcomes([asked])).toEqual([answered]);
  });

  it('gives up when the engine still lacks the dataset after one re-send', async () => {
    const restore: Restore = { ...restoreNothing, dataset: () => Promise.resolve({ type: 'loadSample', payload: { name: 'wage1' } }) };
    const { engine, workers } = client((request) => (request.type === 'loadSample' ? ok(request, { meta: { name: 'WAGE1', format: 'sample', rows: 526, hash: hash('d'), reading: READING, columns: [] }, bytes: 'AQ==' }) : fail(request, 'missing-dataset')), restore);
    await expect(engine.request('healthCheck', { key, panel: null })).rejects.toMatchObject({ failure: { kind: 'missing-dataset' } });
    expect(workers[0]?.sent.map((r) => r.type)).toEqual(['healthCheck', 'loadSample', 'healthCheck']);
  });
});
