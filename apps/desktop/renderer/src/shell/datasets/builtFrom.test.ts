import type { ColumnRecipe } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { plain } from '../../ui/name';
import { builtWords, draftOf, recipeOf } from './builtFrom';

describe('naming what a column is built from', () => {
  test('a complete draft names its recipe, and the recipe reads back as the same draft', () => {
    const recipes: ColumnRecipe[] = [
      { kind: 'power', inputs: ['exper'], params: { power: 2 } },
      { kind: 'power', inputs: ['exper'], params: { power: 3 } },
      { kind: 'interaction', inputs: ['educ', 'exper'], params: {} },
      { kind: 'rescale', inputs: ['exper'], params: { factor: 12 } },
      { kind: 'other', inputs: ['tenure', 'exper'], params: {} },
    ];
    for (const recipe of recipes) {
      const draft = draftOf(recipe);
      expect(draft && recipeOf(draft)).toEqual(recipe);
    }
  });

  test('an incomplete draft names nothing: a missing column, a second factor, a factor of 0 or 1 or not a number', () => {
    expect(recipeOf({ kind: 'square', inputs: [], factor: '' })).toBeNull();
    expect(recipeOf({ kind: 'product', inputs: ['educ'], factor: '' })).toBeNull();
    for (const factor of ['', '0', '1', 'twelve']) expect(recipeOf({ kind: 'multiple', inputs: ['exper'], factor })).toBeNull();
    expect(recipeOf({ kind: 'other', inputs: [], factor: '' })).toBeNull();
  });

  test('a log or a dummy is no draft: Log names the one, and only the data name the other', () => {
    expect(draftOf({ kind: 'log', inputs: ['wage'], params: {} })).toBeNull();
    expect(draftOf({ kind: 'dummies', inputs: ['female', 'married'], params: { values: [0, 1] } })).toBeNull();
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
