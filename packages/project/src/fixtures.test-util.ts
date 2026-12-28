// Builders for the domain tests: a WAGE1-like project whose operations go through the package's own functions.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, Dataset, Estimand, LogEntry, ModelSpec, Project, Run, TermRecipe } from '@ceteris/contracts';
import { addDataset, addRun, claimRun, createProject, editEstimand, lock, newEstimand, panelNow, promote, recipesOf, recordRun, threadOf, unlock, type Change } from './index';

export const hash = (c: string) => c.repeat(64);
export const at = (minute: number) => `2026-12-12T14:${String(minute).padStart(2, '0')}:00.000Z`;

export const wage1: Dataset = {
  meta: {
    name: 'wage1.csv',
    format: 'csv',
    rows: 526,
    hash: hash('a'),
    reading: READING,
    columns: ['wage', 'lwage', 'educ', 'exper', 'tenure', 'female', 'married'].map((name) => ({ name, kind: 'numeric' as const })),
  },
  clean: [],
  terms: [],
  overlap: [],
  recipeHistory: [],
  panel: null,
};

/** Replays operations, collecting the log as the store appends it. */
export class Story {
  project: Project;
  log: LogEntry[] = [];
  constructor(project: Project = createProject({ id: 'p1', name: 'Returns to education', track: 'data-first', now: at(0) })) {
    this.project = project;
  }
  apply(change: Change): this {
    this.project = change.project;
    this.log.push(...change.entries);
    return this;
  }
  dataset(dataset: Dataset = wage1, minute = 1): this {
    return this.apply(addDataset(this.project, { dataset, now: at(minute) }));
  }
  /** An estimand with its question, outcome and variable of interest set at once. */
  estimand(threadId: string, minute: number, dataset: string = hash('a')): this {
    return this.blank(threadId, minute, dataset).set(threadId, minute, { text: 'What is the effect of education on wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' } });
  }
  blank(threadId: string, minute: number, dataset: string | null = hash('a')): this {
    return this.apply(newEstimand(this.project, { threadId, text: '', dataset, now: at(minute) }));
  }
  /** An edit on the estimand's page. */
  set(threadId: string, minute: number, change: Partial<Estimand>): this {
    return this.apply(editEstimand(this.project, { threadId, estimand: { ...threadOf(this.project, threadId).estimand, ...change }, now: at(minute) }));
  }
  run(threadId: string, runId: string, regressors: string[], minute: number, n = 526, se: Exclude<ModelSpec['se'], 'cluster'> = 'HC1'): this {
    const spec: ModelSpec = { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se };
    const run: Run = { id: runId, threadId, createdAt: at(minute), spec, pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {}, tests: [] };
    return this.apply(recordRun(this.project, { run, clean: [], terms: [], n, now: at(minute) }));
  }
  /** A run the app makes for a robustness row of the locked model, as the store's estimateAlternative does: a standard one, else one without a debatable control. */
  rowRun(threadId: string, runId: string, regressors: string[], minute: number, se: Exclude<ModelSpec['se'], 'cluster'>, made: { standard: true } | { debatable: true }, excludeRows?: number[]): this {
    const parentId = this.project.threads.find((t) => t.id === threadId)?.lockedRunId ?? undefined;
    const spec: ModelSpec = { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se, ...(excludeRows && { excludeRows }) };
    const run: Run = { id: runId, threadId, createdAt: at(minute), spec, pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {}, tests: [], ...(parentId && { parentId }) };
    return this.apply(addRun(this.project, { run, clean: [], terms: [], now: at(minute), ...made }));
  }
  standardRun(threadId: string, runId: string, regressors: string[], minute: number, se: Exclude<ModelSpec['se'], 'cluster'>, excludeRows?: number[]): this {
    return this.rowRun(threadId, runId, regressors, minute, se, { standard: true }, excludeRows);
  }
  claim(runId: string, minute: number, n = 526): this {
    return this.apply(claimRun(this.project, { runId, n, panel: null, now: at(minute) }));
  }
  /** Lock and see result, as the store does it: the lock entry, then the bridge's look for a run not yet looked at. */
  lock(threadId: string, runId: string, minute: number): this {
    this.apply(lock(this.project, { threadId, runId, openCards: [], now: at(minute), log: this.log }));
    if (!this.log.some((e) => e.type === 'look' && e.runId === runId)) this.log.push({ type: 'look', at: at(minute), runId, threadId });
    return this;
  }
  /** A robustness row, as the store adds it: the promotion entry, then the bridge's look for a run not yet looked at. */
  promote(threadId: string, runId: string, minute: number, standard?: true): this {
    const lockedRunId = this.project.threads.find((t) => t.id === threadId)?.lockedRunId ?? '';
    this.apply(promote(this.project, { threadId, runId, lockedRunId, now: at(minute), standard }));
    if (!this.log.some((e) => e.type === 'look' && e.runId === runId)) this.log.push({ type: 'look', at: at(minute), runId, threadId });
    return this;
  }
  unlock(threadId: string, minute: number): this {
    return this.apply(unlock(this.project, { threadId, now: at(minute) }));
  }
}

export const spec = (regressors: string[], change: Partial<ModelSpec> = {}): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1', ...change }) as ModelSpec;
export const run = (id: string, regressors: string[], change: Partial<Run> = {}): Run => ({
  id,
  threadId: 't1',
  createdAt: at(3),
  spec: spec(regressors),
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  panel: null,
  columnRecipes: {},
  tests: [],
  ...change,
});
/** As the store records it: asked for under the first dataset's panel now, with its columns' recipes. */
export const record = (story: Story, r: Run, n = 526, clean: CleanBlock[] = [], terms: TermRecipe[] = []) => {
  const [data] = story.project.datasets;
  const asked = data ? { ...r, panel: panelNow({ panel: data.panel, clean }), columnRecipes: recipesOf(data.meta.columns) } : r;
  return recordRun(story.project, { run: asked, clean, terms, n, now: r.createdAt });
};

export const rename = (id: string, from: string, to: string): CleanBlock => ({ id, enabled: true, kind: 'rename', params: { from, to } });
export const block = (id: string, change: Partial<CleanBlock> = {}): CleanBlock =>
  ({ id, enabled: true, kind: 'dropMissing', params: { columns: [id] }, ...change }) as CleanBlock;
