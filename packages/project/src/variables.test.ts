import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { builtFrom, columnRecipes, datasetColumns, refOf, variableName } from './variables';

const rename = (id: string, from: string, to: string, enabled = true): CleanBlock => ({ id, enabled, kind: 'rename', params: { from, to } });
const dropMissing: CleanBlock = { id: 'd', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } };
const educsq: TermRecipe = { id: 'r1', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
const marital = (marrfem: string): TermRecipe => ({
  id: 'r2',
  name: 'marital',
  kind: 'dummies',
  inputs: ['female', 'married'],
  params: {
    dummies: [
      { id: 'mm', name: 'marrmale', values: [0, 1] },
      { id: 'mf', name: marrfem, values: [1, 1] },
    ],
    base: [0, 0],
  },
});

describe('variableName', () => {
  it('names a column as the file does when nothing renames it', () => {
    expect(variableName({ column: 'educ' }, [dropMissing, rename('b1', 'exper', 'experience')], [])).toBe('educ');
  });

  it('follows a Rename block, and chained renames in order', () => {
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling')], [])).toBe('schooling');
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling'), dropMissing, rename('b2', 'schooling', 'school')], [])).toBe('school');
    // A rename of the new name that runs before the column has it does nothing.
    expect(variableName({ column: 'educ' }, [rename('b2', 'schooling', 'school'), rename('b1', 'educ', 'schooling')], [])).toBe('schooling');
  });

  it('skips a Rename block that is turned off', () => {
    expect(variableName({ column: 'educ' }, [rename('b1', 'educ', 'schooling', false)], [])).toBe('educ');
  });

  it('names a term by its recipe, under whatever name the recipe has now', () => {
    expect(variableName({ term: 'r1' }, [], [educsq])).toBe('educsq');
    expect(variableName({ term: 'r1' }, [], [{ ...educsq, name: 'educ_squared' }])).toBe('educ_squared');
  });

  it('names one dummy of a set by its id, under whatever name the dummy has now', () => {
    expect(variableName({ term: 'r2', dummy: 'mf' }, [], [marital('marrfem')])).toBe('marrfem');
    expect(variableName({ term: 'r2', dummy: 'mf' }, [], [marital('married_female')])).toBe('married_female');
  });

  it('is null when the snapshot has no recipe for the term, or no such dummy in the set', () => {
    expect(variableName({ term: 'r9' }, [], [educsq])).toBeNull();
    expect(variableName({ term: 'r2', dummy: 'sf' }, [], [marital('marrfem')])).toBeNull();
  });

  it('is null for a set of dummies named without one, and for another term named with one', () => {
    expect(variableName({ term: 'r2' }, [], [marital('marrfem')])).toBeNull();
    expect(variableName({ term: 'r1', dummy: 'mf' }, [], [educsq])).toBeNull();
  });
});

describe('datasetColumns', () => {
  it('holds each column\'s recipe now and every recipe it had before, under the pipeline\'s names', () => {
    const dataset = {
      meta: {
        name: 'wage1.csv',
        format: 'csv' as const,
        rows: 2,
        hash: 'a'.repeat(64),
        reading: READING,
        columns: [
          { name: 'lwage', kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } },
          { name: 'educexper', kind: 'numeric' as const, recipe: { kind: 'interaction' as const, inputs: ['educ', 'exper'] as [string, string], params: {} } },
          { name: 'leduc', kind: 'numeric' as const },
        ],
      },
      recipeHistory: [{ column: 'leduc', recipe: { kind: 'other' as const, inputs: ['educ'], params: {} } }],
    };
    const clean = [rename('b1', 'educ', 'schooling')];
    expect(datasetColumns(dataset, clean)).toEqual([
      { name: 'lwage', inputs: ['wage'] },
      { name: 'educexper', inputs: ['schooling', 'exper'] },
      { name: 'leduc', inputs: ['schooling'] },
    ]);
    expect(columnRecipes(dataset.meta.columns, clean)).toEqual({
      lwage: { kind: 'log', inputs: ['wage'], params: {} },
      educexper: { kind: 'interaction', inputs: ['schooling', 'exper'], params: {} },
    });
  });
});

describe('builtFrom', () => {
  it('reaches a term through a column listed after it, and nothing built from a control', () => {
    const square = (name: string, of: string): TermRecipe => ({ id: name, name, kind: 'power', inputs: [of], params: { power: 2 } });
    const columns = [
      { name: 'b', inputs: ['a'] },
      { name: 'a', inputs: ['educ'] },
    ];
    expect([...builtFrom('educ', [square('b2', 'b'), square('expersq', 'exper')], columns)].sort()).toEqual(['a', 'b', 'b2', 'educ']);
  });
});

describe('refOf', () => {
  it('names the variable behind a frame name: a renamed column, a recipe, one dummy, or nothing', () => {
    const columns = [{ name: 'educ', kind: 'numeric' as const }];
    const clean: CleanBlock[] = [{ id: 'b', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }];
    const recipes: TermRecipe[] = [
      { id: 'sq', name: 'schoolsq', kind: 'power', inputs: ['schooling'], params: { power: 2 } },
      { id: 'fm', name: 'fm', kind: 'dummies', inputs: ['female', 'married'], params: { base: [0, 0], dummies: [{ id: 'd', name: 'marrfem', values: [1, 1] }] } },
    ];
    expect(['schooling', 'educ', 'schoolsq', 'marrfem', 'fm'].map((name) => refOf(name, columns, clean, recipes))).toEqual([
      { column: 'educ' },
      null,
      { term: 'sq' },
      { term: 'fm', dummy: 'd' },
      null,
    ]);
  });
});
