// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is the engine's conclusion, or why the data
// can't give one.
import type { Estimand, HelperRequest, HelperView, NoSe, RunView } from '@ceteris/contracts';
import { formatPercentage, formatValue } from '../../../ui/format';
import { atText, decidingP, gapBetween, perPercent, perStep, type ShownCoef } from '../shared';

type Sign = NonNullable<Estimand['expected']>['sign'];
type ShownHelper = Extract<HelperView, { state: 'shown' }>;
type About = { request: HelperRequest; view: ShownHelper };
type Combination = { estimate: number; exact?: { estimate: number } };
type InteractionEffect = Combination & { at: number };

type Concluded = Extract<ShownCoef, { conclusion: unknown }>;
export type Conclusion = { sign: number; followsHc3: boolean } & (
  | (Concluded['conclusion'] & {
      /** The p the conclusion follows: HC3's when the run carries the small-sample column, else the model's own. */
      p: number;
    })
  | NoSe
);

/** Rule 10: a run carries the HC3 column exactly when its conclusion follows HC3 (never a clustered one). */
export function conclusionOf(coef: ShownCoef): Conclusion {
  const { hc3 } = coef;
  const base = { sign: Math.sign(coef.estimate), followsHc3: hc3 !== undefined };
  if ('conclusion' in coef) return { ...base, ...coef.conclusion, p: decidingP(coef) };
  if (!('unavailable' in coef)) return { ...base, unavailable: coef.hc3.unavailable };
  // Neither column may be given: the reason is that of the one the conclusion would follow.
  return { ...base, unavailable: hc3 && 'unavailable' in hc3 ? hc3.unavailable : coef.unavailable };
}

const signed = (x: number, format = formatValue) => (x > 0 ? `+${format(x)}` : format(x));

const SIGN_WORDS: Record<Sign, string> = {
  '+': '+',
  '-': '−',
  '0': 'none',
  '?': 'unsure',
};
export const signWord = (sign: Sign) => SIGN_WORDS[sign];
export const foundSign = (estimate: number) => (estimate > 0 ? '+' : estimate < 0 ? '−' : 'zero');

export type Size = {
  coef: ShownCoef;
  /** The engine's helpers for this run; the one about the variable of interest gives the size. */
  helpers: { request: HelperRequest; view: HelperView }[];
  focus: string;
  outcome: string;
  /** The outcome before its log, for a percentage change: wage for lwage. */
  level: string;
  /** The variable of interest before its log, since a 1 percent change is of it: exper for lexper. */
  focusLevel: string;
  /** Whether the variable of interest is 0/1, read as its two groups compared (5.7). */
  binary: boolean;
  /** The variable of interest as an extra gap, when the engine found it to be one (RunView.gap). */
  gap?: RunView['gap'];
  /** Fixed effects' unit column: the reading compares each unit with itself (P2.2). */
  unit?: string | null;
};

// A square or an interaction changes the effect with x, so its own helper reads it before a log reading of one unit.
const ORDER: HelperRequest['kind'][] = ['interaction', 'quadratic', 'gap', 'logs'];

/** The helper that gives the variable of interest's size. */
function leading(helpers: Size['helpers'], focus: string): About | undefined {
  const about = helpers.filter((h): h is About => h.view.state === 'shown' && h.request.term === focus);
  return about.sort((a, b) => ORDER.indexOf(a.request.kind) - ORDER.indexOf(b.request.kind))[0];
}

/** An interaction's effects, each in the words text gives it, at its value of the other variable: "… at female = 0, … at female = 1". */
const atEach = (effects: InteractionEffect[], request: Extract<HelperRequest, { kind: 'interaction' }>, text: (e: InteractionEffect, first: boolean) => string) =>
  effects.map((e, i) => `${text(e, i === 0)} at ${request.by} = ${atText(e.at)}${request.at === undefined ? ' (its mean)' : ''}`).join(', ');

