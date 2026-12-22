// What log.jsonl alone says about an estimand (5.4, 5.10): its model's label, whether it was planned, and the report's
// count, chance and sample-change lines.
import type { LogEntry, Panel, Thread } from '@ceteris/contracts';
import { sameRef } from './variables';

/** The reported model's label (5.10). */
export type ModelLabel = { kind: 'pre-specified' } | { kind: 'chosen-after'; looked: number; of: number };

/** 5.4: planned, or exploratory because it was set after another's look, or was copied onto data sharing rows with its source's. */
export type EstimandMarking =
  | { kind: 'planned' }
  // A copy whose rows couldn't be compared with its source's: counted planned, and the report says it couldn't compare.
  | { kind: 'planned'; uncompared: { from: string } }
  | { kind: 'exploratory'; after: string }
  | { kind: 'exploratory'; overlap: { from: string; share: number } };

type SampleChange = Extract<LogEntry, { type: 'sampleChange' }>;

/** The dataset each estimand uses: the one it was created on, or the last it picked. */
function datasets(log: LogEntry[]): Map<string, string | null> {
  const uses = new Map<string, string | null>();
  for (const entry of log) {
    if (entry.type === 'estimandCreated' || entry.type === 'datasetPicked') uses.set(entry.threadId, entry.dataset);
  }
  return uses;
}

/**
 * The app made the run for a standard robustness row (5.8): it leaves rows out, which only the app does (rule 3), or
 * the user hasn't estimated it since. Such a run is never the main model.
 */
export const appMade = (log: LogEntry[], runId: string): boolean => {
  const runs = log.filter((e) => e.type === 'run' && e.runId === runId);
  return runs.length > 0 && runs.every((e) => e.type === 'run' && (e.standard || (e.spec.excludeRows?.length ?? 0) > 0));
};

/** The panel its dataset was declared as when the run was last estimated, or null: one row per unit, so the user chose no estimator (P2.2). */
export function panelAt(log: LogEntry[], dataset: string, runId: string): Panel | null {
  const run = log.findLastIndex((e) => e.type === 'run' && e.runId === runId);
  const declared = log.slice(0, run + 1).findLast((e) => e.type === 'panelChange' && e.dataset === dataset);
  return declared?.type === 'panelChange' ? declared.panel : null;
}

/** The estimand's entries with each undone lock left out along with its undo, so the label reads no lock whose result was never shown (rule 2). */
export function threadLog(log: LogEntry[], threadId: string): LogEntry[] {
  const kept: LogEntry[] = [];
  for (const entry of log) {
    if (!('threadId' in entry) || entry.threadId !== threadId) continue;
    if (entry.type !== 'lockUndone') kept.push(entry);
    else {
      const undone = kept.findLastIndex((e) => e.type === 'lock');
      if (kept[undone]?.type === 'lock' && kept[undone].runId === entry.runId) kept.splice(undone, 1);
    }
  }
  return kept;
}

/** The estimand's lock and lock log as its entries made them (lock, unlock, undoLock), which a reopen takes over the project's. */
export function locks(log: LogEntry[], threadId: string): Pick<Thread, 'lockedRunId' | 'lockLog'> {
  const lockLog = threadLog(log, threadId).flatMap((e): Thread['lockLog'] => {
    if (e.type === 'lock') return [{ at: e.at, runId: e.runId, openCards: e.openCards, ...(e.reason !== undefined && { reason: e.reason }) }];
    return e.type === 'unlock' ? [{ at: e.at, runId: null, openCards: [] }] : [];
  });
  return { lockedRunId: lockLog.at(-1)?.runId ?? null, lockLog };
}

/** null until the estimand has a locked model. */
export function modelLabel(log: LogEntry[], threadId: string): ModelLabel | null {
  let locked: string | null = null;
  let lockedAt = -1;
  let atFirstLook: string | null | undefined;
  const entries = threadLog(log, threadId);
  for (const [index, entry] of entries.entries()) {
    if (entry.type === 'lock') [locked, lockedAt] = [entry.runId, index];
    if (entry.type === 'unlock') locked = null;
    if (entry.type === 'look' && atFirstLook === undefined) atFirstLook = locked;
  }
  if (locked === null) return null;
  // No look yet: the locked model is the one the first look will show.
  if (atFirstLook === undefined || atFirstLook === locked) return { kind: 'pre-specified' };
  const before = entries.slice(0, lockedAt);
  // A run the app made for a standard robustness row (5.8) counts in neither until the user estimated or promoted it;
  // lock refuses one the user hasn't estimated, so the reported model always counts.
  const chosen = (runId: string) => !appMade(before, runId) || before.some((e) => e.type === 'robustness' && !e.standard && e.runId === runId);
  const counted = (type: 'look' | 'run') => new Set(before.flatMap((e) => (e.type === type && chosen(e.runId) ? [e.runId] : []))).size;
  return { kind: 'chosen-after', looked: counted('look'), of: counted('run') };
}

