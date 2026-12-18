// The minimum detectable effect's one-line reading (5.5), in the units of the result's own reading: the engine gives
// the number, its unit and the mean it is read at; this only names the variables.
import type { ColumnRecipe, ModelSpec, RunView, TermRecipe } from '@ceteris/contracts';
import { recipeIn } from './helperRequests';
import { listed } from './hypothesis';
import { formats, type Precision } from './ResultsTable';

export type MdeNames = {
  outcome: string;
  focus: string;
  /** The outcome and the focus before their logs (wage for lwage), each its own name when not a log. */
  outcomeLevel: string;
  focusLevel: string;
  /** The variables the effect is read at the mean of: x for a power of it, the other variable of an interaction. */
  held: string[];
};

/** A name's variable before its log, by its recipe built in Model or loaded; the name itself when it isn't a log. */
export function levelOf(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : name;
}

/** The names mdeReading needs for a run: as the engine reads the model's recipes and the loaded columns' (5.5). */
export function mdeNames(spec: Pick<ModelSpec, 'outcome' | 'regressors'>, focus: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): MdeNames {
  const held = spec.regressors.flatMap((name) => {
    const recipe = recipeIn(name, recipes, loaded);
    if (!recipe?.inputs.includes(focus)) return [];
    if (recipe.kind === 'power') return [focus];
    return recipe.kind === 'interaction' ? [recipe.inputs.find((input) => input !== focus) ?? focus] : [];
  });
  return { outcome: spec.outcome, focus, outcomeLevel: levelOf(spec.outcome, recipes, loaded), focusLevel: levelOf(focus, recipes, loaded), held: [...new Set(held)] };
}

/** "about 2.072% of wage per one more educ, at the average exper (17.02)". */
export function mdeReading(mde: RunView['mde'], names: MdeNames, precision: Precision): string {
  const f = formats(precision);
  const v = f.value(mde.value);
  const { outcome, focus, outcomeLevel, focusLevel, held } = names;
  const reading = {
    level: `${v} of ${outcome} per one more ${focus}`,
    percent: `about ${v}% of ${outcomeLevel} per one more ${focus}`,
    elasticity: `an elasticity of ${v}: a 1% rise in ${focusLevel} with a ${v}% change in ${outcomeLevel}`,
    perPercent: `${v} of ${outcome} per 1% more ${focusLevel}`,
  }[mde.unit];
  if (mde.at !== undefined && held.length === 1) return `${reading}, at the average ${held[0] ?? ''} (${f.value(mde.at)})`;
  return held.length > 1 ? `${reading}, at the averages of ${listed(held)}` : reading;
}
