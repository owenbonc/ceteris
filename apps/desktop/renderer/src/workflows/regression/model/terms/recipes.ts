// The term builder's and details card's domain (5.5): which variables a dataset offers, what each build kind takes,
// the names it suggests and accepts, what a recipe says in words, and whether anything still uses a built variable.
// Everything statistical (categories, counts, refused logs) comes from the engine; this only shapes recipes.
import type { Cell, CleanBlock, ColumnKind, Dataset, Project, TermRecipe, VariableRef } from '@ceteris/contracts';
import { columnName, termNames } from '@ceteris/project';

/** A variable as the pickers, tray and details card show it. name: its name in the built frame. */
export type Variable = {
  ref: VariableRef;
  name: string;
  kind: ColumnKind | 'built';
  /** 0 or 1: a binary column or one dummy of a dummies recipe, for the interaction's "dummy × continuous". */
  dummy: boolean;
  /** The column's description, or a built variable's own note. */
  description?: string;
  /** For a built variable: its recipe. */
  recipe?: TermRecipe;
};

export type Kind = TermRecipe['kind'];
export const KINDS: { kind: Kind; label: string }[] = [
  { kind: 'log', label: 'Log' },
  { kind: 'power', label: 'Power' },
  { kind: 'interaction', label: 'Interaction' },
  { kind: 'dummies', label: 'Dummies' },
  { kind: 'rescale', label: 'Rescale' },
];

/** Above this many dummies, the builder asks before making them (5.5). */
export const MANY_DUMMIES = 50;

/** The dataset's columns under their names after Clean's renames, then its built variables, each dummy on its own. */
export function variablesOf(dataset: Dataset): Variable[] {
  const columns = dataset.meta.columns.map(
    (c): Variable => ({ ref: { column: c.name }, name: columnName(c.name, dataset.clean), kind: c.kind, dummy: c.kind === 'binary', ...described(c.description) }),
  );
  const built = dataset.terms.flatMap((recipe): Variable[] =>
    recipe.kind === 'dummies'
      ? recipe.params.dummies.map((d) => ({ ref: { term: recipe.id, dummy: d.id }, name: d.name, kind: 'built', dummy: true, recipe, ...described(recipe.note) }))
      : [{ ref: { term: recipe.id }, name: recipe.name, kind: 'built', dummy: false, recipe, ...described(recipe.note) }],
  );
  return [...columns, ...built];
}

const described = (description: string | undefined) => (description ? { description } : {});

/** Whether a variable can be a term of a model: a number, never a categorical, text or date column (5.5). */
export const isNumber = (v: Variable) => v.kind === 'numeric' || v.kind === 'log' || v.kind === 'binary' || v.kind === 'built';

/** The variables each build kind takes: logs, powers and rescales of numbers; interactions of numbers and dummies; dummies from categorical or binary columns. */
export function inputsFor(kind: Kind, variables: Variable[]): Variable[] {
  switch (kind) {
    case 'interaction':
      return variables.filter(isNumber);
    case 'dummies':
      return variables.filter((v) => v.kind === 'categorical' || v.kind === 'binary');
    default:
      return variables.filter((v) => isNumber(v) && !v.dummy);
  }
}

export function interactionKind(a: Variable, b: Variable): string {
  if (a.dummy && b.dummy) return 'dummy × dummy';
  return a.dummy || b.dummy ? 'continuous × dummy' : 'continuous × continuous';
}

/** What a group of a dummies recipe is: one value per input, as "female = 1, married = 0". */
export const groupText = (inputs: readonly string[], values: readonly Cell[]) => inputs.map((input, i) => `${input} = ${String(values[i])}`).join(', ');

