import type { TermRecipe } from '@ceteris/contracts';
import { expect, test } from 'vitest';
import { atDummyValues, helperRequests, readWhereZero } from './helperRequests';

const square = (of: string): TermRecipe => ({ id: `${of}2`, name: `${of}2`, kind: 'power', inputs: [of], params: { power: 2 } });
const cube = (of: string): TermRecipe => ({ id: `${of}3`, name: `${of}3`, kind: 'power', inputs: [of], params: { power: 3 } });
const rescale = (of: string): TermRecipe => ({ id: `${of}k`, name: `${of}k`, kind: 'rescale', inputs: [of], params: { factor: 0.01 } });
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

test.each<[string, string, string[], TermRecipe[], string[]]>([
  ['an extra gap, whichever pair its three-way product came from', 'f_m', ['f', 'm', 'e', 'f_m', 'f_e', 'm_e', 'f_m_e'], [product('f', 'm'), product('f', 'e'), product('m', 'e'), product('f', 'm_e')], ['e']],
  ['a rescale beside a square of the unscaled variable', 'xk', ['xk', 'x2'], [rescale('x'), square('x')], ['x']],
  ['a variable whose term is a rescaled square of it', 'x', ['x', 'x2k'], [square('x'), rescale('x2')], ['x']],
  ['a square multiplied by another variable', 'x2', ['x', 'x2', 'x2_z'], [square('x'), product('x2', 'z')], ['z']],
  ['a variable in the square of its product', 'x', ['x', 'x_z2'], [product('x', 'z'), square('x_z')], ['z', 'x']],
  ['a variable in the product of its square, itself left out', 'x', ['x', 'z', 'x2_z'], [square('x'), product('x2', 'z')], ['x', 'z']],
  ['a variable in other terms only through its log', 'x', ['x', 'lx', 'lx_z'], [{ id: 'l', name: 'lx', kind: 'log', inputs: ['x'], params: { dropNonPositive: false } }, product('lx', 'z')], []],
])('5.7: %s is read where the variables its other terms multiply it by are 0', (_, focus, regressors, recipes, zero) => {
  expect(readWhereZero(focus, regressors, recipes, {})).toEqual(zero);
  expect(helperRequests({ outcome: 'y', regressors }, recipes, {}, focus).filter((r) => r.term === focus)).toEqual([]);
});

test('loaded columns said to be built from each other end the search', () => {
  const loaded = { a: { kind: 'rescale' as const, inputs: ['b'] as [string], params: { factor: 2 } }, b: { kind: 'rescale' as const, inputs: ['a'] as [string], params: { factor: 2 } } };
  expect(readWhereZero('x', ['x', 'a'], [], loaded)).toEqual([]);
});

test('a product reads the one of its variables nothing else is built from, whichever was picked first, and a rescaled square has no reading of one more', () => {
  const regressors = ['a', 'b', 'a2', 'a_b'];
  expect(helperRequests({ outcome: 'y', regressors }, [square('a'), product('a', 'b')], {}, 'c')).toEqual([{ kind: 'interaction', term: 'b', by: 'a', interaction: 'a_b' }]);
  const loaded = { ly: { kind: 'log' as const, inputs: ['y'] as [string], params: {} } };
  expect(helperRequests({ outcome: 'ly', regressors: ['x', 'x2k'] }, [square('x'), rescale('x2')], loaded, 'c')).toEqual([]);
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
