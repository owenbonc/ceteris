import type { ColumnRecipe, TermRecipe } from '@ceteris/contracts';
import { expect, test } from 'vitest';
import { atDummyValues, helperRequests, recipeIn } from './helperRequests';

const square = (of: string): TermRecipe => ({ id: `${of}2`, name: `${of}2`, kind: 'power', inputs: [of], params: { power: 2 } });
const cube = (of: string): TermRecipe => ({ id: `${of}3`, name: `${of}3`, kind: 'power', inputs: [of], params: { power: 3 } });
const rescale = (of: string): TermRecipe => ({ id: `${of}k`, name: `${of}k`, kind: 'rescale', inputs: [of], params: { factor: 0.01 } });
const log = (of: string): TermRecipe => ({ id: `l${of}`, name: `l${of}`, kind: 'log', inputs: [of], params: { dropNonPositive: false } });
const product = (a: string, b: string): TermRecipe => ({ id: `${a}_${b}`, name: `${a}_${b}`, kind: 'interaction', inputs: [a, b], params: {} });

test.each(['constructor', 'toString', '__proto__', 'hasOwnProperty'])('a column named %s has only the recipe the data gives it', (name) => {
  expect(recipeIn(name, [], {})).toBeUndefined();
  const ln: TermRecipe = { ...log(name), name: 'ln' };
  expect(helperRequests({ outcome: 'y', regressors: [name, 'x'] }, [], {}, name)).toEqual([]);
  expect(helperRequests({ outcome: 'y', regressors: ['ln', 'x'] }, [ln], {}, 'x')).toEqual([{ kind: 'logs', term: 'ln' }]);
  const loaded = Object.fromEntries<ColumnRecipe>([[name, { kind: 'power', inputs: ['x'], params: { power: 2 } }]]);
  expect(helperRequests({ outcome: 'y', regressors: ['x', name] }, [], loaded, 'x')).toEqual([{ kind: 'quadratic', term: 'x', square: name }]);
});

test('an interaction with a 0/1 variable reads at 0 and at 1; one with a continuous variable keeps its mean', () => {
  const requests = helperRequests({ outcome: 'lwage', regressors: ['educ', 'female', 'exper', 'tenure', 'educ_female', 'exper_tenure'] }, [product('educ', 'female'), product('exper', 'tenure')], {}, 'educ');
  expect(atDummyValues(requests, new Set(['female']))).toEqual([
    { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] },
    { kind: 'interaction', term: 'exper', by: 'tenure', interaction: 'exper_tenure' },
  ]);
});

test.each<[string, string, string[], TermRecipe[]]>([
  ['a square and a cube', 'x', ['x', 'x2', 'x3'], [square('x'), cube('x')]],
  ['a square and a product', 'x', ['x', 'x2', 'z', 'x_z'], [square('x'), product('x', 'z')]],
  ['two products', 'x', ['x', 'z', 'w', 'x_z', 'x_w'], [product('x', 'z'), product('x', 'w')]],
  ['a cube alone', 'x', ['x', 'x3'], [cube('x')]],
  ['a product whose other variable is left out', 'x', ['x', 'x_z'], [product('x', 'z')]],
  ['a product with itself', 'x', ['x', 'x_x'], [product('x', 'x')]],
  ['a square and its product with another', 'x', ['x', 'x2', 'z', 'x2_z'], [square('x'), product('x2', 'z')]],
  ['a rescaled square', 'x', ['x', 'x2k'], [square('x'), rescale('x2')]],
  ['the square of its product', 'x', ['x', 'x_z2'], [product('x', 'z'), square('x_z')]],
  ['the product of its square, itself left out', 'x', ['x', 'z', 'x2_z'], [square('x'), product('x2', 'z')]],
  ['its product with a square', 'x', ['x', 'z', 'z2', 'x_z2'], [square('z'), product('x', 'z2')]],
  ['its log', 'x', ['x', 'lx'], [log('x')]],
  ['the log of its square', 'x', ['x', 'lx2'], [square('x'), log('x2')]],
  ['a product of its log', 'x', ['x', 'lx_z', 'z'], [log('x'), product('lx', 'z')]],
  ['the log of its log', 'x', ['x', 'llx'], [log('x'), log('lx')]],
  ['its square and its log', 'x', ['x', 'x2', 'lx'], [square('x'), log('x')]],
  ['its level, itself a log', 'lx', ['lx', 'x'], [log('x')]],
  ['the square of its level, itself a log', 'lx', ['lx', 'x2'], [log('x'), square('x')]],
  ['the unscaled square, itself a rescale', 'xk', ['xk', 'x2'], [rescale('x'), square('x')]],
  ['its product with another, itself a square', 'x2', ['x', 'x2', 'x2_z'], [square('x'), product('x2', 'z')]],
  ['a three-way product, itself an extra gap', 'f_m', ['f', 'm', 'e', 'f_m', 'f_e', 'm_e', 'f_m_e'], [product('f', 'm'), product('f', 'e'), product('m', 'e'), product('f', 'm_e')]],
])('5.5: a variable of interest with %s is read at the averages, and by nothing that would leave a term out', (_, focus, regressors, recipes) => {
  const loaded = { ly: { kind: 'log' as const, inputs: ['y'] as [string], params: {} } };
  const gap = focus === 'f_m' ? { term: 'f_m', of: 'm', at: 'f' } : undefined;
  expect(helperRequests({ outcome: 'ly', regressors }, recipes, loaded, focus, gap).filter((r) => r.term === focus)).toEqual([{ kind: 'average', term: focus }]);
});

