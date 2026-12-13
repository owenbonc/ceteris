// Builders for the domain tests: a WAGE1-like project whose operations go through the package's own functions.
import type { Dataset, LogEntry, ModelSpec, Project, Run } from '@ceteris/contracts';
import { addDataset, createProject, lock, newEstimand, recordRun, unlock, type Change } from './index';

export const hash = (c: string) => c.repeat(64);
export const at = (minute: number) => `2026-12-12T14:${String(minute).padStart(2, '0')}:00.000Z`;

export const wage1: Dataset = {
  meta: {
    name: 'wage1.csv',
    format: 'csv',
    rows: 526,
    hash: hash('a'),
    columns: ['wage', 'lwage', 'educ', 'exper', 'tenure', 'female', 'married'].map((name) => ({ name, kind: 'numeric' as const })),
  },
  clean: [],
  terms: [],
  overlap: [],
  logHistory: [],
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
  estimand(threadId: string, minute: number, dataset: string | null = hash('a')): this {
    return this.apply(newEstimand(this.project, { threadId, text: 'What is the effect of education on wages?', dataset, now: at(minute) }));
  }
  run(threadId: string, runId: string, regressors: string[], minute: number, n = 526): this {
    const spec: ModelSpec = { outcome: 'lwage', regressors, se: 'HC1' };
    const run: Run = { id: runId, threadId, createdAt: at(minute), spec, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] };
    return this.apply(recordRun(this.project, { run, clean: [], terms: [], n, now: at(minute) }));
  }
  /** Lock and see result, as the store does it: the lock entry, then the bridge's look for a run not yet looked at. */
  lock(threadId: string, runId: string, minute: number): this {
    this.apply(lock(this.project, { threadId, runId, openCards: [], now: at(minute) }));
    if (!this.log.some((e) => e.type === 'look' && e.runId === runId)) this.log.push({ type: 'look', at: at(minute), runId, threadId });
    return this;
  }
  unlock(threadId: string, minute: number): this {
    return this.apply(unlock(this.project, { threadId, now: at(minute) }));
  }
}
