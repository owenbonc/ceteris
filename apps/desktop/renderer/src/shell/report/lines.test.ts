import type { ModelSpec, Thread } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { dateAndTime } from '../../ui/format';
import { blockLine, labelLine, markingLine, modelLine, roleOf, testName } from './lines';

test('tests named as the list of models shows them', () => {
  const run = (id: string) => (id === 'r1' ? 'Run 1' : id);
  expect(testName({ kind: 'breuschPagan' }, run)).toBe('Breusch-Pagan');
  expect(testName({ kind: 'joint', terms: ['exper', 'expersq'] }, run)).toBe('joint: exper, expersq');
  expect(testName({ kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0.1 }, run)).toBe('Is educ different from 0.1?');
  const against = { runId: 'r1', spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64) };
  expect(testName({ kind: 'nested', against }, run)).toBe('difference from Run 1');
});

test('a model’s heading says what it is to a reader who has never seen the app (5.10)', () => {
  const spec = (more: Partial<ModelSpec>) => ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1', ...more }) as ModelSpec;
  const panel = { unit: 'nr', time: 'year' };
  expect(modelLine({ spec: spec({}), panel: null })).toBe('lwage on educ, exper · OLS');
  expect(modelLine({ spec: spec({ excludeRows: [4, 9] }), panel })).toBe('lwage on educ, exper · pooled OLS, 2 rows left out');
  expect(modelLine({ spec: spec({ estimator: { kind: 'fe', unit: 'nr' } }), panel })).toBe('lwage on educ, exper · fixed effects by nr');
  expect(modelLine({ spec: spec({ estimator: { kind: '2sls', endogenous: 'educ', instruments: ['nearc4'] } }), panel: null })).toBe('lwage on educ, exper · instruments: nearc4 · 2SLS');
});

describe('report lines', () => {
  test('the label as 5.10 words it', () => {
    expect(labelLine({ kind: 'pre-specified' })).toBe('Pre-specified');
    expect(labelLine({ kind: 'chosen-after', looked: 2, of: 3 })).toBe('Chosen after looking at 2 of 3 models');
  });

  test('planned or exploratory, naming the estimand that prompted it', () => {
    const name = (id: string) => (id === 'q1' ? 'What is the effect of education on wages?' : id);
    expect(markingLine({ kind: 'planned' }, name)).toBe('Planned');
    expect(markingLine({ kind: 'exploratory', after: 'q1' }, name)).toBe('Exploratory: set after seeing the result of “What is the effect of education on wages?”');
    expect(markingLine({ kind: 'exploratory', overlap: { from: 'q1', share: 0.94 } }, name)).toBe(
      'Exploratory: copied from “What is the effect of education on wages?” and asked on data that shares 94.00% of its rows with the data it came from',
    );
    expect(markingLine({ kind: 'planned', uncompared: { from: 'q1' } }, name)).toBe(
      'Planned: copied from “What is the effect of education on wages?”, and its rows couldn’t be compared with the data it came from',
    );
  });

  test('Clean blocks in words', () => {
    expect(blockLine({ id: 'b', enabled: true, kind: 'filter', params: { column: 'educ', op: '>', value: 0 } })).toBe('Filter: educ > 0');
    expect(blockLine({ id: 'b', enabled: true, kind: 'dropMissing', params: { columns: ['exper', 'tenure'] } })).toBe('Drop missing: exper, tenure');
    expect(blockLine({ id: 'b', enabled: true, kind: 'markMissing', params: { columns: ['wage'], values: [-99, 'NA'] } })).toBe('Mark as missing: -99, NA in wage');
    expect(blockLine({ id: 'b', enabled: true, kind: 'dropDuplicates', params: {} })).toBe('Drop duplicate rows');
    expect(blockLine({ id: 'b', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly_wage' } })).toBe('Rename: wage → hourly_wage');
  });

  test('each run’s role: reported, locked then changed, a robustness row of the reported model or of another', () => {
    const thread = {
      lockedRunId: 'r3',
      robustness: { r3: [{ runId: 'r2' }], r1: [{ runId: 'r4', standard: true }, { runId: 'r3' }] },
      lockLog: [
        { at: '2026-12-13T14:20:00.000Z', runId: 'r1', openCards: [] },
        { at: '2026-12-13T14:22:00.000Z', runId: null, openCards: [] },
        { at: '2026-12-13T14:31:00.000Z', runId: 'r3', openCards: [] },
      ],
    } as unknown as Thread;
    const number = (runId: string) => Number(runId.slice(1));
    expect(roleOf('r3', thread, number)).toBe('Reported model, shown above. Robustness row of Run 1');
    expect(roleOf('r1', thread, number)).toBe(`Locked ${dateAndTime('2026-12-13T14:20:00.000Z')}, then changed`);
    expect(roleOf('r2', thread, number)).toBe('Robustness row');
    expect(roleOf('r4', thread, number)).toBe('Robustness row of Run 1');
    expect(roleOf('r5', thread, number)).toBe('');
  });
});
