// The typed request/response client: ids matched to responses, every response parsed with the contracts,
// a worker that died or was stopped replaced (section 8), and a lost dataset or pipeline re-sent from the project once.
import type { CleanBlock, FrameKey, TermRecipe } from '@ceteris/contracts';
import {
  requests,
  responseEnvelope,
  type EngineErrorBody,
  type Payload,
  type RequestType,
  type ResponseEnvelope,
  type Result,
} from '@ceteris/contracts/engine';
import type { z } from 'zod';
import { broke } from './broke';

/** The part of a Worker the client uses, so tests can run the engine in-process. */
export type WorkerLike = {
  onmessage: ((event: MessageEvent<unknown>) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  postMessage(message: unknown): void;
  terminate(): void;
};

/** How the project layer re-sends what the engine lost: a dataset by its hash, a pipeline by its frame key. */
export type Restore = {
  dataset(
    hash: string,
  ): Promise<{ type: 'loadDataset'; payload: Payload<'loadDataset'> } | { type: 'loadSample'; payload: Payload<'loadSample'> }>;
  pipeline(key: FrameKey): Promise<{ firstRow: number | null; clean: CleanBlock[]; terms: TermRecipe[] }>;
};

/**
 * cancelled: the user stopped it. stopped: the engine ended before it answered. internal: a fault of the engine's or the
 * app's, which asking again repeats. Every other kind is the engine's own answer.
 */
export type EngineFailure = Exclude<EngineErrorBody, { kind: 'internal' }> | { kind: 'internal' | 'cancelled' | 'stopped'; message: string };

export class EngineError extends Error {
  readonly failure: EngineFailure;
  constructor(failure: EngineFailure) {
    super(failure.message);
    this.name = 'EngineError';
    this.failure = failure;
  }
}

/** Whether a request ended with no answer at all, so asking again can give one (section 8). */
export const wentUnanswered = (error: unknown): boolean => error instanceof EngineError && (error.failure.kind === 'cancelled' || error.failure.kind === 'stopped');

/** A fault of the app's: the user gets plain words, and the console the detail, which holds no value (rule 5). */
function faulted(what: string, detail: string, message: string, kind: 'internal' | 'stopped' = 'internal'): EngineError {
  console.error(what, detail);
  return new EngineError({ kind, message: `${message} The fault is in the app, not in your data, and your work is kept.` });
}
const UNREAD = 'Ceteris couldn’t read the engine’s answer, so it shows none.';
const UNREAD_STOPPED = `${UNREAD} Try again, or leave this step and come back: the engine starts afresh.`;

/** How long the engine may answer nothing before the user is offered Stop: no request ends by a clock (section 8). */
const WAIT_MS = 10_000;

/** What a long wait is for: an engine still starting, or one at work; false: no wait that long. */
export type Waiting = false | 'starting' | 'working';

type Pending = { settle: (response: ResponseEnvelope) => void; reject: (error: EngineError) => void };

// Indexed by a generic request type, a mapped type keeps each schema tied to its own payload and result.
const schemas: { [T in RequestType]: { payload: z.ZodType<Payload<T>>; result: z.ZodType<Result<T>> } } = requests;

export class EngineClient {
  readonly #spawn: () => WorkerLike;
  readonly #restore: Restore;
  readonly #onWait: (waiting: Waiting) => void;
  readonly #pending = new Map<string, Pending>();
  #worker: WorkerLike | null = null;
  /** Whether #worker has sent anything, which it does first once it has started. */
  #started = false;
  #next = 0;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #waiting: Waiting = false;

  /** onWait: once a request has waited WAIT_MS since the engine started or last answered, and false once it does or is replaced. */
  constructor({ spawn, restore, onWait }: { spawn: () => WorkerLike; restore: Restore; onWait: (waiting: Waiting) => void }) {
    this.#spawn = spawn;
    this.#restore = restore;
    this.#onWait = onWait;
  }

  /** Starts the worker now, so the engine boots while the UI renders; a request starts it too. */
  start(): void {
    this.#ensureWorker();
  }

  async request<T extends RequestType>(type: T, payload: Payload<T>): Promise<Result<T>> {
    const resent = new Set<string>();
    for (;;) {
      try {
        return await this.#send(type, payload);
      } catch (error) {
        const kind = error instanceof EngineError ? error.failure.kind : null;
        if ((kind !== 'missing-dataset' && kind !== 'missing-pipeline') || resent.has(kind)) throw error;
        resent.add(kind);
        if (kind === 'missing-dataset') {
          for (const hash of datasetsOf(payload)) await this.#resendDataset(hash);
        } else {
          for (const key of keysOf(payload)) {
            await this.request('applyPipeline', { dataset: key.dataset, ...(await this.#restore.pipeline(key)) });
          }
        }
      }
    }
  }

  /** The user's Stop: a worker can't be interrupted mid-computation, so it is replaced, and every waiting request fails. */
  cancel(): void {
    // The answer can land just before the click does; the worker that gave it is fine.
    if (this.#pending.size === 0) return;
    this.#stop(new EngineError({ kind: 'cancelled', message: 'You stopped this before the engine answered. To run it again, ask again, or leave this step and come back: your work is kept.' }));
    this.start();
  }

  async #resendDataset(hash: string): Promise<void> {
    const file = await this.#restore.dataset(hash);
    if (file.type === 'loadDataset') await this.request('loadDataset', file.payload);
    else await this.request('loadSample', file.payload);
  }

  #send<T extends RequestType>(type: T, payload: Payload<T>): Promise<Result<T>> {
    const id = String(++this.#next);
    const schema = schemas[type].result;
    const asked = schemas[type].payload.safeParse(payload);
    if (!asked.success) return Promise.reject(faulted(`A ${type} request broke its contract:`, broke(schemas[type].payload, asked.error), 'Ceteris couldn’t put this to the engine, so there is no answer.'));
    const message = { id, type, payload: asked.data };
    return new Promise<Result<T>>((resolve, reject) => {
      const settle = (response: ResponseEnvelope) => {
        if (!response.ok) {
          const { error } = response;
          if (error.kind === 'internal') {
            reject(faulted(`The engine failed on a ${type} request:`, error.fault, 'The engine couldn’t finish this, so there is no answer.'));
          } else if (error.kind === 'unreadable-file') {
            if (error.fault !== undefined) console.error('The engine couldn’t read a file:', error.fault);
            reject(new EngineError({ kind: error.kind, message: error.message }));
          } else reject(new EngineError(error));
          return;
        }
        const result = schema.safeParse(response.result);
        if (result.success) resolve(result.data);
        else reject(faulted(`The engine's ${type} answer broke its contract:`, broke(schema, result.error), UNREAD));
      };
      this.#pending.set(id, { settle, reject });
      if (this.#pending.size === 1) this.#restartWait();
      this.#ensureWorker().postMessage(message);
    });
  }

  #ensureWorker(): WorkerLike {
    if (this.#worker) return this.#worker;
    const worker = this.#spawn();
    this.#started = false;
    worker.onmessage = ({ data }) => {
      this.#receive(data);
    };
    // The browser has already put what went wrong in the console.
    worker.onerror = () => {
      this.#stop(new EngineError({ kind: 'stopped', message: 'The engine stopped before it could answer. Try again, or leave this step and come back: it starts afresh, and your work is kept.' }));
    };
    this.#worker = worker;
    return worker;
  }

  #receive(data: unknown): void {
    const response = responseEnvelope.safeParse(typeof data === 'string' ? parseJson(data) : null);
    if (!response.success) {
      this.#stop(faulted("The engine's message broke its contract:", broke(responseEnvelope, response.error), UNREAD_STOPPED, 'stopped'));
      return;
    }
    if (!this.#started) {
      this.#started = true;
      this.#restartWait();
    }
    const pending = this.#pending.get(response.data.id);
    if (!pending) {
      // Dropping it would leave the request it was meant for waiting for ever.
      if (response.data.id !== 'started') this.#stop(faulted("The engine's message broke its contract:", 'it answers no request that waits', UNREAD_STOPPED, 'stopped'));
      return;
    }
    this.#pending.delete(response.data.id);
    this.#restartWait();
    pending.settle(response.data);
  }

  #restartWait(): void {
    clearTimeout(this.#timer);
    this.#wait(false);
    if (this.#pending.size > 0) this.#timer = setTimeout(() => { this.#wait(this.#started ? 'working' : 'starting'); }, WAIT_MS);
  }

  #wait(waiting: Waiting): void {
    if (waiting === this.#waiting) return;
    this.#waiting = waiting;
    this.#onWait(waiting);
  }

  #stop(error: EngineError): void {
    if (this.#worker) {
      // What it sent before it ended can still arrive, and must not reach the worker that replaces it.
      this.#worker.onmessage = this.#worker.onerror = null;
      this.#worker.terminate();
      this.#worker = null;
    }
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    this.#restartWait();
    for (const { reject } of pending) reject(error);
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function datasetsOf(payload: Payload<RequestType>): string[] {
  if ('key' in payload) return [payload.key.dataset];
  if ('a' in payload) return [payload.a, payload.b];
  if ('dataset' in payload) return [payload.dataset];
  return [];
}

function keysOf(payload: Payload<RequestType>): FrameKey[] {
  if (!('key' in payload)) return [];
  const { key } = payload;
  if (!('test' in payload) || payload.test.kind !== 'nested') return [key];
  const { against } = payload.test;
  return [key, { dataset: key.dataset, pipeline: against.pipelineHash, recipes: against.recipeHash }];
}
