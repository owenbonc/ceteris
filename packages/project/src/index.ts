// Pure domain logic over the Project model, no Electron or DOM. Each operation returns the next state and the
// log.jsonl entries that record it; the 5.10 label and 5.4 marking are worked out from the log alone (./history).
import { termRecipe, variableRef, type CardState, type CleanBlock, type ColumnRecipe, type Dataset, type DatasetStep, type Estimand, type EstimandStep, type LogEntry, type ModelSpec, type Panel, type Project, type Run, type TermRecipe, type TestRequest, type Thread, type VariableRef } from '@ceteris/contracts';
import { changeClean, freeName, rowWork } from './datasets';
import { appMade } from './history';
import { draftOf, estimatorName, followsUnit, panelNow, seStart, underUnit, unitChanged, unitOf } from './panel';
import { datasetOf, estimated, sameValue, threadOf, unchanged, updateDataset, updateRun, updateThread, withStep, type Change } from './project';
import { columnName, frameOf, heldFor, refOf, sameRef, specNow, termNames, variableName } from './variables';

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

function runOf(project: Project, threadId: string, runId: string): Run {
  const run = project.runs.find((r) => r.id === runId && r.threadId === threadId);
  if (!run) throw new Error(`The estimand has no run ${runId}.`);
  return run;
}

const blankEstimand: Estimand = { text: '', outcome: null, focus: null, unit: null, reading: null, expected: null };

function freshThread(id: string, dataset: string | null, estimand: Estimand): Thread {
  return { id, dataset, estimand, smallSample: false, lockedRunId: null, reached: ['estimand'], lockLog: [], cards: [], robustness: {}, released: [] };
}

const recipeOf = (dataset: Dataset, name: string) => dataset.terms.find((r) => termNames(r).includes(name));

const inputKey = (dataset: Dataset, name: string) => JSON.stringify(refOf(name, dataset.meta.columns, dataset.clean, dataset.terms) ?? { name });

const meaning = (dataset: Dataset, recipe: TermRecipe) => ({
  kind: recipe.kind,
  inputs: recipe.inputs.map((input) => inputKey(dataset, input)),
  params: recipe.kind === 'dummies' ? { base: recipe.params.base, dummies: recipe.params.dummies.map(({ id, values }) => ({ id, values })) } : recipe.params,
});

/** Why the recipe can't go, or null: a recipe among terms built from it, an estimand about it, or a run whose model used it (5.5). */
function usedIn(project: Project, dataset: Dataset, recipe: TermRecipe, terms: TermRecipe[]): string | null {
  const names = new Set(termNames(recipe));
  const builtOn = terms.find((r) => r.id !== recipe.id && r.inputs.some((input) => names.has(input)));
  if (builtOn) return `${builtOn.name} is built from it.`;
  const threads = project.threads.filter((t) => t.dataset === dataset.meta.hash);
  const about = threads.find((t) => [t.estimand.outcome, t.estimand.focus].some((ref) => ref !== null && 'term' in ref && ref.term === recipe.id));
  if (about) return `${about.estimand.text ? `The estimand “${about.estimand.text}”` : 'An estimand'} is about it.`;
  const ids = new Set(threads.map((t) => t.id));
  const run = project.runs.find((r) => {
    const snapshot = project.recipes[r.recipeHash]?.find((s) => s.id === recipe.id);
    return ids.has(r.threadId) && snapshot !== undefined && termNames(snapshot).some((name) => specVariables(r.spec).includes(name));
  });
  return run ? `Run “${runName(project, run)}” uses it.` : null;
}

/** Why a built variable can't be deleted, or null when no estimand, run or other recipe uses it (5.5). */
export function usedBy(project: Project, dataset: string, recipeId: string): string | null {
  const own = datasetOf(project, dataset);
  const recipe = own.terms.find((r) => r.id === recipeId);
  return recipe ? usedIn(project, own, recipe, own.terms) : null;
}

/**
 * Why a built variable's recipe can't change, or null. An estimated estimand's outcome and variable of interest are
 * fixed (5.4), and so is every recipe either is built from, however indirectly.
 */
