// What log.jsonl alone says about an estimand (5.4, 5.10): its model's label, whether it was planned, and the report's
// count, chance and sample-change lines.
import type { LogEntry, Run, Thread } from '@ceteris/contracts';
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

/** The dataset the estimand uses: the one it was created on, or the last it picked. */
function datasetUsed(log: LogEntry[], threadId: string): string | null {
  const entry = log.findLast((e) => (e.type === 'estimandCreated' || e.type === 'datasetPicked') && e.threadId === threadId);
  return entry?.type === 'estimandCreated' || entry?.type === 'datasetPicked' ? entry.dataset : null;
}

/** The estimand Ask on another dataset copied this one from, and the dataset it stood on then; null for one not copied. */
export function copiedFrom(log: LogEntry[], threadId: string): { from: string; dataset: string | null } | null {
  const index = log.findIndex((e) => e.type === 'estimandCreated' && e.threadId === threadId);
  const created = log[index];
  if (created?.type !== 'estimandCreated' || created.from === undefined) return null;
  return { from: created.from, dataset: datasetUsed(log.slice(0, index), created.from) };
}

/**
 * The app made the run for a standard robustness row (5.8): it leaves rows out, which only the app does (rule 3), or
 * the user hasn't estimated it since. Such a run is never the main model.
 */
export const appMade = (log: LogEntry[], runId: string): boolean => everyRun(log, runId, forStandardRow);

/** The app made the run for any robustness row, one without a debatable control included, and the user hasn't estimated it since. */
export const rowMade = (log: LogEntry[], runId: string): boolean => everyRun(log, runId, (e) => e.debatable === true || forStandardRow(e));

type RunEntry = Extract<LogEntry, { type: 'run' }>;
const forStandardRow = ({ standard, spec }: RunEntry) => standard === true || (spec.excludeRows?.length ?? 0) > 0;
const everyRun = (log: LogEntry[], runId: string, made: (entry: RunEntry) => boolean) => {
  const runs = log.filter((e) => e.type === 'run' && e.runId === runId);
  return runs.length > 0 && runs.every((e) => e.type === 'run' && made(e));
};

/** The run with the panel its last entry has, which a save that failed after a claim left out of the project (5.11). */
export function underLogged(log: LogEntry[], run: Run): Run {
  const last = log.findLast((e) => e.type === 'run' && e.runId === run.id);
  return last?.type === 'run' ? { ...run, panel: last.panel } : run;
}

/** The estimand's own entries. */
export const threadLog = (log: LogEntry[], threadId: string): LogEntry[] => log.filter((entry) => 'threadId' in entry && entry.threadId === threadId);

/** The estimand's lock and lock log as its entries made them (lock, unlock), which a reopen takes over the project's. */
export function locks(log: LogEntry[], threadId: string): Pick<Thread, 'lockedRunId' | 'lockLog'> {
  const lockLog = threadLog(log, threadId).flatMap((e): Thread['lockLog'] => {
    if (e.type === 'lock') return [{ at: e.at, runId: e.runId, openCards: e.openCards, ...(e.reason !== undefined && { reason: e.reason }) }];
    return e.type === 'unlock' ? [{ at: e.at, runId: null, openCards: [] }] : [];
  });
  return { lockedRunId: lockLog.at(-1)?.runId ?? null, lockLog };
}

