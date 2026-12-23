import type { TermRecipe } from '@ceteris/contracts';
import { expect, test } from 'vitest';
import { atDummyValues, helperRequests } from './helperRequests';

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
