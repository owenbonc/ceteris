// Rule 5's enforcer: keeps every full result, hands the UI masked views, and releases a run's hidden numbers only
// through reveal(runId), after the look is in the log.
import type {
  CleanBlock,
  ColumnMeta,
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
import { columnName, datasetOf, sameValue, variableName } from '@ceteris/project';
import type { EngineClient } from './client';
import { builtFrom, helperTerms, helperView, runView, testTerms, testView, visibility, type LogColumn } from './mask';

/** Requests whose results rule 5 can hide go through estimate, test and helper instead. */
export type OpenRequest = Exclude<RequestType, 'estimate' | 'runTest' | 'helper'>;
const masked: ReadonlySet<RequestType> = new Set(['estimate', 'runTest', 'helper']);

export type BridgeOptions = {
  engine: Pick<EngineClient, 'request' | 'cancel'>;
  /** Appends the look to the working copy's log.jsonl and resolves once it is on disk. */
  appendLook(entry: LookEntry): Promise<void>;
  /** Hands a run's full results to the project file, which is not blinded and keeps the tests recorded before (5.11). */
  record(runId: string, results: RunResults): Promise<void>;
  now?: () => string;
};

/**
 * A run as the bridge fetches and masks it, from the project as it is now, never from what a caller passes. logs: the
 * columns typed log now, which the helpers read; logHistory: those typed log before.
 */
type RunContext = {
  run: Run;
  key: FrameKey;
  focus: string;
  clean: CleanBlock[];
  recipes: TermRecipe[];
  smallSample: boolean;
  logs: LogColumn[];
  logHistory: LogColumn[];
};

const logColumns = (columns: ColumnMeta[], clean: CleanBlock[]): LogColumn[] =>
  columns.flatMap((c) => (c.kind === 'log' ? [{ name: columnName(c.name, clean), of: columnName(c.logOf, clean) }] : []));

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
  const { meta, logHistory } = datasetOf(project, thread.dataset);
  return {
    run,
    key,
    focus,
    clean,
    recipes,
    smallSample: thread.smallSample,
    logs: logColumns(meta.columns, clean),
    logHistory: logHistory.map((l) => ({ name: columnName(l.column, clean), of: columnName(l.of, clean) })),
  };
}

type Held = {
  context: RunContext;
  /** The logs the engine finds in the run's frame row by row, whatever their types say. */
  logs: LogColumn[];
  result: EstimateResult;
  tests: Map<string, { request: TestRequest; result: TestResult }>;
  helpers: Map<string, HelperResult>;
};

