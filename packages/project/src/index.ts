// Pure domain logic over the Project model, no Electron or DOM. Each operation returns the next state and the
// log.jsonl entries that record it; the 5.10 label and 5.4 marking are worked out from the log alone (./history).
import type { EstimandStep, LogEntry, ModelSpec, Project, Run, Thread } from '@ceteris/contracts';
import { appMade } from './history';
import { sameValue, threadOf, unchanged, updateRun, updateThread, withStep, type Change } from './project';

export { builtFrom, columnName, columnRecipes, datasetColumns, frameOf, heldFor, hiddenFrom, nameNow, recipesOf, refOf, sameRef, specNow, termNames, variableName, type BuiltColumn } from './variables';
export { createProject, datasetOf, estimated, renameProject, sameValue, threadOf, type Change } from './project';
export {
  DraftRefusedError,
  estimatorName,
  draftOf,
  groupedBy,
  hausmanOf,
  panelNow,
  panelOf,
  reportsHausman,
  seStart,
  setPanel,
  specToEstimate,
  startingModel,
  unitOf,
  withPrintedTests,
  type DraftRefusal,
  type DraftSpec,
  type ModelDraft,
  type SeChoice,
} from './panel';
export { datasetLabel, projectStage, projectSummary } from './summary';
export {
  appMade,
  chanceLines,
  copiedFrom,
  countLine,
  estimandMarking,
  locks,
  modelLabel,
  rowMade,
  rowsOf,
  sampleChanges,
  threadLog,
  underLogged,
  type EstimandMarking,
  type ModelLabel,
  type ReportedResult,
} from './history';
export {
  addBuiltFrom,
  addDataset,
  changeClean,
  describeColumn,
  followKinds,
  freeName,
  namesOnly,
  readAs,
  readingFixed,
  renameLine,
  rereadDataset,
  setColumnRecipe,
  setColumnType,
  setSource,
  type ColumnType,
} from './datasets';
export { changedSince, findRun, findRunNow, readsTheSame, sameEstimator, sameModel, sameSpec, specNames, specVariables } from './identity';
export { addRun, addTest, claimRun, lostRuns, nestedTest, nests, noteRun, recordRun, runName, smallSampleIn, termsLine } from './runs';
export { changeRecipe, changeTerms, recipeFixed, renameColumn, renameInputs, renameTerm, usedBy } from './terms';
export {
  askOnAnotherDataset,
  confirmCard,
  confirmed,
  editEstimand,
  newEstimand,
  openSteps,
  pageComplete,
  pickDataset,
  reach,
  setCard,
  setReleased,
} from './estimands';

function runOf(project: Project, threadId: string, runId: string): Run {
  const run = project.runs.find((r) => r.id === runId && r.threadId === threadId);
  if (!run) throw new Error(`The estimand has no run ${runId}.`);
  return run;
}

/** Lock refused: the app made the run for a robustness row, so it is never the main model (rule 3, 5.6, 5.8). */
export class AppMadeRunError extends Error {
  override readonly name = 'AppMadeRunError';
  constructor(readonly runId: string) {
    super('This run is a robustness row Ceteris made, so it can’t be the locked model. Estimate the model on Model to lock it.');
  }
}

/** The steps a lock reaches: Result and Robustness (4.2). */
export const lockedSteps = (reached: EstimandStep[]): EstimandStep[] => withStep(withStep(reached, 'result'), 'robustness');

/** Lock and see result; it reaches lockedSteps. log: the project's log, which says which runs the app made. */
export function lock(
  project: Project,
  { threadId, runId, openCards, reason, now, log }: { threadId: string; runId: string; openCards: string[]; reason?: string; now: string; log: LogEntry[] },
): Change {
  const thread = threadOf(project, threadId);
  runOf(project, threadId, runId);
  if (appMade(log, runId)) throw new AppMadeRunError(runId);
  if (thread.lockedRunId === runId) return unchanged(project);
  const why = reason?.trim() ? { reason: reason.trim() } : {};
  return {
    project: updateThread(project, threadId, (t) => ({
      ...t,
      lockedRunId: runId,
      lockLog: [...t.lockLog, { at: now, runId, openCards, ...why }],
      reached: lockedSteps(t.reached),
    })),
    entries: [{ type: 'lock', at: now, threadId, runId, openCards, ...why }],
  };
}

/** The run's last lock in the estimand's lock log: when, with the cards left open and any reason; none for no run. */
export const lastLock = (thread: Pick<Thread, 'lockLog'>, runId: string | null): Thread['lockLog'][number] | undefined =>
  runId === null ? undefined : thread.lockLog.findLast((entry) => entry.runId === runId);

export function unlock(project: Project, { threadId, now }: { threadId: string; now: string }): Change {
  const { lockedRunId } = threadOf(project, threadId);
  if (lockedRunId === null) return unchanged(project);
  return {
    project: updateThread(project, threadId, (t) => ({ ...t, lockedRunId: null, lockLog: [...t.lockLog, { at: now, runId: null, openCards: [] }] })),
    entries: [{ type: 'unlock', at: now, threadId, runId: lockedRunId }],
  };
}

/**
 * A robustness row of lockedRunId, kept under it (5.8); nothing once that model is no longer locked. standard: one of
 * the rows the app fills in. The user promoting a row the app filled in makes it theirs.
 */
export function promote(
  project: Project,
  { threadId, runId, lockedRunId, now, standard }: { threadId: string; runId: string; lockedRunId: string; now: string; standard?: true },
): Change {
  const { robustness, lockedRunId: locked } = threadOf(project, threadId);
  runOf(project, threadId, runId);
  if (locked !== lockedRunId) return unchanged(project);
  const rows = robustness[lockedRunId] ?? [];
  const row = rows.find((r) => r.runId === runId);
  if (lockedRunId === runId || (row && (standard || !row.standard))) return unchanged(project);
  const next = row ? rows.map((r) => (r === row ? { runId } : r)) : [...rows, { runId, ...(standard && { standard }) }];
  return {
    project: updateThread(project, threadId, (t) => ({ ...t, robustness: { ...t.robustness, [lockedRunId]: next } })),
    entries: [{ type: 'robustness', at: now, threadId, runId, lockedRunId, ...(standard && { standard }) }],
  };
}

/** The rows the app couldn't add under lockedRunId, added since or not, each once with its latest reason (5.8). */
export function refusedRows(log: LogEntry[], threadId: string, lockedRunId: string): { spec: ModelSpec; reason: string }[] {
  const refused = log.flatMap((e) => (e.type === 'rowRefused' && e.threadId === threadId && e.lockedRunId === lockedRunId ? [{ spec: e.spec, reason: e.reason }] : []));
  return refused.filter(({ spec }, i) => !refused.slice(i + 1).some((later) => sameValue(later.spec, spec)));
}

/** Logs a row the app couldn't add with why; a retry that fails for the same reason says nothing new. */
export function refuseRow(
  project: Project,
  { threadId, lockedRunId, spec, reason, now, log }: { threadId: string; lockedRunId: string; spec: ModelSpec; reason: string; now: string; log: LogEntry[] },
): Change {
  if (refusedRows(log, threadId, lockedRunId).some((row) => row.reason === reason && sameValue(row.spec, spec))) return unchanged(project);
  return { project, entries: [{ type: 'rowRefused', at: now, threadId, lockedRunId, spec, reason }] };
}

/** Records a run's first look, once the bridge's reveal has logged it. */
export function markLooked(project: Project, { runId, at }: { runId: string; at: string }): Project {
  return updateRun(project, runId, (run) => (run.lookedAt === undefined ? { ...run, lookedAt: at } : run));
}
