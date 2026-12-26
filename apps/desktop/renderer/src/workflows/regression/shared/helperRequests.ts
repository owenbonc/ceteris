// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { ColumnRecipe, Dataset, HelperRequest, ModelSpec, Project, Run, RunView, TermRecipe } from '@ceteris/contracts';
import { columnRecipes, frameOf } from '@ceteris/project';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

/** What a frame name is the log of, or null. */
function insideLog(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string | null {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : null;
}

/** What a power, a product or a rescale is built from; nothing for any other name, or for one of ends. */
function openedInto(name: string, ends: ReadonlySet<string>, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): readonly string[] {
  const recipe = ends.has(name) ? undefined : recipeIn(name, recipes, loaded);
  return recipe && ['power', 'interaction', 'rescale'].includes(recipe.kind) ? recipe.inputs : [];
}

/** The variable each loop of recipes is opened down to, as the engine's loop_ends gives it (5.5): name or its level, else the first regressor on it, else its first name. */
function loopEnds(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): Set<string> {
  const ends = new Set<string>();
  const onLoop = (start: string) => {
    const reached = new Set(openedInto(start, ends, recipes, loaded));
    // A set's loop also visits what is added on the way.
    for (const each of reached) for (const source of openedInto(each, ends, recipes, loaded)) reached.add(source);
    return reached.has(start);
  };
  const built = [...recipes.map((r) => r.name), ...Object.keys(loaded)].sort();
  for (const each of [name, insideLog(name, recipes, loaded) ?? name, ...regressors, ...built]) if (onLoop(each)) ends.add(each);
  return ends;
}

/** The variables a term multiplies together: its powers, products and rescales opened down to ends and other variables (5.5, "At the average"). */
function factorsOf(term: string, ends: ReadonlySet<string>, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string[] {
  const inputs = openedInto(term, ends, recipes, loaded);
  if (inputs.length === 0) return [term];
  const factors = inputs.flatMap((input) => factorsOf(input, ends, recipes, loaded));
  const recipe = recipeIn(term, recipes, loaded);
  return recipe?.kind === 'power' ? Array.from({ length: recipe.params.power }, () => factors).flat() : factors;
}

/** Whether a product of these factors holds every one of parts, as often as parts does. */
const holds = (factors: string[], parts: string[]) => parts.every((part) => factors.filter((f) => f === part).length >= parts.filter((p) => p === part).length);

/** The model's other terms that move with name, as the engine's built_from finds them (5.5): those that hold all it is made of, a log of that, or its level when name is a log. */
function builtOn(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string[] {
  const ends = loopEnds(name, regressors, recipes, loaded);
  const made = factorsOf(insideLog(name, recipes, loaded) ?? name, ends, recipes, loaded);
  const moves = (term: string, within: string[]): boolean => {
    const factors = factorsOf(term, ends, recipes, loaded);
    if (factors.includes(name) || holds(factors, made)) return true;
    return factors.some((factor) => {
      const inside = within.includes(factor) ? null : insideLog(factor, recipes, loaded);
      return inside !== null && moves(inside, [...within, factor]);
    });
  };
  return regressors.filter((term) => term !== name && moves(term, []));
}

/** Whether other terms of a run move with its variable of interest, so its reading is of another size than its coefficient (5.7). */
export function readBeyondCoefficient(project: Project, dataset: Dataset, run: Run, focus: string): boolean {
  const { clean, terms } = frameOf(project, dataset, run);
  return builtOn(focus, run.spec.regressors, terms, columnRecipes(dataset.meta.columns, clean)).length > 0;
}

/** The one square or product that holds all of name's effect beside name itself, so its helper reads it (5.5), or null. */
function readFrom(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string | null {
  const [only, ...more] = builtOn(name, regressors, recipes, loaded);
  if (only === undefined || more.length > 0) return null;
  const recipe = recipeIn(only, recipes, loaded);
  if (recipe?.kind === 'power') return recipe.inputs[0] === name && recipe.params.power === 2 ? only : null;
  if (recipe?.kind !== 'interaction' || !recipe.inputs.includes(name)) return null;
  const ends = loopEnds(name, regressors, recipes, loaded);
  // A power's or a product's own mean isn't the one the means of what it is made of give, which the averages are read at.
  return recipe.inputs.some((other) => other !== name && regressors.includes(other) && factorsOf(other, ends, recipes, loaded).length === 1) ? only : null;
}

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
      else if (inModel.has(second) && reads(second, name)) requests.push({ kind: 'interaction', term: second, by: first, interaction: name });
    }
  }
  // One more of a term means nothing while another moves with it, or for a square or a product that isn't of interest.
  const compound = (name: string) => factorsOf(name, loopEnds(name, spec.regressors, recipes, loaded), recipes, loaded).length > 1;
  const logs = spec.regressors.filter(
    (term) => (isLog(term) || isLog(spec.outcome)) && builtOn(term, spec.regressors, recipes, loaded).length === 0 && (!compound(term) || term === focus) && term !== gap?.term,
  );
  // No one helper reads all of its effect, so it is read at the averages, an extra gap too (5.7).
  const averaged = builtOn(focus, spec.regressors, recipes, loaded).length > 0 && readFrom(focus, spec.regressors, recipes, loaded) === null;
  const whole: HelperRequest[] = averaged ? [{ kind: 'average', term: focus }] : gap ? [{ kind: 'gap', term: gap.term }] : [];
  return [...whole, ...logs.map((term): HelperRequest => ({ kind: 'logs', term })), ...requests];
}

/** binary: the run's 0/1 regressors, as the engine found them (RunView.binary). An interaction with a 0/1 variable reads at 0 and at 1, not at its mean, a value no row has (5.7). */
export const atDummyValues = (requests: HelperRequest[], binary: ReadonlySet<string>): HelperRequest[] =>
  requests.map((r) => (r.kind === 'interaction' && r.at === undefined && binary.has(r.by) ? { ...r, at: [0, 1] } : r));
