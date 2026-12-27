import type { CleanBlock, Dataset, LogEntry, ModelSpec, Panel, Project, Run, TermRecipe, TestRequest } from '@ceteris/contracts';
import { appMade, rowMade } from './history';
import { findRun, findRunNow, recipesRead, rowsWork, sameEstimator, sameSpec, seLabel, sortedRows, specNames, specVariables } from './identity';
import { estimatorName, panelNow, unitOf } from './panel';
import { datasetOf, sameValue, threadOf, unchanged, updateRun, type Change } from './project';
import { logged } from './replay';
import { frameOf, specNow } from './variables';

/**
 * The runs the log has and the project doesn't, no save after them having gone through (5.11), but for a model estimated
 * again since. Its snapshots went with it, so any later run of the same spec counts, on the data as it then was; one
 * whose estimand was lost too is estimated again under a new one. A row the app filled in counts only as one of the model
 * now locked: Robustness fills it in again, and under no other model does anyone ask for it.
 */
export function lostRuns(project: Project, log: LogEntry[]): Set<string> {
  const held = new Set(project.runs.map((r) => r.id));
  const again = (lost: Extract<LogEntry, { type: 'run' }>, later: LogEntry[]) =>
    later.some((e) => e.type === 'run' && held.has(e.runId) && sameSpec(e.spec, lost.spec) && (e.threadId === lost.threadId || !project.threads.some((t) => t.id === lost.threadId)));
  const asked = ({ runId, threadId }: Extract<LogEntry, { type: 'run' }>) => {
    const locked = project.threads.find((t) => t.id === threadId)?.lockedRunId;
    return !appMade(log, runId) || log.some((e) => e.type === 'robustness' && e.runId === runId && e.lockedRunId === locked);
  };
  return new Set(log.flatMap((e, i) => (e.type === 'run' && !held.has(e.runId) && asked(e) && !again(e, log.slice(i + 1)) ? [e.runId] : [])));
}

const runEntry = ({ id: runId, threadId, spec, pipelineHash, recipeHash, panel, parentId }: Run, now: string, { standard, debatable, smallSample }: { standard?: true; debatable?: true; smallSample?: boolean }): LogEntry => ({
  type: 'run',
  at: now,
  runId,
  threadId,
  spec,
  pipelineHash,
  recipeHash,
  panel,
  ...(parentId !== undefined && { parentId }),
  ...(standard && { standard }),
  ...(debatable && { debatable }),
  ...(smallSample && { smallSample }),
});

/**
 * Adds the run with its pipeline and recipe snapshots; an existing identical run comes back unchanged, with no entry.
 * standard, debatable: the app made it for a robustness row of that kind (5.8). smallSample: its estimate switches the rule on (rule 10).
 */
export function addRun(
  project: Project,
  { run, clean, terms, now, ...made }: { run: Run; clean: CleanBlock[]; terms: TermRecipe[]; now: string; standard?: true; debatable?: true; smallSample?: boolean },
): Change & { run: Run } {
  const existing = findRun(project, run);
  if (existing) return { ...unchanged(project), run: existing };
  const next: Project = {
    ...project,
    runs: [...project.runs, run],
    pipelines: { ...project.pipelines, [run.pipelineHash]: project.pipelines[run.pipelineHash] ?? clean },
    recipes: { ...project.recipes, [run.recipeHash]: project.recipes[run.recipeHash] ?? terms },
  };
  return { ...logged(next, runEntry(run, now, made)), run };
}

const switchesOn = (project: Project, threadId: string, n: number) => n < 250 && !threadOf(project, threadId).smallSample;

/**
 * addRun, with n, the run's observation count, which its RunView shows before any look. Under 250, a new
 * run turns the thread's smallSample on, which never clears (rule 10).
 */
export function recordRun(
  project: Project,
  { n, ...added }: { run: Run; clean: CleanBlock[]; terms: TermRecipe[]; n: number; now: string },
): Change & { run: Run } {
  return addRun(project, { ...added, smallSample: switchesOn(project, added.run.threadId, n) });
}

