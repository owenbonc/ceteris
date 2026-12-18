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
  /** The 0-or-1 variables among them: binary columns and the dummies built in Model. */
  dummies: string[];
};

/** A name's variable before its log, by its recipe built in Model or loaded; the name itself when it isn't a log. */
export function levelOf(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : name;
}

/** The names mdeReading needs for a run, from the model's recipes, the loaded columns' and the binary columns' frame names. */
export function mdeNames(spec: Pick<ModelSpec, 'outcome'>, focus: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, binary: string[]): MdeNames {
  const dummies = [...binary, ...recipes.flatMap((r) => (r.kind === 'dummies' ? r.params.dummies.map((d) => d.name) : []))];
  return { outcome: spec.outcome, focus, outcomeLevel: levelOf(spec.outcome, recipes, loaded), focusLevel: levelOf(focus, recipes, loaded), dummies };
}

/** "about 2.07% of wage per one more educ, at the average exper (17.02)": at the means the engine read it at. */
export function mdeReading(mde: RunView['mde'], names: MdeNames, precision: Precision): string {
  const f = formats(precision);
  const v = f.value(mde.value);
  const { outcome, focus, outcomeLevel, focusLevel, dummies } = names;
  const per = dummies.includes(focus) ? `with ${focus} 1 against 0` : `per one more ${focus}`;
  const reading = {
    level: `${v} of ${outcome} ${per}`,
    percent: `about ${f.percent(mde.value)}% of ${outcomeLevel} ${per}`,
    elasticity: `an elasticity of ${v}: a 1% rise in ${focusLevel} goes with a ${f.percent(mde.value)}% change in ${outcomeLevel}`,
    perPercent: `${v} of ${outcome} per 1% more ${focusLevel}`,
  }[mde.unit];
  // A dummy's mean is the share of rows where it is 1.
  const at = Object.entries(mde.at ?? {}).map(([name, mean]) => `${dummies.includes(name) ? 'the share of' : 'the average'} ${name} (${f.value(mean)})`);
  return at.length === 0 ? reading : `${reading}, at ${listed(at)}`;
}
