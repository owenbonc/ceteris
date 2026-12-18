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
};

/** A name's variable before its log, by its recipe built in Model or loaded; the name itself when it isn't a log. */
export function levelOf(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : name;
}

/** The names mdeReading needs for a run, from the model's recipes and the loaded columns'. */
export function mdeNames(spec: Pick<ModelSpec, 'outcome'>, focus: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): MdeNames {
  return { outcome: spec.outcome, focus, outcomeLevel: levelOf(spec.outcome, recipes, loaded), focusLevel: levelOf(focus, recipes, loaded) };
}

/** "about 2.072% of wage per one more educ, at the average exper (17.02)": at the means the engine read it at. */
export function mdeReading(mde: RunView['mde'], names: MdeNames, precision: Precision): string {
  const f = formats(precision);
  const v = f.value(mde.value);
  const { outcome, focus, outcomeLevel, focusLevel } = names;
  const reading = {
    level: `${v} of ${outcome} per one more ${focus}`,
    percent: `about ${v}% of ${outcomeLevel} per one more ${focus}`,
    elasticity: `an elasticity of ${v}: a 1% rise in ${focusLevel} with a ${v}% change in ${outcomeLevel}`,
    perPercent: `${v} of ${outcome} per 1% more ${focusLevel}`,
  }[mde.unit];
  const at = Object.entries(mde.at ?? {}).map(([name, mean]) => `${name} (${f.value(mean)})`);
  return at.length === 0 ? reading : `${reading}, at the average${at.length > 1 ? 's of' : ''} ${listed(at)}`;
}