export function recipeFixed(project: Project, dataset: string, recipeId: string): string | null {
  const own = datasetOf(project, dataset);
  for (const thread of project.threads) {
    if (thread.dataset !== dataset || !estimated(project, thread.id)) continue;
    const { outcome, focus } = thread.estimand;
    const fixed = new Set([outcome, focus].flatMap((ref) => (ref !== null && 'term' in ref ? [ref.term] : [])));
    // A Set's iteration reaches the recipes added while it runs.
    for (const id of fixed) for (const input of own.terms.find((r) => r.id === id)?.inputs ?? []) {
      const recipe = recipeOf(own, input);
      if (recipe) fixed.add(recipe.id);
    }
    if (fixed.has(recipeId)) {
      const named = thread.estimand.text ? `“${thread.estimand.text}”` : 'An estimand';
      return `${named} has been estimated, and its outcome or variable of interest is this variable or is built from it, so its recipe is fixed (5.4). Start a new estimand to ask about another variable.`;
    }
  }
  return null;
}

/**
 * The dataset's built variables. A recipe keeps what it makes: a label, a note or a dummy's name may change, but a
 * changed recipe is a new recipe (changeRecipe), so earlier runs keep theirs (5.5); a recipe in use can't be deleted;
 * no two variables share a name.
 */
export function changeTerms(project: Project, { dataset, terms }: { dataset: string; terms: TermRecipe[] }): Project {
  const before = datasetOf(project, dataset);
  const after = { ...before, terms };
  for (const old of before.terms) {
    const now = terms.find((r) => r.id === old.id);
    if (now && !sameValue(meaning(before, old), meaning(after, now))) {
      throw new Error(`A changed recipe is saved as a new recipe, so ${old.name} keeps its own (5.5).`);
    }
    const why = now ? null : usedIn(project, before, old, terms);
    if (why) throw new Error(`${old.name} can’t be deleted: ${why}`);
  }
  const names = [...before.meta.columns.map((c) => columnName(c.name, before.clean)), ...terms.flatMap(termNames)];
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) throw new Error(`Another variable is already called ${twice}; each needs a name of its own.`);
  return updateDataset(project, dataset, (d) => ({ ...d, terms }));
}

/** A built variable's recipe changed (5.5): the new recipe joins under its own id; the old one stays while anything uses it. */
export function changeRecipe(project: Project, { dataset, from, recipe }: { dataset: string; from: string; recipe: TermRecipe }): Project {
  const fixed = recipeFixed(project, dataset, from);
  if (fixed) throw new Error(fixed);
  const own = datasetOf(project, dataset);
  const old = own.terms.find((r) => r.id === from);
  if (!old) throw new Error(`The dataset has no recipe ${from}.`);
  if (own.terms.some((r) => r.id === recipe.id)) throw new Error('A changed recipe is saved as a new recipe, under an id of its own (5.5).');
  const kept = usedIn(project, own, old, own.terms) !== null;
  return changeTerms(project, { dataset, terms: [...own.terms.filter((r) => kept || r.id !== from), recipe] });
}

/** The recipes with every input named from renamed to its new name, as a rename reaches every recipe built on it. */
export const renameInputs = (terms: TermRecipe[], from: string, to: string): TermRecipe[] =>
  terms.map((r) => (r.inputs.includes(from) ? termRecipe.parse({ ...r, inputs: r.inputs.map((input) => (input === from ? to : input)) }) : r));

/** Renames a built variable: its recipe's name, or one dummy's; the recipes built on it follow. Its recipe stays. */
export function renameTerm(terms: TermRecipe[], ref: Extract<VariableRef, { term: string }>, to: string): TermRecipe[] {
  const recipe = terms.find((r) => r.id === ref.term);
  const from = recipe?.kind === 'dummies' ? recipe.params.dummies.find((d) => d.id === ref.dummy)?.name : recipe?.name;
  if (from === undefined) return terms;
  const renamed = terms.map((r): TermRecipe => {
    if (r.id !== ref.term) return r;
    if (r.kind !== 'dummies') return { ...r, name: to };
    return { ...r, params: { ...r.params, dummies: r.params.dummies.map((d) => (d.id === ref.dummy ? { ...d, name: to } : d)) } };
  });
  return renameInputs(renamed, from, to);
}

