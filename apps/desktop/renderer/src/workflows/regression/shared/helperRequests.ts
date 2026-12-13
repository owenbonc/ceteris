// Which interpretation helpers a model has (5.5), read from its terms' recipes and the columns typed log now: the engine
// computes each, and the bridge withholds those that use the variable of interest until the look.
import type { HelperRequest, ModelSpec, TermRecipe } from '@ceteris/contracts';
import type { LogColumn } from '@ceteris/project';

export function helperRequests(spec: Pick<ModelSpec, 'outcome' | 'regressors'>, recipes: TermRecipe[], logs: LogColumn[], focus: string): HelperRequest[] {
  const inModel = new Set(spec.regressors);
  const isLog = (name: string) => recipes.some((r) => r.kind === 'log' && r.name === name) || logs.some((l) => l.name === name);
  // A square or an interaction reads through its own helper below, not as a change of one unit.
  const compound = (name: string) => recipes.some((r) => r.name === name && (r.kind === 'power' || r.kind === 'interaction'));
  const requests: HelperRequest[] = [];
  for (const term of spec.regressors) {
    if ((isLog(term) || isLog(spec.outcome)) && !compound(term)) requests.push({ kind: 'logs', term });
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