/** A recipe in words, as the details card and the pickers show it. */
export function recipeText(recipe: TermRecipe): string {
  switch (recipe.kind) {
    case 'log':
      return `log of ${recipe.inputs[0]}${recipe.params.dropNonPositive ? `, leaving out rows where ${recipe.inputs[0]} is zero or less` : ''}`;
    case 'power':
      return `${recipe.params.power === 2 ? 'square' : 'cube'} of ${recipe.inputs[0]}`;
    case 'interaction':
      return `${recipe.inputs[0]} × ${recipe.inputs[1]}`;
    case 'dummies':
      return `dummies from ${recipe.inputs.join(', ')}; base group ${groupText(recipe.inputs, recipe.params.base)}`;
    case 'rescale':
      return `${recipe.inputs[0]} × ${String(recipe.params.factor)}`;
  }
}

/** What a variable is, in a few words, for a menu row: its description, its group or its recipe. */
export function variableHint(v: Variable): string | undefined {
  if (v.description) return v.description;
  if (v.recipe?.kind === 'dummies' && 'dummy' in v.ref) {
    const id = v.ref.dummy;
    const dummy = v.recipe.params.dummies.find((d) => d.id === id);
    return dummy && groupText(v.recipe.inputs, dummy.values);
  }
  return v.recipe && recipeText(v.recipe);
}

/** How a rescale moves its coefficient (5.5), in symbols for Concise. */
export const rescaleShort = (factor: number) => `coefficient ÷ ${String(factor)}`;
export const rescaleNote = (input: string, factor: number) =>
  `Multiplying ${input} by ${String(factor)} divides its coefficient by ${String(factor)}: the effect of one of the new units. As the outcome, it multiplies every coefficient by ${String(factor)}. t statistics and p values don't change.`;

const NAME = /^[A-Za-z]\w*$/;

/** Why a name can't be used, or null: a frame column needs a plain name no other variable has. */
export function nameProblem(name: string, taken: ReadonlySet<string>): string | null {
  if (!name) return 'A variable needs a name.';
  if (!NAME.test(name)) return 'Use letters, digits and underscores, starting with a letter.';
  if (taken.has(name)) return `${name} is already a variable.`;
  return null;
}

/** Every variable name in the dataset's frame, except those given (a variable keeps its own name). */
export function takenNames(dataset: Dataset, except: readonly string[] = []): Set<string> {
  const names = new Set(variablesOf(dataset).map((v) => v.name));
  for (const name of except) names.delete(name);
  return names;
}

/** A name made plain: letters, digits and underscores, starting with a letter. */
export function plainName(text: string): string {
  const plain = text.replace(/\W+/g, '_').replace(/^_+|_+$/g, '');
  return /^[A-Za-z]/.test(plain) ? plain : `v${plain}`;
}

/** The name with _2, _3 and so on added until no variable has it. */
export function freeName(name: string, taken: ReadonlySet<string>): string {
  let free = name;
  for (let n = 2; taken.has(free); n++) free = `${name}_${String(n)}`;
  return free;
}

/** What the user is building, before it is a recipe. A rescale's factor is the text typed. */
export type Draft =
  | { kind: 'log'; input: string | null; dropNonPositive: boolean }
  | { kind: 'power'; input: string | null; power: 2 | 3 }
  | { kind: 'interaction'; inputs: [string | null, string | null] }
  | { kind: 'rescale'; input: string | null; factor: string }
  | { kind: 'dummies'; inputs: string[]; base: Cell[] | null; names: Record<string, string> };

export function blankDraft(kind: Kind): Draft {
  switch (kind) {
    case 'log':
      return { kind, input: null, dropNonPositive: false };
    case 'power':
      return { kind, input: null, power: 2 };
    case 'interaction':
      return { kind, inputs: [null, null] };
    case 'rescale':
      return { kind, input: null, factor: '' };
    case 'dummies':
      return { kind, inputs: [], base: null, names: {} };
  }
}

/** The draft a recipe comes from, for changing it in the details card. */
export function draftOf(recipe: TermRecipe): Draft {
  switch (recipe.kind) {
    case 'log':
      return { kind: 'log', input: recipe.inputs[0], dropNonPositive: recipe.params.dropNonPositive };
    case 'power':
      return { kind: 'power', input: recipe.inputs[0], power: recipe.params.power };
    case 'interaction':
      return { kind: 'interaction', inputs: [recipe.inputs[0], recipe.inputs[1]] };
    case 'rescale':
      return { kind: 'rescale', input: recipe.inputs[0], factor: String(recipe.params.factor) };
    case 'dummies':
      return {
        kind: 'dummies',
        inputs: [...recipe.inputs],
        base: recipe.params.base,
        names: Object.fromEntries(recipe.params.dummies.map((d) => [groupKey(d.values), d.name])),
      };
  }
}

