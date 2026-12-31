import type { CleanBlock, ColumnKind, ColumnMeta, ColumnRecipe, Dataset, Estimator, ModelSpec, Project, Run, TermRecipe, VariableRef } from '@ceteris/contracts';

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

export const NUMBER_KINDS: ColumnKind[] = ['numeric', 'log', 'binary'];
export const isNumberKind = (kind: ColumnKind) => NUMBER_KINDS.includes(kind);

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

/** What a record keyed by column names holds for one: a column can be called constructor, which every object has too. */
export const heldFor = <T>(record: Record<string, T>, name: string): T | undefined => (Object.hasOwn(record, name) ? record[name] : undefined);

function recipeIn(recipe: ColumnRecipe, clean: CleanBlock[]): ColumnRecipe {
  const named = (input: string) => columnName(input, clean);
  switch (recipe.kind) {
    case 'interaction':
      return { ...recipe, inputs: [named(recipe.inputs[0]), named(recipe.inputs[1])] };
    case 'dummies':
    case 'other':
      return { ...recipe, inputs: recipe.inputs.map(named) };
    default:
      return { ...recipe, inputs: [named(recipe.inputs[0])] };
  }
}

/** The loaded columns' recipes (5.1), by their names after the pipeline's Rename blocks, inputs renamed too. */
export const columnRecipes = (columns: readonly ColumnMeta[], clean: CleanBlock[]): Record<string, ColumnRecipe> =>
  Object.fromEntries(columns.flatMap((c) => (c.recipe ? [[columnName(c.name, clean), recipeIn(c.recipe, clean)]] : [])));

export type BuiltColumn = { name: string; inputs: readonly string[] };

/**
 * The loaded columns rule 5 hides through: each column's current recipe and every recipe it had before (the dataset's
 * recipeHistory), under their names after this pipeline's Rename blocks.
 */
export const datasetColumns = (dataset: Pick<Dataset, 'meta' | 'recipeHistory'>, clean: CleanBlock[]): BuiltColumn[] => [
  ...Object.entries(columnRecipes(dataset.meta.columns, clean)).map(([name, { inputs }]) => ({ name, inputs })),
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

/**
 * Rule 5's hidden set: builtFrom's, then every column the data show is built from it row by row (`found`, the engine's
 * builtFromFocus on the frame), and what recipes build from those, until nothing new joins.
 */
export async function hiddenFrom(
  focus: string,
  recipes: TermRecipe[],
  columns: readonly BuiltColumn[],
  found: (hidden: string[]) => Promise<string[]>,
): Promise<Set<string>> {
  const inferred: string[] = [];
  for (;;) {
    const hidden = builtFrom(focus, recipes, [...columns, ...inferred.map((name) => ({ name, inputs: [focus] }))]);
    const fresh = (await found([...hidden].sort())).filter((name) => !hidden.has(name));
    if (fresh.length === 0) return hidden;
    inferred.push(...fresh);
  }
}

/** The columns' recipes as a run keeps them (5.1), by loaded-file name. */
export const recipesOf = (columns: readonly ColumnMeta[]): Run['columnRecipes'] => Object.fromEntries(columns.flatMap((c) => (c.recipe ? [[c.name, c.recipe]] : [])));

function withRecipe({ recipe: _recipe, ...column }: ColumnMeta, recipe: ColumnRecipe | undefined): ColumnMeta {
  if (recipe?.kind === 'log') return { ...column, kind: 'log', recipe };
  const kind = column.kind === 'log' ? 'numeric' : column.kind;
  return recipe ? { ...column, kind, recipe } : { ...column, kind };
}

/** The dataset as the run read it: its Clean pipeline, term recipes and columns' recipes then. */
export const frameOf = (project: Project, dataset: Dataset, run: Pick<Run, 'pipelineHash' | 'recipeHash' | 'columnRecipes'>): Dataset => ({
  ...dataset,
  meta: { ...dataset.meta, columns: dataset.meta.columns.map((c) => withRecipe(c, heldFor(run.columnRecipes, c.name))) },
  clean: project.pipelines[run.pipelineHash] ?? dataset.clean,
  terms: project.recipes[run.recipeHash] ?? dataset.terms,
});

/** A run's name for a variable under the dataset's names as they stand: renamed since the run, in Clean or as a built variable, by its new name. */
export function nameNow(project: Project, dataset: Dataset, run: Run): (name: string) => string {
  const { clean, terms } = frameOf(project, dataset, run);
  return (name) => {
    const ref = refOf(name, dataset.meta.columns, clean, terms);
    return (ref && variableName(ref, dataset.clean, dataset.terms)) ?? name;
  };
}

function estimatorNow(estimator: Estimator, now: (name: string) => string): Estimator {
  if (estimator.kind === 'ols') return estimator;
  if (estimator.kind === '2sls') return { ...estimator, endogenous: now(estimator.endogenous), instruments: estimator.instruments.map(now) };
  return { ...estimator, unit: now(estimator.unit) };
}

/** The run's spec under the dataset's names as they stand: its outcome, terms, instruments, cluster and unit columns renamed since by their new names. */
export function specNow(project: Project, dataset: Dataset, run: Run): ModelSpec {
  const now = nameNow(project, dataset, run);
  const { estimator } = run.spec;
  const spec = {
    ...run.spec,
    outcome: now(run.spec.outcome),
    regressors: run.spec.regressors.map(now),
    estimator: estimatorNow(estimator, now),
  };
  return spec.se === 'cluster' ? { ...spec, clusterBy: now(spec.clusterBy) } : spec;
}

/** The loaded column a run calls name, or undefined when no loaded column has it. */
export const loadedColumn = (project: Project, dataset: Dataset, run: Run, name: string) =>
  dataset.meta.columns.find((c) => columnName(c.name, frameOf(project, dataset, run).clean) === name)?.name;
