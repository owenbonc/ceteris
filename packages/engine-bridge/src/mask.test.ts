// Rule 5 on every shape a coefficient arrives in: a hidden row carries each SE column's standard error, or why the data
// can't give it (section 8), and nothing else.
import type { Run, TermRecipe } from '@ceteris/contracts';
import type { Coef, EstimateResult, HelperResult } from '@ceteris/contracts/engine';
import { describe, expect, it } from 'vitest';
import { helperView, runView } from './mask';

const run: Run = {
  id: 'A',
  threadId: 't1',
  createdAt: '2026-12-23T09:00:00.000Z',
  spec: { outcome: 'y', regressors: ['d1', 'x'], estimator: { kind: 'ols' }, se: 'HC1' },
  pipelineHash: 'b'.repeat(64),
  recipeHash: 'c'.repeat(64),
  panel: null,
  columnRecipes: {},
  tests: [],
};
const why = { unavailable: 'The outcome doesn’t vary where d1 is 1.' };
const whyHc3 = { unavailable: 'One row decides this one alone.' };
const own = { se: 0.01, t: 1001, p: 1002, ci: [1003, 1004] as [number, number], ownSignificant: true };
const hc3 = { se: 0.03, t: 1005, p: 1006, ci: [1007, 1008] as [number, number] };
const kept = { term: 'd1', estimate: 1000, classicalSe: 0.02 };
const conclusion = { significant: true, borderline: false };

const view = (coef: Coef, state: 'hidden' | 'estimate' | 'revealed', mde: EstimateResult['mde'] = why) =>
  runView(
    run,
    state,
    { estimator: 'ols', n: 200, df: 197, rowsLost: {}, coefs: [coef, { ...kept, term: 'x', ...why, hc3 }], binary: ['d1'], r2: 0.5, adjR2: 0.4, f: { kind: 'too-little-variation', unavailable: 'No F.' }, seType: 'HC1', mde },
    new Set(['d1']),
    [],
  );

const shapes: [name: string, coef: Coef, before: object][] = [
  ['every SE given', { ...kept, ...own, hc3, conclusion }, { se: 0.01, classicalSe: 0.02, hc3: { se: 0.03 } }],
  ['HC3’s alone not given', { ...kept, ...own, hc3: whyHc3 }, { se: 0.01, classicalSe: 0.02, hc3: whyHc3 }],
  ['the model’s alone not given', { ...kept, ...why, hc3 }, { ...why, classicalSe: 0.02, hc3: { se: 0.03 } }],
  ['no SE given', { ...kept, ...why, classicalSe: why, hc3: whyHc3 }, { ...why, classicalSe: why, hc3: whyHc3 }],
  ['the model’s not given, with no HC3 column', { ...kept, ...why }, { ...why, classicalSe: 0.02 }],
];

describe('a coefficient before its look', () => {
  it.each(shapes)('%s: hidden carries only its SE columns, after an SE-only change the estimate too, revealed everything', (_, coef, before) => {
    expect(view(coef, 'hidden').coefs[0]).toStrictEqual({ state: 'hidden', term: 'd1', ...before });
    expect(view(coef, 'estimate').coefs[0]).toStrictEqual({ state: 'estimate', term: 'd1', ...before, estimate: 1000 });
    expect(view(coef, 'revealed').coefs[0]).toStrictEqual({ state: 'shown', ...coef });
  });

  it('shows another term whole, and the minimum detectable effect as its numbers or its reason in every visibility', () => {
    const numbers = { value: 0.02, se: 0.01, unit: 'level' as const };
    for (const state of ['hidden', 'estimate', 'revealed'] as const) {
      expect(view({ ...kept, ...why }, state).coefs[1]).toStrictEqual({ state: 'shown', term: 'x', estimate: 1000, classicalSe: 0.02, ...why, hc3 });
      expect(view({ ...kept, ...why }, state).mde).toStrictEqual(why);
      expect(view({ ...kept, ...why }, state, numbers).mde).toStrictEqual(numbers);
    }
  });
});

it('shows how many units or clusters the rows fall in, and what the SEs group them by, before the look (P2.2)', () => {
  const clustered: EstimateResult = { estimator: '2sls', n: 200, df: 24, rowsLost: {}, coefs: [], binary: [], f: { kind: 'too-little-variation', unavailable: 'No F.' }, seType: 'cluster', clusterBy: 'firm', clusters: 25, mde: why };
  for (const state of ['hidden', 'estimate', 'revealed'] as const) expect(runView(run, state, clustered, new Set(), [])).toMatchObject({ clusterBy: 'firm', clusters: 25 });
});

it('counts the rows a set of dummies lacks once, under the columns it was built from (5.2)', () => {
  const dummies = (id: string, inputs: string[], names: string[]): TermRecipe => ({ id, name: id, kind: 'dummies', inputs, params: { dummies: names.map((name) => ({ id: name, name, values: inputs.map(() => name) })), base: inputs.map(() => 'base') } });
  const recipes: TermRecipe[] = [dummies('a', ['year'], ['d81', 'd82']), dummies('b', ['region', 'sector'], ['ne', 'south']), { id: 'c', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }];
  const result: EstimateResult = { estimator: 'ols', n: 190, df: 180, rowsLost: { lwage: 3, d81: 2, expersq: 1, d82: 2, ne: 5, south: 5 }, coefs: [], binary: [], f: { kind: 'too-little-variation', unavailable: 'No F.' }, seType: 'HC1', mde: why };
  expect(Object.entries(runView(run, 'hidden', result, new Set(), recipes).rowsLost)).toEqual([['lwage', 3], ['year', 2], ['expersq', 1], ['region or sector', 5]]);
});

describe('a helper before its look', () => {
  const marginal = { estimate: 1000, se: 0.01, t: 1001, p: 1002, ci: [1003, 1004] as [number, number], ownSignificant: false, conclusion: { significant: true, borderline: false } };
  const helpers: [name: string, result: HelperResult][] = [
    ['its SE given', { kind: 'gap', of: 'a', at: 'b', effect: marginal }],
    ['its SE not given', { kind: 'logs', form: 'log-level', effect: { estimate: 1000, ...why } }],
    ['its effect at the averages', { kind: 'average', form: 'level', at: { d1: 0.5 }, effect: marginal }],
    ['no turning point', { kind: 'quadratic', form: 'level', at: 2, marginal, turningPoint: why }],
  ];

  it.each(helpers)('%s: says nothing, its reason included, until the look', (_, result) => {
    const seen = (state: 'hidden' | 'estimate' | 'revealed') => helperView(['x', 'd1'], state, result, new Set(['d1']));
    for (const state of ['hidden', 'estimate'] as const) expect(seen(state)).toStrictEqual({ state: 'withheld', kind: result.kind, terms: ['x', 'd1'] });
    expect(seen('revealed')).toStrictEqual({ state: 'shown', ...result });
  });
});
