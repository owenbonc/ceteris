// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { ColumnRecipe, HelperRequest, ModelSpec, RunView, TermRecipe } from '@ceteris/contracts';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

/** The variables a term multiplies together, name kept whole: its powers, products and rescales opened down (5.5, "At the average"). */
function factorsOf(term: string, name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, within: string[] = []): string[] {
  const recipe = recipeIn(term, recipes, loaded);
  if (term === name || !recipe || within.includes(term) || !['power', 'interaction', 'rescale'].includes(recipe.kind)) return [term];
  const factors = recipe.inputs.flatMap((input) => factorsOf(input, name, recipes, loaded, [...within, term]));
  return recipe.kind === 'power' ? Array.from({ length: recipe.params.power }, () => factors).flat() : factors;
}

/** The model's other terms built from name, each with what it multiplies name by. */
const builtOn = (name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>) =>
  regressors.flatMap((term) => {
    const factors = term === name ? [] : factorsOf(term, name, recipes, loaded);
    const at = factors.indexOf(name);
    return at < 0 ? [] : [{ term, times: factors.toSpliced(at, 1) }];
  });

/** The one square or product name's whole effect is read from (5.5), or null when the model has none or no helper reads it all. */
function readFrom(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): { term: string; by: string } | null {
  const [only, ...more] = builtOn(name, regressors, recipes, loaded);
  if (!only || more.length > 0) return null;
  const recipe = recipeIn(only.term, recipes, loaded);
  if (recipe?.kind === 'power' && recipe.inputs[0] === name && recipe.params.power === 2) return { term: only.term, by: name };
  const by = recipe?.kind === 'interaction' ? recipe.inputs.find((input) => input !== name) : undefined;
  return by !== undefined && recipe?.inputs.includes(name) && regressors.includes(by) ? { term: only.term, by } : null;
}

/** The variables that are 0 where name's own coefficient is its effect, when the model has terms built from it that no helper reads (5.7). */
export const readWhereZero = (name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string[] =>
  readFrom(name, regressors, recipes, loaded) ? [] : [...new Set(builtOn(name, regressors, recipes, loaded).flatMap((b) => b.times))];

/**
 * loaded: the loaded columns' recipes now, by frame name (columnRecipes); a loaded column reads exactly as the same
 * recipe built in Model, and one built in a form the builder doesn't make ("other") gets no helper. gap: the variable of
 * interest as the engine found it to be an extra gap (RunView.gap), read as one and never in percent (5.7).
 */
export function helperRequests(
  spec: Pick<ModelSpec, 'outcome' | 'regressors'>,
  recipes: TermRecipe[],
  loaded: Record<string, ColumnRecipe>,
  focus: string,
  gap?: RunView['gap'],
): HelperRequest[] {
  const inModel = new Set(spec.regressors);
  const recipeOf = (name: string) => recipeIn(name, recipes, loaded);
  const isLog = (name: string) => recipeOf(name)?.kind === 'log';
  const reads = (name: string, term: string) => readFrom(name, spec.regressors, recipes, loaded)?.term === term;
  const requests: HelperRequest[] = [];
  for (const name of spec.regressors) {
    const recipe = recipeOf(name);
    const [input, other] = recipe?.inputs ?? [];
    if (input === undefined || !inModel.has(input)) continue;
    if (recipe?.kind === 'power' && reads(input, name)) requests.push({ kind: 'quadratic', term: input, square: name });
    if (recipe?.kind === 'interaction' && other !== undefined) {
      const [term, by] = name === gap?.term ? [gap.of, gap.at] : other === focus ? [other, input] : [input, other];
      if (reads(term, name)) requests.push({ kind: 'interaction', term, by, interaction: name });
    }
  }
  // A term others are built from has no change of one unit: its coefficient is its effect where they are 0. Nor has a
  // square or a product, unless it is the variable of interest and nothing else is built from it.
  const compound = (name: string) => ['power', 'interaction'].includes(recipeOf(name)?.kind ?? '');
  const logs = spec.regressors.filter(
    (term) => (isLog(term) || isLog(spec.outcome)) && builtOn(term, spec.regressors, recipes, loaded).length === 0 && (!compound(term) || term === focus) && term !== gap?.term,
  );
  return [...(gap ? [{ kind: 'gap' as const, term: gap.term }] : []), ...logs.map((term): HelperRequest => ({ kind: 'logs', term })), ...requests];
}

/** binary: the run's 0/1 regressors, as the engine found them (RunView.binary). An interaction with a 0/1 variable reads at 0 and at 1, not at its mean, a value no row has (5.7). */
export const atDummyValues = (requests: HelperRequest[], binary: ReadonlySet<string>): HelperRequest[] =>
  requests.map((r) => (r.kind === 'interaction' && r.at === undefined && binary.has(r.by) ? { ...r, at: [0, 1] } : r));
