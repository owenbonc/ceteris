// What the result's verdict is of (5.7): the size its reading gives, whose own SE, t and p say how surely it is known.
// That is the variable of interest's coefficient, or, where the effect turns on other variables, the combination of
// coefficients the engine's helper reads it by, never the coefficient, which is then the effect at 0.
import type { Effect, HelperRequest, HelperView, NoSe } from '@ceteris/contracts';
import { atText, perPercent, type HelperItem } from './helpers';
import { decidingP, listed } from './hypothesis';
import { atMeans } from './mde';
import type { ShownCoef } from './robustness';

type ShownHelper = Extract<HelperView, { state: 'shown' }>;
type About = { request: HelperRequest; view: ShownHelper };

/** An effect the reading gives. where: the values it is read at, in the reading's words, empty for the coefficient itself; label: its row's name. */
export type Read = { effect: Effect | ShownCoef; where: string; label: string };

export type Conclusion = { sign: number; followsHc3: boolean } & (
  | (Extract<Effect, { conclusion: unknown }>['conclusion'] & {
      /** The p the conclusion follows: HC3's when the run carries the small-sample column, else the model's own. */
      p: number;
    })
  | NoSe
);

/** Rule 10: a run carries the HC3 column exactly when its conclusion follows HC3 (never a clustered one). */
export function conclusionOf(effect: Read['effect']): Conclusion {
  const { hc3 } = effect;
  const base = { sign: Math.sign(effect.estimate), followsHc3: hc3 !== undefined };
  if ('conclusion' in effect) return { ...base, ...effect.conclusion, p: decidingP(effect) };
  if (!('unavailable' in effect)) return { ...base, unavailable: effect.hc3.unavailable };
  // Neither column may be given: the reason is that of the one the conclusion would follow.
  return { ...base, unavailable: hc3 && 'unavailable' in hc3 ? hc3.unavailable : effect.unavailable };
}

// A square or an interaction changes the effect with x, so its own helper reads it before a log reading of one unit.
const ORDER: HelperRequest['kind'][] = ['average', 'interaction', 'quadratic', 'gap', 'logs'];

/** The helper that gives the variable of interest's size. */
export function leading(helpers: HelperItem[], focus: string): About | undefined {
  const about = helpers.filter((h): h is About => h.view.state === 'shown' && h.request.term === focus);
  return about.sort((a, b) => ORDER.indexOf(a.request.kind) - ORDER.indexOf(b.request.kind))[0];
}

/** "at exper = 17.02 (its mean)": where a square's or an interaction's effect is read. */
export const whereAt = (x: string, at: number, request: { at?: unknown }) => `at ${x} = ${atText(at)}${request.at === undefined ? ' (its mean)' : ''}`;

/** The effects the variable of interest's reading gives, first its own at 0 where a 0/1 variable's two are read. dummies: the run's 0/1 regressors. */
export function readsOf(coef: ShownCoef, helpers: HelperItem[], focus: string, dummies: ReadonlySet<string>): Read[] {
  const helper = leading(helpers, focus);
  const read = (effect: Effect, where: string, short = where): Read => ({
    effect,
    where,
    label: `${focus}’s effect${helper && 'form' in helper.view && perPercent(helper.view.form) ? ' per 1%' : ''} ${short}`,
  });
  if (helper?.view.kind === 'average') return [read(helper.view.effect, atMeans(helper.view.at, dummies), 'at the averages')];
  if (helper?.view.kind === 'quadratic' && helper.request.kind === 'quadratic') return [read(helper.view.marginal, whereAt(focus, helper.view.at, helper.request))];
  if (helper?.view.kind === 'interaction' && helper.request.kind === 'interaction') {
    const { request, view } = helper;
    return view.effects.map((e) => read(e, whereAt(request.by, e.at, request)));
  }
  return [{ effect: coef, where: '', label: focus }];
}

/** What is said of each effect, once where they agree, else each with where it is read. */
export function saidOf(reads: Read[], say: (read: Read) => string): string {
  const said = reads.map(say);
  return new Set(said).size === 1 ? (said[0] ?? '') : said.map((words, i) => `${words} ${reads[i]?.where ?? ''}`).join(', ');
}

/** The effects some of which a remark is about, named by where they are read, or nothing when it is of all of them. */
export const whereOf = (reads: Read[], about: (read: Read) => boolean) => {
  const some = reads.filter(about);
  return some.length === reads.length ? '' : ` ${listed(some.map((read) => read.where))}`;
};
