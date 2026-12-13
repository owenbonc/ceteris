import type { CleanBlock, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { frameLogs, refOf, variableName } from './variables';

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

describe('frameLogs', () => {
  it('holds the columns typed log now and those typed log before, under the pipeline\'s names', () => {
    const dataset = {
      meta: {
        name: 'wage1.csv',
        format: 'csv' as const,
        rows: 2,
        hash: 'a'.repeat(64),
        columns: [
          { name: 'lwage', kind: 'log' as const, logOf: 'wage' },
          { name: 'leduc', kind: 'numeric' as const },
        ],
      },
      logHistory: [{ column: 'leduc', of: 'educ' }],
    };
    expect(frameLogs(dataset, [rename('b1', 'educ', 'schooling')])).toEqual([
      { name: 'lwage', of: 'wage' },
      { name: 'leduc', of: 'schooling' },
    ]);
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
