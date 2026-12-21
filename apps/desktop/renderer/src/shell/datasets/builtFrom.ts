// What a loaded column is built from, as the Data step names it by hand (5.1): the kinds Model builds from one or two
// columns, or only the columns when its form is none of them. A log is named through the type, Log.
import type { ColumnRecipe } from '@ceteris/contracts';
import type { Words } from '../../ui/name';
import { parseCell } from './logic';

export type BuiltKind = 'square' | 'cube' | 'product' | 'multiple' | 'dummy' | 'other';

export const BUILT_KINDS: { value: BuiltKind; label: string; hint: string }[] = [
  { value: 'square', label: 'Square of', hint: 'x²' },
  { value: 'cube', label: 'Cube of', hint: 'x³' },
  { value: 'product', label: 'Product of', hint: 'x × z' },
  { value: 'multiple', label: 'Multiple of', hint: 'c × x' },
  { value: 'dummy', label: 'Dummy for', hint: '1 where x = a' },
  { value: 'other', label: 'Other form of', hint: 'bins, ranks, sums…' },
];

/**
 * What the user is naming, before it is a recipe: the columns chosen so far, a multiple's factor and a dummy's category
 * of each column (values, beside inputs), as typed.
 */
export type BuiltDraft = { kind: BuiltKind; inputs: string[]; factor: string; values: string[] };

export const inputCount = (kind: BuiltKind): number | null => (kind === 'product' ? 2 : kind === 'other' || kind === 'dummy' ? null : 1);

/** The draft a recipe reads as, or null for a log, which Log names. */
export function draftOf(recipe: ColumnRecipe): BuiltDraft | null {
  const inputs = [...recipe.inputs];
  switch (recipe.kind) {
    case 'power':
      return { kind: recipe.params.power === 2 ? 'square' : 'cube', inputs, factor: '', values: [] };
    case 'interaction':
      return { kind: 'product', inputs, factor: '', values: [] };
    case 'rescale':
      return { kind: 'multiple', inputs, factor: String(recipe.params.factor), values: [] };
    case 'dummies':
      return { kind: 'dummy', inputs, factor: '', values: recipe.params.values.map(String) };
    case 'other':
      return { kind: 'other', inputs, factor: '', values: [] };
    case 'log':
      return null;
  }
}

/** The recipe a complete draft names, else null. numbers: whether a loaded column holds numbers, so a category reads as one. */
export function recipeOf({ kind, inputs, factor, values }: BuiltDraft, numbers: (column: string) => boolean): ColumnRecipe | null {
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
    case 'dummy':
      return inputs.every((_, i) => values[i]?.trim())
        ? { kind: 'dummies', inputs: [a, ...inputs.slice(1)], params: { values: inputs.map((input, i) => parseCell((values[i] ?? '').trim(), numbers(input))) } }
        : null;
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