/** Whether the size is in log points because the engine found its percentage too large for a number (5.7). */
export function percentTooLarge(helpers: Size['helpers'], focus: string): boolean {
  const view = leading(helpers, focus)?.view;
  if (view?.kind === 'interaction') return view.effects.some((e) => e.percentTooLarge);
  if (view?.kind === 'quadratic') return view.marginal.percentTooLarge === true;
  return view?.kind === 'logs' && view.percentTooLarge === true;
}

/**
 * "+8.21% wage per one more educ", "+9.45% wage per one more educ at female = 0, +8.66% at female = 1", or "−0.297 lwage
 * for female = 1 against female = 0, other things equal", or for an extra gap "The gap between married = 1 and
 * married = 0 is 0.301 lwage lower at female = 1 than at female = 0, other things equal": the size of the effect in
 * plain units, before its significance (5.7, section 10).
 */
export function sizeOf({ coef, helpers, focus, outcome, level, focusLevel, binary, gap, unit = null }: Size): string {
  const helper = leading(helpers, focus);
  // A gap between groups says what is held fixed; an interaction's line names the values it is read at instead.
  // Under fixed effects every reading compares a unit with itself, before what is held fixed.
  const within = unit === null ? '' : `, for the same ${unit} over time`;
  const equal = `${within}, other things equal`;
  const one = perStep(focus, binary);
  const held = binary ? `${one}${equal}` : `${one}${within}`;
  if (gap) {
    const extra = (estimate: number) =>
      `${estimate === 0 ? 'no different' : `${formatValue(Math.abs(estimate))} ${outcome} ${estimate < 0 ? 'lower' : 'higher'}`} at ${gap.at} = 1 than at ${gap.at} = 0`;
    const sizes =
      helper?.view.kind === 'interaction' && helper.request.kind === 'interaction'
        ? `${atEach(helper.view.effects, helper.request, (e) => extra(e.estimate))}${within}`
        : `${extra(coef.estimate)}${equal}`;
    return `The gap ${gapBetween(gap.of)} is ${sizes}`;
  }
  if (!helper) return `${signed(coef.estimate)} ${outcome} ${held}`;
  const { request, view } = helper;
  if (view.kind === 'interaction' || view.kind === 'quadratic') {
    // With a logged outcome the engine's exact percentage change of the level leads, and where it is too large for a
    // number, log points of the outcome, as the detectable effect reads then; with both logged it is an elasticity.
    const amount = (x: Combination) => (x.exact ? signed(x.exact.estimate, formatPercentage) : signed(x.estimate, view.form === 'log-log' ? formatPercentage : formatValue));
    const unitOf = (x: Combination) => (x.exact || view.form === 'log-log' ? level : outcome);
    const per = perPercent(view.form) ? `per 1% more ${focusLevel}` : one;
    if (view.kind === 'interaction' && request.kind === 'interaction') {
      const [first] = view.effects;
      if (!first) return `${signed(coef.estimate)} ${outcome} ${held}`;
      // A later value names its unit only when it differs from the first's: the engine left one exact change out.
      return atEach(view.effects, request, (e, isFirst) => (isFirst ? `${amount(e)} ${unitOf(e)} ${per}` : unitOf(e) === unitOf(first) ? amount(e) : `${amount(e)} ${unitOf(e)}`)) + within;
    }
    if (view.kind === 'quadratic' && request.kind === 'quadratic') return `${amount(view.marginal)} ${unitOf(view.marginal)} ${per} at ${focus} = ${atText(view.at)}${request.at === undefined ? ' (its mean)' : ''}${within}`;
  }
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return view.exact ? `${signed(view.exact.estimate, formatPercentage)} ${level} ${held}` : `${signed(coef.estimate)} ${outcome} ${held}`;
    if (view.form === 'log-log') return `${signed(view.effect.estimate, formatPercentage)} ${level} per 1% more ${focusLevel}${within}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focusLevel}${within}`;
  }
  return `${signed(coef.estimate)} ${outcome} ${held}`;
}