/** A rescale's factor, or null while what is typed isn't a non-zero number. */
export function factorOf(text: string): number | null {
  const factor = Number(text.trim());
  return text.trim() && Number.isFinite(factor) && factor !== 0 ? factor : null;
}

/** The name the builder suggests for a log, power, interaction or rescale, which the user can type over (5.5). */
export function suggestName(draft: Exclude<Draft, { kind: 'dummies' }>, taken: ReadonlySet<string>): string {
  const name = ((): string | null => {
    switch (draft.kind) {
      case 'log':
        return draft.input && `log_${draft.input}`;
      case 'power':
        return draft.input && `${draft.input}_${draft.power === 2 ? 'sq' : 'cu'}`;
      case 'interaction':
        return draft.inputs[0] && draft.inputs[1] && `${draft.inputs[0]}_${draft.inputs[1]}`;
      case 'rescale': {
        const factor = factorOf(draft.factor);
        return draft.input && factor !== null ? `${draft.input}_x${String(factor)}` : null;
      }
    }
  })();
  return name ? freeName(plainName(name), taken) : '';
}

/** A log, power, interaction or rescale recipe, or null while the draft is incomplete. */
export function singleRecipe(draft: Exclude<Draft, { kind: 'dummies' }>, id: string, name: string, note?: string): TermRecipe | null {
  const base = { id, name, ...(note ? { note } : {}) };
  switch (draft.kind) {
    case 'log':
      return draft.input ? { ...base, kind: 'log', inputs: [draft.input], params: { dropNonPositive: draft.dropNonPositive } } : null;
    case 'power':
      return draft.input ? { ...base, kind: 'power', inputs: [draft.input], params: { power: draft.power } } : null;
    case 'interaction': {
      const [a, b] = draft.inputs;
      return a && b && a !== b ? { ...base, kind: 'interaction', inputs: [a, b], params: {} } : null;
    }
    case 'rescale': {
      const factor = factorOf(draft.factor);
      return draft.input && factor !== null && factor !== 1 ? { ...base, kind: 'rescale', inputs: [draft.input], params: { factor } } : null;
    }
  }
}

export const groupKey = (values: readonly Cell[]) => JSON.stringify(values);

const byValue = (a: Cell, b: Cell) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));

/** Every combination of the inputs' categories, in order, so 0/1 columns put all zeros (single men) first. */
export function groupsOf(categories: readonly (readonly Cell[])[]): Cell[][] {
  return categories.reduce<Cell[][]>((groups, values) => groups.flatMap((group) => [...values].sort(byValue).map((value) => [...group, value])), [[]]);
}

/** A dummy's suggested name: region_south from one column, female1_married0 from several. */
export function suggestDummyName(inputs: readonly string[], values: readonly Cell[]): string {
  return plainName(inputs.length === 1 ? `${inputs[0] ?? ''}_${String(values[0])}` : inputs.map((input, i) => `${input}${String(values[i])}`).join('_'));
}

/**
 * A dummies recipe: one dummy per group but the base, each named as typed or as suggested. A dummy that was already
 * in the recipe being changed keeps its id, so an estimand about it still names it.
 */
export function dummiesRecipe({
  id,
  inputs,
  groups,
  base,
  names,
  previous,
  newId,
  note,
}: {
  id: string;
  inputs: string[];
  groups: Cell[][];
  base: Cell[];
  names: Record<string, string>;
  previous?: TermRecipe;
  newId: () => string;
  note?: string;
}): TermRecipe {
  const kept = previous?.kind === 'dummies' ? previous.params.dummies : [];
  const dummies = groups
    .filter((g) => groupKey(g) !== groupKey(base))
    .map((values) => ({
      id: kept.find((d) => groupKey(d.values) === groupKey(values))?.id ?? newId(),
      name: names[groupKey(values)] ?? suggestDummyName(inputs, values),
      values,
    }));
  return { id, name: plainName(inputs.join('_')), kind: 'dummies', inputs, params: { dummies, base }, ...(note ? { note } : {}) };
}