/**
 * A loaded column renamed from its details card: a Rename block in Clean, logged as a sample change (5.2), and every
 * recipe built on the column following its new name, in one change.
 */
export function renameColumn(
  project: Project,
  { dataset, column, to, blockId, pipelineHash, now }: { dataset: string; column: string; to: string; blockId: string; pipelineHash: string; now: string },
): Change {
  const own = datasetOf(project, dataset);
  const from = columnName(column, own.clean);
  const block: CleanBlock = { id: blockId, enabled: true, kind: 'rename', params: { from, to } };
  return changeClean(project, { dataset, clean: [...own.clean, block], pipelineHash, now });
}

/** Logs each change of the outcome or the variable of interest, and the question written or emptied, but not its wording (5.4). */
function defined(threadId: string, before: Estimand, { text, outcome, focus }: Estimand, now: string): LogEntry[] {
  const question = text !== '';
  const same = question === (before.text !== '') && sameRef(before.outcome, outcome) && sameRef(before.focus, focus);
  return same ? [] : [{ type: 'estimandDefined', at: now, threadId, question, outcome, focus }];
}

export function newEstimand(
  project: Project,
  { threadId, text, dataset, now }: { threadId: string; text: string; dataset: string | null; now: string },
): Change {
  return {
    project: { ...project, threads: [...project.threads, freshThread(threadId, dataset, { ...blankEstimand, text })] },
    entries: [{ type: 'estimandCreated', at: now, threadId, dataset }],
  };
}

const made = (recipe: TermRecipe) => ({
  kind: recipe.kind,
  inputs: recipe.inputs,
  params: recipe.kind === 'dummies' ? { base: recipe.params.base, groups: recipe.params.dummies.map((d) => d.values) } : recipe.params,
});

function freed(recipe: TermRecipe, id: string, taken: Set<string>): TermRecipe {
  const free = (name: string) => {
    const unique = freeName(name, taken);
    taken.add(unique);
    return unique;
  };
  if (recipe.kind !== 'dummies') return { ...recipe, id, name: free(recipe.name) };
  return { ...recipe, id, params: { ...recipe.params, dummies: recipe.params.dummies.map((d) => ({ ...d, name: free(d.name) })) } };
}

/**
 * Copies the estimand onto another dataset (5.4); rename maps its variables to the new dataset's names where they differ.
 * A variable the new dataset lacks is left blank, so the estimand's page asks for it. A built term is the new dataset's
 * recipe that makes the same thing, else a copy under a new id and a free name, when the new dataset has every input.
 */
