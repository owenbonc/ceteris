// Accepting and keeping what Claude suggested (P3.3). An accept is the by-hand operation itself, on the project without the
// suggestion, plus one log entry, so whatever that operation refuses, logs or drops is the same either way; one it refuses
// throws, and the suggestion stays. What only the screen knows is an argument. A verdict, a point and a concern have no accept.
import type { CleanBlock, ColumnKind, Dataset, Estimand, Project, Suggestion, SuggestionKind, TermRecipe, VariableRef } from '@ceteris/contracts';
import { addBuiltFrom, changeClean, changeTerms, describeColumn, editEstimand, setCard, setColumnRecipe, setColumnType } from './index';
import { datasetOf, threadOf, unchanged, type Change } from './project';
import { became, candidateNames, codeKey, isField, isKind, nameKey, type SuggestionOf } from './replaced';
import { isProductOf, makesForm, productOf, waysToHave } from './term-forms';
import { columnName, sameRef, variableName } from './variables';

type Accept = { suggestionId: string; now: string };

const without = (project: Project, gone: Suggestion[]): Project => ({ ...project, suggestions: project.suggestions.filter((s) => !gone.includes(s)) });

/** The waiting suggestion, or undefined once it is gone; one of another kind has no such accept. */
function waitingAs<Kind extends SuggestionKind>(project: Project, suggestionId: string, kind: Kind): SuggestionOf<Kind> | undefined {
  const one = project.suggestions.find((s) => s.id === suggestionId);
  if (one && !isKind(one, kind)) throw new Error(`Suggestion ${suggestionId} is a ${one.target.kind}, not a ${kind}.`);
  return one;
}

function accept<Kind extends SuggestionKind>(project: Project, { suggestionId, now }: Accept, kind: Kind, byHand: (rest: Project, one: SuggestionOf<Kind>) => Change): Change {
  const one = waitingAs(project, suggestionId, kind);
  if (!one) return unchanged(project);
  const change = byHand(without(project, [one]), one);
  return { project: change.project, entries: [...change.entries, became(one, 'accepted', now)] };
}

export const acceptDescription = (project: Project, { suggestionId, now }: Accept): Change =>
  accept(project, { suggestionId, now }, 'description', (rest, { target: { dataset, column }, value }) => describeColumn(rest, { dataset, column, description: value, now }));

/** The types Data offers the column, which only the engine's look at the data settles (5.1). */
type Offered = { offered: ColumnKind[] };
const offers = (offered: ColumnKind[], kind: ColumnKind, column: string) => {
  if (!offered.includes(kind)) throw new Error(`Data doesn’t offer ${column} the type ${kind}.`);
};

export const acceptType = (project: Project, { suggestionId, offered, now }: Accept & Offered): Change =>
  accept(project, { suggestionId, now }, 'type', (rest, { target: { dataset, column }, value: kind }) => {
    const change = setColumnType(rest, { dataset, column, type: { kind }, now });
    offers(offered, kind, column);
    return change;
  });

/** A log recipe types its column Log, so Data must offer that type. */
export const acceptBuiltFrom = (project: Project, { suggestionId, offered, now }: Accept & Offered): Change =>
  accept(project, { suggestionId, now }, 'builtFrom', (rest, { target: { dataset, column }, value: recipe }) => {
    const change = setColumnRecipe(rest, { dataset, column, recipe, now });
    if (recipe.kind === 'log') offers(offered, 'log', column);
    return change;
  });

type Blocks = { dataset: string; suggestionIds: string[] };

const waitingBlocks = (project: Project, { dataset, suggestionIds }: Blocks) =>
  suggestionIds.flatMap((id) => waitingAs(project, id, 'block') ?? []).filter((s) => s.target.dataset === dataset);

/** The block as the finding's own button makes it: its column under the name the pipeline's end gives it. */
function blockNow({ meta, clean }: Dataset, { target: { finding }, value: block }: SuggestionOf<'block'>): CleanBlock {
  if (block.kind === 'dropDuplicates') return block;
  const column = meta.columns.find((c) => block.params.values.some((value) => codeKey(c.name, value) === finding));
  if (!column) throw new Error('The dataset no longer has this finding’s column.');
  return { ...block, params: { ...block.params, columns: [columnName(column.name, clean)] } };
}

/** The pipeline with the readied blocks at its end, for the engine to run and hash before acceptBlocks. */
export function cleanWith(project: Project, blocks: Blocks): CleanBlock[] {
  const own = datasetOf(project, blocks.dataset);
  return [...own.clean, ...waitingBlocks(project, blocks).map((s) => blockNow(own, s))];
}

