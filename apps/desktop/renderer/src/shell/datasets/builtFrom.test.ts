import type { ColumnRecipe } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { plain } from '../../ui/name';
import { builtWords, draftOf, recipeOf } from './builtFrom';

// Which columns hold numbers, as Data passes it from the loaded file's types.
const numbers = (column: string) => column !== 'region';

describe('naming what a column is built from', () => {
  test('a complete draft names its recipe, and the recipe reads back as the same draft', () => {
    const recipes: ColumnRecipe[] = [
      { kind: 'power', inputs: ['exper'], params: { power: 2 } },
      { kind: 'power', inputs: ['exper'], params: { power: 3 } },
      { kind: 'interaction', inputs: ['educ', 'exper'], params: {} },
      { kind: 'rescale', inputs: ['exper'], params: { factor: 12 } },
      { kind: 'other', inputs: ['tenure', 'exper'], params: {} },
      { kind: 'dummies', inputs: ['female', 'region'], params: { values: [1, 'north'] } },
    ];
    for (const recipe of recipes) {
      const draft = draftOf(recipe);
      expect(draft && recipeOf(draft, numbers)).toEqual(recipe);
    }
  });

  test('an incomplete draft names nothing: a missing column, a second factor, a factor of 0 or 1 or not a number', () => {
    expect(recipeOf({ kind: 'square', inputs: [], factor: '', values: [] }, numbers)).toBeNull();
    expect(recipeOf({ kind: 'product', inputs: ['educ'], factor: '', values: [] }, numbers)).toBeNull();
    for (const factor of ['', '0', '1', 'twelve']) expect(recipeOf({ kind: 'multiple', inputs: ['exper'], factor, values: [] }, numbers)).toBeNull();
    expect(recipeOf({ kind: 'other', inputs: [], factor: '', values: [] }, numbers)).toBeNull();
    expect(recipeOf({ kind: 'dummy', inputs: [], factor: '', values: [] }, numbers)).toBeNull();
    expect(recipeOf({ kind: 'dummy', inputs: ['female', 'region'], factor: '', values: ['1', ' '] }, numbers)).toBeNull();
  });

  test('a dummy reads each category by its column: a number in a column of numbers, else the text as typed', () => {
    expect(recipeOf({ kind: 'dummy', inputs: ['female', 'region'], factor: '', values: ['−1', '2'] }, numbers)).toEqual({
      kind: 'dummies',
      inputs: ['female', 'region'],
      params: { values: [-1, '2'] },
    });
  });

  test('a log is no draft: Log names it', () => {
    expect(draftOf({ kind: 'log', inputs: ['wage'], params: {} })).toBeNull();
  });

  test('reads each recipe in words', () => {
    expect(plain(builtWords({ kind: 'power', inputs: ['exper'], params: { power: 2 } }))).toBe('square of exper');
    expect(plain(builtWords({ kind: 'rescale', inputs: ['exper'], params: { factor: 12 } }))).toBe('12 × exper');
    expect(plain(builtWords({ kind: 'dummies', inputs: ['female', 'married'], params: { values: [0, 1] } }))).toBe('1 where female = 0 and married = 1');
    expect(plain(builtWords({ kind: 'other', inputs: ['tenure', 'exper'], params: {} }))).toBe('built from tenure, exper');
    // Each name stays apart, so the screen can isolate a right-to-left one.
    expect(builtWords({ kind: 'interaction', inputs: ['الدخل', 'educ'], params: {} })).toEqual([{ name: 'الدخل' }, ' × ', { name: 'educ' }]);
  });
});
