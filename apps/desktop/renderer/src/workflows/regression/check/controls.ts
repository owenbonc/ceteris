// How the model's terms relate through their recipes, built in Model or loaded (5.1): Bad controls asks once per variable
// (5.6), a control's powers, logs, rescales and interactions riding with it and a dummy set one row; MLR.3's closest
// pairs say why two move together.
import type { CleanBlock, ColumnMeta, ColumnRecipe, TermRecipe, VariableRef } from '@ceteris/contracts';
import { heldFor, refOf, termNames } from '@ceteris/project';

type Frame = { columns: readonly ColumnMeta[]; clean: CleanBlock[]; recipes: TermRecipe[]; loaded: Record<string, ColumnRecipe> };

/**
 * One row: its terms in the model's order, the variable they ride with (null when the frame can't name it), the name
 * that stands for the row (the variable's own when it is in the model, else its first term), and what its answers are
 * about: the variable, or that first term when the frame can't name it.
 */
export type ControlRow = { key: string; ref: VariableRef | null; about: VariableRef; terms: string[] };

/** The variable a term rides with: its recipe's first input's, or its own; a dummy set built in Model as a whole. */
function rootOf(name: string, frame: Frame, seen = new Set<string>()): { name: string; ref: VariableRef | null } {
  const recipe = frame.recipes.find((r) => termNames(r).includes(name));
  if (recipe?.kind === 'dummies') return { name: recipe.name, ref: { term: recipe.id } };
  const from = recipe?.inputs[0] ?? heldFor(frame.loaded, name)?.inputs[0];
  if (from === undefined || seen.has(from)) return { name, ref: refOf(name, frame.columns, frame.clean, frame.recipes) };
  return rootOf(from, frame, seen.add(name));
}

export function controlRows(controls: string[], frame: Frame): ControlRow[] {
  const rows = new Map<string, { ref: VariableRef | null; terms: string[] }>();
  for (const term of controls) {
    const root = rootOf(term, frame);
    const row = rows.get(root.name);
    if (row) row.terms.push(term);
    else rows.set(root.name, { ref: root.ref, terms: [term] });
  }
  return [...rows].map(([root, { ref, terms }]) => {
    const first = terms[0] ?? root;
    return { key: terms.includes(root) ? root : first, ref, about: ref ?? refOf(first, frame.columns, frame.clean, frame.recipes) ?? { column: first }, terms };
  });
}

/** Why two terms move together when one is built from the other by a recipe, built or loaded, in words; '' otherwise. */
export function pairReason(a: string, b: string, recipes: TermRecipe[], loaded: Record<string, ColumnRecipe>): string {
  for (const [part, built] of [
    [a, b],
    [b, a],
  ] as const) {
    const recipe: TermRecipe | ColumnRecipe | undefined = recipes.find((r) => termNames(r).includes(built)) ?? heldFor(loaded, built);
    if (!recipe?.inputs.includes(part)) continue;
    switch (recipe.kind) {
      case 'power':
        return recipe.params.power === 2 ? 'a variable and its square' : 'a variable and its cube';
      case 'log':
        return 'a variable and its log';
      case 'rescale':
        return 'a variable and its rescaling';
      case 'interaction':
        return 'an interaction and one of its parts';
      case 'dummies':
        return 'a variable and one of its dummies';
      case 'other':
        return 'a variable and one built from it';
    }
  }
  return '';
}
