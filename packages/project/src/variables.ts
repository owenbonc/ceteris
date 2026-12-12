import type { CleanBlock, TermRecipe, VariableRef } from '@ceteris/contracts';

/**
 * The name a variable has in a frame built by this Clean pipeline and recipe snapshot: a column after the enabled
 * Rename blocks, in order; a term under its recipe's name. null when the snapshot has no recipe for the term.
 */
export function variableName(ref: VariableRef, clean: CleanBlock[], recipes: TermRecipe[]): string | null {
  if ('term' in ref) return recipes.find((recipe) => recipe.id === ref.term)?.name ?? null;
  let name = ref.column;
  for (const block of clean) {
    if (block.kind === 'rename' && block.enabled && block.params.from === name) name = block.params.to;
  }
  return name;
}