/**
 * The user estimates a run again and it is logged again. One the app made for a robustness row becomes theirs, without the
 * row's flag, and its observation count n applies rule 10 as for a new run (5.10). panel: the one it is asked for
 * under now, in loaded-file names, which records the choice of pooled OLS on a panel declared since (P2.2).
 */
export function claimRun(project: Project, { runId, n, panel, now }: { runId: string; n: number; panel: Panel | null; now: string }): Change & { run: Run } {
  const held = project.runs.find((r) => r.id === runId);
  if (!held) throw new Error(`The project has no run ${runId}.`);
  const run = { ...held, panel: panelNow({ panel, clean: project.pipelines[held.pipelineHash] ?? [] }) };
  return { ...logged(project, runEntry(run, now, { smallSample: switchesOn(project, run.threadId, n) })), run };
}

/**
 * Lands the model asked, estimated on dataset with n observations: recorded, or the run it already is by then, claimed
 * when that has yet to be the user's own choice, as a robustness row's model or pooled OLS on a panel declared since
 * (P2.2). reopened: false for a run new to the user, one just recorded or a standard row's.
 */
export function landRun(
  project: Project,
  { asked, dataset, n, now, log }: { asked: Run; dataset: Dataset; n: number; now: string; log: LogEntry[] },
): Change & { run: Run; reopened: boolean } {
  const held = findRunNow(project, dataset, asked.threadId, asked.spec);
  if (!held) return { ...recordRun(project, { run: asked, clean: dataset.clean, terms: dataset.terms, n, now: asked.createdAt }), reopened: false };
  const claims = rowMade(log, held.id) || (dataset.panel !== null && !held.panel);
  return { ...(claims ? claimRun(project, { runId: held.id, n, panel: dataset.panel, now }) : { ...unchanged(project), run: held }), reopened: !appMade(log, held.id) };
}

const plural = (count: number, word: string) => `${String(count)} ${word}${count === 1 ? '' : 's'}`;

/** A model's terms, and a 2SLS one's instruments after them (P2.3). */
export const termsLine = ({ regressors, estimator }: ModelSpec): string =>
  `${regressors.join(', ')}${estimator.kind === '2sls' ? ` · instruments: ${estimator.instruments.join(', ')}` : ''}`;

/**
 * Named by what changed from its parent, under its own names, for example "+ tenure, tenursq" or "SE: HC3" (5.10); a
 * first run by its terms and instruments. A new name for a name the parent reads, in Clean or of a built variable, is "Renamed", and a
 * Rename of another column is none.
 */
