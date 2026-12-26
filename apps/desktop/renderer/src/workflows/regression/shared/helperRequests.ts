// Which interpretation helpers a model has (5.5), read from its terms' recipes and the loaded columns' recipes now (5.1):
// the engine computes each, and the bridge withholds those that use the variable of interest until the look.
import type { ColumnRecipe, HelperRequest, ModelSpec, RunView, TermRecipe } from '@ceteris/contracts';

/** A frame name's recipe: a term built in Model, else a loaded column's (by frame name). */
export const recipeIn = (name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): TermRecipe | ColumnRecipe | undefined =>
  recipes.find((r) => r.kind !== 'dummies' && r.name === name) ?? loaded[name];

/** What a frame name is the log of, or null. */
function insideLog(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string | null {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : null;
}

const OPENED = ['power', 'interaction', 'rescale'];

/** What name is built from, however indirectly, by recipes of kinds and not through stop: itself where they lead back. */
function reach(name: string, kinds: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, stop?: string): Set<string> {
  const inputs = (of: string): readonly string[] => {
    const recipe = of === stop ? undefined : recipeIn(of, recipes, loaded);
    return recipe && kinds.includes(recipe.kind) ? recipe.inputs : [];
  };
  const reached = new Set(inputs(name));
  // A set's loop also visits what is added on the way.
  for (const source of reached) for (const input of inputs(source)) reached.add(input);
  return reached;
}

/** The variables a term multiplies together: its powers, products and rescales opened down (5.5, "At the average"). */
function factorsOf(term: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, within: string[] = []): string[] {
  const recipe = recipeIn(term, recipes, loaded);
  if (!recipe || !OPENED.includes(recipe.kind)) return [term];
  if (within.includes(term)) {
    // One of a column’s units stands for them all, so terms of different ones still share a factor.
    const loop = within.slice(within.indexOf(term));
    if (term === loop.toSorted()[0] || loop.some((name) => recipeIn(name, recipes, loaded)?.kind !== 'rescale')) return [term];
  }
  const factors = recipe.inputs.flatMap((input) => factorsOf(input, recipes, loaded, [...within, term]));
  return recipe.kind === 'power' ? Array.from({ length: recipe.params.power }, () => factors).flat() : factors;
}

/** Whether a product of these factors holds every one of parts, as often as parts does. */
const holds = (factors: string[], parts: string[]) => parts.every((part) => factors.filter((f) => f === part).length >= parts.filter((p) => p === part).length);

/** Whether term is built from columns that are each the product of the others, and may move with name: the engine then refuses to read name (5.5). */
function mayMove(name: string, term: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): boolean {
  const kinds = [...OPENED, 'log'];
  const tangled = (column: string) => reach(column, OPENED, recipes, loaded).has(column) && !reach(column, ['rescale'], recipes, loaded).has(column);
  const own = [name, insideLog(name, recipes, loaded)];
  const from = reach(term, kinds, recipes, loaded);
  return [term, ...reach(term, kinds, recipes, loaded, name)].some((column) => !own.includes(column) && tangled(column)) && [name, ...reach(name, kinds, recipes, loaded)].some((column) => from.has(column));
}

/** The model's other terms that move with name, as the engine's built_from finds them (5.5): those that hold all it is made of, a log of that, or its level when name is a log. Those that mayMove count too. */
function builtOn(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string[] {
  const level = insideLog(name, recipes, loaded);
  const made = factorsOf(level ?? name, recipes, loaded);
  const moves = (term: string, within: string[]): boolean => {
    const factors = factorsOf(term, recipes, loaded);
    if (factors.includes(name) || holds(factors, made)) return true;
    return factors.some((factor) => {
      const inside = within.includes(factor) ? null : insideLog(factor, recipes, loaded);
      return inside !== null && moves(inside, [...within, factor]);
    });
  };
  return regressors.filter((term) => term !== name && (moves(term, []) || mayMove(name, term, recipes, loaded)));
}

/** The one square or product that holds all of name's effect beside name itself, so its helper reads it (5.5), or null. */
function readFrom(name: string, regressors: string[], recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string | null {
  const [only, ...more] = builtOn(name, regressors, recipes, loaded);
  if (only === undefined || more.length > 0 || mayMove(name, only, recipes, loaded)) return null;
  const recipe = recipeIn(only, recipes, loaded);
  if (recipe?.kind === 'power') return recipe.inputs[0] === name && recipe.params.power === 2 ? only : null;
  if (recipe?.kind !== 'interaction' || !recipe.inputs.includes(name)) return null;
  // A power's or a product's own mean isn't the one the means of what it is made of give, which the averages are read at.
  return recipe.inputs.some((other) => other !== name && regressors.includes(other) && factorsOf(other, recipes, loaded).length === 1) ? only : null;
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
  const compound = (name: string) => factorsOf(name, recipes, loaded).length > 1;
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
