// The equation's line (5.5): which terms fold into which group chip, how many groups fit, and moving a term.
import type { TermRecipe } from '@ceteris/contracts';
import type { PeriodSet } from './panel';

/** A group chip on the line, standing for its terms: controls, one per dummy set, interactions, or "+N more". */
export type Group = { id: string; label: string; terms: string[] };

/** The id of the group a panel's period dummies make. */
export const PERIODS = 'periods';

/**
 * The line's terms by kind. pinned: the variable of interest and every term built from it, which never fold. groups:
 * controls (with their powers, logs and rescales), then one per dummy set in order of appearance, a panel's period
 * dummies one of them wherever they came from (P2.2), then interactions.
 */
export function groupsOf(terms: string[], recipes: TermRecipe[], focusTerms: ReadonlySet<string>, periods: PeriodSet | null = null): { pinned: string[]; groups: Group[] } {
  const pinned: string[] = [];
  const controls: string[] = [];
  const interactions: string[] = [];
  const sets = new Map<string, Group>();
  for (const term of terms) {
    if (focusTerms.has(term)) {
      pinned.push(term);
      continue;
    }
    const period = periods?.dummies.some((d) => d.name === term);
    const recipe = recipes.find((r) => (r.kind === 'dummies' ? r.params.dummies.some((d) => d.name === term) : r.name === term));
    if (recipe?.kind === 'interaction') interactions.push(term);
    else if (periods && period) {
      const set = sets.get(PERIODS) ?? { id: PERIODS, label: periods.name, terms: [] };
      set.terms.push(term);
      sets.set(PERIODS, set);
    } else if (recipe?.kind === 'dummies') {
      const set = sets.get(recipe.id) ?? {
        id: `dummies:${recipe.id}`,
        label: recipe.name,
        terms: [],
      };
      set.terms.push(term);
      sets.set(recipe.id, set);
    } else controls.push(term);
  }
  const groups = [
    ...(controls.length > 0 ? [{ id: 'controls', label: 'controls', terms: controls }] : []),
    ...sets.values(),
    ...(interactions.length > 0 ? [{ id: 'interactions', label: 'interactions', terms: interactions }] : []),
  ];
  return { pinned, groups };
}

/** How the line is drawn: every term flat but the period dummies, which are always one group, or the first `shown` groups as chips and the rest in "+N more", at `scale` of its full text size. */
export type Fold = ({ kind: 'flat' } | { kind: 'grouped'; shown: number }) & { scale: number };

/**
 * The least folding that fits `available`, with the text as large as it can be. Widths are measured chips at full size,
 * each with the separator before it: fixed for the outcome, the equals sign and the pinned terms; flat for each other
 * term; groups for each group chip; more for "+N more". The text first shrinks down to `shrink` of its size, then the
 * terms fold (5.5). Where nothing fits, everything after the pinned terms is in "+N more" and long names shorten.
 */
export function fold(available: number, fixed: number, flat: number[], groups: number[], more: number, shrink = 1): Fold {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  const scale = (width: number) => Math.min(1, Math.floor((100 * available) / width) / 100);
  const fits = (width: number) => width * shrink <= available;
  const flatWidth = fixed + sum(flat);
  if (fits(flatWidth)) return { kind: 'flat', scale: scale(flatWidth) };
  for (let shown = groups.length; shown > 0; shown--) {
    const width = fixed + sum(groups.slice(0, shown)) + (shown < groups.length ? more : 0);
    if (fits(width)) return { kind: 'grouped', shown, scale: scale(width) };
  }
  return { kind: 'grouped', shown: 0, scale: shrink };
}

export function move<T>(items: T[], from: number, to: number): T[] {
  const item = items[from];
  if (item === undefined) return items;
  const rest = items.filter((_, i) => i !== from);
  const at = Math.max(0, Math.min(rest.length, to));
  return [...rest.slice(0, at), item, ...rest.slice(at)];
}

/** The terms as the line draws them: the variable of interest and the terms built from it first, each part in its order. */
export const arrange = (terms: string[], focusTerms: ReadonlySet<string>): string[] => [
  ...terms.filter((t) => focusTerms.has(t)),
  ...terms.filter((t) => !focusTerms.has(t)),
];