/** One readied block, or Accept all's, each with the verdict it came from. pipelineHash: the engine's, of cleanWith's pipeline. */
export function acceptBlocks(project: Project, { pipelineHash, now, ...blocks }: Blocks & { pipelineHash: string; now: string }): Change {
  const accepted = waitingBlocks(project, blocks);
  if (accepted.length === 0) return unchanged(project);
  const { dataset } = blocks;
  const findings = new Set(accepted.map((s) => s.target.finding));
  const taken = project.suggestions.filter((s) => accepted.some((a) => a === s) || (isKind(s, 'finding') && s.target.dataset === dataset && findings.has(s.target.finding)));
  const change = changeClean(without(project, taken), { dataset, clean: cleanWith(project, blocks), pipelineHash, now });
  return { project: change.project, entries: [...change.entries, ...taken.map((s) => became(s, 'accepted', now))] };
}

/** The estimand's dataset. */
function dataOf(project: Project, threadId: string): Dataset {
  const { dataset } = threadOf(project, threadId);
  if (dataset === null) throw new Error('The estimand has no dataset yet.');
  return datasetOf(project, dataset);
}

/** A column the pickers of the Estimand page and Build a term offer: one that holds numbers (5.4, 5.5). */
function numberColumn({ meta }: Dataset, name: string): string {
  const column = meta.columns.find((c) => c.name === name);
  if (!column) throw new Error(`The dataset has no column ${name}.`);
  if (!['numeric', 'log', 'binary'].includes(column.kind)) throw new Error(`${name} doesn’t hold numbers.`);
  return name;
}

/** Fills a field as its picker does, which never offers one variable as both the outcome and the variable of interest. */
function fill(project: Project, threadId: string, change: Partial<Estimand>, now: string): Change {
  const estimand = { ...threadOf(project, threadId).estimand, ...change };
  if (estimand.outcome && sameRef(estimand.outcome, estimand.focus)) throw new Error('One variable can’t be both the outcome and the variable of interest.');
  return editEstimand(project, { threadId, estimand, now });
}

type Focus = Extract<SuggestionOf<'estimandField'>, { target: { field: 'focus' } }>['value'];

/** The suggested variable of interest and the project that has it: an interaction is the variable it is already, else recipe's. */
function focusIn(project: Project, data: Dataset, focus: Focus, recipe: TermRecipe | null): { project: Project; ref: VariableRef } {
  if ('column' in focus) return { project, ref: { column: numberColumn(data, focus.column) } };
  const [a, b] = focus.interaction;
  const pair = [columnName(numberColumn(data, a), data.clean), columnName(numberColumn(data, b), data.clean)] as const;
  const already = productOf(data, pair);
  if (already) return { project, ref: 'column' in already ? { column: numberColumn(data, already.column) } : already };
  if (!recipe) throw new Error(`${pair.join(' × ')} has yet to be built.`);
  if (!isProductOf(recipe, pair)) throw new Error(`${recipe.name} isn’t ${pair.join(' × ')}.`);
  return { project: changeTerms(project, { dataset: data.meta.hash, terms: [...data.terms, recipe] }), ref: { term: recipe.id } };
}

/**
 * One field of the Estimand page, or a row for its Add a term. recipe: for an interaction as the variable of interest, the
 * recipe Build a term makes of it, checked by the engine; null for any other field, or when the data has the interaction.
 */
export const acceptField = (project: Project, { suggestionId, recipe, now }: Accept & { recipe: TermRecipe | null }): Change =>
  accept(project, { suggestionId, now }, 'estimandField', (rest, one) => {
    const { threadId } = one.target;
    if (isField(one, 'unit')) return fill(rest, threadId, { unit: one.value }, now);
    if (isField(one, 'reading')) return fill(rest, threadId, { reading: one.value }, now);
    const data = dataOf(rest, threadId);
    if (isField(one, 'outcome')) return fill(rest, threadId, { outcome: { column: numberColumn(data, one.value.column) } }, now);
    if (isField(one, 'focus')) {
      const built = focusIn(rest, data, one.value, recipe);
      return fill(built.project, threadId, { focus: built.ref }, now);
    }
    const { focus } = threadOf(rest, threadId).estimand;
    const input = focus && ('column' in focus ? focus.column : variableName(focus, data.clean, data.terms));
    if (!input) throw new Error('Pick the variable of interest first.');
    return addBuiltFrom(rest, { dataset: data.meta.hash, column: one.value.column, input, now });
  });

/**
 * A suggested question picked: it is written on the page, and its outcome and variable of interest wait there in gray, in
 * place of those that did, wherever the user hasn't filled the field or used the variable as the other of the two.
 */
