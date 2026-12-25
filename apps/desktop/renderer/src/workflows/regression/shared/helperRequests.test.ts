import type { TermRecipe } from '@ceteris/contracts';
import { expect, test } from 'vitest';
import { atDummyValues, helperRequests, readWhereZero } from './helperRequests';

const square = (of: string): TermRecipe => ({ id: `${of}2`, name: `${of}2`, kind: 'power', inputs: [of], params: { power: 2 } });
const cube = (of: string): TermRecipe => ({ id: `${of}3`, name: `${of}3`, kind: 'power', inputs: [of], params: { power: 3 } });
const product = (a: string, b: string): TermRecipe => ({ id: `${a}_${b}`, name: `${a}_${b}`, kind: 'interaction', inputs: [a, b], params: {} });

test('an interaction with a 0/1 variable reads at 0 and at 1; one with a continuous variable keeps its mean', () => {
  const requests = helperRequests({ outcome: 'lwage', regressors: ['educ', 'female', 'exper', 'tenure', 'educ_female', 'exper_tenure'] }, [product('educ', 'female'), product('exper', 'tenure')], {}, 'educ');
  expect(atDummyValues(requests, new Set(['female']))).toEqual([
    { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] },
    { kind: 'interaction', term: 'exper', by: 'tenure', interaction: 'exper_tenure' },
  ]);
});

test.each([
  ['a square and a cube', ['x', 'x2', 'x3'], [square('x'), cube('x')], ['x']],
  ['a square and a product', ['x', 'x2', 'z', 'x_z'], [square('x'), product('x', 'z')], ['x', 'z']],
  ['two products', ['x', 'z', 'w', 'x_z', 'x_w'], [product('x', 'z'), product('x', 'w')], ['z', 'w']],
  ['a cube alone', ['x', 'x3'], [cube('x')], ['x']],
  ['a product whose other variable is left out', ['x', 'x_z'], [product('x', 'z')], ['z']],
  ['a product with itself', ['x', 'x_x'], [product('x', 'x')], ['x']],
  ['a square and its product with another', ['x', 'x2', 'z', 'x2_z'], [square('x'), product('x2', 'z')], ['x', 'z']],
])('no helper reads x with %s: each would leave a term out, so its coefficient is read where the rest are zero', (_, regressors, recipes, zero) => {
  const loaded = { ly: { kind: 'log' as const, inputs: ['y'] as [string], params: {} } };
  expect(helperRequests({ outcome: 'ly', regressors }, recipes, loaded, 'x').filter((r) => r.term === 'x')).toEqual([]);
  expect(readWhereZero('x', regressors, recipes, loaded)).toEqual(zero);
});

test('a variable one square or one product is built from is read through its helper, whatever its other variable is in', () => {
  const regressors = ['x', 'z', 'x_z', 'z2'];
  const recipes = [product('x', 'z'), square('z')];
  expect(helperRequests({ outcome: 'y', regressors }, recipes, {}, 'x')).toEqual([{ kind: 'interaction', term: 'x', by: 'z', interaction: 'x_z' }]);
  expect(readWhereZero('x', regressors, recipes, {})).toEqual([]);
  expect(readWhereZero('w', ['w'], [], {})).toEqual([]);
});

test('with a logged outcome a term read through its square or interaction, or the other variable of an interaction, gets no one-unit log reading; a product of interest does unless the engine reads it as an extra gap', () => {
  const lwage = { lwage: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } };
  const recipes: TermRecipe[] = [
    { id: 's', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } },
    { id: 'p', name: 'female_married', kind: 'interaction', inputs: ['female', 'married'], params: {} },
  ];
  expect(helperRequests({ outcome: 'lwage', regressors: ['educ', 'educsq', 'exper'] }, recipes, lwage, 'educ')).toEqual([
    { kind: 'logs', term: 'exper' },
    { kind: 'quadratic', term: 'educ', square: 'educsq' },
  ]);
  expect(helperRequests({ outcome: 'lwage', regressors: ['female_married', 'female', 'married'] }, recipes, lwage, 'female_married')).toEqual([
    { kind: 'logs', term: 'female_married' },
    { kind: 'interaction', term: 'female', by: 'married', interaction: 'female_married' },
  ]);
  // The gap married makes at female = 0 and at 1, which the extra gap is the difference between (P2.1).
  const gap = { term: 'female_married', of: 'married', at: 'female' };
  expect(helperRequests({ outcome: 'lwage', regressors: ['female_married', 'female', 'married'] }, recipes, lwage, 'female_married', gap)).toEqual([
    { kind: 'gap', term: 'female_married' },
    { kind: 'interaction', term: 'married', by: 'female', interaction: 'female_married' },
  ]);
  // female's own coefficient is its effect at educ = 0, so it reads only through the interaction.
  const crossed: TermRecipe[] = [{ id: 'x', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} }];
  expect(helperRequests({ outcome: 'lwage', regressors: ['educ', 'female', 'educ_female', 'exper'] }, crossed, lwage, 'educ')).toEqual([
    { kind: 'logs', term: 'exper' },
    { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female' },
  ]);
});
