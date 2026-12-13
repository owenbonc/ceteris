import type { CleanBlock, TermRecipe, VariableRef } from '@ceteris/contracts';

/**
 * The name a variable has in a frame built by this Clean pipeline and recipe snapshot: a column after the enabled
 * Rename blocks, in order; a term under its recipe's name; a dummy under its own. null when the snapshot lacks the
 * recipe or the dummy, or when the ref names a dummies recipe without a dummy or another recipe with one.
 */
export function variableName(ref: VariableRef, clean: CleanBlock[], recipes: TermRecipe[]): string | null {
  if ('term' in ref) {
    const recipe = recipes.find((r) => r.id === ref.term);
    if (recipe?.kind !== 'dummies') return ref.dummy === undefined ? (recipe?.name ?? null) : null;
    return recipe.params.dummies.find((dummy) => dummy.id === ref.dummy)?.name ?? null;
  }
  return columnName(ref.column, clean);
}

/** A loaded column's name after the pipeline's enabled Rename blocks, in order. */
export function columnName(column: string, clean: CleanBlock[]): string {
  let name = column;
  for (const block of clean) {
    if (block.kind === 'rename' && block.enabled && block.params.from === name) name = block.params.to;
  }
  return name;
}

/** Whether two refs name the same variable, whatever it is called now. */
export function sameRef(a: VariableRef | null, b: VariableRef | null): boolean {
  if (a === null || b === null) return a === b;
  if ('column' in a) return 'column' in b && a.column === b.column;
  return 'term' in b && a.term === b.term && a.dummy === b.dummy;
}

/** The names a recipe's columns take in the frame: its dummies' for a dummies recipe, else its own. */
export const termNames = (recipe: TermRecipe): string[] => (recipe.kind === 'dummies' ? recipe.params.dummies.map((d) => d.name) : [recipe.name]);
