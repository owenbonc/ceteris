// Rule 5's enforcer: keeps every full result, hands the UI masked views, and releases a run's hidden numbers only
// through reveal(runId), after the look is in the log.
import type { HelperRequest, HelperView, LookEntry, Run, RunView, TermRecipe, TestRequest, TestView, Visibility } from '@ceteris/contracts';
import type { EstimateResult, HelperResult, Payload, RequestType, Result, RunResults, TestResult } from '@ceteris/contracts/engine';
import type { EngineClient } from './client';
import { builtFrom, helperTerms, helperView, runView, testTerms, testView, visibility } from './mask';

/** What the bridge needs to fetch a run and mask it: the run, its dataset hash, its estimand's focus and its recipe snapshot. */
export type RunContext = { run: Run; dataset: string; focus: string; recipes: TermRecipe[]; smallSample: boolean };

/** Requests whose results rule 5 can hide go through estimate, test and helper instead. */
export type OpenRequest = Exclude<RequestType, 'estimate' | 'runTest' | 'helper'>;
const masked: ReadonlySet<RequestType> = new Set(['estimate', 'runTest', 'helper']);

export type BridgeOptions = {
  engine: Pick<EngineClient, 'request' | 'cancel'>;
  /** Appends the look to the working copy's log.jsonl and resolves once it is on disk. */
  appendLook(entry: LookEntry): Promise<void>;
  /** Hands a run's full results to the project file, which is not blinded (5.11). */
  record(runId: string, results: RunResults): Promise<void>;
  now?: () => string;
};

type Held = {
  context: RunContext;
  result: EstimateResult;
  tests: Map<string, TestResult>;
  helpers: Map<string, HelperResult>;
};

export class Bridge {
  readonly #options: BridgeOptions;
  readonly #now: () => string;
  readonly #held = new Map<string, Held>();
  // Runs whose look is logged, kept whole so a model differing only in SE type can show its estimates (rule 10).
  readonly #revealed = new Map<string, Run>();
  readonly #revealing = new Map<string, Promise<void>>();

  constructor(options: BridgeOptions) {
    this.#options = options;
    this.#now = options.now ?? (() => new Date().toISOString());
  }

  request<T extends OpenRequest>(type: T, payload: Payload<T>): Promise<Result<T>> {
    if (masked.has(type)) return Promise.reject(new Error(`${type} goes through the bridge's own methods, which mask it.`));
    return this.#options.engine.request(type, payload);
  }

  cancel(): void {
    this.#options.engine.cancel();
  }

  /** Starts a project's session with its runs: those with lookedAt were looked at before and stay visible. */
  open(runs: Run[]): void {
    this.#held.clear();
    this.#revealed.clear();
    this.#revealing.clear();
    for (const run of runs) if (run.lookedAt !== undefined) this.#revealed.set(run.id, run);
  }

  visibility(run: Run): Visibility {
    return visibility(run, this.#revealed.values());
  }

  async estimate(context: RunContext): Promise<RunView> {
    return this.#view(await this.#hold(context));
  }

  async test(context: RunContext, test: TestRequest): Promise<TestView> {
    const held = await this.#hold(context);
    const key = JSON.stringify(test);
    let result = held.tests.get(key);
    if (!result) {
      result = await this.#options.engine.request('runTest', { ...this.#keyed(context), test });
      held.tests.set(key, result);
      await this.#record(held);
    }
    return testView(testTerms(context.run, test), this.visibility(context.run), result, this.#hidden(held));
  }

  async helper(context: RunContext, helper: HelperRequest): Promise<HelperView> {
    const held = await this.#hold(context);
    const key = JSON.stringify(helper);
    let result = held.helpers.get(key);
    if (!result) {
      result = await this.#options.engine.request('helper', { ...this.#keyed(context), helper });
      held.helpers.set(key, result);
    }
    return helperView(helperTerms(helper), this.visibility(context.run), result, this.#hidden(held));
  }

  /** The only way a hidden number reaches the UI: logs the run's first look, then returns its full view. */
  async reveal(runId: string): Promise<RunView> {
    const held = this.#held.get(runId);
    if (!held) throw new Error(`Run ${runId} must be estimated before it is revealed.`);
    if (!this.#revealed.has(runId)) {
      let logging = this.#revealing.get(runId);
      if (!logging) {
        const { run } = held.context;
        logging = this.#options
          .appendLook({ type: 'look', at: this.#now(), runId, threadId: run.threadId })
          .then(() => {
            this.#revealed.set(runId, run);
          })
          .finally(() => {
            this.#revealing.delete(runId);
          });
        this.#revealing.set(runId, logging);
      }
      await logging;
    }
    return this.#view(held);
  }

  async #hold(context: RunContext): Promise<Held> {
    const held = this.#held.get(context.run.id);
    // A run's spec never changes; only the estimand's small-sample rule can switch on later (rule 10).
    if (held?.context.smallSample === context.smallSample) return held;
    const result = await this.#options.engine.request('estimate', { ...this.#keyed(context), focus: context.focus });
    const fresh: Held = { context, result, tests: new Map(), helpers: new Map() };
    this.#held.set(context.run.id, fresh);
    await this.#record(fresh);
    return fresh;
  }

  #keyed({ run, dataset, smallSample }: RunContext) {
    return { key: { dataset, pipeline: run.pipelineHash, recipes: run.recipeHash }, spec: run.spec, smallSample };
  }

  #hidden({ context }: Held): Set<string> {
    return builtFrom(context.focus, context.recipes);
  }

  #view(held: Held): RunView {
    const { run } = held.context;
    return runView(run, this.visibility(run), held.result, this.#hidden(held));
  }

  #record(held: Held): Promise<void> {
    return this.#options.record(held.context.run.id, { result: held.result, tests: [...held.tests.values()] });
  }
}
