import type { CleanBlock, ColumnMeta, TermRecipe, VariableRef } from '@ceteris/contracts';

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

/** A column of a frame that is the log of another, both under their names in that frame. */
export type LogColumn = { name: string; of: string };

/** The columns of type log, under their names after the pipeline's Renames. */
export const logColumns = (columns: ColumnMeta[], clean: CleanBlock[]): LogColumn[] =>
  columns.flatMap((c) => (c.kind === 'log' ? [{ name: columnName(c.name, clean), of: columnName(c.logOf, clean) }] : []));

/**
 * The roots (the variable of interest and the columns its estimand keeps hidden) and every term built from them, however
 * indirectly: powers, logs (built in Model or columns that are logs, 5.1), rescales, interactions, dummies.
 */
export function builtFrom(roots: string[], recipes: TermRecipe[], logs: LogColumn[]): Set<string> {
  const edges = [...recipes.map((r) => ({ inputs: r.inputs, names: termNames(r) })), ...logs.map((l) => ({ inputs: [l.of], names: [l.name] }))];
  const hidden = new Set(roots);
  for (let grew = true; grew; ) {
    grew = false;
    for (const { inputs, names } of edges) {
      if (inputs.some((input) => hidden.has(input))) {
        for (const name of names) {
          if (!hidden.has(name)) {
            hidden.add(name);
            grew = true;
          }
        }
      }
    }
  }
  return hidden;
}
