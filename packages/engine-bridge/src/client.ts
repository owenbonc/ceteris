// The typed request/response client: ids matched to responses, every response parsed with the contracts,
// cancel by restarting the worker, and a lost dataset or pipeline re-sent from the project once.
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
  pipeline(key: FrameKey): Promise<{ clean: CleanBlock[]; terms: TermRecipe[] }>;
};

/** cancelled: the request was dropped by cancel(); every other kind comes from the engine. */
export type EngineFailure = EngineErrorBody | { kind: 'cancelled'; message: string };

export class EngineError extends Error {
  readonly failure: EngineFailure;
  constructor(failure: EngineFailure) {
    super(failure.message);
    this.name = 'EngineError';
    this.failure = failure;
  }
}

type Pending = { settle: (response: ResponseEnvelope) => void; reject: (error: EngineError) => void };

// Indexed by a generic request type, a mapped type keeps each schema tied to its own payload and result.
const schemas: { [T in RequestType]: { payload: z.ZodType<Payload<T>>; result: z.ZodType<Result<T>> } } = requests;

export class EngineClient {
  readonly #spawn: () => WorkerLike;
  readonly #restore: Restore;
  readonly #pending = new Map<string, Pending>();
  #worker: WorkerLike | null = null;
  #next = 0;

  constructor({ spawn, restore }: { spawn: () => WorkerLike; restore: Restore }) {
    this.#spawn = spawn;
    this.#restore = restore;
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
            const { clean, terms } = await this.#restore.pipeline(key);
            await this.request('applyPipeline', { dataset: key.dataset, clean, terms });
          }
        }
      }
    }
  }

  /** A worker can't be interrupted mid-computation, so cancelling restarts it; every pending request fails as cancelled. */
  cancel(): void {
    this.#stop({ kind: 'cancelled', message: 'The calculation was cancelled.' });
  }

  async #resendDataset(hash: string): Promise<void> {
    const file = await this.#restore.dataset(hash);
    if (file.type === 'loadDataset') await this.request('loadDataset', file.payload);
    else await this.request('loadSample', file.payload);
  }

  #send<T extends RequestType>(type: T, payload: Payload<T>): Promise<Result<T>> {
    const id = String(++this.#next);
    const schema = schemas[type].result;
    const message = { id, type, payload: schemas[type].payload.parse(payload) };
    return new Promise<Result<T>>((resolve, reject) => {
      const settle = (response: ResponseEnvelope) => {
        if (!response.ok) {
          reject(new EngineError(response.error));
          return;
        }
        const result = schema.safeParse(response.result);
        if (result.success) resolve(result.data);
        else reject(new EngineError({ kind: 'internal', message: `The engine's ${type} answer broke its contract: ${result.error.message}` }));
      };
      this.#pending.set(id, { settle, reject });
      this.#ensureWorker().postMessage(message);
    });
  }

  #ensureWorker(): WorkerLike {
    if (this.#worker) return this.#worker;
    const worker = this.#spawn();
    worker.onmessage = ({ data }) => {
      this.#receive(data);
    };
    worker.onerror = ({ message }) => {
      this.#stop({ kind: 'internal', message: `The engine stopped: ${message}` });
    };
    this.#worker = worker;
    return worker;
  }

  #receive(data: unknown): void {
    const response = responseEnvelope.safeParse(typeof data === 'string' ? parseJson(data) : null);
    if (!response.success) {
      this.#stop({ kind: 'internal', message: "The engine sent a message the app can't read." });
      return;
    }
    const pending = this.#pending.get(response.data.id);
    // A cancelled request's late answer has no one waiting.
    if (!pending) return;
    this.#pending.delete(response.data.id);
    pending.settle(response.data);
  }

  #stop(failure: EngineFailure): void {
    this.#worker?.terminate();
    this.#worker = null;
    const pending = [...this.#pending.values()];
    this.#pending.clear();
    for (const { reject } of pending) reject(new EngineError(failure));
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

// The payload passed its zod schema in #send before any missing-* answer could arrive.
type Named = { dataset?: string; a?: string; b?: string; key?: FrameKey; test?: Payload<'runTest'>['test'] };

function datasetsOf(payload: object): string[] {
  const { dataset, a, b, key } = payload as Named;
  return [key?.dataset, dataset, a, b].filter((hash) => hash !== undefined);
}

function keysOf(payload: object): FrameKey[] {
  const { key, test } = payload as Named;
  if (!key) return [];
  if (test?.kind !== 'nested') return [key];
  return [key, { dataset: key.dataset, pipeline: test.against.pipelineHash, recipes: test.against.recipeHash }];
}
