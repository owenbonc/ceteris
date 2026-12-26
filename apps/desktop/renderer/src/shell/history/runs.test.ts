import type { ModelSpec, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { difference, focusName } from './runs';

const run = (id: string, regressors: string[], extra: Partial<ModelSpec> = {}): Run => ({
  id,
  threadId: 't',
  createdAt: '2026-12-13T09:00:00.000Z',
  spec: { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1', ...extra } as ModelSpec,
  pipelineHash: 'b'.repeat(64),
  recipeHash: 'c'.repeat(64),
  panel: null,
  columnRecipes: {},
  tests: [],
});

describe('Test the difference (5.5)', () => {
  test('a run with every regressor of another and more nests it, in either order picked', () => {
    const small = run('r1', ['educ', 'exper']);
    const big = run('r2', ['educ', 'exper', 'tenure', 'tenursq']);
    expect(difference(small, big)).toEqual({ bigger: big, smaller: small });
    expect(difference(big, small)).toEqual({ bigger: big, smaller: small });
  });

  test('runs that do not nest say why no F test applies', () => {
    expect(difference(run('a', ['educ', 'exper']), run('b', ['educ', 'tenure']))).toEqual({
      why: 'Neither run has every term of the other: an F test compares a model with one it contains.',
    });
    expect(difference(run('a', ['educ']), run('b', ['educ', 'exper'], { outcome: 'wage' }))).toEqual({
      why: 'The runs explain different outcomes (lwage and wage), so no F test compares them.',
    });
    expect(difference(run('a', ['educ']), run('b', ['educ', 'exper'], { excludeRows: [4] }))).toEqual({
      why: 'The runs leave out different rows, and an F test needs one sample.',
    });
    expect(difference(run('a', ['educ', 'exper']), run('b', ['exper', 'educ'], { se: 'HC3' }))).toEqual({
      why: 'The runs have the same terms: only the SE type differs, so there is no difference to test.',
    });
  });

  test('runs under different estimators or units say so, never that only the SE type differs (P2.2)', () => {
    const terms = ['educ', 'exper'];
    const under = (kind: 'fe' | 're', unit = 'nr') => run(kind, terms, { estimator: { kind, unit }, se: 'cluster', clusterBy: unit });
    expect(difference(run('a', terms), under('fe'))).toEqual({
      why: 'The runs use different estimators (OLS and fixed effects), so no F test compares them.',
    });
    expect(difference({ ...run('a', terms), panel: { unit: 'nr', time: null } }, under('fe'))).toEqual({
      why: 'The runs use different estimators (pooled OLS and fixed effects), so no F test compares them.',
    });
    expect(difference(under('fe'), { ...run('b', terms), panel: { unit: 'nr', time: null } })).toEqual({
      why: 'The runs use different estimators (fixed effects and pooled OLS), so no F test compares them.',
    });
    expect(difference(under('re'), under('fe'))).toEqual({
      why: 'The runs use different estimators (random effects and fixed effects), so no F test compares them.',
    });
    expect(difference(under('fe'), under('fe', 'firm'))).toEqual({ why: 'The runs have different units (nr and firm), so no F test compares them.' });
  });

  test('2SLS runs with other instruments, or for another regressor, say so whatever their terms (P2.3)', () => {
    const iv = (terms: string[], instruments: string[], endogenous = 'educ') => run(instruments.join(), terms, { estimator: { kind: '2sls', endogenous, instruments } });
    const base = iv(['educ', 'exper'], ['motheduc']);
    const why = (other: string) => ({ why: `The runs use different instruments (motheduc for educ; ${other}), so no F test compares them.` });
    expect(difference(base, iv(['educ', 'exper'], ['motheduc', 'fatheduc']))).toEqual(why('motheduc, fatheduc for educ'));
    expect(difference(base, iv(['educ', 'exper', 'tenure'], ['fatheduc']))).toEqual(why('fatheduc for educ'));
    expect(difference(base, iv(['educ', 'exper'], ['motheduc'], 'exper'))).toEqual(why('motheduc for exper'));
    expect(difference(base, run('ols', ['educ', 'exper']))).toEqual({ why: 'The runs use different estimators (2SLS and OLS), so no F test compares them.' });
    const [two, turned] = [iv(['educ'], ['motheduc', 'fatheduc']), iv(['educ', 'exper'], ['fatheduc', 'motheduc'])];
    expect(difference(two, turned)).toEqual({ bigger: turned, smaller: two });
  });
});

describe('the variable of interest in a run', () => {
  const project = { pipelines: { ['b'.repeat(64)]: [] }, recipes: { ['c'.repeat(64)]: [{ id: 'sq', kind: 'square', name: 'educsq', params: {} }] } } as unknown as Project;
  const thread = (focus: VariableRef | null) => ({ estimand: { focus } }) as Thread;

  test('is named as its run’s snapshots name it', () => {
    expect(focusName(project, thread({ term: 'sq' }), run('r', ['exper', 'educsq']))).toBe('educsq');
  });

  test('is null, never a guess from the regressors, when the estimand has none or the snapshots lack it', () => {
    expect(focusName(project, thread(null), run('r', ['educ', 'exper']))).toBeNull();
    expect(focusName(project, thread({ term: 'gone' }), run('r', ['educ', 'exper']))).toBeNull();
  });
});
