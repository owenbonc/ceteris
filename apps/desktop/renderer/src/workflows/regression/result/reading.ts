// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is the engine's conclusion.
import type { Estimand, HelperRequest, HelperView } from '@ceteris/contracts';
import { formatPercentage, formatValue } from '../../../ui/format';
import { atText, perStep, type ShownCoef } from '../shared';

type Sign = NonNullable<Estimand['expected']>['sign'];
type ShownHelper = Extract<HelperView, { state: 'shown' }>;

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
  /** Whether the variable of interest is 0/1, read as its two groups compared (5.7). */
  binary: boolean;
};

// A square or an interaction changes the effect with x, so its own helper reads it before a log reading of one unit.
const ORDER: HelperRequest['kind'][] = ['interaction', 'quadratic', 'logs'];

/**
 * "+8.21% wage per one more educ", or "−0.297 lwage for female = 1 against female = 0, other things equal": the size of
 * the effect in plain units, before its significance (5.7, section 10).
 */
export function sizeOf({ coef, helpers, focus, outcome, level, binary }: Size): string {
  const about = helpers.filter((h): h is { request: HelperRequest; view: ShownHelper } => h.view.state === 'shown' && h.request.term === focus);
  const helper = about.sort((a, b) => ORDER.indexOf(a.request.kind) - ORDER.indexOf(b.request.kind))[0];
  // A gap between groups says what is held fixed; an interaction's line names the values it is read at instead.
  const one = perStep(focus, binary);
  const held = binary ? `${one}, other things equal` : one;
  if (!helper) return `${signed(coef.estimate)} ${outcome} ${held}`;
  const { request, view } = helper;
  if (view.kind === 'interaction' && request.kind === 'interaction') {
    const [first, ...rest] = view.effects;
    if (!first) return `${signed(coef.estimate)} ${outcome} ${held}`;
    // A 0/1 variable reads at both of its values: "… at female = 0, +0.050 at female = 1".
    const at = (x: number) => `at ${request.by} = ${atText(x)}`;
    return [`${signed(first.estimate)} ${outcome} ${one} ${at(first.at)}${request.at === undefined ? ' (its mean)' : ''}`, ...rest.map((e) => `${signed(e.estimate)} ${at(e.at)}`)].join(', ');
  }
  if (view.kind === 'quadratic' && request.kind === 'quadratic') {
    return `${signed(view.marginal.estimate)} ${outcome} ${one} at ${focus} = ${atText(view.at)}${request.at === undefined ? ' (its mean)' : ''}`;
  }
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return `${signed((view.exact ?? view.effect).estimate, formatPercentage)} ${level} ${held}`;
    if (view.form === 'log-log') return `${signed(view.effect.estimate, formatPercentage)} ${level} per 1% more ${focus}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focus}`;
  }
  return `${signed(coef.estimate)} ${outcome} ${held}`;
}
