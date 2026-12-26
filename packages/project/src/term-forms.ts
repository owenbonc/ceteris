// Which of a dataset's variables are the term a suggestion names, built in Model or loaded with that recipe (5.1, 5.5).
import type { ColumnRecipe, Dataset, Suggestion, TermRecipe, VariableRef } from '@ceteris/contracts';
import { columnName, columnRecipes, refOf, termNames } from './variables';

/** names: the variable's own, or those of a recipe's dummies. */
type Built = { ref: VariableRef; names: string[]; recipe: TermRecipe | ColumnRecipe };

function builtVariables(dataset: Dataset): Built[] {
  const loaded = Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, recipe]): Built[] => {
    const ref = refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
    return ref ? [{ ref, names: [name], recipe }] : [];
  });
  return [...dataset.terms.map((recipe): Built => ({ ref: { term: recipe.id }, names: termNames(recipe), recipe })), ...loaded];
}

type Pair = readonly [string, string];

/** Whether the recipe is the interaction of these two, in either order. */
export const isProductOf = ({ kind, inputs }: TermRecipe | ColumnRecipe, [a, b]: Pair): boolean =>
  kind === 'interaction' && ((inputs[0] === a && inputs[1] === b) || (inputs[0] === b && inputs[1] === a));

/** The variable that is these two variables' interaction already, or null. */
export const productOf = (dataset: Dataset, pair: Pair): VariableRef | null => builtVariables(dataset).find(({ recipe }) => isProductOf(recipe, pair))?.ref ?? null;

type SuggestedTerm = Extract<Suggestion, { target: { kind: 'term' } }>['value'];

const FORMS = { log: 'log', square: 'power', dummies: 'dummies' } as const;

/** Whether the recipe makes this form of input. */
export const makesForm = ({ kind, inputs, params }: TermRecipe | ColumnRecipe, form: SuggestedTerm['form'], input: string): boolean =>
  form !== 'column' && kind === FORMS[form] && inputs.length === 1 && inputs[0] === input && (form !== 'square' || ('power' in params && params.power === 2));

/** Every variable that is the suggested term, each entry one way to have the whole of it: a set of dummies is all of its names. */
export function waysToHave(dataset: Dataset, { form, column }: SuggestedTerm): string[][] {
  const input = columnName(column, dataset.clean);
  if (form === 'column') return [[input]];
  const made = builtVariables(dataset).filter(({ recipe }) => makesForm(recipe, form, input));
  if (form !== 'dummies') return made.map(({ names }) => names);
  const loaded = made.flatMap(({ ref, names }) => ('column' in ref ? names : []));
  return [...made.flatMap(({ ref, names }) => ('term' in ref ? [names] : [])), ...(loaded.length > 0 ? [loaded] : [])];
}
