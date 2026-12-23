// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is the engine's conclusion, or why the data
// can't give one.
import type { Estimand, HelperRequest, HelperView, NoSe } from '@ceteris/contracts';
import { formatPercentage, formatValue } from '../../../ui/format';
import { atText, perPercent, perStep, type ShownCoef } from '../shared';

type Sign = NonNullable<Estimand['expected']>['sign'];
type ShownHelper = Extract<HelperView, { state: 'shown' }>;
type Combination = { estimate: number; exact?: { estimate: number } };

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
  if ('conclusion' in coef) return { ...base, ...coef.conclusion, p: (coef.hc3 ?? coef).p };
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
export const foundSign = (estimate: number) => (estimate > 0 ? '+' : estimate < 0 ? '−' : '0');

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
};

// A square or an interaction changes the effect with x, so its own helper reads it before a log reading of one unit.
const ORDER: HelperRequest['kind'][] = ['interaction', 'quadratic', 'logs'];

/**
 * "+8.21% wage per one more educ", "+9.45% wage per one more educ at female = 0, +8.66% at female = 1", or "−0.297 lwage
 * for female = 1 against female = 0, other things equal": the size of the effect in plain units, before its significance
 * (5.7, section 10).
 */
export function sizeOf({ coef, helpers, focus, outcome, level, focusLevel, binary }: Size): string {
  const about = helpers.filter((h): h is { request: HelperRequest; view: ShownHelper } => h.view.state === 'shown' && h.request.term === focus);
  const helper = about.sort((a, b) => ORDER.indexOf(a.request.kind) - ORDER.indexOf(b.request.kind))[0];
  // A gap between groups says what is held fixed; an interaction's line names the values it is read at instead.
  const one = perStep(focus, binary);
  const held = binary ? `${one}, other things equal` : one;
  if (!helper) return `${signed(coef.estimate)} ${outcome} ${held}`;
  const { request, view } = helper;
  if (view.kind !== 'logs') {
    // With a logged outcome the engine's exact percentage change of the level leads, and where it is too large for a
    // number, log points of the outcome, as the detectable effect reads then; with both logged it is an elasticity.
    const amount = (x: Combination) => (x.exact ? signed(x.exact.estimate, formatPercentage) : signed(x.estimate, view.form === 'log-log' ? formatPercentage : formatValue));
    const unit = (x: Combination) => (x.exact || view.form === 'log-log' ? level : outcome);
    const per = perPercent(view.form) ? `per 1% more ${focusLevel}` : one;
    const mean = request.kind !== 'logs' && request.at === undefined ? ' (its mean)' : '';
    if (view.kind === 'interaction' && request.kind === 'interaction') {
      const [first, ...rest] = view.effects;
      if (!first) return `${signed(coef.estimate)} ${outcome} ${held}`;
      // A 0/1 variable reads at both of its values: "… at female = 0, +0.050 at female = 1".
      const at = (x: number) => `at ${request.by} = ${atText(x)}`;
      // A later value names its unit only when it differs from the first's: the engine left one exact change out.
      const named = (e: Combination) => (unit(e) === unit(first) ? amount(e) : `${amount(e)} ${unit(e)}`);
      return [`${amount(first)} ${unit(first)} ${per} ${at(first.at)}${mean}`, ...rest.map((e) => `${named(e)} ${at(e.at)}`)].join(', ');
    }
    if (view.kind === 'quadratic' && request.kind === 'quadratic') return `${amount(view.marginal)} ${unit(view.marginal)} ${per} at ${focus} = ${atText(view.at)}${mean}`;
  }
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return view.exact ? `${signed(view.exact.estimate, formatPercentage)} ${level} ${held}` : `${signed(coef.estimate)} ${outcome} ${held}`;
    if (view.form === 'log-log') return `${signed(view.effect.estimate, formatPercentage)} ${level} per 1% more ${focusLevel}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focusLevel}`;
  }
  return `${signed(coef.estimate)} ${outcome} ${held}`;
}
