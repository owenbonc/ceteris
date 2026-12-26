// Rule 5's enforcer: keeps every full result, hands the UI masked views, and releases a run's hidden numbers only
// through reveal(runId), after the look is in the log.
import type {
  CleanBlock,
  ColumnRecipe,
  FrameKey,
  HelperRequest,
  HelperView,
  LogEntry,
  LookEntry,
  Project,
  Run,
  RunView,
  TermRecipe,
  TestRequest,
  TestView,
  Visibility,
} from '@ceteris/contracts';
import type { EstimateResult, HelperResult, Payload, RequestType, Result, RunResults, TestResult } from '@ceteris/contracts/engine';
import { columnName, columnRecipes, datasetColumns, datasetOf, frameOf, hiddenFrom, sameValue, variableName, type BuiltColumn } from '@ceteris/project';
import { EngineError, type EngineClient, type EngineFailure } from './client';
import { helperTerms, helperView, runView, testTerms, testView, visibility, withholds } from './mask';

/** Requests whose results rule 5 can hide go through estimate, test and helper instead. */
export type OpenRequest = Exclude<RequestType, 'estimate' | 'runTest' | 'helper'>;
const masked: ReadonlySet<RequestType> = new Set(['estimate', 'runTest', 'helper']);

export type BridgeOptions = {
  engine: Pick<EngineClient, 'request' | 'cancel'>;
  /** Hands a run's full results to the project file, which is not blinded and keeps the tests recorded before (5.11). */
  record(runId: string, results: RunResults): Promise<void>;
  now?: () => string;
};

/** A run as the bridge fetches and masks it, from the project as it is now, never from what a caller passes. */
type RunContext = {
  project: Project;
  run: Run;
  key: FrameKey;
  focus: string;
  clean: CleanBlock[];
  recipes: TermRecipe[];
  smallSample: boolean;
  /** The recipes the loaded columns had when the run was asked for, in frame names, which the engine reads them by (5.1). */
  loaded: Record<string, ColumnRecipe>;
  /** Every recipe the columns have now or had before, which rule 5 hides through and refuses instruments by (P2.3). */
  columns: BuiltColumn[];
  /** The columns the user released in the confirm step (5.1), under the run's frame names. */
  released: string[];
};

function contextOf(project: Project, runId: string): RunContext {
  const run = project.runs.find((r) => r.id === runId);
  if (!run) throw new Error(`The project has no run ${runId}.`);
  const thread = project.threads.find((t) => t.id === run.threadId);
  if (!thread?.dataset) throw new Error(`Run ${runId} belongs to no estimand with a dataset.`);
  const clean = project.pipelines[run.pipelineHash];
  const recipes = project.recipes[run.recipeHash];
  if (!clean || !recipes) throw new Error(`The project lacks run ${runId}'s Clean pipeline or term recipes.`);
  if (!thread.estimand.focus) throw new Error(`Run ${runId}'s estimand has no variable of interest.`);
  const focus = variableName(thread.estimand.focus, clean, recipes);
  if (!focus) throw new Error(`Run ${runId}'s term recipes lack its variable of interest.`);
  const key = { dataset: thread.dataset, pipeline: run.pipelineHash, recipes: run.recipeHash };
  const dataset = datasetOf(project, thread.dataset);
  return {
    project,
    run,
    key,
    focus,
    clean,
    recipes,
    smallSample: thread.smallSample,
    loaded: columnRecipes(frameOf(project, dataset, run).meta.columns, clean),
    columns: datasetColumns(dataset, clean),
    released: thread.released.map((column) => columnName(column, clean)),
  };
}

type Held = {
  context: RunContext;
  result: EstimateResult;
  tests: Map<string, { request: TestRequest; result: TestResult }>;
  /** Each asked for once, answered or not yet; one that failed goes, so it can be asked for again. */
  helpers: Map<string, Promise<HelperResult>>;
};

export class Bridge {
  readonly #options: BridgeOptions;
  readonly #now: () => string;
  readonly #held = new Map<string, Held>();
  // Runs whose look is logged, kept whole so a model differing only in SE type can show its estimates (rule 10).
  readonly #revealed = new Map<string, Run>();
  // One fit in flight per run: a second caller waits for it, so a run is never fitted twice at once.
  readonly #holding = new Map<string, Promise<Held>>();
  // By frame key, hidden set and releases: a built frame's content never changes while its project is open.
  readonly #builtFromFocus = new Map<string, string[]>();
  // Withheld views that stand for a refused request, kept apart because the views themselves can't say so (rule 5).
  readonly #refused = new WeakSet<TestView>();
  // Bumped by open: work started under an earlier project is dropped when it finishes.
  #session = 0;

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

