import type { ColumnMeta, Dataset, TermRecipe } from '@ceteris/contracts';
import { READING } from '@ceteris/contracts/reading.test-util';
import { describe, expect, it } from 'vitest';
import { groupsOf } from './line';
import { periodSet } from './panel';

const inFile = (name: string, value: number): ColumnMeta => ({ name, kind: 'binary', recipe: { kind: 'dummies', inputs: ['year'], params: { values: [value] } } });
const made = (...years: number[]): TermRecipe => ({
  id: 'y',
  name: 'year',
  kind: 'dummies',
  inputs: ['year'],
  params: { dummies: years.map((y) => ({ id: String(y), name: `year_${String(y)}`, values: [y] })), base: [1980] },
});
const dataset = (file: ColumnMeta[], terms: TermRecipe[] = [], time: string | null = 'year', clean: Dataset['clean'] = []): Dataset => ({
  meta: { name: 'p', format: 'csv', rows: 9, hash: 'a'.repeat(64), reading: READING, columns: [{ name: 'nr', kind: 'numeric' }, { name: 'year', kind: 'numeric' }, ...file] },
  clean,
  terms,
  overlap: [],
  recipeHistory: [],
  panel: { unit: 'nr', time },
});
const names = (d: Dataset, periods: number[]) => periodSet(d, periods)?.dummies.map((x) => x.name);

describe('the period dummies as one set (P2.2)', () => {
  it('takes the file’s, the builder’s, or the file’s with the builder’s for the periods it lacks, in period order', () => {
    expect(names(dataset([inFile('d82', 1982), inFile('d81', 1981)]), [1980, 1981, 1982])).toEqual(['d81', 'd82']);
    expect(names(dataset([], [made(1981, 1982)]), [1980, 1981, 1982])).toEqual(['year_1981', 'year_1982']);
    expect(names(dataset([inFile('d82', 1982)], [made(1981)]), [1980, 1981, 1982])).toEqual(['year_1981', 'd82']);
  });

  it('leaves out the first period’s own dummy, and those of periods Clean has dropped', () => {
    const all = [1980, 1981, 1982].map((y) => inFile(`d${String(y - 1900)}`, y));
    expect(names(dataset(all), [1980, 1981, 1982])).toEqual(['d81', 'd82']);
    expect(names(dataset(all), [1981, 1982])).toEqual(['d82']);
  });

  it('is there only with a time column that has dummies, and follows its Rename', () => {
    expect(periodSet(dataset([inFile('d81', 1981)], [], null), [])).toBeNull();
    expect(periodSet(dataset([]), [1980, 1981])).toBeNull();
    const renamed = dataset([inFile('d81', 1981), inFile('d82', 1982)], [], 'year', [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'year', to: 'period' } }]);
    expect(periodSet(renamed, [1980, 1981, 1982])).toEqual({ name: 'period', recipe: null, dummies: [{ value: 1981, name: 'd81', inFile: true }, { value: 1982, name: 'd82', inFile: true }] });
  });

  it('goes by its dummy’s own name when it has only one, never by the time column’s', () => {
    expect(periodSet(dataset([inFile('y2016', 2016)]), [2015, 2016])?.name).toBe('y2016');
    expect(periodSet(dataset([], [made(1981)]), [1980, 1981])?.name).toBe('year_1981');
  });

  it('folds into one group in the equation, wherever its dummies came from', () => {
    const d = dataset([inFile('d82', 1982)], [made(1981)]);
    const { groups } = groupsOf(['x', 'd82', 'z', 'year_1981'], d.terms, new Set(['x']), periodSet(d, [1980, 1981, 1982]));
    expect(groups).toEqual([{ id: 'controls', label: 'controls', terms: ['z'] }, { id: 'periods', label: 'year', terms: ['d82', 'year_1981'] }]);
  });
});
