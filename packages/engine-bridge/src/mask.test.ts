// Rule 5 on every shape a coefficient arrives in: a hidden row carries each SE column's standard error, or why the data
// can't give it (section 8), and nothing else.
import type { Run } from '@ceteris/contracts';
import type { Coef, EstimateResult } from '@ceteris/contracts/engine';
import { describe, expect, it } from 'vitest';
import { runView } from './mask';

const run: Run = {
  id: 'A',
  threadId: 't1',
  createdAt: '2026-12-23T09:00:00.000Z',
  spec: { outcome: 'y', regressors: ['d1', 'x'], se: 'HC1' },
  pipelineHash: 'b'.repeat(64),
  recipeHash: 'c'.repeat(64),
  tests: [],
};
const why = { unavailable: 'The outcome doesn’t vary where d1 is 1.' };
const whyHc3 = { unavailable: 'One row decides this one alone.' };
const own = { se: 0.01, t: 1001, p: 1002, ci: [1003, 1004] as [number, number] };
const hc3 = { se: 0.03, t: 1005, p: 1006, ci: [1007, 1008] as [number, number] };
const kept = { term: 'd1', estimate: 1000, classicalSe: 0.02 };
const conclusion = { significant: true, borderline: false, ownSignificant: true };

const view = (coef: Coef, state: 'hidden' | 'estimate' | 'revealed', mde: EstimateResult['mde'] = why) =>
  runView(
    run,
    state,
    { n: 200, df: 197, rowsLost: {}, coefs: [coef, { ...kept, term: 'x', ...why, hc3 }], binary: ['d1'], r2: 0.5, adjR2: 0.4, f: { kind: 'too-little-variation', unavailable: 'No F.' }, seType: 'HC1', mde },
    new Set(['d1']),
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
