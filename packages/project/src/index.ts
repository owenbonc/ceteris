// Pure domain logic over the Project model, no Electron or DOM. Each operation returns the next state and the
// log.jsonl entries that record it; the 5.10 label and 5.4 marking are worked out from the log alone (./history).
import { termRecipe, variableRef, type CardState, type CleanBlock, type Dataset, type DatasetStep, type Estimand, type EstimandStep, type LogEntry, type ModelSpec, type Project, type Run, type TermRecipe, type Thread, type VariableRef } from '@ceteris/contracts';
import { changeClean, freeName } from './datasets';
import { appMade } from './history';
import { meaning, recipeOf, specVariables } from './identity';
import { datasetOf, estimated, sameValue, threadOf, unchanged, updateDataset, updateRun, updateThread, withStep, type Change } from './project';
import { runName } from './runs';
import { columnName, heldFor, sameRef, termNames } from './variables';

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

function runOf(project: Project, threadId: string, runId: string): Run {
  const run = project.runs.find((r) => r.id === runId && r.threadId === threadId);
  if (!run) throw new Error(`The estimand has no run ${runId}.`);
  return run;
}

const blankEstimand: Estimand = { text: '', outcome: null, focus: null, unit: null, reading: null, expected: null };

function freshThread(id: string, dataset: string | null, estimand: Estimand): Thread {
  return { id, dataset, estimand, smallSample: false, lockedRunId: null, reached: ['estimand'], lockLog: [], cards: [], robustness: {}, released: [] };
}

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
