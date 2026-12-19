// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { CleanBlock, ColumnMeta, ColumnRecipe, HelperRequest, ModelSpec, TermRecipe } from '@ceteris/contracts';
import { columnName } from '@ceteris/project';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

/**
 * loaded: the loaded columns' recipes now, by frame name (columnRecipes); a loaded column reads exactly as the same
 * recipe built in Model, and one built in a form the builder doesn't make ("other") gets no helper.
 */
export function helperRequests(
  spec: Pick<ModelSpec, 'outcome' | 'regressors'>,
  recipes: TermRecipe[],
  loaded: Record<string, ColumnRecipe>,
  focus: string,
): HelperRequest[] {
  const inModel = new Set(spec.regressors);
  const recipeOf = (name: string) => recipeIn(name, recipes, loaded);
  const isLog = (name: string) => recipeOf(name)?.kind === 'log';
  // A square or an interaction reads through its own helper below, not as a change of one unit.
  const compound = (name: string) => ['power', 'interaction'].includes(recipeOf(name)?.kind ?? '');
  const requests: HelperRequest[] = [];
  for (const term of spec.regressors) {
    if ((isLog(term) || isLog(spec.outcome)) && !compound(term)) requests.push({ kind: 'logs', term });
  }
  for (const name of spec.regressors) {
    const recipe = recipeOf(name);
    const [input, other] = recipe?.inputs ?? [];
    if (input === undefined || !inModel.has(input)) continue;
    if (recipe?.kind === 'power' && recipe.params.power === 2) requests.push({ kind: 'quadratic', term: input, square: name });
    if (recipe?.kind === 'interaction' && other !== undefined && inModel.has(other)) {
      const [term, by] = other === focus ? [other, input] : [input, other];
      requests.push({ kind: 'interaction', term, by, interaction: name });
    }
  }
  return requests;
}

/** The 0/1 variables in a run's frame, by name: binary loaded columns under their names after Clean, and each built dummy. */
export const binaryNames = (columns: ColumnMeta[], clean: CleanBlock[], recipes: TermRecipe[]): Set<string> =>
  new Set([
    ...columns.filter((c) => c.kind === 'binary').map((c) => columnName(c.name, clean)),
    ...recipes.flatMap((r) => (r.kind === 'dummies' ? r.params.dummies.map((d) => d.name) : [])),
  ]);

/** An interaction with a 0/1 variable reads at 0 and at 1, not at its mean, a value no row has (5.7). */
export const atDummyValues = (requests: HelperRequest[], binary: ReadonlySet<string>): HelperRequest[] =>
  requests.map((r) => (r.kind === 'interaction' && r.at === undefined && binary.has(r.by) ? { ...r, at: [0, 1] } : r));
