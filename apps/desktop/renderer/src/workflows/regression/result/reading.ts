// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is the engine's conclusion on that same
// size, or why the data can't give one.
import type { Estimand, RunView } from '@ceteris/contracts';
import { formatP, formatPercentage, formatValue } from '../../../ui/format';
import { atMeans, conclusionOf, gapBetween, leading, pText, perPercent, perStep, saidOf, whereAt, type HelperItem, type Read, type ShownCoef } from '../shared';

type Sign = NonNullable<Estimand['expected']>['sign'];
type Combination = { estimate: number; exact?: { estimate: number } };

const signed = (x: number, format = formatValue) => (x > 0 ? `+${format(x)}` : format(x));

const SIGN_WORDS: Record<Sign, string> = {
  '+': '+',
  '-': '−',
  '0': 'none',
  '?': 'unsure',
};
export const signWord = (sign: Sign) => SIGN_WORDS[sign];
export const foundSign = (reads: Read[]) => saidOf(reads, ({ effect: { estimate } }) => (estimate > 0 ? '+' : estimate < 0 ? '−' : 'zero'));

/** Whether each effect is told from zero; without a conclusion it is neither significant nor not (section 8). */
export const significanceOf = (reads: Read[], format = formatP) =>
  saidOf(reads, ({ effect }) => {
    const verdict = conclusionOf(effect);
    if ('unavailable' in verdict) return 'the data can’t test it';
    if (verdict.borderline) return 'borderline';
    const p = `p ${pText(format(verdict.p))}`;
    const hc3 = verdict.followsHc3 ? ' (HC3)' : '';
    return verdict.significant ? `${p}${hc3}` : `not significant at 5% (${p}${hc3})`;
  });

export type Size = {
  coef: ShownCoef;
  /** The engine's helpers for this run; the one about the variable of interest gives the size. */
  helpers: HelperItem[];
  focus: string;
  outcome: string;
  /** The outcome before its log, for a percentage change: wage for lwage. */
  level: string;
  /** The variable of interest before its log, since a 1 percent change is of it: exper for lexper. */
  focusLevel: string;
  /** The run's 0/1 regressors, as the engine found them: each reads as its two groups compared (5.7). */
  dummies: ReadonlySet<string>;
  /** The variable of interest as an extra gap, when the engine found it to be one (RunView.gap). */
  gap?: RunView['gap'];
  /** Fixed effects' unit column: the reading compares each unit with itself (P2.2). */
  unit?: string | null;
};

/** Whether the size is in log points because the engine found its percentage too large for a number (5.7). */
export function percentTooLarge(helpers: HelperItem[], focus: string): boolean {
  const view = leading(helpers, focus)?.view;
  if (view?.kind === 'interaction') return view.effects.some((e) => e.percentTooLarge);
  if (view?.kind === 'quadratic') return view.marginal.percentTooLarge === true;
  if (view?.kind === 'average') return view.effect.percentTooLarge === true;
  return view?.kind === 'logs' && view.percentTooLarge === true;
}

/**
 * "+8.21% wage per one more educ", "+9.45% wage per one more educ at female = 0, +8.66% at female = 1", "−3.374 y per
 * one more x, at the average zed (5.008) and the average wye (6.012)", or "−0.297 lwage for female = 1 against
 * female = 0, other things equal", or for an extra gap "The gap between married = 1 and married = 0 is 0.301 lwage lower
 * at female = 1 than at female = 0, other things equal": the size of the effect in plain units, before its significance
 * (5.7, section 10).
 */
export function sizeOf({ coef, helpers, focus, outcome, level, focusLevel, dummies, gap, unit = null }: Size): string {
  const helper = leading(helpers, focus);
  const binary = dummies.has(focus);
  // A gap between groups says what is held fixed; an effect read at other variables' values names those instead.
  // Under fixed effects every reading compares a unit with itself, before what is held fixed.
  const within = unit === null ? '' : `, for the same ${unit} over time`;
  const equal = `${within}, other things equal`;
  const one = perStep(focus, binary);
  const held = binary ? `${one}${equal}` : `${one}${within}`;
  const alone = `${signed(coef.estimate)} ${outcome} ${held}`;
  const { request, view } = helper ?? {};
  // An interaction's effects, each in the words text gives it, at its value of the other variable.
  const atEach = <E extends { at: number }>(effects: E[], text: (e: E, first: boolean) => string) =>
    request?.kind === 'interaction' ? effects.map((e, i) => `${text(e, i === 0)} ${whereAt(request.by, e.at, request)}`).join(', ') : '';
  if (gap) {
    const extra = (estimate: number) =>
      `${estimate === 0 ? 'no different' : `${formatValue(Math.abs(estimate))} ${outcome} ${estimate < 0 ? 'lower' : 'higher'}`} at ${gap.at} = 1 than at ${gap.at} = 0`;
    const sizes =
      view?.kind === 'interaction'
        ? `${atEach(view.effects, (e) => extra(e.estimate))}${within}`
        : view?.kind === 'average'
          ? `${extra(view.effect.estimate)}, ${atMeans(view.at, dummies)}${equal}`
          : `${extra(coef.estimate)}${equal}`;
    return `The gap ${gapBetween(gap.of)} is ${sizes}`;
  }
  if (!view || view.kind === 'gap') return alone;
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return view.exact ? `${signed(view.exact.estimate, formatPercentage)} ${level} ${held}` : alone;
    if (view.form === 'log-log') return `${signed(view.effect.estimate, formatPercentage)} ${level} per 1% more ${focusLevel}${within}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focusLevel}${within}`;
  }
  // With a logged outcome the engine's exact percentage change of the level leads, and where it is too large for a
  // number, log points of the outcome, as the detectable effect reads then; with both logged it is an elasticity.
  const amount = (x: Combination) => (x.exact ? signed(x.exact.estimate, formatPercentage) : signed(x.estimate, view.form === 'log-log' ? formatPercentage : formatValue));
  const unitOf = (x: Combination) => (x.exact || view.form === 'log-log' ? level : outcome);
  const per = perPercent(view.form) ? `per 1% more ${focusLevel}` : one;
  if (view.kind === 'average') return `${amount(view.effect)} ${unitOf(view.effect)} ${per}, ${atMeans(view.at, dummies)}${within}`;
  if (view.kind === 'quadratic') return `${amount(view.marginal)} ${unitOf(view.marginal)} ${per} ${whereAt(focus, view.at, request?.kind === 'quadratic' ? request : {})}${within}`;
  const [first] = view.effects;
  if (!first) return alone;
  // A later value names its unit only when it differs from the first's: the engine left one exact change out.
  return atEach(view.effects, (e, isFirst) => (isFirst ? `${amount(e)} ${unitOf(e)} ${per}` : unitOf(e) === unitOf(first) ? amount(e) : `${amount(e)} ${unitOf(e)}`)) + within;
}
