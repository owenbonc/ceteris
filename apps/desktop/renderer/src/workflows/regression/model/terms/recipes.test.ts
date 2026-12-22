import type { Dataset, TermRecipe } from '@ceteris/contracts';
import { freeName } from '@ceteris/project';
import { describe, expect, it } from 'vitest';
import {
  dummiesRecipe,
  groupsOf,
  inputsFor,
  interactionKind,
  nameProblem,
  recipeText,
  singleRecipe,
  suggestDummyName,
  suggestName,
  takenNames,
  variablesOf,
} from './recipes';

const hash = 'a'.repeat(64);
const wage1: Dataset = {
  meta: {
    name: 'WAGE1',
    format: 'sample',
    rows: 526,
    hash,
    columns: [
      { name: 'wage', kind: 'numeric' },
      { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'female', kind: 'binary' },
      { name: 'married', kind: 'binary' },
      { name: 'region', kind: 'categorical' },
    ],
  },
  clean: [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly' } }],
  terms: [],
  overlap: [],
  recipeHistory: [],
  panel: null,
};

let ids = 0;
const newId = () => `d${String(++ids)}`;

describe('what each build kind makes', () => {
  it('logs, powers, interactions and rescales become their recipes, never columns of numbers', () => {
    expect(singleRecipe({ kind: 'log', input: 'hourly', dropNonPositive: false }, 'r', 'log_hourly')).toEqual({
      id: 'r',
      name: 'log_hourly',
      kind: 'log',
      inputs: ['hourly'],
      params: { dropNonPositive: false },
    });
    expect(singleRecipe({ kind: 'power', input: 'exper', power: 2 }, 'r', 'exper_sq')).toMatchObject({ kind: 'power', inputs: ['exper'], params: { power: 2 } });
    expect(singleRecipe({ kind: 'power', input: 'exper', power: 3 }, 'r', 'exper_cu')).toMatchObject({ params: { power: 3 } });
    expect(singleRecipe({ kind: 'interaction', inputs: ['educ', 'female'] }, 'r', 'educ_female')).toMatchObject({ kind: 'interaction', inputs: ['educ', 'female'], params: {} });
    expect(singleRecipe({ kind: 'rescale', input: 'hourly', factor: '100' }, 'r', 'hourly_x100')).toMatchObject({ kind: 'rescale', params: { factor: 100 } });
  });

  it('waits for a complete draft: both sides of an interaction, a non-zero factor', () => {
    expect(singleRecipe({ kind: 'interaction', inputs: ['educ', null] }, 'r', 'x')).toBeNull();
    expect(singleRecipe({ kind: 'interaction', inputs: ['educ', 'educ'] }, 'r', 'x')).toBeNull();
    expect(singleRecipe({ kind: 'rescale', input: 'educ', factor: '0' }, 'r', 'x')).toBeNull();
    expect(singleRecipe({ kind: 'rescale', input: 'educ', factor: 'ten' }, 'r', 'x')).toBeNull();
  });

  it('a log that leaves out the non-positive rows says so in its recipe; there is no shift', () => {
    const recipe = singleRecipe({ kind: 'log', input: 'tenure', dropNonPositive: true }, 'r', 'log_tenure');
    expect(recipe?.params).toEqual({ dropNonPositive: true });
    expect(recipe && recipeText(recipe)).toBe('log of tenure, leaving out rows where tenure is zero or less');
  });

  it('combination dummies from female and married leave single men out as the base group, named', () => {
    const groups = groupsOf([
      [1, 0],
      [0, 1],
    ]);
    expect(groups).toEqual([
      [0, 0],
      [0, 1],
      [1, 0],
      [1, 1],
    ]);
    const names = { '[0,1]': 'marrmale', '[1,1]': 'marrfem', '[1,0]': 'singfem' };
    const recipe = dummiesRecipe({ id: 'fm', inputs: ['female', 'married'], groups, base: groups[0] ?? [], names, newId });
    expect(recipe.kind === 'dummies' && recipe.params.dummies.map((d) => [d.name, d.values])).toEqual([
      ['marrmale', [0, 1]],
      ['singfem', [1, 0]],
      ['marrfem', [1, 1]],
    ]);
    expect(recipeText(recipe)).toBe('dummies from female, married; base group female = 0, married = 0');
  });
});

describe('names', () => {
  const taken = takenNames(wage1);

  it('suggests a name from the recipe, and another when it is taken', () => {
    expect(suggestName({ kind: 'power', input: 'exper', power: 2 }, taken)).toBe('exper_sq');
    expect(suggestName({ kind: 'interaction', inputs: ['educ', 'female'] }, taken)).toBe('educ_female');
    expect(suggestName({ kind: 'log', input: 'hourly', dropNonPositive: false }, taken)).toBe('log_hourly');
    expect(suggestName({ kind: 'rescale', input: 'hourly', factor: '0.01' }, taken)).toBe('hourly_x0_01');
    expect(suggestName({ kind: 'power', input: null, power: 2 }, taken)).toBe('');
    expect(freeName('educ', taken)).toBe('educ_2');
    expect(suggestDummyName(['region'], ['south west'])).toBe('region_south_west');
    expect(suggestDummyName(['female', 'married'], [1, 0])).toBe('female1_married0');
  });

  it('refuses an empty name, one with a space, and one another variable has, under its renamed name', () => {
    expect(nameProblem('', taken)).toMatch(/needs a name/);
    expect(nameProblem('2nd var', taken)).toMatch(/letters, digits and underscores/);
    expect(nameProblem('educ', taken)).toBe('educ is already a variable.');
    expect(nameProblem('hourly', taken)).toBe('hourly is already a variable.');
    expect(nameProblem('wage', taken)).toBeNull();
    expect(nameProblem('educ', takenNames(wage1, ['educ']))).toBeNull();
  });
});

describe('the variables a dataset offers', () => {
  const recipes: TermRecipe[] = [
    { id: 'sq', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } },
    { id: 'fm', name: 'female_married', kind: 'dummies', inputs: ['female', 'married'], params: { base: [0, 0], dummies: [{ id: 'mm', name: 'marrmale', values: [0, 1] }] } },
  ];
  const variables = variablesOf({ ...wage1, terms: recipes });

  it('lists columns under their renamed names, then each built term and each dummy', () => {
    expect(variables.map((v) => v.name)).toEqual(['hourly', 'lwage', 'educ', 'female', 'married', 'region', 'educ_sq', 'marrmale']);
    expect(variables.find((v) => v.name === 'marrmale')?.ref).toEqual({ term: 'fm', dummy: 'mm' });
  });

  it('offers numbers for logs and powers, numbers and dummies for interactions, categorical and binary columns for dummies', () => {
    expect(inputsFor('power', variables).map((v) => v.name)).toEqual(['hourly', 'lwage', 'educ', 'educ_sq']);
    expect(inputsFor('interaction', variables).map((v) => v.name)).toEqual(['hourly', 'lwage', 'educ', 'female', 'married', 'educ_sq', 'marrmale']);
    expect(inputsFor('dummies', variables).map((v) => v.name)).toEqual(['female', 'married', 'region']);
  });

  it('names the kind of interaction', () => {
    const [educ, female, marrmale] = ['educ', 'female', 'marrmale'].map((n) => variables.find((v) => v.name === n));
    if (!educ || !female || !marrmale) throw new Error('missing');
    expect(interactionKind(educ, female)).toBe('continuous × dummy');
    expect(interactionKind(female, marrmale)).toBe('dummy × dummy');
    expect(interactionKind(educ, educ)).toBe('continuous × continuous');
  });
});
