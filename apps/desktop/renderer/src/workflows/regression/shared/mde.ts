// The minimum detectable effect's one-line reading (5.5), in the units of the result's own reading: the engine gives
// the number, its unit and the mean it is read at; this only names the variables.
import type { ColumnRecipe, ModelSpec, NoSe, RunView, TermRecipe } from '@ceteris/contracts';
import { recipeIn } from './helperRequests';
import { listed } from './hypothesis';
import { gapBetween, perStep, stepOf } from './helpers';
import { formatValue } from '../../../ui/format';
import { formats, type Precision } from './ResultsTable';

export type MdeNames = {
  outcome: string;
  focus: string;
  /** The outcome and the focus before their logs (wage for lwage), each its own name when not a log. */
  outcomeLevel: string;
  focusLevel: string;
  /** The run's 0/1 regressors, as the engine found them (RunView.binary). */
  dummies: string[];
  /** The focus as an extra gap, when the engine found it to be one (RunView.gap). */
  gap?: RunView['gap'];
};

/** A name's variable before its log, by its recipe built in Model or loaded; the name itself when it isn't a log. */
export function levelOf(name: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string {
  const recipe = recipeIn(name, recipes, loaded);
  return recipe?.kind === 'log' ? recipe.inputs[0] : name;
}

/** The names mdeReading needs for a run, from the model's recipes, the loaded columns' and the run's 0/1 regressors. */
export function mdeNames(spec: Pick<ModelSpec, 'outcome'>, focus: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>, dummies: string[], gap?: RunView['gap']): MdeNames {
  return { outcome: spec.outcome, focus, outcomeLevel: levelOf(spec.outcome, recipes, loaded), focusLevel: levelOf(focus, recipes, loaded), dummies, gap };
}

/** What a reading adds where the percentage is too large for a number (5.7). */
export const rescaleHint = (focus: string) => `Rescale ${focus} (for example per 100) to read this as a percentage.`;

/** "at the average exper (17.02) and the share of female (0.479)": a dummy's mean is the share of rows where it is 1. */
export const atMeans = (at: Record<string, number>, dummies: ReadonlySet<string>, format = formatValue) =>
  `at ${listed(Object.entries(at).map(([name, mean]) => `${dummies.has(name) ? 'the share of' : 'the average'} ${name} (${format(mean)})`))}`;

/** "about 2.07% of wage per one more educ, at the average exper (17.02)": at the means the engine read it at. */
export function mdeReading(mde: Exclude<RunView['mde'], NoSe>, names: MdeNames, precision: Precision): string {
  const f = formats(precision);
  const v = f.value(mde.value);
  const { outcome, focus, outcomeLevel, focusLevel, dummies, gap } = names;
  const per = gap ? `in the gap ${gapBetween(gap.of)}, at ${stepOf(gap.at, true)}` : perStep(focus, dummies.includes(focus));
  const reading = {
    level: `${v} of ${outcome} ${per}`,
    percent: `about ${f.percent(mde.value)}% of ${outcomeLevel} ${per}`,
    elasticity: `an elasticity of ${v}: a 1% rise in ${focusLevel} goes with a ${f.percent(mde.value)}% change in ${outcomeLevel}`,
    perPercent: `${v} of ${outcome} per 1% more ${focusLevel}`,
  }[mde.unit];
  const whole = mde.at ? `${reading}, ${atMeans(mde.at, new Set(dummies), f.value)}` : reading;
  return mde.percentTooLarge ? `${whole}. ${rescaleHint(focus)}` : whole;
}
