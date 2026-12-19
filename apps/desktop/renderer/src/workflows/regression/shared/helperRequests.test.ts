import type { ColumnMeta, TermRecipe } from '@ceteris/contracts';
import { expect, test } from 'vitest';
import { atDummyValues, binaryNames, helperRequests } from './helperRequests';

test('an interaction with a 0/1 variable reads at 0 and at 1; one with a continuous variable keeps its mean', () => {
  const recipes: TermRecipe[] = [
    { id: 'a', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} },
    { id: 'b', name: 'educ_exper', kind: 'interaction', inputs: ['educ', 'exper'], params: {} },
  ];
  const requests = helperRequests({ outcome: 'lwage', regressors: ['educ', 'female', 'exper', 'educ_female', 'educ_exper'] }, recipes, {}, 'educ');
  expect(atDummyValues(requests, new Set(['female']))).toEqual([
    { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] },
    { kind: 'interaction', term: 'educ', by: 'exper', interaction: 'educ_exper' },
  ]);
});

test('the 0/1 variables are the binary loaded columns under their names after Clean, and each built dummy', () => {
  const columns: ColumnMeta[] = [
    { name: 'female', kind: 'binary' },
    { name: 'educ', kind: 'numeric' },
  ];
  const marital: TermRecipe = {
    id: 'm',
    name: 'marital',
    kind: 'dummies',
    inputs: ['married'],
    params: { dummies: [{ id: 'd', name: 'married_1', values: [1] }], base: [0] },
  };
  const rename = { id: 'r', enabled: true, kind: 'rename' as const, params: { from: 'female', to: 'woman' } };
  expect(binaryNames(columns, [rename], [marital])).toEqual(new Set(['woman', 'married_1']));
});
