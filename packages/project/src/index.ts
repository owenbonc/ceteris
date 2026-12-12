// Pure domain logic over the Project model, no Electron or DOM. Each operation returns the next state and the
// log.jsonl entries that record it; the 5.10 label and 5.4 marking are worked out from the log alone.
import type {
  CleanBlock,
  Dataset,
  DatasetStep,
  Estimand,
  EstimandStep,
  LogEntry,
  ModelSpec,
  Project,
  Run,
  TermRecipe,
} from '@ceteris/contracts';

export { variableName } from './variables';

/** An operation's result: the project's next state and the log entries to append for it. */
export type Change = { project: Project; entries: LogEntry[] };

/** The reported model's label (5.10). */
export type ModelLabel = { kind: 'pre-specified' } | { kind: 'chosen-after'; looked: number; of: number };

/** 5.4: planned, or exploratory because it started after another estimand's look, or on data sharing rows with its source's. */
export type EstimandMarking =
  | { kind: 'planned' }
  | { kind: 'exploratory'; after: string }
  | { kind: 'exploratory'; overlap: { from: string; share: number } };

const notYet = (name: string): never => {
  throw new Error(`not implemented: ${name}`);
};

export function createProject(_input: { id: string; name: string; track: Project['track']; now: string }): Project {
  return notYet('createProject');
}

export function renameProject(_project: Project, _name: string): Project {
  return notYet('renameProject');
}

/** dataset.overlap comes from the engine's compareRows against each earlier dataset. */
export function addDataset(_project: Project, _input: { dataset: Dataset; now: string }): Change {
  return notYet('addDataset');
}

/** pipelineHash: the engine's hash of the new pipeline; logs a sampleChange per block that changed (5.10). */
export function changeClean(
  _project: Project,
  _input: { dataset: string; clean: CleanBlock[]; pipelineHash: string; now: string },
): Change {
  return notYet('changeClean');
}

export function changeTerms(_project: Project, _input: { dataset: string; terms: TermRecipe[] }): Project {
  return notYet('changeTerms');
}

export function newEstimand(
  _project: Project,
  _input: { threadId: string; text: string; dataset: string | null; now: string },
): Change {
  return notYet('newEstimand');
}

/** Copies the estimand onto another dataset; rename maps its variables to the new dataset's names where they differ. */
export function askOnAnotherDataset(
  _project: Project,
  _input: { from: string; threadId: string; dataset: string; rename: Record<string, string>; now: string },
): Change {
  return notYet('askOnAnotherDataset');
}

export function pickDataset(_project: Project, _input: { threadId: string; dataset: string; now: string }): Change {
  return notYet('pickDataset');
}

/** Outcome, variable of interest and expected sign are fixed once the estimand has a run (5.4). */
export function editEstimand(_project: Project, _input: { threadId: string; estimand: Estimand }): Project {
  return notYet('editEstimand');
}

/** Run identity (5.10): an existing run with the same spec and hashes. */
export function findRun(
  _project: Project,
  _key: { threadId: string; spec: ModelSpec; pipelineHash: string; recipeHash: string },
): Run | undefined {
  return notYet('findRun');
}

/**
 * Adds the run with its pipeline and recipe snapshots; an existing identical run comes back unchanged, with no entry.
 * n: the run's observation count, which its RunView shows before any look. Under 250, the thread's smallSample turns
 * on and never clears (rule 10).
 */
export function recordRun(
  _project: Project,
  _input: { run: Run; clean: CleanBlock[]; terms: TermRecipe[]; n: number; now: string },
): Change & { run: Run } {
  return notYet('recordRun');
}

/** Named by what changed from its parent, for example "+ tenure, tenursq" or "SE: HC3" (5.10). */
export function runName(_project: Project, _run: Run): string {
  return notYet('runName');
}

export function noteRun(_project: Project, _input: { runId: string; note: string }): Project {
  return notYet('noteRun');
}

/** Whether smaller's regressors are a subset of larger's, on the same outcome and sample, for the nested F test. */
export function nests(_smaller: ModelSpec, _larger: ModelSpec): boolean {
  return notYet('nests');
}

export function lock(
  _project: Project,
  _input: { threadId: string; runId: string; openCards: string[]; reason?: string; now: string },
): Change {
  return notYet('lock');
}

export function unlock(_project: Project, _input: { threadId: string; now: string }): Change {
  return notYet('unlock');
}

export function promote(_project: Project, _input: { threadId: string; runId: string; now: string }): Change {
  return notYet('promote');
}

/** Records a run's first look, once the bridge's reveal has logged it. */
export function markLooked(_project: Project, _input: { runId: string; at: string }): Project {
  return notYet('markLooked');
}

/** Adds a step to the sidebar's reached steps (4.2). */
export function reach(
  _project: Project,
  _target: { dataset: string; step: DatasetStep } | { threadId: string; step: EstimandStep },
): Project {
  return notYet('reach');
}

/** null until the estimand has been locked. */
export function modelLabel(_log: LogEntry[], _threadId: string): ModelLabel | null {
  return notYet('modelLabel');
}

export function estimandMarking(_log: LogEntry[], _threadId: string): EstimandMarking {
  return notYet('estimandMarking');
}
