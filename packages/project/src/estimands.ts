import { termRecipe, variableRef, type CardState, type Dataset, type DatasetStep, type Estimand, type EstimandStep, type LogEntry, type Project, type TermRecipe, type Thread, type VariableRef } from '@ceteris/contracts';
import { freeName } from './datasets';
import { estimandsIn } from './history';
import { datasetOf, estimated, sameValue, threadOf, unchanged, updateDataset, updateThread, withStep, type Change } from './project';
import { logged } from './replay';
import { columnName, heldFor, isNumberKind, sameRef, termNames, variableName } from './variables';

const blankEstimand: Estimand = { text: '', outcome: null, focus: null, unit: null, reading: null, expected: null };

function freshThread(id: string, dataset: string | null, estimand: Estimand): Thread {
  return { id, dataset, estimand, smallSample: false, lockedRunId: null, reached: ['estimand'], lockLog: [], cards: [], robustness: {}, released: [] };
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

/** Whether anything was done under it (5.4), by the log, which keeps a run or a release the project lost or cleared. */
export function removable(log: LogEntry[], threadId: string): boolean {
  const listed = estimandsIn(log);
  return !log.some(
    (e) =>
      ((e.type === 'run' || e.type === 'look' || e.type === 'release') && e.threadId === threadId) ||
      (e.type === 'estimandCreated' && e.from === threadId && listed.has(e.threadId)),
  );
}

/** Whether its page or its steps hold anything the user put there; the dataset alone doesn't count (5.4). */
export const written = (thread: Thread): boolean => !sameValue(thread, freshThread(thread.id, thread.dataset, blankEstimand));

/** Takes an estimand nothing was done under out of the project; the log keeps that it was there (5.4). */
export function removeEstimand(project: Project, { threadId, now, log }: { threadId: string; now: string; log: LogEntry[] }): Change {
  threadOf(project, threadId);
  if (!removable(log, threadId)) throw new Error('An estimand with a model, a released column or a copy can’t be deleted: the report counts it (5.4).');
  return logged(project, { type: 'estimandRemoved', at: now, threadId });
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
      return target.meta.columns.some((c) => c.name === column && isNumberKind(c.kind)) ? { column } : null;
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

export type PagePart = 'dataset' | 'outcome' | 'focus' | 'reading' | 'expected' | 'others';
export type RetypedRole = 'outcome' | 'focus';

function usableVariable(dataset: Pick<Dataset, 'meta' | 'clean' | 'terms'>, ref: VariableRef | null): boolean {
  if (ref === null) return false;
  if ('term' in ref) return variableName(ref, dataset.clean, dataset.terms) !== null;
  return dataset.meta.columns.some((c) => c.name === ref.column && isNumberKind(c.kind));
}

/** Which of the estimand's set variables (outcome, variable of interest) stopped being numbers (5.4, 5.5). */
export function retypedVariables(dataset: Pick<Dataset, 'meta' | 'clean' | 'terms'>, { outcome, focus }: Pick<Estimand, 'outcome' | 'focus'>): RetypedRole[] {
  const gone: RetypedRole[] = [];
  if (outcome !== null && !usableVariable(dataset, outcome)) gone.push('outcome');
  if (focus !== null && !usableVariable(dataset, focus)) gone.push('focus');
  return gone;
}

/** Clause naming which estimand variables stopped being numbers, or null when all set ones are usable. */
export function retypedClause(roles: readonly [RetypedRole, ...RetypedRole[]]): string;
export function retypedClause(roles: readonly RetypedRole[]): string | null;
export function retypedClause(roles: readonly RetypedRole[]): string | null {
  if (roles.length === 0) return null;
  if (roles.length === 2) return 'the outcome and variable of interest are no longer numbers';
  return roles[0] === 'outcome' ? 'the outcome is no longer a number' : 'the variable of interest is no longer a number';
}

/** Plain-English reason why new estimates are blocked while these estimand variables are not numbers, or null. */
export function retypedReason(roles: readonly [RetypedRole, ...RetypedRole[]]): string;
export function retypedReason(roles: readonly RetypedRole[]): string | null;
export function retypedReason(roles: readonly RetypedRole[]): string | null {
  const clause = retypedClause(roles);
  if (clause === null) return null;
  return `${clause[0]?.toUpperCase() ?? ''}${clause.slice(1)}. Change ${roles.length === 2 ? 'their types' : 'its type'} back on Data.`;
}

/**
 * What the page still needs, in its reading order; No others is asked once there is a variable of interest (5.4). Until
 * the first estimate fixes them, an outcome or variable of interest whose column is no longer a number is needed again.
 */
export function pageNeeds(project: Project, thread: Thread): PagePart[] {
  const { reading, expected } = thread.estimand;
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const fixed = estimated(project, thread.id);
  const usable = (ref: VariableRef | null) => (ref === null || !dataset || fixed ? ref !== null : usableVariable(dataset, ref));
  const focus = usable(thread.estimand.focus);
  const needs: [PagePart, boolean][] = [
    ['dataset', thread.dataset === null],
    ['outcome', !usable(thread.estimand.outcome)],
    ['focus', !focus],
    ['reading', reading === null],
    ['expected', expected === null],
    ['others', focus && !confirmed(thread)],
  ];
  return needs.filter(([, needed]) => needed).map(([part]) => part);
}

export const pageComplete = (project: Project, thread: Thread): boolean => pageNeeds(project, thread).length === 0;

/** The estimand's steps that open: those reached, though only its page until the page is complete (4.2, 5.4). */
export const openSteps = (project: Project, thread: Thread): EstimandStep[] => (pageComplete(project, thread) ? thread.reached : thread.reached.filter((s) => s === 'estimand'));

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