/** The estimand's robustness rows as its entries made them (promote), by locked model, for the runs held: the project's. */
export function rowsOf(log: LogEntry[], threadId: string, held: Set<string>): Thread['robustness'] {
  const rows: Thread['robustness'] = {};
  for (const e of threadLog(log, threadId)) {
    if (e.type !== 'robustness' || !held.has(e.runId)) continue;
    const under = (rows[e.lockedRunId] ??= []);
    const row = { runId: e.runId, ...(e.standard && { standard: e.standard }) };
    const at = under.findIndex((r) => r.runId === e.runId);
    if (at < 0) under.push(row);
    else under[at] = row;
  }
  return rows;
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
 * Exploratory names the first other estimand looked at on this one's dataset: something was still to be set, or changed,
 * after that look. A look counts on the dataset it was made on. The question must be in place at that look: writing it
 * anew later is only its wording. The first estimate settles the marking, and sets whatever was missing. Its page changes
 * after that only when the project lost the run, and then only a planned one is judged again.
 */
export function estimandMarking(log: LogEntry[], threadId: string): EstimandMarking {
  const copy = copiedFrom(log, threadId);
  const uses = new Map<string, string | null>();
  const firstLooks = new Map<string, string>();
  let page: Extract<LogEntry, { type: 'estimandDefined' }> | undefined;
  let late = false;
  let settled: EstimandMarking | undefined;
  const lookedAt = () => firstLooks.get(uses.get(threadId) ?? '');
  const changed = () => {
    late = lookedAt() !== undefined;
    settled = undefined;
  };
  const judge = (): EstimandMarking => {
    const after = lookedAt();
    const set = page?.question && page.outcome && page.focus;
    return after !== undefined && (late || !set) ? { kind: 'exploratory', after } : copyMarking(log, uses.get(threadId) ?? null, copy);
  };
  for (const entry of log) {
    const own = 'threadId' in entry && entry.threadId === threadId;
    if (entry.type === 'estimandCreated' || entry.type === 'datasetPicked') {
      uses.set(entry.threadId, entry.dataset);
      if (own) changed();
    } else if (entry.type === 'look' && !own) {
      const dataset = uses.get(entry.threadId) ?? null;
      if (dataset === null || firstLooks.has(dataset)) continue;
      firstLooks.set(dataset, entry.threadId);
      if (dataset === uses.get(threadId) && !page?.question) late = true;
    } else if (entry.type === 'estimandDefined' && own) {
      if (!page || !sameRef(page.outcome, entry.outcome) || !sameRef(page.focus, entry.focus)) changed();
      page = entry;
    } else if (entry.type === 'run' && own) {
      settled ??= judge();
      if (settled.kind === 'exploratory') return settled;
    }
  }
  return settled ?? judge();
}

/** What a copy's rows say of it, on dataset: over 10 percent of them shared with its source's make it no fresh test of the lead. */
function copyMarking(log: LogEntry[], dataset: string | null, copy: ReturnType<typeof copiedFrom>): EstimandMarking {
  if (copy === null || copy.dataset === null || dataset === null) return { kind: 'planned' };
  const share = overlap(log, dataset, copy.dataset);
  if (share === null) return { kind: 'planned', uncompared: { from: copy.from } };
  return share !== undefined && share > 0.1 ? { kind: 'exploratory', overlap: { from: copy.from, share } } : { kind: 'planned' };
}

/** The share of target's rows found in source's, from the entry of whichever was read last. */
function overlap(log: LogEntry[], target: string, source: string): number | null | undefined {
  const shares = log.flatMap((entry) =>
    entry.type === 'datasetAdded' || entry.type === 'datasetReread'
      ? entry.overlaps.flatMap((o) => [
          { of: entry.dataset, in: o.with, share: o.share },
          { of: o.with, in: entry.dataset, share: o.reverse },
        ])
      : [],
  );
  return shares.findLast((s) => s.of === target && s.in === source)?.share;
}

/** The report's opening count, for example "5 estimands: 2 planned, 3 exploratory" (5.10). */
export function countLine(log: LogEntry[]): string {
  const threads = new Set(log.flatMap((entry) => (entry.type === 'estimandCreated' ? [entry.threadId] : [])));
  const exploratory = [...threads].filter((id) => estimandMarking(log, id).kind === 'exploratory').length;
  return `${String(threads.size)} estimand${threads.size === 1 ? '' : 's'}: ${String(threads.size - exploratory)} planned, ${String(exploratory)} exploratory`;
}

/**
 * One reported result: its outcome and variable of interest by name, and whether it is significant at 5 percent, null
 * when the data can't say (section 8).
 */
export type ReportedResult = { threadId: string; outcome: string; focus: string; significant: boolean | null };

/**
 * 5.10's chance line, for each outcome and variable of interest that several exploratory estimands test: how many were
 * significant beside how many chance alone would give, for example "1 of 12 significant; about 0.6 expected by chance".
 * A result whose significance the data can't give is in neither number.
 */
export function chanceLines(log: LogEntry[], results: ReportedResult[]): { outcome: string; focus: string; line: string }[] {
  const groups = new Map<string, { outcome: string; focus: string; significant: number; of: number }>();
  for (const { threadId, outcome, focus, significant } of results) {
    if (significant === null || estimandMarking(log, threadId).kind !== 'exploratory') continue;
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
  const dataset = datasetUsed(log, threadId);
  const firstLook = log.findIndex((entry) => entry.type === 'look' && entry.threadId === threadId);
  if (firstLook < 0) return [];
  return log.slice(firstLook).filter((entry): entry is SampleChange => entry.type === 'sampleChange' && entry.dataset === dataset);
}
