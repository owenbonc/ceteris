import type { CleanBlock, ColumnMeta, ColumnRecipe, Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';

/**
 * The name a variable has in a frame built by this Clean pipeline and recipe snapshot: a column after the enabled
 * Rename blocks, in order; a term under its recipe's name; a dummy under its own. null when the snapshot lacks the
 * recipe or the dummy, or when the ref names a dummies recipe without a dummy or another recipe with one.
 */
export function variableName(ref: VariableRef, clean: CleanBlock[], recipes: TermRecipe[]): string | null {
  if ('term' in ref) {
    const recipe = recipes.find((r) => r.id === ref.term);
    if (recipe?.kind !== 'dummies') return ref.dummy === undefined ? (recipe?.name ?? null) : null;
    return recipe.params.dummies.find((dummy) => dummy.id === ref.dummy)?.name ?? null;
  }
  return columnName(ref.column, clean);
}

/** The variable a frame's name stands for, under this Clean pipeline and recipe snapshot: variableName's inverse, or null. */
export function refOf(name: string, columns: readonly ColumnMeta[], clean: CleanBlock[], recipes: TermRecipe[]): VariableRef | null {
  const column = columns.find((c) => columnName(c.name, clean) === name);
  if (column) return { column: column.name };
  const recipe = recipes.find((r) => termNames(r).includes(name));
  if (recipe?.kind !== 'dummies') return recipe ? { term: recipe.id } : null;
  const dummy = recipe.params.dummies.find((d) => d.name === name);
  return dummy ? { term: recipe.id, dummy: dummy.id } : null;
}

/** A loaded column's name after the pipeline's enabled Rename blocks, in order. */
export function columnName(column: string, clean: CleanBlock[]): string {
  let name = column;
  for (const block of clean) {
    if (block.kind === 'rename' && block.enabled && block.params.from === name) name = block.params.to;
  }
  return name;
}

/** Whether two refs name the same variable, whatever it is called now. */
export function sameRef(a: VariableRef | null, b: VariableRef | null): boolean {
  if (a === null || b === null) return a === b;
  if ('column' in a) return 'column' in b && a.column === b.column;
  return 'term' in b && a.term === b.term && a.dummy === b.dummy;
}

/** The names a recipe's columns take in the frame: its dummies' for a dummies recipe, else its own. */
export const termNames = (recipe: TermRecipe): string[] => (recipe.kind === 'dummies' ? recipe.params.dummies.map((d) => d.name) : [recipe.name]);

/** A recipe with its inputs under their names after the pipeline's Rename blocks. */
const recipeIn = (recipe: ColumnRecipe, clean: CleanBlock[]): ColumnRecipe =>
  // The map keeps each kind's count of inputs, which TypeScript can't follow through it.
  ({ ...recipe, inputs: recipe.inputs.map((input) => columnName(input, clean)) }) as ColumnRecipe;

/** The loaded columns' current recipes (5.1), by their names after the pipeline's Rename blocks, inputs renamed too. */
export const columnRecipes = (columns: readonly ColumnMeta[], clean: CleanBlock[]): Record<string, ColumnRecipe> =>
  Object.fromEntries(columns.flatMap((c) => (c.recipe ? [[columnName(c.name, clean), recipeIn(c.recipe, clean)]] : [])));

/** A frame's column built from others, both under their names in that frame. */
export type BuiltColumn = { name: string; inputs: readonly string[] };

/** A record of recipes by column, as the columns built from their inputs. */
export const builtColumns = (recipes: Record<string, ColumnRecipe>): BuiltColumn[] =>
  Object.entries(recipes).map(([name, { inputs }]) => ({ name, inputs }));

/**
 * The loaded columns rule 5 hides through: each column's current recipe and every recipe it had before (the dataset's
 * recipeHistory), under their names after this pipeline's Rename blocks.
 */
export const datasetColumns = (dataset: Pick<Dataset, 'meta' | 'recipeHistory'>, clean: CleanBlock[]): BuiltColumn[] => [
  ...builtColumns(columnRecipes(dataset.meta.columns, clean)),
  ...dataset.recipeHistory.map((h) => ({ name: columnName(h.column, clean), inputs: recipeIn(h.recipe, clean).inputs })),
];

/**
 * The focus and every term built from it, however indirectly: powers, logs, rescales, interactions and dummies, built
 * in Model or loaded columns built from it (5.1). Rule 5 hides them all until the look.
 */
export function builtFrom(focus: string, recipes: TermRecipe[], columns: readonly BuiltColumn[]): Set<string> {
  const edges = [...recipes.map((r) => ({ inputs: r.inputs, names: termNames(r) })), ...columns.map((c) => ({ inputs: c.inputs, names: [c.name] }))];
  const hidden = new Set([focus]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const { inputs, names } of edges) {
      if (inputs.some((input) => hidden.has(input))) {
        for (const name of names) {
          if (!hidden.has(name)) {
            hidden.add(name);
            grew = true;
          }
        }
      }
    }
  }
  return hidden;
}