  /** Starts a project's session: a run with lookedAt or a look in the log was looked at before and stays visible. */
  open(project: Project, log: LogEntry[]): void {
    this.#session++;
    this.#held.clear();
    this.#revealed.clear();
    this.#holding.clear();
    this.#builtFromFocus.clear();
    // A replaced engine holds no frames either, and any other failure meets the next request too.
    this.#options.engine.request('forgetFrames', {}).catch(() => undefined);
    const looked = new Set(log.flatMap((entry) => (entry.type === 'look' ? [entry.runId] : [])));
    for (const run of project.runs) if (run.lookedAt !== undefined || looked.has(run.id)) this.#revealed.set(run.id, run);
  }

  #visibility({ project, run }: RunContext): Visibility {
    return visibility(project, run, this.#revealed.values());
  }

  async estimate(project: Project, runId: string): Promise<RunView> {
    const session = this.#session;
    const context = contextOf(project, runId);
    return this.#view(context, await this.#hold(context, session), session);
  }

  async test(project: Project, runId: string, test: TestRequest): Promise<TestView> {
    const session = this.#session;
    const context = contextOf(project, runId);
    const held = await this.#hold(context, session);
    const hidden = await this.#hidden(context, session);
    const masked = (answer: TestResult) => testView(testTerms(context.run, test), this.#visibility(context), answer, hidden);
    const key = JSON.stringify(test);
    let result = held.tests.get(key)?.result;
    if (!result) {
      try {
        const listed = context.run.tests.some((request) => sameValue(request, test));
        result = await this.#runTest(held.context, test, listed);
      } catch (error) {
        // Why a hidden test was refused can depend on the outcome, so until the look it reads as withheld (rule 5).
        if (!isRefusal(error)) throw error;
        const view = masked({ test: test.kind, unavailable: error.message });
        if (view.state === 'shown') throw error;
        this.#refused.add(view);
        return view;
      }
      this.#live(session);
      // A re-estimate (the estimand turned small-sample) replaced held meanwhile; its record must stand.
      if (this.#held.get(runId) === held) {
        await this.#options.record(runId, { result: held.result, tests: [{ request: test, result }], ...underRule(held.context) });
        this.#live(session);
        held.tests.set(key, { request: test, result });
      }
      // A refit begun meanwhile has a result of its own, which this test must be run on; its own caller reports its failure.
      await this.#holding.get(runId)?.catch(() => undefined);
      this.#live(session);
      const latest = this.#held.get(runId);
      if (latest && latest !== held) return this.test(latest.context.project, runId, test);
    }
    return masked(result);
  }

  /** Whether a withheld view stands for a refused request, which the project must not list as run; never for the UI (rule 5). */
  refused(view: TestView): boolean {
    return this.#refused.has(view);
  }

  async helper(project: Project, runId: string, helper: HelperRequest): Promise<HelperView> {
    const session = this.#session;
    const context = contextOf(project, runId);
    const held = await this.#hold(context, session);
    const hidden = await this.#hidden(context, session);
    const terms = helperTerms(helper, context.run.spec.regressors);
    const key = JSON.stringify(helper);
    const asked = held.helpers.get(key) ?? this.#options.engine.request('helper', { ...keyed(held.context), helper, recipes: context.loaded });
    held.helpers.set(key, asked);
    let result: HelperResult;
    try {
      result = await asked;
    } catch (error) {
      if (held.helpers.get(key) === asked) held.helpers.delete(key);
      // As with a test: why a hidden helper was refused can state its numbers (rule 5).
      if (isRefusal(error) && withholds(terms, this.#visibility(context), hidden)) return { state: 'withheld', kind: helper.kind, terms };
      throw error;
    }
    this.#live(session);
    return helperView(terms, this.#visibility(context), result, hidden);
  }

  /** Rule 5's hidden set for the run, the one its views mask, which no picker or control list outside Result offers. */
  hidden(project: Project, runId: string): Promise<Set<string>> {
    return this.#hidden(contextOf(project, runId), this.#session);
  }

  /**
   * The only way a hidden number reaches the UI. Whatever the view needs is asked of the engine first, so nothing can
   * fail between the look and the view; log resolves once the run's first look is on disk.
   */
  async reveal(runId: string, log: (look: LookEntry) => Promise<void>): Promise<RunView> {
    const session = this.#session;
    const held = this.#held.get(runId);
    if (!held) throw new Error(`Run ${runId} must be estimated before it is revealed.`);
    const { context, result } = held;
    const { run } = context;
    const hidden = await this.#hidden(context, session);
    await log({ type: 'look', at: this.#now(), runId, threadId: run.threadId });
    this.#live(session);
    this.#revealed.set(runId, run);
    return runView(run, this.#visibility(context), result, hidden, context.recipes);
  }

  /** Whether the run's instruments are still judged: a recipe recorded after the look must not take back what was seen (rule 5). */
  #judged({ run }: RunContext): boolean {
    return run.spec.estimator.kind === '2sls' && !this.#revealed.has(run.id);
  }

  async #hold(context: RunContext, session: number): Promise<Held> {
    const runId = context.run.id;
    for (let pending = this.#holding.get(runId); pending; pending = this.#holding.get(runId)) {
      // Its own caller reports its failure; this one fits again if it is still needed, but never what the user stopped.
      await pending.catch((error: unknown) => {
        if (error instanceof EngineError && error.failure.kind === 'cancelled') throw error;
      });
      this.#live(session);
    }
    const held = this.#held.get(runId);
    // A run's spec, snapshots and columns' recipes never change; the estimand's small-sample rule can, only on (rule 10),
    // and so can the recipes its instruments are judged by (P2.3).
    if (held && (held.context.smallSample || !context.smallSample) && (!this.#judged(context) || sameValue(held.context.columns, context.columns))) return held;
    const fitting = this.#fit(context, session, held);
    this.#holding.set(runId, fitting);
    try {
      return await fitting;
    } finally {
      if (this.#holding.get(runId) === fitting) this.#holding.delete(runId);
    }
  }

  async #fit(context: RunContext, session: number, held: Held | undefined): Promise<Held> {
    const result = await this.#options.engine.request('estimate', {
      ...keyed(context),
      focus: context.focus,
      recipes: context.loaded,
      ...(context.run.spec.estimator.kind === '2sls' && {
        recorded: this.#judged(context) ? context.columns.map(({ name, inputs }) => ({ name, inputs: [...inputs] })) : null,
      }),
    });
    this.#live(session);
    // Under the rule, the run's tests, with any the replaced fit ran that the project hasn't recorded yet, are run
    // again with it, so the file never holds one computed without it (rule 10).
    const requests = context.smallSample ? [...context.run.tests] : [];
    for (const { request } of held?.tests.values() ?? []) if (!requests.some((r) => sameValue(r, request))) requests.push(request);
    const tests: RunResults['tests'] = [];
    for (const request of requests) {
      tests.push({ request, result: await this.#runTest(context, request, true) });
      this.#live(session);
    }
    await this.#options.record(context.run.id, { result, tests, ...underRule(context) });
    this.#live(session);
    const fresh: Held = { context, result, tests: new Map(tests.map((t) => [JSON.stringify(t.request), t])), helpers: new Map() };
    this.#held.set(context.run.id, fresh);
    return fresh;
  }

  /**
   * A run's test. One the data can't give answers with the engine's reason, and so does a bad request or a Hausman test
   * with nothing to compare among those the run lists already, so none stops its run from estimating, opening or being
   * reported (section 8).
   */
  async #runTest(context: RunContext, test: TestRequest, listed: boolean): Promise<TestResult> {
    try {
      return await this.#options.engine.request('runTest', { ...keyed(context), test, recipes: context.loaded });
    } catch (error) {
      if (refusedAs(error, 'no-test', ...(listed ? (['bad-request', 'nothing-to-compare'] as const) : []))) return { test: test.kind, unavailable: error.message };
      throw error;
    }
  }

  #live(session: number): void {
    if (session !== this.#session) throw new Error('The project was closed before this finished, so nothing was changed.');
  }

  /** Rule 5's hidden set for a run, on the run's own frame, after the estimand's releases. */
  async #hidden(context: RunContext, session: number): Promise<Set<string>> {
    const found = async (focus: string[]) => {
      const id = JSON.stringify([context.key, focus, context.released]);
      let built = this.#builtFromFocus.get(id);
      if (!built) {
        ({ built } = await this.#options.engine.request('builtFromFocus', { key: context.key, focus, released: context.released }));
        this.#live(session);
        this.#builtFromFocus.set(id, built);
      }
      return built;
    };
    return hiddenFrom(context.focus, context.recipes, context.columns, found);
  }

  async #view(context: RunContext, held: Held, session: number): Promise<RunView> {
    return runView(context.run, this.#visibility(context), held.result, await this.#hidden(context, session), context.recipes);
  }
}

function keyed({ run, key, smallSample }: RunContext) {
  return { key, spec: run.spec, smallSample };
}

/** The mark a project file keeps with results computed under the small-sample rule (rule 10). */
const underRule = ({ smallSample }: RunContext): { smallSample?: true } => (smallSample ? { smallSample } : {});

// Failures of the engine itself, or of sending it the data again, which show whatever is hidden: every other kind refuses
// the question asked, and says why.
const faults: ReadonlySet<EngineFailure['kind']> = new Set(['internal', 'cancelled', 'stopped', 'missing-dataset', 'missing-pipeline', 'unreadable-file']);
export const isRefusal = (error: unknown): error is EngineError => error instanceof EngineError && !faults.has(error.failure.kind);
const refusedAs = (error: unknown, ...kinds: EngineError['failure']['kind'][]): error is EngineError => error instanceof EngineError && kinds.includes(error.failure.kind);