export function askOnAnotherDataset(
  project: Project,
  {
    from,
    threadId,
    dataset,
    rename,
    now,
    newId,
  }: { from: string; threadId: string; dataset: string; rename: Record<string, string>; now: string; newId: () => string },
): Change {
  const source = threadOf(project, from);
  if (source.dataset === dataset) throw new Error('Ask on another dataset needs a dataset other than the estimand’s own.');
  const target = datasetOf(project, dataset);
  const recipes = source.dataset === null ? [] : datasetOf(project, source.dataset).terms;
  let terms = target.terms;
  const names = () => new Set([...target.meta.columns.map((c) => columnName(c.name, target.clean)), ...terms.flatMap(termNames)]);
  const copy = (ref: VariableRef | null): VariableRef | null => {
    if (ref === null) return null;
    if ('column' in ref) {
      const column = heldFor(rename, ref.column) ?? ref.column;
      return target.meta.columns.some((c) => c.name === column) ? { column } : null;
    }
    const recipe = recipes.find((r) => r.id === ref.term);
    if (!recipe) return null;
    const wanted = termRecipe.parse({ ...recipe, inputs: recipe.inputs.map((input) => heldFor(rename, input) ?? input) });
    if (!wanted.inputs.every((input) => names().has(input))) return null;
    const same = terms.find((r) => sameValue(made(r), made(wanted)));
    const found = same ?? freed(wanted, newId(), names());
    if (!same) terms = [...terms, found];
    if (ref.dummy === undefined) return { term: found.id };
    const values = recipe.kind === 'dummies' ? recipe.params.dummies.find((d) => d.id === ref.dummy)?.values : undefined;
    const dummy = found.kind === 'dummies' ? found.params.dummies.find((d) => sameValue(d.values, values)) : undefined;
    return dummy ? { term: found.id, dummy: dummy.id } : null;
  };
  const { text, outcome, focus, unit, reading, expected } = source.estimand;
  const estimand: Estimand = { text, outcome: copy(outcome), focus: copy(focus), unit, reading, expected };
  const next = updateDataset(project, dataset, (d) => ({ ...d, terms }));
  return {
    project: { ...next, threads: [...next.threads, freshThread(threadId, dataset, estimand)] },
    entries: [{ type: 'estimandCreated', at: now, threadId, dataset, from }, ...defined(threadId, blankEstimand, estimand, now)],
  };
}

/** The estimand's releases, cleared by a new variable of interest or dataset: each logged as hidden again (5.4). */
function cleared({ id: threadId, dataset, released }: Thread, now: string, by: 'focus' | 'dataset'): LogEntry[] {
  return dataset === null ? [] : released.map((column) => ({ type: 'release', at: now, threadId, dataset, column, released: false, cleared: by }));
}

/** An estimand picks or changes its dataset on its page, before its first estimate. */
export function pickDataset(project: Project, { threadId, dataset, now }: { threadId: string; dataset: string; now: string }): Change {
  const thread = threadOf(project, threadId);
  if (thread.dataset === dataset) return unchanged(project);
  if (estimated(project, threadId)) throw new Error('An estimand keeps its dataset once it has been estimated (5.4).');
  datasetOf(project, dataset);
  return {
    project: updateThread(project, threadId, (t) => ({ ...t, dataset, released: [] })),
    entries: [{ type: 'datasetPicked', at: now, threadId, dataset }, ...cleared(thread, now, 'dataset')],
  };
}

/** Outcome, variable of interest, reading and expected sign are fixed once the estimand has a run (5.4). */
export function editEstimand(project: Project, { threadId, estimand, now }: { threadId: string; estimand: Estimand; now: string }): Change {
  const thread = threadOf(project, threadId);
  const before = thread.estimand;
  if (sameValue(before, estimand)) return unchanged(project);
  const fixed =
    !sameRef(before.outcome, estimand.outcome) ||
    !sameRef(before.focus, estimand.focus) ||
    before.reading !== estimand.reading ||
    !sameValue(before.expected, estimand.expected);
  if (fixed && estimated(project, threadId)) {
    throw new Error('The outcome, variable of interest, reading and expected sign are fixed at the estimand’s first estimate (5.4).');
  }
  const entries = defined(threadId, before, estimand, now);
  if (sameRef(before.focus, estimand.focus)) return { project: updateThread(project, threadId, (t) => ({ ...t, estimand })), entries };
  return { project: updateThread(project, threadId, (t) => ({ ...t, estimand, released: [] })), entries: [...entries, ...cleared(thread, now, 'focus')] };
}

const sortedRows = (spec: ModelSpec) => [...(spec.excludeRows ?? [])].sort((a, b) => a - b);
const asSet = (values: readonly (string | number)[] = []) => JSON.stringify([...values].sort());
const seLabel = (spec: ModelSpec) => (spec.se === 'cluster' ? `clustered by ${spec.clusterBy}` : spec.se);