export class Bridge {
  readonly #options: BridgeOptions;
  readonly #now: () => string;
  readonly #held = new Map<string, Held>();
  // Runs whose look is logged, kept whole so a model differing only in SE type can show its estimates (rule 10).
  readonly #revealed = new Map<string, Run>();
  readonly #revealing = new Map<string, Promise<void>>();
  // By frame key: a built frame's content never changes.
  readonly #frameLogs = new Map<string, LogColumn[]>();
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
    this.#revealing.clear();
    const looked = new Set(log.flatMap((entry) => (entry.type === 'look' ? [entry.runId] : [])));
    for (const run of project.runs) if (run.lookedAt !== undefined || looked.has(run.id)) this.#revealed.set(run.id, run);
  }

  visibility(run: Run): Visibility {
    return visibility(run, this.#revealed.values());
  }

  async estimate(project: Project, runId: string): Promise<RunView> {
    const context = contextOf(project, runId);
    return this.#view(context, await this.#hold(context, this.#session));
  }

  async test(project: Project, runId: string, test: TestRequest): Promise<TestView> {
    const session = this.#session;
    const context = contextOf(project, runId);
    const held = await this.#hold(context, session);
    const key = JSON.stringify(test);
    let result = held.tests.get(key)?.result;
    if (!result) {
      result = await this.#options.engine.request('runTest', { ...keyed(held.context), test });
      this.#live(session);
      // A re-estimate (the estimand turned small-sample) replaced held meanwhile; its record must stand.
      if (this.#held.get(runId) === held) {
        await this.#options.record(runId, { result: held.result, tests: [{ request: test, result }] });
        this.#live(session);
        held.tests.set(key, { request: test, result });
      }
    }
    return testView(testTerms(context.run, test), this.visibility(context.run), result, this.#hidden(context, held));
  }

  async helper(project: Project, runId: string, helper: HelperRequest): Promise<HelperView> {
    const session = this.#session;
    const context = contextOf(project, runId);
    const held = await this.#hold(context, session);
    const logs = context.logs.map((l) => l.name);
    const key = JSON.stringify([helper, logs]);
    let result = held.helpers.get(key);
    if (!result) {
      result = await this.#options.engine.request('helper', { ...keyed(held.context), helper, logs });
      this.#live(session);
      held.helpers.set(key, result);
    }
    return helperView(helperTerms(helper), this.visibility(context.run), result, this.#hidden(context, held));
  }

  /** The only way a hidden number reaches the UI: logs the run's first look, then returns its full view. */
  async reveal(runId: string): Promise<RunView> {
    const session = this.#session;
    const held = this.#held.get(runId);
    if (!held) throw new Error(`Run ${runId} must be estimated before it is revealed.`);
    if (!this.#revealed.has(runId)) {
      let logging = this.#revealing.get(runId);
      if (!logging) {
        const { run } = held.context;
        logging = this.#options
          .appendLook({ type: 'look', at: this.#now(), runId, threadId: run.threadId })
          .then(() => {
            if (session === this.#session) this.#revealed.set(runId, run);
          })
          .finally(() => {
            if (session === this.#session) this.#revealing.delete(runId);
          });
        this.#revealing.set(runId, logging);
      }
      await logging;
      this.#live(session);
    }
    return this.#view(held.context, held);
  }

  async #hold(context: RunContext, session: number): Promise<Held> {
    const held = this.#held.get(context.run.id);
    // A run's spec and snapshots never change; only the estimand's small-sample rule can, and only on (rule 10).
    if (held && (held.context.smallSample || !context.smallSample)) return held;
    const logs = await this.#logsIn(context);
    const result = await this.#options.engine.request('estimate', { ...keyed(context), focus: context.focus });
    this.#live(session);
    // Under the rule, the run's tests, with any the replaced fit ran that the project hasn't recorded yet, are run
    // again with it, so the file never holds one computed without it (rule 10).
    const requests = context.smallSample ? [...context.run.tests] : [];
    for (const { request } of held?.tests.values() ?? []) if (!requests.some((r) => sameValue(r, request))) requests.push(request);
    const tests: RunResults['tests'] = [];
    for (const request of requests) {
      tests.push({ request, result: await this.#options.engine.request('runTest', { ...keyed(context), test: request }) });
      this.#live(session);
    }
    await this.#options.record(context.run.id, { result, tests });
    this.#live(session);
    const fresh: Held = { context, logs, result, tests: new Map(tests.map((t) => [JSON.stringify(t.request), t])), helpers: new Map() };
    this.#held.set(context.run.id, fresh);
    return fresh;
  }

  #live(session: number): void {
    if (session !== this.#session) throw new Error('Another project was opened before this finished.');
  }

  async #logsIn({ key, clean, recipes }: RunContext): Promise<LogColumn[]> {
    const id = JSON.stringify(key);
    let logs = this.#frameLogs.get(id);
    if (!logs) {
      const { meta } = await this.#options.engine.request('applyPipeline', { dataset: key.dataset, clean, terms: recipes });
      logs = logColumns(meta.columns, []);
      this.#frameLogs.set(id, logs);
    }
    return logs;
  }

  #hidden(context: RunContext, held: Held): Set<string> {
    return builtFrom(context.focus, context.recipes, [...context.logs, ...context.logHistory, ...held.logs]);
  }

  #view(context: RunContext, held: Held): RunView {
    return runView(context.run, this.visibility(context.run), held.result, this.#hidden(context, held));
  }
}

function keyed({ run, key, smallSample }: RunContext) {
  return { key, spec: run.spec, smallSample };
}