/** The recipes with every input named from renamed to its new name, as a rename reaches every recipe built on it. */
export function renameInputs(terms: TermRecipe[], from: string, to: string): TermRecipe[] {
  return terms.map((r) => (r.inputs.includes(from) ? ({ ...r, inputs: r.inputs.map((input) => (input === from ? to : input)) } as TermRecipe) : r));
}

/** Renames a built variable: its recipe's name, or one dummy's; the recipes built on it follow. Its recipe stays. */
export function renameTerm(terms: TermRecipe[], ref: Extract<VariableRef, { term: string }>, to: string): TermRecipe[] {
  const recipe = terms.find((r) => r.id === ref.term);
  if (!recipe) return terms;
  const from = recipe.kind === 'dummies' ? recipe.params.dummies.find((d) => d.id === ref.dummy)?.name : recipe.name;
  if (from === undefined) return terms;
  const renamed = terms.map((r): TermRecipe => {
    if (r.id !== ref.term) return r;
    if (r.kind !== 'dummies') return { ...r, name: to };
    return { ...r, params: { ...r.params, dummies: r.params.dummies.map((d) => (d.id === ref.dummy ? { ...d, name: to } : d)) } };
  });
  return renameInputs(renamed, from, to);
}

/** The Rename block that gives a loaded column a new name from its details card (5.2). */
export const renameBlock = (id: string, from: string, to: string): CleanBlock => ({ id, enabled: true, kind: 'rename', params: { from, to } });

/** The estimands on the dataset that have been estimated and are about this recipe, whose outcome and variable of interest are fixed (5.4). */
function fixedEstimands(project: Project, dataset: string, recipeId: string) {
  const estimated = new Set(project.runs.map((r) => r.threadId));
  return project.threads.filter(
    (t) => t.dataset === dataset && estimated.has(t.id) && [t.estimand.outcome, t.estimand.focus].some((ref) => ref !== null && 'term' in ref && ref.term === recipeId),
  );
}

/** Why a built variable's recipe can't change, or null: an estimated estimand's outcome or variable of interest is fixed (5.4). */
export function recipeFixed(project: Project, dataset: string, recipeId: string): string | null {
  return fixedEstimands(project, dataset, recipeId).length > 0
    ? 'It is the outcome or variable of interest of an estimand that has been estimated, so its recipe is fixed. Start a new estimand to ask about another variable.'
    : null;
}

/** Why a built variable can't be deleted, or null when nothing uses it: no estimand, model or other recipe (5.5). */
export function usedBy(project: Project, dataset: string, recipeId: string): string | null {
  const own = project.datasets.find((d) => d.meta.hash === dataset);
  const recipe = own?.terms.find((r) => r.id === recipeId);
  if (!own || !recipe) return null;
  const names = new Set(termNames(recipe));
  const builtOn = own.terms.find((r) => r.id !== recipeId && r.inputs.some((input) => names.has(input)));
  if (builtOn) return `${builtOn.name} is built from it.`;
  const threads = project.threads.filter((t) => t.dataset === dataset);
  if (threads.some((t) => [t.estimand.outcome, t.estimand.focus].some((ref) => ref !== null && 'term' in ref && ref.term === recipeId))) {
    return 'An estimand is about it.';
  }
  const ids = new Set(threads.map((t) => t.id));
  const inModel = project.runs.some((run) => {
    if (!ids.has(run.threadId)) return false;
    const snapshot = project.recipes[run.recipeHash]?.find((r) => r.id === recipeId);
    return snapshot !== undefined && termNames(snapshot).some((name) => name === run.spec.outcome || run.spec.regressors.includes(name));
  });
  return inModel ? 'A model uses it.' : null;
}