export const pickQuestion = (project: Project, { suggestionId, newId, now }: Accept & { newId: () => string }): Change =>
  accept(project, { suggestionId, now }, 'question', (rest, { target: { threadId }, value: { text, outcome, focus }, askId, reason, confidence }) => {
    const change = fill(rest, threadId, { text }, now);
    const { estimand } = threadOf(change.project, threadId);
    const from = () => ({ id: newId(), askId, reason, confidence });
    const names = 'column' in focus ? [focus.column] : focus.interaction;
    const own = estimand.outcome;
    const shown: Suggestion[] = [];
    if (!own && !sameRef(outcome, estimand.focus)) shown.push({ ...from(), target: { kind: 'estimandField', threadId, field: 'outcome' }, value: outcome });
    if (!estimand.focus && !(own && 'column' in own && names.includes(own.column))) shown.push({ ...from(), target: { kind: 'estimandField', threadId, field: 'focus' }, value: focus });
    const before = change.project.suggestions.filter((s) => (isField(s, 'outcome') || isField(s, 'focus')) && s.target.threadId === threadId);
    return { ...change, project: { ...change.project, suggestions: [...without(change.project, before).suggestions, ...shown] } };
  });

/**
 * A control to consider. recipe: the one Build a term makes of it, checked by the engine, or null for a column or a term
 * the data has already; terms: the names it adds, a set of dummies being all of them; equation: every name the model on
 * screen reads, its outcome, terms and instruments. Returned terms: those the screen now adds as its tray does, which
 * unlocks a locked model: the equation is the screen's until it is estimated.
 */
export function acceptTerm(
  project: Project,
  { suggestionId, recipe, terms, equation, now }: Accept & { recipe: TermRecipe | null; terms: string[]; equation: string[] },
): Change & { terms: string[] } {
  let fresh: string[] = [];
  const change = accept(project, { suggestionId, now }, 'term', (rest, { target: { threadId }, value }) => {
    const data = dataOf(rest, threadId);
    const input = columnName(value.column, data.clean);
    const refuse = (name: string) => new Error(`${name} isn’t the term suggested, ${value.form === 'column' ? input : `${value.form} of ${input}`}.`);
    if (value.form === 'column') numberColumn(data, value.column);
    if (recipe && !makesForm(recipe, value.form, input)) throw refuse(recipe.name);
    // A set of dummies may complete the one the file has; any other term the data has is used, never copied (5.5).
    const [already] = value.form === 'dummies' ? [] : waysToHave(data, value).flat();
    if (recipe && already !== undefined) throw new Error(`${already} is the ${value.form} of ${input} already.`);
    const next = recipe ? changeTerms(rest, { dataset: data.meta.hash, terms: [...data.terms, recipe] }) : rest;
    const own = new Set(waysToHave(dataOf(next, threadId), value).flat());
    const other = terms.find((name) => !own.has(name));
    if (other !== undefined || terms.length === 0) throw refuse(other ?? 'Nothing');
    fresh = terms.filter((name) => !equation.includes(name));
    if (fresh.length === 0) throw new Error(`${terms.join(', ')} is already in the model.`);
    return { project: next, entries: [] };
  });
  return { ...change, terms: fresh };
}

/** An omitted variable, as the card's own row: named, with Claude's two signs and the loaded columns its ladder offers. */
export const acceptCandidate = (project: Project, { suggestionId, now }: Accept): Change =>
  accept(project, { suggestionId, now }, 'candidate', (rest, { target: { threadId, card }, value }) => {
    const thread = threadOf(rest, threadId);
    if (candidateNames(thread, card).includes(nameKey(value.name))) throw new Error(`The card names ${value.name} already.`);
    const { status = 'cant-test', answers = {}, note } = thread.cards.find((c) => c.card === card) ?? {};
    const { name, effectOnOutcome: effect, movesWithFocus: moves, column, proxy } = value;
    const row = { name, effect, moves, ...(column !== null && { column }), ...(proxy !== null && { proxy }) };
    const held: unknown[] = Array.isArray(answers.candidates) ? answers.candidates : [];
    const next = { ...answers, candidates: [...held, row], selected: name };
    return setCard(rest, { threadId, card: { card, status, answers: next, ...(note !== undefined && { note }) }, now });
  });

/** Pins a point or a concern where it shows. It answers no question and changes no card (rule 7), and dismissing it still removes it. */
export function keepSuggestion(project: Project, suggestionId: string): Project {
  const keep = (s: Suggestion): Suggestion => {
    if (s.id !== suggestionId) return s;
    if (!isKind(s, 'point') && !isKind(s, 'concern')) throw new Error(`A ${s.target.kind} is accepted or dismissed, not kept.`);
    return { ...s, kept: true };
  };
  return { ...project, suggestions: project.suggestions.map(keep) };
}
