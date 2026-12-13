import type { CoefView, Thread } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { blockLine, holdsLine, labelLine, markingLine, roleOf, testName } from './lines';

test('tests named as the list of models shows them', () => {
  const run = (id: string) => (id === 'r1' ? 1 : 0);
  expect(testName({ kind: 'breuschPagan' }, run)).toBe('Breusch-Pagan');
  expect(testName({ kind: 'joint', terms: ['exper', 'expersq'] }, run)).toBe('joint: exper, expersq');
  expect(testName({ kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0.1 }, run)).toBe('Is educ different from 0.1?');
  const against = { runId: 'r1', spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64) };
  expect(testName({ kind: 'nested', against }, run)).toBe('difference from Run 1');
});

const shown = (estimate: number, p: number, hc3p?: number): Extract<CoefView, { state: 'shown' }> => ({
  state: 'shown',
  term: 'educ',
  estimate,
  se: 0.0074,
  classicalSe: 0.0072,
  t: 10.67,
  p,
  ci: [0.06, 0.09],
  ...(hc3p !== undefined && { hc3: { se: 0.008, t: 9.8, p: hc3p, ci: [0.06, 0.09] as [number, number] } }),
});

describe('report lines', () => {
  test('the label as 5.10 words it', () => {
    expect(labelLine({ kind: 'pre-specified' })).toBe('Pre-specified');
    expect(labelLine({ kind: 'chosen-after', looked: 2, of: 3 })).toBe('Chosen after looking at 2 of 3 models');
  });

  test('planned or exploratory, naming the estimand that prompted it', () => {
    const name = (id: string) => (id === 'q1' ? 'What is the effect of education on wages?' : id);
    expect(markingLine({ kind: 'planned' }, name)).toBe('Planned');
    expect(markingLine({ kind: 'exploratory', after: 'q1' }, name)).toBe('Exploratory: started after seeing the result of “What is the effect of education on wages?”');
    expect(markingLine({ kind: 'exploratory', overlap: { from: 'q1', share: 0.94 } }, name)).toBe(
      'Exploratory: its data shares 94.00% of its rows with the data of “What is the effect of education on wages?”',
    );
    expect(markingLine({ kind: 'planned', uncompared: { from: 'q1' } }, name)).toBe(
      'Planned: its rows couldn’t be compared with the data of “What is the effect of education on wages?”',
    );
  });

  test('the robustness summary counts rows keeping the sign and the significance at 5%, following HC3 where it shows', () => {
    const main = shown(0.08, 0.00001);
    expect(holdsLine(main, [shown(0.07, 0.001), shown(0.09, 0.2), shown(-0.01, 0.01)])).toBe('Holds in 1 of 3 alternatives: same sign, significant at 5%');
    // HC3 decides where the row carries it (rule 10): p 0.03, but 0.06 under HC3.
    expect(holdsLine(main, [shown(0.07, 0.03, 0.06)])).toBe('Holds in 0 of 1 alternative: same sign, significant at 5%');
    expect(holdsLine(shown(-0.005, 0.67), [shown(-0.004, 0.5), shown(0.002, 0.8)])).toBe('Holds in 1 of 2 alternatives: same sign, not significant at 5%');
  });

  test('a row whose result is not shown counts for nothing', () => {
    const hidden: CoefView = { state: 'hidden', term: 'educ', se: 0.0074, classicalSe: 0.0072 };
    expect(holdsLine(shown(0.08, 0.00001), [hidden])).toBe('Holds in 0 of 1 alternative: same sign, significant at 5%');
  });

  test('Clean blocks in words', () => {
    expect(blockLine({ id: 'b', enabled: true, kind: 'filter', params: { column: 'educ', op: '>', value: 0 } })).toBe('Filter: educ > 0');
    expect(blockLine({ id: 'b', enabled: true, kind: 'dropMissing', params: { columns: ['exper', 'tenure'] } })).toBe('Drop missing: exper, tenure');
    expect(blockLine({ id: 'b', enabled: true, kind: 'markMissing', params: { columns: ['wage'], values: [-99, 'NA'] } })).toBe('Mark as missing: -99, NA in wage');
    expect(blockLine({ id: 'b', enabled: true, kind: 'dropDuplicates', params: {} })).toBe('Drop duplicate rows');
    expect(blockLine({ id: 'b', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly_wage' } })).toBe('Rename: wage → hourly_wage');
  });

  test('each run’s role: reported, locked then changed, a robustness row', () => {
    const thread = {
      lockedRunId: 'r3',
      robustness: ['r2'],
      lockLog: [
        { at: '2026-12-13T14:20:00.000Z', runId: 'r1', openCards: [] },
        { at: '2026-12-13T14:22:00.000Z', runId: null, openCards: [] },
        { at: '2026-12-13T14:31:00.000Z', runId: 'r3', openCards: [] },
      ],
    } as unknown as Thread;
    const clock = (iso: string) => iso.slice(11, 16);
    expect(roleOf('r3', thread, clock)).toBe('Reported, locked 14:31');
    expect(roleOf('r1', thread, clock)).toBe('Locked 14:20, then changed');
    expect(roleOf('r2', thread, clock)).toBe('Robustness row');
    expect(roleOf('r4', thread, clock)).toBe('');
  });
});
