// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { ColumnRecipe, HelperRequest, ModelSpec, RunView, TermRecipe } from '@ceteris/contracts';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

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
  const requests: HelperRequest[] = [];
  for (const name of spec.regressors) {
    const recipe = recipeOf(name);
    const [input, other] = recipe?.inputs ?? [];
    if (input === undefined || !inModel.has(input)) continue;
    if (recipe?.kind === 'power' && recipe.params.power === 2) requests.push({ kind: 'quadratic', term: input, square: name });
    if (recipe?.kind === 'interaction' && other !== undefined && inModel.has(other)) {
      const [term, by] = name === gap?.term ? [gap.of, gap.at] : other === focus ? [other, input] : [input, other];
      requests.push({ kind: 'interaction', term, by, interaction: name });
    }
  }
  // A term whose effect a square's or an interaction's helper reads has no change of one unit, nor has an interaction's
  // other variable (its coefficient is its effect where the first is 0), nor the square or the product itself, unless it
  // is the variable of interest and nothing else reads it.
  const readThrough = new Set(requests.flatMap((r) => (r.kind === 'interaction' ? [r.term, r.by] : [r.term])));
  const compound = (name: string) => ['power', 'interaction'].includes(recipeOf(name)?.kind ?? '');
  const logs = spec.regressors.filter((term) => (isLog(term) || isLog(spec.outcome)) && !readThrough.has(term) && (!compound(term) || term === focus) && term !== gap?.term);
  return [...(gap ? [{ kind: 'gap' as const, term: gap.term }] : []), ...logs.map((term): HelperRequest => ({ kind: 'logs', term })), ...requests];
}

/** binary: the run's 0/1 regressors, as the engine found them (RunView.binary). An interaction with a 0/1 variable reads at 0 and at 1, not at its mean, a value no row has (5.7). */
export const atDummyValues = (requests: HelperRequest[], binary: ReadonlySet<string>): HelperRequest[] =>
  requests.map((r) => (r.kind === 'interaction' && r.at === undefined && binary.has(r.by) ? { ...r, at: [0, 1] } : r));
