// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is the engine's conclusion.
import type { Estimand, HelperRequest, HelperView } from '@ceteris/contracts';
import { formatPercentage, formatValue } from '../../../ui/format';
import { atText, perStep, type ShownCoef } from '../shared';

type Sign = NonNullable<Estimand['expected']>['sign'];
type ShownHelper = Extract<HelperView, { state: 'shown' }>;
type Combination = { estimate: number; exact?: { estimate: number } };

export type Conclusion = ShownCoef['conclusion'] & {
  sign: number;
  /** The p the conclusion follows: HC3's when the run carries the small-sample column, else the model's own. */
  p: number;
  followsHc3: boolean;
};

/** Rule 10: a run carries the HC3 column exactly when its conclusion follows HC3 (never a clustered one). */
export function conclusionOf(coef: ShownCoef): Conclusion {
  return { sign: Math.sign(coef.estimate), ...coef.conclusion, p: coef.hc3?.p ?? coef.p, followsHc3: coef.hc3 !== undefined };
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
    // With a logged outcome the engine's exact percentage change leads; with both logged the combination is an elasticity.
    const amount = (x: Combination) => (x.exact ? signed(x.exact.estimate, formatPercentage) : signed(x.estimate, view.form === 'log-log' ? formatPercentage : formatValue));
    const unit = view.form === 'log-level' || view.form === 'log-log' ? level : outcome;
    const per = view.form === 'log-log' || view.form === 'level-log' ? `per 1% more ${focusLevel}` : one;
    const mean = request.kind !== 'logs' && request.at === undefined ? ' (its mean)' : '';
    if (view.kind === 'interaction' && request.kind === 'interaction') {
      const [first, ...rest] = view.effects;
      if (!first) return `${signed(coef.estimate)} ${outcome} ${held}`;
      // A 0/1 variable reads at both of its values: "… at female = 0, +0.050 at female = 1".
      const at = (x: number) => `at ${request.by} = ${atText(x)}`;
      return [`${amount(first)} ${unit} ${per} ${at(first.at)}${mean}`, ...rest.map((e) => `${amount(e)} ${at(e.at)}`)].join(', ');
    }
    if (view.kind === 'quadratic' && request.kind === 'quadratic') return `${amount(view.marginal)} ${unit} ${per} at ${focus} = ${atText(view.at)}${mean}`;
  }
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return `${signed((view.exact ?? view.effect).estimate, formatPercentage)} ${level} ${held}`;
    if (view.form === 'log-log') return `${signed(view.effect.estimate, formatPercentage)} ${level} per 1% more ${focusLevel}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focusLevel}`;
  }
  return `${signed(coef.estimate)} ${outcome} ${held}`;
}
