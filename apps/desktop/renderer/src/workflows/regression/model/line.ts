// The equation's line (5.5): which terms fold into which group chip, how many groups fit, and moving a term.
import type { TermRecipe } from '@ceteris/contracts';

/** A group chip on the line, standing for its terms: controls, one per dummy set, interactions, or "+N more". */
export type Group = { id: string; label: string; terms: string[] };

/**
 * The line's terms by kind. pinned: the variable of interest and every term built from it, which never fold. groups:
 * controls (with their powers, logs and rescales), then one per dummy set in order of appearance, then interactions.
 */
export function groupsOf(terms: string[], recipes: TermRecipe[], focusTerms: ReadonlySet<string>): { pinned: string[]; groups: Group[] } {
  const pinned: string[] = [];
  const controls: string[] = [];
  const interactions: string[] = [];
  const sets = new Map<string, Group>();
  for (const term of terms) {
    if (focusTerms.has(term)) {
      pinned.push(term);
      continue;
    }
    const recipe = recipes.find((r) => (r.kind === 'dummies' ? r.params.dummies.some((d) => d.name === term) : r.name === term));
    if (recipe?.kind === 'interaction') interactions.push(term);
    else if (recipe?.kind === 'dummies') {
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

/** How the line is drawn: every term flat, or the first `shown` groups as chips and the rest in "+N more". */
export type Fold = { kind: 'flat' } | { kind: 'grouped'; shown: number };

/**
 * The least folding that fits `available`. Widths are measured chips, each with the separator before it: fixed for the
 * outcome, the equals sign and the pinned terms; flat for each other term; groups for each group chip; more for "+N more".
 * Where nothing fits, everything after the pinned terms is in "+N more" and long names shorten.
 */
export function fold(available: number, fixed: number, flat: number[], groups: number[], more: number): Fold {
  const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
  if (fixed + sum(flat) <= available) return { kind: 'flat' };
  for (let shown = groups.length; shown > 0; shown--) {
    if (fixed + sum(groups.slice(0, shown)) + (shown < groups.length ? more : 0) <= available) return { kind: 'grouped', shown };
  }
  return { kind: 'grouped', shown: 0 };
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