/** Whether two models have one estimator, 2SLS's instruments as a set. */
export const sameEstimator = (a: ModelSpec, b: ModelSpec): boolean => {
  const sorted = ({ estimator }: ModelSpec) => (estimator.kind === '2sls' ? { ...estimator, instruments: [...estimator.instruments].sort() } : estimator);
  return sameValue(sorted(a), sorted(b));
};
/** What a model reads as a variable: its outcome, its terms and its instruments. */
export const specVariables = ({ outcome, regressors, estimator }: ModelSpec) => [outcome, ...regressors, ...(estimator.kind === '2sls' ? estimator.instruments : [])];
/** Every name a model reads: its variables, then its cluster and unit columns. */
export const specNames = (spec: ModelSpec) => [...specVariables(spec), ...(spec.se === 'cluster' ? [spec.clusterBy] : []), ...('unit' in spec.estimator ? [spec.estimator.unit] : [])];

type ModelKey = Pick<Run, 'threadId' | 'spec' | 'pipelineHash' | 'recipeHash' | 'columnRecipes'>;

/** Same outcome, estimator, terms as a set, rows left out and SE type. */
export const sameSpec = (a: ModelSpec, b: ModelSpec): boolean =>
  a.outcome === b.outcome && sameEstimator(a, b) && asSet(a.regressors) === asSet(b.regressors) && asSet(a.excludeRows) === asSet(b.excludeRows) && seLabel(a) === seLabel(b);

/** Run identity (5.10, P2.5): an existing run of the same model under the same SE type, its variables read by the same recipes. */
export function findRun(project: Project, key: ModelKey): Run | undefined {
  const read = (of: ModelKey) => {
    const { dataset } = threadOf(project, key.threadId);
    return dataset !== null && recipesRead(frameOf(project, datasetOf(project, dataset), of), specVariables(key.spec));
  };
  return project.runs.find((r) => r.threadId === key.threadId && r.pipelineHash === key.pipelineHash && r.recipeHash === key.recipeHash && sameSpec(r.spec, key.spec) && sameValue(read(r), read(key)));
}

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

/** Whether the log has a run whose estimate switched the estimand's small-sample rule on (rule 10). */
export const smallSampleIn = (log: LogEntry[], threadId: string): boolean => log.some((e) => e.type === 'run' && e.threadId === threadId && e.smallSample === true);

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
  return { project: next, entries: [runEntry(run, now, made)], run };
}

const switchesOn = (project: Project, threadId: string, n: number) => n < 250 && !threadOf(project, threadId).smallSample;
const underRule = (project: Project, threadId: string) => updateThread(project, threadId, (t) => ({ ...t, smallSample: true }));

/**
 * addRun, with n, the run's observation count, which its RunView shows before any look. Under 250, the thread's
 * smallSample turns on and never clears (rule 10).
 */
