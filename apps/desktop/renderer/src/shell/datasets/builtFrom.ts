// What a loaded column is built from, as the Data step names it by hand (5.1): the kinds Model builds from one or two
// columns, or only the columns when its form is none of them. A log is named through the type, Log.
import type { ColumnRecipe } from '@ceteris/contracts';
import type { Words } from '../../ui/name';

export type BuiltKind = 'square' | 'cube' | 'product' | 'multiple' | 'other';

export const BUILT_KINDS: { value: BuiltKind; label: string; hint: string }[] = [
  { value: 'square', label: 'Square of', hint: 'x²' },
  { value: 'cube', label: 'Cube of', hint: 'x³' },
  { value: 'product', label: 'Product of', hint: 'x × z' },
  { value: 'multiple', label: 'Multiple of', hint: 'c × x' },
  { value: 'other', label: 'Other form of', hint: 'bins, ranks, sums…' },
];

/** What the user is naming, before it is a recipe: the columns chosen so far and a multiple's factor as typed. */
export type BuiltDraft = { kind: BuiltKind; inputs: string[]; factor: string };

export const inputCount = (kind: BuiltKind): number | null => (kind === 'product' ? 2 : kind === 'other' ? null : 1);

/** The draft a recipe reads as, or null for one only inference makes (a log, or a dummy, which carries its categories). */
export function draftOf(recipe: ColumnRecipe): BuiltDraft | null {
  const inputs = [...recipe.inputs];
  switch (recipe.kind) {
    case 'power':
      return { kind: recipe.params.power === 2 ? 'square' : 'cube', inputs, factor: '' };
    case 'interaction':
      return { kind: 'product', inputs, factor: '' };
    case 'rescale':
      return { kind: 'multiple', inputs, factor: String(recipe.params.factor) };
    case 'other':
      return { kind: 'other', inputs, factor: '' };
    default:
      return null;
  }
}

export function recipeOf({ kind, inputs, factor }: BuiltDraft): ColumnRecipe | null {
  const [a, b] = inputs;
  if (a === undefined) return null;
  switch (kind) {
    case 'square':
    case 'cube':
      return { kind: 'power', inputs: [a], params: { power: kind === 'square' ? 2 : 3 } };
    case 'product':
      return b === undefined ? null : { kind: 'interaction', inputs: [a, b], params: {} };
    case 'multiple': {
      const c = Number(factor.trim());
      return factor.trim() && Number.isFinite(c) && c !== 0 && c !== 1 ? { kind: 'rescale', inputs: [a], params: { factor: c } } : null;
    }
    case 'other':
      return { kind: 'other', inputs: [a, ...inputs.slice(1)], params: {} };
  }
}

export function builtWords(recipe: ColumnRecipe): Words {
  const [a = '', b = ''] = recipe.inputs;
  switch (recipe.kind) {
    case 'log':
      return ['log of ', { name: a }];
    case 'power':
      return [`${recipe.params.power === 2 ? 'square' : 'cube'} of `, { name: a }];
    case 'interaction':
      return [{ name: a }, ' × ', { name: b }];
    case 'rescale':
      return [`${String(recipe.params.factor)} × `, { name: a }];
    case 'dummies':
      return ['1 where ', ...recipe.inputs.flatMap((input, i) => [...(i === 0 ? [] : [' and ']), { name: input }, ` = ${String(recipe.params.values[i])}`])];
    case 'other':
      return ['built from ', ...recipe.inputs.flatMap((input, i) => (i === 0 ? [{ name: input }] : [', ', { name: input }]))];
  }
}
