import type { Dataset, LogEntry, ModelSpec, Project, Run, Thread } from '@ceteris/contracts';
import { appMade } from './history';
import { changedSince } from './identity';
import { sameValue, threadOf, unchanged, type Change } from './project';
import { logged } from './replay';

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

/** Lock and see result. log: the project's log, which says which runs the app made. */
export function lock(
  project: Project,
  { threadId, runId, openCards, reason, now, log }: { threadId: string; runId: string; openCards: string[]; reason?: string; now: string; log: LogEntry[] },
): Change {
  const thread = threadOf(project, threadId);
  runOf(project, threadId, runId);
  if (appMade(log, runId)) throw new AppMadeRunError(runId);
  if (thread.lockedRunId === runId) return unchanged(project);
  const why = reason?.trim() ? { reason: reason.trim() } : {};
  return logged(project, { type: 'lock', at: now, threadId, runId, openCards, ...why });
}

/** The run's last lock in the estimand's lock log: when, with the cards left open and any reason; none for no run. */
export const lastLock = (thread: Pick<Thread, 'lockLog'>, runId: string | null): Thread['lockLog'][number] | undefined =>
  runId === null ? undefined : thread.lockLog.findLast((entry) => entry.runId === runId);

/** One lock of an estimand's: its place in the lock log, which only grows, so a lock made again is another. */
export type LockId = number;

/** Its entry is the log's last: an unlock adds one of its own. */
export const lockInForce = ({ lockedRunId, lockLog }: Pick<Thread, 'lockedRunId' | 'lockLog'>): LockId | null => (lockedRunId === null ? null : lockLog.length - 1);

/**
 * The lock that estimating spec on dataset takes off (4.3, 5.5), or null: the one in force once the locked model's data
 * changed, or once spec is another equation and that lock is the one the user set out to change.
 */
export function lockReplaced(project: Project, dataset: Dataset, thread: Thread, spec: ModelSpec, changes: LockId | null): LockId | null {
  const locked = project.runs.find((r) => r.id === thread.lockedRunId);
  if (!locked) return null;
  const inForce = lockInForce(thread);
  const moved = changedSince(project, dataset, locked, spec);
  return moved.data || (moved.equation && changes === inForce) ? inForce : null;
}

/** The change that lands a model, with the lock it replaces taken off in it (rule 2) while that is still the one in force. */
export function landing(change: Change, { threadId, replaced, now }: { threadId: string; replaced: LockId | null; now: string }): Change {
  if (replaced === null || replaced !== lockInForce(threadOf(change.project, threadId))) return change;
  const { project, entries } = unlock(change.project, { threadId, now });
  return { project, entries: [...change.entries, ...entries] };
}

export function unlock(project: Project, { threadId, now }: { threadId: string; now: string }): Change {
  const { lockedRunId } = threadOf(project, threadId);
  if (lockedRunId === null) return unchanged(project);
  return logged(project, { type: 'unlock', at: now, threadId, runId: lockedRunId });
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
  const row = robustness[lockedRunId]?.find((r) => r.runId === runId);
  if (lockedRunId === runId || (row && (standard || !row.standard))) return unchanged(project);
  return logged(project, { type: 'robustness', at: now, threadId, runId, lockedRunId, ...(standard && { standard }) });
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