export function recordRun(
  project: Project,
  { n, ...added }: { run: Run; clean: CleanBlock[]; terms: TermRecipe[]; n: number; now: string },
): Change & { run: Run } {
  const smallSample = switchesOn(project, added.run.threadId, n);
  const change = addRun(project, { ...added, smallSample });
  return smallSample ? { ...change, project: underRule(change.project, added.run.threadId) } : change;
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
  const smallSample = switchesOn(project, run.threadId, n);
  const next = updateRun(project, runId, () => run);
  return { project: smallSample ? underRule(next, run.threadId) : next, entries: [runEntry(run, now, { smallSample })], run };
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

/** The enabled blocks that work on rows, without their ids, each column named as loaded. */
const rowsWork = (dataset: Dataset) => rowWork(dataset, dataset.clean).flatMap(({ id: _id, ...block }) => (block.enabled ? [block] : []));

/** The forms a reading opens a loaded column by; bins and dummies change none (5.5). */
const READ: readonly ColumnRecipe['kind'][] = ['log', 'power', 'interaction', 'rescale'];

/**
 * What makes each recipe the named variables are built from, however indirectly, names and notes aside: a built term's
 * by its id, a loaded column's (5.1) by its name in the file.
 */
function recipesRead(dataset: Dataset, names: string[]): Record<string, unknown> {
  const read: Record<string, unknown> = {};
  const loaded = new Map(dataset.meta.columns.map((c) => [c.name, c.recipe]));
  const visitColumn = (column: string) => {
    const [recipe, key] = [loaded.get(column), JSON.stringify({ column })];
    if (!recipe || !READ.includes(recipe.kind) || key in read) return;
    read[key] = recipe;
    recipe.inputs.forEach(visitColumn);
  };
  const visit = (name: string) => {
    const recipe = recipeOf(dataset, name);
    if (!recipe) {
      const ref = refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
      if (ref && 'column' in ref) visitColumn(ref.column);
      return;
    }
    if (recipe.id in read) return;
    read[recipe.id] = meaning(dataset, recipe);
    recipe.inputs.forEach(visit);
  };
  names.forEach(visit);
  return read;
}

/**
 * What differs between the run on screen and the model as it now stands (5.5). equation: its outcome and terms, as a
 * set under today's names, its estimator, the rows it leaves out, or SE type; data: a name the run reads (its outcome, a
 * term, an instrument, its cluster or unit column) called otherwise now, the enabled Clean blocks that work on rows, in
 * order, each column named as loaded, what makes a recipe the run's outcome or terms are built from, a loaded column's
 * too, against the run's own, or a unit, its own or its SEs', other than the one declared now (P2.2). A Rename of another
 * column, a disabled block, a block's id or a recipe's note changes nothing the run reads.
 */
export function changedSince(project: Project, dataset: Dataset, run: Run, spec: ModelSpec): { equation: boolean; data: boolean } {
  const now = specNow(project, dataset, run);
  // The unit is the dataset's, so a model that only follows its new declaration has the same equation.
  const follows = (same: ModelSpec) => ({ equation: snapshotsSince(project, dataset, run, same).equation, data: true });
  if (unitChanged(project, dataset, run)) return follows(underUnit(spec, now));
  // A pooled model follows it in its SEs alone.
  if (followsUnit(project, dataset, run)) return follows(sameValue(draftOf(spec).se, seStart(dataset)) ? { ...spec, ...draftOf(now).se } : spec);
  return snapshotsSince(project, dataset, run, spec);
}

/** changedSince whatever panel is declared now, since a declaration never changes which model a run is (P2.2). */
function snapshotsSince(project: Project, dataset: Dataset, run: Run, spec: ModelSpec): { equation: boolean; data: boolean } {
  const clean = project.pipelines[run.pipelineHash];
  const recipes = project.recipes[run.recipeHash];
  const now = specNow(project, dataset, run);
  const then = frameOf(project, dataset, run);
  return {
    equation:
      now.outcome !== spec.outcome ||
      asSet(spec.regressors) !== asSet(now.regressors) ||
      !sameEstimator(spec, now) ||
      asSet(spec.excludeRows) !== asSet(now.excludeRows) ||
      seLabel(spec) !== seLabel(now),
    data:
      !clean ||
      !recipes ||
      !sameValue(now, run.spec) ||
      !sameValue(rowsWork(then), rowsWork(dataset)) ||
      !sameValue(recipesRead(then, specVariables(run.spec)), recipesRead(dataset, specVariables(now))),
  };
}

/** Whether names, as then calls them, still read the same data now: the same rows and what makes each recipe. A new name changes nothing. */
export function readsTheSame(then: Dataset, now: Dataset, names: string[]): boolean {
  const today = names.map((name) => {
    const ref = refOf(name, then.meta.columns, then.clean, then.terms);
    return (ref && variableName(ref, now.clean, now.terms)) ?? name;
  });
  return sameValue(rowsWork(then), rowsWork(now)) && sameValue(recipesRead(then, names), recipesRead(now, today));
}

/**
 * Whether run is seen's model, the SE type aside, by 5.10's identity: the same estimand, estimator, outcome, terms as a
 * set, rows left out and cluster column (clustering drops the rows missing it, rule 10), on data that hasn't changed from
 * seen's to run's as 5.5 compares it. false when a snapshot is missing.
 */
export function sameModel(project: Project, seen: Run, run: Run): boolean {
  if (seen.threadId !== run.threadId || asSet(seen.spec.excludeRows) !== asSet(run.spec.excludeRows)) return false;
  const hash = threadOf(project, run.threadId).dataset;
  if (hash === null || !project.pipelines[run.pipelineHash] || !project.recipes[run.recipeHash]) return false;
  const frame = frameOf(project, datasetOf(project, hash), run);
  const seenNow = specNow(project, frame, seen);
  const cluster = (spec: ModelSpec) => (spec.se === 'cluster' ? spec.clusterBy : null);
  if (!sameEstimator(seenNow, run.spec) || cluster(seenNow) !== cluster(run.spec)) return false;
  const since = snapshotsSince(project, frame, seen, { ...seenNow, outcome: run.spec.outcome, regressors: run.spec.regressors });
  return !since.equation && !since.data;
}

/**
 * Run identity on the data as it stands (5.10): the estimand's run whose data hasn't changed since (5.5), with the
 * same terms, estimator, SE type and rows left out, so estimating after a Rename of a column it doesn't read reopens it.
 */
export function findRunNow(project: Project, dataset: Dataset, threadId: string, spec: ModelSpec): Run | undefined {
  return project.runs.find((r) => {
    if (r.threadId !== threadId) return false;
    const since = snapshotsSince(project, dataset, r, spec);
    return !since.equation && !since.data;
  });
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

export function setCard(project: Project, { threadId, card }: { threadId: string; card: CardState }): Project {
  return updateThread(project, threadId, (t) => ({ ...t, cards: [...t.cards.filter((c) => c.card !== card.card), card] }));
}

const BUILT_FROM = 'built-from';

/** No others (5.4), kept with the estimand's reasoning answers: for its variable of interest on its dataset. */
export const confirmCard = (thread: Thread): CardState => ({ card: BUILT_FROM, status: 'reasoned', answers: { focus: thread.estimand.focus, dataset: thread.dataset } });

/** Whether No others holds: pressed for the estimand's variable of interest on its dataset. */
export function confirmed(thread: Thread): boolean {
  const answers = thread.cards.find((c) => c.card === BUILT_FROM)?.answers;
  const focus = variableRef.safeParse(answers?.focus);
  return focus.success && sameRef(focus.data, thread.estimand.focus) && thread.dataset !== null && answers?.dataset === thread.dataset;
}

/** The page is complete: outcome, variable of interest, reading and expected sign set, and No others pressed (5.4). */
export const pageComplete = (thread: Thread): boolean => {
  const e = thread.estimand;
  return e.outcome !== null && e.focus !== null && e.reading !== null && e.expected !== null && confirmed(thread);
};

/** The estimand's steps that open: those reached, though only its page until the page is complete (4.2, 5.4). */
export const openSteps = (thread: Thread): EstimandStep[] => (pageComplete(thread) ? thread.reached : thread.reached.filter((s) => s === 'estimand'));

/** The Estimand page's tick (5.4): a released column shows before the lock (5.1), one ticked back is hidden again. */
export function setReleased(project: Project, { threadId, column, released, now }: { threadId: string; column: string; released: boolean; now: string }): Change {
  const thread = threadOf(project, threadId);
  if (thread.released.includes(column) === released) return unchanged(project);
  if (thread.dataset === null) throw new Error(`Estimand ${threadId} has no dataset to release a column of.`);
  return {
    project: updateThread(project, threadId, (t) => ({ ...t, released: released ? [...t.released, column] : t.released.filter((c) => c !== column) })),
    entries: [{ type: 'release', at: now, threadId, dataset: thread.dataset, column, released }],
  };
}

/** Adds a step to the sidebar's reached steps (4.2). */
export function reach(
  project: Project,
  target: { dataset: string; step: DatasetStep } | { threadId: string; step: EstimandStep },
): Project {
  if ('threadId' in target) return updateThread(project, target.threadId, (t) => ({ ...t, reached: withStep(t.reached, target.step) }));
  return { ...project, reached: { ...project.reached, [target.dataset]: withStep(project.reached[target.dataset] ?? [], target.step) } };
}
