import type { Dataset, Project, TermRecipe } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { describe, expect, it } from 'vitest';
import {
  dummiesRecipe,
  freeName,
  groupsOf,
  inputsFor,
  interactionKind,
  nameProblem,
  recipeFixed,
  recipeText,
  renameInputs,
  renameTerm,
  singleRecipe,
  suggestDummyName,
  suggestName,
  takenNames,
  usedBy,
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
      { name: 'lwage', kind: 'log', logOf: 'wage' },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'female', kind: 'binary' },
      { name: 'married', kind: 'binary' },
      { name: 'region', kind: 'categorical' },
    ],
  },
  clean: [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly' } }],
  terms: [],
  overlap: [],
  logHistory: [],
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

  it('a changed dummies recipe keeps the ids of the dummies it still makes', () => {
    const groups = groupsOf([['north', 'south', 'west']]);
    const first = dummiesRecipe({ id: 'r', inputs: ['region'], groups, base: ['north'], names: {}, newId });
    const second = dummiesRecipe({ id: 'r', inputs: ['region'], groups, base: ['west'], names: {}, previous: first, newId });
    const id = (recipe: TermRecipe, name: string) => (recipe.kind === 'dummies' ? recipe.params.dummies.find((d) => d.name === name)?.id : undefined);
    expect(id(second, 'region_south')).toBe(id(first, 'region_south'));
    expect(id(second, 'region_north')).toBeDefined();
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

describe('renaming', () => {
  const terms: TermRecipe[] = [
    { id: 'sq', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } },
    { id: 'ix', name: 'sq_female', kind: 'interaction', inputs: ['educ_sq', 'female'], params: {} },
  ];

  it('a renamed column or term reaches every recipe built on it', () => {
    expect(renameInputs(terms, 'educ', 'schooling')[0]?.inputs).toEqual(['schooling']);
    const renamed = renameTerm(terms, { term: 'sq' }, 'educ2');
    expect(renamed.map((r) => [r.name, r.inputs])).toEqual([
      ['educ2', ['educ']],
      ['sq_female', ['educ2', 'female']],
    ]);
  });
});

describe('whether a built variable is in use', () => {
  const sq: TermRecipe = { id: 'sq', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
  const base = (): Project => ({
    ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T10:00:00.000Z' }),
    datasets: [{ ...wage1, terms: [sq] }],
    threads: [
      {
        id: 't',
        dataset: hash,
        estimand: { text: 'q', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: null, expected: null },
        smallSample: false,
        lockedRunId: null,
        reached: ['estimand'],
        lockLog: [],
        cards: [],
        robustness: [],
      },
    ],
  });

  it('can be deleted while no estimand, model or recipe uses it', () => {
    expect(usedBy(base(), hash, 'sq')).toBeNull();
  });

  it('is in use when a model used it, an estimand is about it, or another recipe is built on it', () => {
    const run = { id: 'r', threadId: 't', createdAt: '2026-12-13T10:00:00.000Z', spec: { outcome: 'lwage', regressors: ['educ', 'educ_sq'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
    expect(usedBy({ ...base(), runs: [run], recipes: { ['c'.repeat(64)]: [sq] } }, hash, 'sq')).toBe('A model uses it.');
    const about = base();
    const thread = about.threads[0];
    if (!thread) throw new Error('missing');
    const focused = { ...about, threads: [{ ...thread, estimand: { ...thread.estimand, focus: { term: 'sq' } } }] };
    expect(usedBy(focused, hash, 'sq')).toBe('An estimand is about it.');
    expect(recipeFixed(focused, hash, 'sq')).toBeNull();
    expect(recipeFixed({ ...focused, runs: [run] }, hash, 'sq')).toMatch(/recipe is fixed/);
    const ix: TermRecipe = { id: 'ix', name: 'sq_f', kind: 'interaction', inputs: ['educ_sq', 'female'], params: {} };
    expect(usedBy({ ...base(), datasets: [{ ...wage1, terms: [sq, ix] }] }, hash, 'sq')).toBe('sq_f is built from it.');
  });
});