export function runName(project: Project, run: Run): string {
  const terms = termsLine(run.spec);
  const parent = project.runs.find((r) => r.id === run.parentId);
  if (!parent) return terms;
  const hash = threadOf(project, run.threadId).dataset;
  if (hash === null) throw new Error(`Run ${run.id} belongs to no estimand with a dataset.`);
  const dataset = datasetOf(project, hash);
  const [frame, parentFrame] = [frameOf(project, dataset, run), frameOf(project, dataset, parent)];
  const now = run.spec;
  const then = specNow(project, frame, parent);
  const added = now.regressors.filter((r) => !then.regressors.includes(r));
  const removed = then.regressors.filter((r) => !now.regressors.includes(r));
  const dropped = sortedRows(now).filter((row) => !sortedRows(then).includes(row));
  const restored = sortedRows(then).filter((row) => !sortedRows(now).includes(row));
  const readNow = specNames(then);
  const renames = specNames(parent.spec).flatMap((from, i) => {
    const to = readNow[i] ?? from;
    return from === to ? [] : [`${from} → ${to}`];
  });
  const sameKind = now.estimator.kind === then.estimator.kind;
  const recipes = specVariables(now).filter((r) => {
    const j = specVariables(then).indexOf(r);
    return j >= 0 && !sameValue(recipesRead(frame, [r]), recipesRead(parentFrame, [specVariables(parent.spec)[j] ?? r]));
  });
  const iv = ({ estimator }: ModelSpec) => (estimator.kind === '2sls' ? estimator : null);
  const [ivNow, ivThen] = [iv(now), iv(then)];
  const gained = ivNow?.instruments.filter((name) => !ivThen?.instruments.includes(name)) ?? [];
  const lost = ivThen?.instruments.filter((name) => !ivNow?.instruments.includes(name)) ?? [];
  const changes = [
    !sameKind && `Estimator: ${estimatorName(now.estimator.kind, run.panel !== null)}`,
    added.length > 0 && `+ ${added.join(', ')}`,
    removed.length > 0 && `Without ${removed.join(', ')}`,
    dropped.length > 0 && `Without ${plural(dropped.length, 'influential point')}`,
    restored.length > 0 && `With ${plural(restored.length, 'point')} back`,
    ivNow !== null && ivThen !== null && ivNow.endogenous !== ivThen.endogenous && `Instruments for ${ivNow.endogenous}`,
    ivNow !== null && gained.length > 0 && `+ ${gained.length === 1 ? 'instrument' : 'instruments'}: ${gained.join(', ')}`,
    ivNow !== null && lost.length > 0 && `Without ${lost.length === 1 ? 'instrument' : 'instruments'}: ${lost.join(', ')}`,
    sameKind && unitOf(now) !== unitOf(then) && `Unit: ${unitOf(now) ?? ''}`,
    seLabel(now) !== seLabel(then) && `SE: ${seLabel(now)}`,
    !sameValue(rowsWork(frame), rowsWork(parentFrame)) && 'Clean changed',
    renames.length > 0 && `Renamed: ${[...new Set(renames)].join(', ')}`,
    recipes.length > 0 && `Recipe changed: ${recipes.join(', ')}`,
  ].filter((change) => change !== false);
  return changes.join('; ') || terms;
}

export function noteRun(project: Project, { runId, note }: { runId: string; note: string }): Project {
  const trimmed = note.trim();
  return updateRun(project, runId, ({ note: _old, ...run }) => (trimmed ? { ...run, note: trimmed } : run));
}

/** Keeps the tests run on a run, so they rerun after a reopen. */
export function addTest(project: Project, { runId, test }: { runId: string; test: TestRequest }): Project {
  return updateRun(project, runId, (run) => (run.tests.some((t) => sameValue(t, test)) ? run : { ...run, tests: [...run.tests, test] }));
}

/** Whether smaller's regressors are a subset of larger's, on the same outcome, estimator and sample, for the nested F test. */
export function nests(smaller: ModelSpec, larger: ModelSpec): boolean {
  const extra = new Set(larger.regressors);
  return (
    smaller.outcome === larger.outcome &&
    sameEstimator(smaller, larger) &&
    JSON.stringify(sortedRows(smaller)) === JSON.stringify(sortedRows(larger)) &&
    smaller.regressors.every((r) => extra.delete(r)) &&
    extra.size > 0
  );
}

/** Test the difference on bigger, which nests smaller (5.5), so its frame has every variable smaller reads. */
export function nestedTest(project: Project, bigger: Run, smaller: Run): TestRequest {
  const dataset = datasetOf(project, threadOf(project, bigger.threadId).dataset ?? '');
  const spec = specNow(project, frameOf(project, dataset, bigger), smaller);
  const own = specNames(smaller.spec);
  const was = new Map(specNames(spec).map((name, i) => [name, own[i] ?? name]));
  const renamed = [...was].flatMap(([name, before]) => (name === before ? [] : [{ name, was: before }]));
  const { id: runId, pipelineHash, recipeHash } = smaller;
  return { kind: 'nested', against: { runId, spec, pipelineHash, recipeHash, ...(renamed.length > 0 && { renamed }) } };
}
