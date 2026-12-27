import { termRecipe, type CleanBlock, type Dataset, type Project, type TermRecipe, type VariableRef } from '@ceteris/contracts';
import { changeClean } from './datasets';
import { meaning, recipeOf, specVariables } from './identity';
import { datasetOf, estimated, sameValue, updateDataset, type Change } from './project';
import { runName } from './runs';
import { columnName, termNames } from './variables';

/** Why the recipe can't go, or null: a recipe among terms built from it, an estimand about it, or a run whose model used it (5.5). */
function usedIn(project: Project, dataset: Dataset, recipe: TermRecipe, terms: TermRecipe[]): string | null {
  const names = new Set(termNames(recipe));
  const builtOn = terms.find((r) => r.id !== recipe.id && r.inputs.some((input) => names.has(input)));
  if (builtOn) return `${builtOn.name} is built from it.`;
  const threads = project.threads.filter((t) => t.dataset === dataset.meta.hash);
  const about = threads.find((t) => [t.estimand.outcome, t.estimand.focus].some((ref) => ref !== null && 'term' in ref && ref.term === recipe.id));
  if (about) return `${about.estimand.text ? `The estimand “${about.estimand.text}”` : 'An estimand'} is about it.`;
  const ids = new Set(threads.map((t) => t.id));
  const run = project.runs.find((r) => {
    const snapshot = project.recipes[r.recipeHash]?.find((s) => s.id === recipe.id);
    return ids.has(r.threadId) && snapshot !== undefined && termNames(snapshot).some((name) => specVariables(r.spec).includes(name));
  });
  return run ? `Run “${runName(project, run)}” uses it.` : null;
}

/** Why a built variable can't be deleted, or null when no estimand, run or other recipe uses it (5.5). */
export function usedBy(project: Project, dataset: string, recipeId: string): string | null {
  const own = datasetOf(project, dataset);
  const recipe = own.terms.find((r) => r.id === recipeId);
  return recipe ? usedIn(project, own, recipe, own.terms) : null;
}

/**
 * Why a built variable's recipe can't change, or null. An estimated estimand's outcome and variable of interest are
 * fixed (5.4), and so is every recipe either is built from, however indirectly.
 */
export function recipeFixed(project: Project, dataset: string, recipeId: string): string | null {
  const own = datasetOf(project, dataset);
  for (const thread of project.threads) {
    if (thread.dataset !== dataset || !estimated(project, thread.id)) continue;
    const { outcome, focus } = thread.estimand;
    const fixed = new Set([outcome, focus].flatMap((ref) => (ref !== null && 'term' in ref ? [ref.term] : [])));
    // A Set's iteration reaches the recipes added while it runs.
    for (const id of fixed) for (const input of own.terms.find((r) => r.id === id)?.inputs ?? []) {
      const recipe = recipeOf(own, input);
      if (recipe) fixed.add(recipe.id);
    }
    if (fixed.has(recipeId)) {
      const named = thread.estimand.text ? `“${thread.estimand.text}”` : 'An estimand';
      return `${named} has been estimated, and its outcome or variable of interest is this variable or is built from it, so its recipe is fixed (5.4). Start a new estimand to ask about another variable.`;
    }
  }
  return null;
}

/**
 * The dataset's built variables. A recipe keeps what it makes: a label, a note or a dummy's name may change, but a
 * changed recipe is a new recipe (changeRecipe), so earlier runs keep theirs (5.5); a recipe in use can't be deleted;
 * no two variables share a name.
 */
export function changeTerms(project: Project, { dataset, terms }: { dataset: string; terms: TermRecipe[] }): Project {
  const before = datasetOf(project, dataset);
  const after = { ...before, terms };
  for (const old of before.terms) {
    const now = terms.find((r) => r.id === old.id);
    if (now && !sameValue(meaning(before, old), meaning(after, now))) {
      throw new Error(`A changed recipe is saved as a new recipe, so ${old.name} keeps its own (5.5).`);
    }
    const why = now ? null : usedIn(project, before, old, terms);
    if (why) throw new Error(`${old.name} can’t be deleted: ${why}`);
  }
  const names = [...before.meta.columns.map((c) => columnName(c.name, before.clean)), ...terms.flatMap(termNames)];
  const twice = names.find((name, i) => names.indexOf(name) !== i);
  if (twice !== undefined) throw new Error(`Another variable is already called ${twice}; each needs a name of its own.`);
  return updateDataset(project, dataset, (d) => ({ ...d, terms }));
}

/** A built variable's recipe changed (5.5): the new recipe joins under its own id; the old one stays while anything uses it. */
export function changeRecipe(project: Project, { dataset, from, recipe }: { dataset: string; from: string; recipe: TermRecipe }): Project {
  const fixed = recipeFixed(project, dataset, from);
  if (fixed) throw new Error(fixed);
  const own = datasetOf(project, dataset);
  const old = own.terms.find((r) => r.id === from);
  if (!old) throw new Error(`The dataset has no recipe ${from}.`);
  if (own.terms.some((r) => r.id === recipe.id)) throw new Error('A changed recipe is saved as a new recipe, under an id of its own (5.5).');
  const kept = usedIn(project, own, old, own.terms) !== null;
  return changeTerms(project, { dataset, terms: [...own.terms.filter((r) => kept || r.id !== from), recipe] });
}

/** The recipes with every input named from renamed to its new name, as a rename reaches every recipe built on it. */
export const renameInputs = (terms: TermRecipe[], from: string, to: string): TermRecipe[] =>
  terms.map((r) => (r.inputs.includes(from) ? termRecipe.parse({ ...r, inputs: r.inputs.map((input) => (input === from ? to : input)) }) : r));

/** Renames a built variable: its recipe's name, or one dummy's; the recipes built on it follow. Its recipe stays. */
export function renameTerm(terms: TermRecipe[], ref: Extract<VariableRef, { term: string }>, to: string): TermRecipe[] {
  const recipe = terms.find((r) => r.id === ref.term);
  const from = recipe?.kind === 'dummies' ? recipe.params.dummies.find((d) => d.id === ref.dummy)?.name : recipe?.name;
  if (from === undefined) return terms;
  const renamed = terms.map((r): TermRecipe => {
    if (r.id !== ref.term) return r;
    if (r.kind !== 'dummies') return { ...r, name: to };
    return { ...r, params: { ...r.params, dummies: r.params.dummies.map((d) => (d.id === ref.dummy ? { ...d, name: to } : d)) } };
  });
  return renameInputs(renamed, from, to);
}

/**
 * A loaded column renamed from its details card: a Rename block in Clean, logged as a sample change (5.2), and every
 * recipe built on the column following its new name, in one change.
 */
export function renameColumn(
  project: Project,
  { dataset, column, to, blockId, pipelineHash, now }: { dataset: string; column: string; to: string; blockId: string; pipelineHash: string; now: string },
): Change {
  const own = datasetOf(project, dataset);
  const from = columnName(column, own.clean);
  const block: CleanBlock = { id: blockId, enabled: true, kind: 'rename', params: { from, to } };
  return changeClean(project, { dataset, clean: [...own.clean, block], pipelineHash, now });
}
