// Which interpretation helpers a model has (5.5), read from its terms' recipes and the columns typed log: the engine
// computes each, and the bridge withholds those that use the variable of interest until the look.
import type { HelperRequest, ModelSpec, TermRecipe } from '@ceteris/contracts';
import type { LogColumn } from '@ceteris/project';

export function helperRequests(spec: Pick<ModelSpec, 'outcome' | 'regressors'>, recipes: TermRecipe[], logs: LogColumn[], focus: string): HelperRequest[] {
  const inModel = new Set(spec.regressors);
  const isLog = (name: string) => recipes.some((r) => r.kind === 'log' && r.name === name) || logs.some((l) => l.name === name);
  const requests: HelperRequest[] = [];
  // A log reading for the variable of interest whenever a log is involved, and for every other logged regressor; a
  // logged outcome alone would give every control one, which says nothing the estimate doesn't.
  for (const term of spec.regressors) {
    if (isLog(term) || (term === focus && isLog(spec.outcome))) requests.push({ kind: 'logs', term });
  }
  for (const recipe of recipes) {
    if (!inModel.has(recipe.name)) continue;
    const [input, other] = recipe.inputs;
    if (recipe.kind === 'power' && recipe.params.power === 2 && inModel.has(input)) requests.push({ kind: 'quadratic', term: input, square: recipe.name });
    if (recipe.kind === 'interaction' && other !== undefined && inModel.has(input) && inModel.has(other)) {
      const [term, by] = other === focus ? [other, input] : [input, other];
      requests.push({
        kind: 'interaction',
        term,
        by,
        interaction: recipe.name,
      });
    }
  }
  return requests;
}
