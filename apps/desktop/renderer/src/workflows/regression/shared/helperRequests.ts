// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { ColumnRecipe, HelperRequest, ModelSpec, RunView, TermRecipe } from '@ceteris/contracts';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

/** The variables a term multiplies together: its powers, products and rescales opened down (5.5, "At the average"). */
function factorsOf(term: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, within: string[] = []): string[] {
  const recipe = recipeIn(term, recipes, loaded);
  if (!recipe || within.includes(term) || !['power', 'interaction', 'rescale'].includes(recipe.kind)) return [term];
  const factors = recipe.inputs.flatMap((input) => factorsOf(input, recipes, loaded, [...within, term]));
  return recipe.kind === 'power' ? Array.from({ length: recipe.params.power }, () => factors).flat() : factors;
}

/** The model's other terms that multiply all name is made of, each with what it multiplies it by. */
const builtOn = (name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>) =>
  regressors.flatMap((term) => {
    if (term === name) return [];
    const times = factorsOf(term, recipes, loaded);
    for (const factor of factorsOf(name, recipes, loaded)) {
      const at = times.indexOf(factor);
      if (at < 0) return [];
      times.splice(at, 1);
    }
    return [{ term, times }];
  });

/** The one square or product that holds all of name's effect beside name itself, so its helper reads it (5.5), or null. */
function readFrom(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string | null {
  const [only, ...more] = builtOn(name, regressors, recipes, loaded);
  if (!only || more.length > 0) return null;
  const recipe = recipeIn(only.term, recipes, loaded);
  if (recipe?.kind === 'power') return recipe.inputs[0] === name && recipe.params.power === 2 ? only.term : null;
  if (recipe?.kind !== 'interaction' || !recipe.inputs.includes(name)) return null;
  return recipe.inputs.some((other) => other !== name && regressors.includes(other)) ? only.term : null;
}

/** The variables that are 0 where name's own coefficient is its effect, when the model has terms built from it that no helper reads (5.7). */
export const readWhereZero = (name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string[] =>
  readFrom(name, regressors, recipes, loaded) !== null ? [] : [...new Set(builtOn(name, regressors, recipes, loaded).flatMap((b) => b.times))];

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
  const reads = (name: string, term: string) => readFrom(name, spec.regressors, recipes, loaded) === term;
  const requests: HelperRequest[] = [];
  for (const name of spec.regressors) {
    const recipe = recipeOf(name);
    const [input, other] = recipe?.inputs ?? [];
    if (input === undefined || !inModel.has(input)) continue;
    if (recipe?.kind === 'power' && reads(input, name)) requests.push({ kind: 'quadratic', term: input, square: name });
    if (recipe?.kind === 'interaction' && other !== undefined) {
      const [first, second] = name === gap?.term ? [gap.of, gap.at] : other === focus ? [other, input] : [input, other];
      if (reads(first, name)) requests.push({ kind: 'interaction', term: first, by: second, interaction: name });
      else if (reads(second, name)) requests.push({ kind: 'interaction', term: second, by: first, interaction: name });
    }
  }
  // One more of a term means nothing while another moves with it, or for a square or a product that isn't of interest.
  const compound = (name: string) => factorsOf(name, recipes, loaded).length > 1;
  const logs = spec.regressors.filter(
    (term) => (isLog(term) || isLog(spec.outcome)) && builtOn(term, spec.regressors, recipes, loaded).length === 0 && (!compound(term) || term === focus) && term !== gap?.term,
  );
  return [...(gap ? [{ kind: 'gap' as const, term: gap.term }] : []), ...logs.map((term): HelperRequest => ({ kind: 'logs', term })), ...requests];
}

/** binary: the run's 0/1 regressors, as the engine found them (RunView.binary). An interaction with a 0/1 variable reads at 0 and at 1, not at its mean, a value no row has (5.7). */
export const atDummyValues = (requests: HelperRequest[], binary: ReadonlySet<string>): HelperRequest[] =>
  requests.map((r) => (r.kind === 'interaction' && r.at === undefined && binary.has(r.by) ? { ...r, at: [0, 1] } : r));
