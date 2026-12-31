import type { Cell, ColumnKind, ColumnRecipe, Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';
import { columnName, columnRecipes, freeName, isNumberKind, refOf, sameValue } from '@ceteris/project';
import { plain, type Words } from '../../../../ui/name';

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

/** Above this many categories (or combinations), the builder asks before making dummies (5.5). */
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

/**
 * Whether two recipes build the same variable: the same kind, inputs (a product's in either order) and params. Two logs
 * of one input are the same, since leaving out rows of zero or less only matters where a log is otherwise refused.
 */
function sameRecipe(a: TermRecipe | ColumnRecipe, b: TermRecipe | ColumnRecipe): boolean {
  const inputs = (r: TermRecipe | ColumnRecipe) => (r.kind === 'interaction' ? [...r.inputs].sort() : r.inputs);
  return a.kind === b.kind && sameValue(inputs(a), inputs(b)) && (a.kind === 'log' || sameValue(a.params, b.params));
}

/**
 * The variable the recipe asked for already is (5.5): a term built earlier, or a loaded column with that recipe now
 * (5.1), so the builder offers it instead of a copy; null when there is none.
 */
export function existingVariable(recipe: TermRecipe, dataset: Dataset): { name: string; ref: VariableRef } | null {
  const built = dataset.terms.find((r) => r.kind !== 'dummies' && sameRecipe(r, recipe));
  if (built) return { name: built.name, ref: { term: built.id } };
  for (const [name, loaded] of Object.entries(columnRecipes(dataset.meta.columns.filter((c) => isNumberKind(c.kind)), dataset.clean))) {
    const ref = sameRecipe(loaded, recipe) && refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
    if (ref) return { name, ref };
  }
  return null;
}

/** Whether a variable can be a term of a model: a number, never a categorical, text or date column (5.5). */
export const isNumber = (v: Variable) => v.kind === 'built' || isNumberKind(v.kind);

/** The variables each build kind takes: logs, powers and rescales of numbers; interactions of numbers and dummies; dummies from categorical or binary columns, and from a panel's time column (P2.2). */
export function inputsFor(kind: Kind, variables: Variable[], time: string | null = null): Variable[] {
  switch (kind) {
    case 'interaction':
      return variables.filter(isNumber);
    case 'dummies':
      return variables.filter((v) => v.kind === 'categorical' || v.kind === 'binary' || v.name === time);
    default:
      return variables.filter((v) => isNumber(v) && !v.dummy);
  }
}

export function interactionKind(a: Variable, b: Variable): string {
  if (a.dummy && b.dummy) return 'dummy × dummy';
  return a.dummy || b.dummy ? 'continuous × dummy' : 'continuous × continuous';
}

/** What a group of a dummies recipe is: one value per input, as "female = 1, married = 0". */
export const groupWords = (inputs: readonly string[], values: readonly Cell[]): Words => inputs.flatMap((input, i) => [...(i === 0 ? [] : [', ']), { name: input }, ` = ${String(values[i])}`]);
export const groupText = (inputs: readonly string[], values: readonly Cell[]) => plain(groupWords(inputs, values));

/** A recipe in words, as the details card and the pickers show it. */
export function recipeWords(recipe: TermRecipe): Words {
  const [a = '', b = ''] = recipe.inputs;
  switch (recipe.kind) {
    case 'log':
      return ['log of ', { name: a }, ...(recipe.params.dropNonPositive ? [', leaving out rows where ', { name: a }, ' is zero or less'] : [])];
    case 'power':
      return [`${recipe.params.power === 2 ? 'square' : 'cube'} of `, { name: a }];
    case 'interaction':
      return [{ name: a }, ' × ', { name: b }];
    case 'dummies':
      return ['dummies from ', ...recipe.inputs.flatMap((name, i) => (i === 0 ? [{ name }] : [', ', { name }])), '; base group ', ...groupWords(recipe.inputs, recipe.params.base)];
    case 'rescale':
      return [{ name: a }, ` × ${String(recipe.params.factor)}`];
  }
}
export const recipeText = (recipe: TermRecipe) => plain(recipeWords(recipe));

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

export const byValue = (a: Cell, b: Cell) => (typeof a === 'number' && typeof b === 'number' ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));

/** Every combination of the inputs' categories, in order, so 0/1 columns put all zeros (single men) first. */
export function groupsOf(categories: readonly (readonly Cell[])[]): Cell[][] {
  return categories.reduce<Cell[][]>((groups, values) => groups.flatMap((group) => [...values].sort(byValue).map((value) => [...group, value])), [[]]);
}

/** Each group's name by groupKey: as typed, else suggested free: region_south from one column, female1_married0 from several. */
export function dummyNames(inputs: readonly string[], groups: readonly Cell[][], typed: Record<string, string>, taken: ReadonlySet<string>): Record<string, string> {
  const names = { ...typed };
  const used = new Set([...taken, ...Object.values(typed)]);
  for (const values of groups) {
    const key = groupKey(values);
    if (names[key] !== undefined) continue;
    const name = freeName(plainName(inputs.length === 1 ? `${inputs[0] ?? ''}_${String(values[0])}` : inputs.map((input, i) => `${input}${String(values[i])}`).join('_')), used);
    names[key] = name;
    used.add(name);
  }
  return names;
}

/** A dummies recipe: one dummy per group but the base, each named as dummyNames has it. */
export function dummiesRecipe({
  id,
  inputs,
  groups,
  base,
  names,
  newId,
  note,
}: {
  id: string;
  inputs: string[];
  groups: Cell[][];
  base: Cell[];
  names: Record<string, string>;
  newId: () => string;
  note?: string;
}): TermRecipe {
  const dummies = groups
    .filter((g) => groupKey(g) !== groupKey(base))
    .map((values) => ({
      id: newId(),
      name: names[groupKey(values)] ?? '',
      values,
    }));
  return { id, name: plainName(inputs.join('_')), kind: 'dummies', inputs, params: { dummies, base }, ...(note ? { note } : {}) };
}
