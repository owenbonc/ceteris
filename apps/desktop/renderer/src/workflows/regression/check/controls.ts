// Bad controls asks once per variable (5.6): a control's powers, logs, rescales and interactions ride with it, and a
// dummy set is one row.
import type { CleanBlock, ColumnMeta, TermRecipe, VariableRef } from '@ceteris/contracts';
import { refOf, termNames, type LogColumn } from '@ceteris/project';

type Frame = { columns: readonly ColumnMeta[]; clean: CleanBlock[]; recipes: TermRecipe[]; logs: LogColumn[] };

/**
 * One row: its terms in the model's order, the variable they ride with (null when the frame can't name it), and the key
 * its answers are stored under: the variable's own name when it is in the model, else the row's first term, the key a
 * per-term answer had.
 */
export type ControlRow = { key: string; ref: VariableRef | null; terms: string[] };

/** The variable a term rides with: a recipe's first input's, a log column's base's, or its own; a dummy set as a whole. */
function rootOf(name: string, frame: Frame, seen = new Set<string>()): { name: string; ref: VariableRef | null } {
  const recipe = frame.recipes.find((r) => termNames(r).includes(name));
  if (recipe?.kind === 'dummies') return { name: recipe.name, ref: { term: recipe.id } };
  const from = recipe?.inputs[0] ?? frame.logs.find((l) => l.name === name)?.of;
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
  return [...rows].map(([root, { ref, terms }]) => ({ key: terms.includes(root) ? root : (terms[0] ?? root), ref, terms }));
}