/**
 * The estimand whose look came before this one was set as it stood at its first estimate, on the dataset it stood on, or
 * undefined. The question must be in place at the first look: writing it anew after that is only its wording. One still
 * missing any of the three is set by its first estimate, which fixes it, or not yet.
 */
function setAfter(log: LogEntry[], threadId: string, uses: Map<string, string | null>): string | undefined {
  const dataset = uses.get(threadId) ?? null;
  let page: Extract<LogEntry, { type: 'estimandDefined' }> | undefined;
  let seen: string | undefined;
  let after: string | undefined;
  for (const entry of log) {
    if (!('threadId' in entry)) continue;
    if (entry.threadId !== threadId) {
      if (entry.type !== 'look' || dataset === null || uses.get(entry.threadId) !== dataset) continue;
      if (seen === undefined && !page?.question) after = entry.threadId;
      seen = entry.threadId;
    } else if (entry.type === 'run') break;
    else if (entry.type === 'datasetPicked') after = seen;
    else if (entry.type === 'estimandDefined') {
      if (!page || !sameRef(page.outcome, entry.outcome) || !sameRef(page.focus, entry.focus)) after = seen;
      page = entry;
    }
  }
  return page?.question && page.outcome && page.focus ? after : seen;
}

export function estimandMarking(log: LogEntry[], threadId: string): EstimandMarking {
  const created = log.find((entry) => entry.type === 'estimandCreated' && entry.threadId === threadId);
  if (created?.type !== 'estimandCreated') return { kind: 'planned' };
  const uses = datasets(log);
  const after = setAfter(log, threadId, uses);
  if (after !== undefined) return { kind: 'exploratory', after };
  const { from } = created;
  const dataset = uses.get(threadId) ?? null;
  const source = from === undefined ? null : (uses.get(from) ?? null);
  if (from === undefined || dataset === null || source === null) return { kind: 'planned' };
  const share = overlap(log, dataset, source);
  if (share === null) return { kind: 'planned', uncompared: { from } };
  // Over 10 percent of its rows shared: the copy is no fresh test of the lead.
  if (share !== undefined && share > 0.1) return { kind: 'exploratory', overlap: { from, share } };
  return { kind: 'planned' };
}

/** The share of target's rows found in source's, from the datasetAdded entry of whichever was added later. */
function overlap(log: LogEntry[], target: string, source: string): number | null | undefined {
  const shares = log.flatMap((entry) =>
    entry.type === 'datasetAdded'
      ? entry.overlaps.flatMap((o) => [
          { of: entry.dataset, in: o.with, share: o.share },
          { of: o.with, in: entry.dataset, share: o.reverse },
        ])
      : [],
  );
  return shares.find((s) => s.of === target && s.in === source)?.share;
}

/** The report's opening count, for example "5 estimands: 2 planned, 3 exploratory" (5.10). */
export function countLine(log: LogEntry[]): string {
  const threads = new Set(log.flatMap((entry) => (entry.type === 'estimandCreated' ? [entry.threadId] : [])));
  const exploratory = [...threads].filter((id) => estimandMarking(log, id).kind === 'exploratory').length;
  return `${String(threads.size)} estimand${threads.size === 1 ? '' : 's'}: ${String(threads.size - exploratory)} planned, ${String(exploratory)} exploratory`;
}

/** One reported result: its outcome and variable of interest by name, and whether it is significant at 5 percent. */
export type ReportedResult = { threadId: string; outcome: string; focus: string; significant: boolean };

/**
 * 5.10's chance line, for each outcome and variable of interest that several exploratory estimands test: how many were
 * significant beside how many chance alone would give, for example "1 of 12 significant; about 0.6 expected by chance".
 */
export function chanceLines(log: LogEntry[], results: ReportedResult[]): { outcome: string; focus: string; line: string }[] {
  const groups = new Map<string, { outcome: string; focus: string; significant: number; of: number }>();
  for (const { threadId, outcome, focus, significant } of results) {
    if (estimandMarking(log, threadId).kind !== 'exploratory') continue;
    const key = JSON.stringify([outcome, focus]);
    const group = groups.get(key) ?? { outcome, focus, significant: 0, of: 0 };
    groups.set(key, { ...group, significant: group.significant + (significant ? 1 : 0), of: group.of + 1 });
  }
  return [...groups.values()]
    .filter((group) => group.of > 1)
    .map(({ outcome, focus, significant, of }) => ({
      outcome,
      focus,
      line: `${String(significant)} of ${String(of)} significant; about ${String(Number((of * 0.05).toPrecision(2)))} expected by chance`,
    }));
}

/** The Clean changes on the estimand's dataset after its first look, which its report lists (rule 3). */
export function sampleChanges(log: LogEntry[], threadId: string): SampleChange[] {
  const dataset = datasets(log).get(threadId);
  const firstLook = log.findIndex((entry) => entry.type === 'look' && entry.threadId === threadId);
  if (firstLook < 0) return [];
  return log.slice(firstLook).filter((entry): entry is SampleChange => entry.type === 'sampleChange' && entry.dataset === dataset);
}
