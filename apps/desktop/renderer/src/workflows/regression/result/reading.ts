// The one-line reading of the result on the variable of interest (5.7), from what a revealed view carries: the size
// comes from the engine's helper for it, or its estimate; the significance is p against 0.05, nothing computed.
import type { CoefView, Estimand, HelperRequest, HelperView } from '@ceteris/contracts';
import { formatValue } from '../../../ui/format';

export type ShownCoef = Extract<CoefView, { state: 'shown' }>;
type Sign = NonNullable<Estimand['expected']>['sign'];
type ShownHelper = Extract<HelperView, { state: 'shown' }>;

export type Conclusion = {
  sign: number;
  significant: boolean;
  /** The model's SEs and HC3 disagree at 5 percent (rule 10). */
  borderline: boolean;
  /** The p the conclusion follows: HC3's when the run carries the small-sample column, else the model's own. */
  p: number;
  followsHc3: boolean;
};

/**
 * Rule 10: a run carries the HC3 column exactly when its conclusion follows HC3 (never a clustered one), so the
 * conclusion reads HC3's p when it is there.
 */
export function conclusionOf(coef: ShownCoef): Conclusion {
  const hc3 = coef.hc3;
  return {
    sign: Math.sign(coef.estimate),
    significant: (hc3?.p ?? coef.p) < 0.05,
    borderline: hc3 !== undefined && coef.p < 0.05 !== hc3.p < 0.05,
    p: hc3?.p ?? coef.p,
    followsHc3: hc3 !== undefined,
  };
}

const signed = (x: number) => (x > 0 ? `+${formatValue(x)}` : formatValue(x));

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
};

// A square or an interaction changes the effect with x, so its own helper reads it before a log reading of one unit.
const ORDER: HelperRequest['kind'][] = ['interaction', 'quadratic', 'logs'];

/** "+8.211% wage per one more educ": the size of the effect in plain units, before its significance (5.7, section 10). */
export function sizeOf({ coef, helpers, focus, outcome, level }: Size): string {
  const about = helpers.filter((h): h is { request: HelperRequest; view: ShownHelper } => h.view.state === 'shown' && h.request.term === focus);
  const helper = about.sort((a, b) => ORDER.indexOf(a.request.kind) - ORDER.indexOf(b.request.kind))[0];
  const one = `per one more ${focus}`;
  if (!helper) return `${signed(coef.estimate)} ${outcome} ${one}`;
  const { request, view } = helper;
  if (view.kind === 'interaction' && request.kind === 'interaction') {
    const [first] = view.effects;
    if (!first) return `${signed(coef.estimate)} ${outcome} ${one}`;
    return `${signed(first.estimate)} ${outcome} ${one} at ${request.by} = ${formatValue(first.at)}${request.at === undefined ? ' (its mean)' : ''}`;
  }
  if (view.kind === 'quadratic' && request.kind === 'quadratic') {
    return `${signed(view.marginal.estimate)} ${outcome} ${one} at ${focus} = ${formatValue(view.at)}${request.at === undefined ? ' (its mean)' : ''}`;
  }
  if (view.kind === 'logs') {
    if (view.form === 'log-level') return `${signed((view.exact ?? view.effect).estimate)}% ${level} ${one}`;
    if (view.form === 'log-log') return `${signed(view.effect.estimate)}% ${level} per 1% more ${focus}`;
    return `${signed(view.effect.estimate)} ${outcome} per 1% more ${focus}`;
  }
  return `${signed(coef.estimate)} ${outcome} ${one}`;
}