test('a product’s other variable that isn’t in the model has no reading to ask the engine for', () => {
  expect(helperRequests({ outcome: 'y', regressors: ['x', 'x_z'] }, [product('x', 'z')], {}, 'x')).toEqual([{ kind: 'average', term: 'x' }]);
  expect(helperRequests({ outcome: 'y', regressors: ['w', 'x', 'x_z'] }, [product('x', 'z')], {}, 'w')).toEqual([]);
});

test('a control is never read at the averages, and one with several terms of its own has no reading', () => {
  expect(helperRequests({ outcome: 'y', regressors: ['x', 'z', 'z2', 'z3'] }, [square('z'), cube('z')], {}, 'x')).toEqual([]);
  expect(helperRequests({ outcome: 'y', regressors: ['x', 'z', 'lz'] }, [log('z')], {}, 'x')).toEqual([]);
});

test('loaded columns said to be built from each other end the search', () => {
  const loaded = { a: { kind: 'rescale' as const, inputs: ['b'] as [string], params: { factor: 2 } }, b: { kind: 'rescale' as const, inputs: ['a'] as [string], params: { factor: 2 } } };
  expect(helperRequests({ outcome: 'y', regressors: ['x', 'a'] }, [], loaded, 'x')).toEqual([]);
  const logs = { a: { kind: 'log' as const, inputs: ['b'] as [string], params: {} }, b: loaded.b };
  expect(helperRequests({ outcome: 'y', regressors: ['x', 'a'] }, [], logs, 'x')).toEqual([{ kind: 'logs', term: 'a' }]);
});

const times = (of: string, factor: number) => ({ kind: 'rescale' as const, inputs: [of] as [string], params: { factor } });
const UNITS = { cm: times('m', 100), m: times('cm', 0.01) };

test.each<[string, string, string[], TermRecipe[], Record<string, ColumnRecipe>]>([
  ['the square of its other unit', 'm', ['m', 'cm2'], [square('cm')], UNITS],
  ['the square of its other unit, asked of that one', 'cm', ['cm', 'm2'], [square('m')], UNITS],
  ['the log of its other unit', 'm', ['m', 'lcm'], [log('cm')], UNITS],
  ['the square of its level in its other unit', 'lm', ['lm', 'cm2'], [log('m'), square('cm')], UNITS],
  ['the square of a third unit', 'm', ['m', 'mm2'], [square('mm')], { ...UNITS, mm: times('cm', 10) }],
  ['the square of the unit it isn’t read by', 'mm', ['mm', 'm2'], [square('m')], { ...UNITS, mm: times('cm', 10) }],
])('5.5: a variable the file holds in two units, beside %s, is read at the averages', (_, focus, regressors, recipes, loaded) => {
  expect(helperRequests({ outcome: 'y', regressors }, recipes, loaded, focus).filter((r) => r.term === focus)).toEqual([{ kind: 'average', term: focus }]);
});

test('a product with a variable the file holds in two units reads at that variable’s values', () => {
  const regressors = ['z', 'm', 'z_m'];
  expect(helperRequests({ outcome: 'y', regressors }, [product('z', 'm')], UNITS, 'z')).toEqual([{ kind: 'interaction', term: 'z', by: 'm', interaction: 'z_m' }]);
});

test('a control beside columns that are each the product of the others is asked nothing the engine refuses, and the rest of the model is', () => {
  const of = (a: string, b: string) => ({ kind: 'interaction' as const, inputs: [a, b] as [string, string], params: {} });
  const ly = { ly: { kind: 'log' as const, inputs: ['y'] as [string], params: {} } };
  const groups = { a: of('b', 'ab'), b: of('a', 'ab'), ab: of('a', 'b') };
  expect(helperRequests({ outcome: 'ly', regressors: ['x', 'a', 'b', 'ab'] }, [], { ...ly, ...groups }, 'x')).toEqual([{ kind: 'logs', term: 'x' }]);
  const gdp = { gdp: of('perHead', 'people'), perHead: of('gdp', 'share') };
  expect(helperRequests({ outcome: 'ly', regressors: ['x', 'perHead', 'people', 'gdp'] }, [], { ...ly, ...gdp }, 'x')).toEqual([{ kind: 'logs', term: 'x' }]);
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
