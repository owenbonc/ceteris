import type { TermRecipe } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { fold, groupsOf, move } from './line';

const recipes: TermRecipe[] = [
  {
    id: 'r1',
    name: 'expersq',
    kind: 'power',
    inputs: ['exper'],
    params: { power: 2 },
  },
  {
    id: 'r2',
    name: 'educsq',
    kind: 'power',
    inputs: ['educ'],
    params: { power: 2 },
  },
  {
    id: 'r3',
    name: 'educ_female',
    kind: 'interaction',
    inputs: ['educ', 'female'],
    params: {},
  },
  {
    id: 'r4',
    name: 'female_exper',
    kind: 'interaction',
    inputs: ['female', 'exper'],
    params: {},
  },
  {
    id: 'r5',
    name: 'marital',
    kind: 'dummies',
    inputs: ['female', 'married'],
    params: {
      dummies: [
        { id: 'd1', name: 'marrmale', values: [0, 1] },
        { id: 'd2', name: 'marrfem', values: [1, 1] },
        { id: 'd3', name: 'singfem', values: [1, 0] },
      ],
      base: [0, 0],
    },
  },
];
const focus = new Set(['educ', 'educsq', 'educ_female']);

describe('groupsOf', () => {
  test('keeps the variable of interest and every term built from it out of the groups, whatever their kind', () => {
    const { pinned, groups } = groupsOf(['educ', 'exper', 'marrmale', 'educsq', 'female_exper', 'expersq', 'marrfem', 'educ_female'], recipes, focus);
    expect(pinned).toEqual(['educ', 'educsq', 'educ_female']);
    expect(groups).toEqual([
      { id: 'controls', label: 'controls', terms: ['exper', 'expersq'] },
      { id: 'dummies:r5', label: 'marital', terms: ['marrmale', 'marrfem'] },
      { id: 'interactions', label: 'interactions', terms: ['female_exper'] },
    ]);
  });
});

describe('fold', () => {
  test('shrinks the text down to its smallest size before anything folds', () => {
    expect(fold(500, 200, [200, 200], [150], 80, 0.7)).toEqual({ kind: 'flat', scale: 0.83 });
    expect(fold(500, 200, [300, 300], [150], 80, 0.7)).toEqual({ kind: 'grouped', shown: 1, scale: 1 });
  });

  test('stays flat while every term fits', () => {
    expect(fold(500, 200, [100, 100, 100], [150], 80)).toEqual({
      kind: 'flat',
      scale: 1,
    });
  });

  test('folds into every group, then the last groups into "+N more", until the line fits', () => {
    expect(fold(500, 200, [100, 100, 150], [100, 100, 100], 80)).toEqual({
      kind: 'grouped',
      shown: 3,
      scale: 1,
    });
    expect(fold(450, 200, [100, 100, 150], [100, 100, 100], 80)).toEqual({
      kind: 'grouped',
      shown: 1,
      scale: 1,
    });
    expect(fold(250, 200, [100, 100, 150], [100, 100, 100], 80)).toEqual({
      kind: 'grouped',
      shown: 0,
      scale: 1,
    });
  });
});

describe('move', () => {
  test('moves an item and clamps to the ends', () => {
    expect(move(['a', 'b', 'c'], 0, 2)).toEqual(['b', 'c', 'a']);
    expect(move(['a', 'b', 'c'], 2, -1)).toEqual(['c', 'a', 'b']);
    expect(move(['a', 'b', 'c'], 5, 0)).toEqual(['a', 'b', 'c']);
  });
});
