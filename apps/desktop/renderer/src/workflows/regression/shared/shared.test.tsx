// @vitest-environment jsdom
// The shared pieces show exactly what a masked view carries (rule 5, rule 10): a withheld number has no cell and no
// placeholder, in one run's table, in several runs side by side, and in the list of tests.
import type { CoefView, RunView, TestRequest, TestView } from '@ceteris/contracts';
import { cleanup, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TipProvider } from '../../../ui/buttons';
import { ResultsTable } from './ResultsTable';
import { TestList } from './tests';

// The store behind Teach asks the main process for the settings once.
beforeEach(() => {
  vi.stubGlobal('ceteris', {
    invoke: (channel: string) => Promise.resolve(channel === 'settings:get' ? { explanations: 'concise', tipsDone: [] } : []),
    on: () => () => undefined,
  });
});
afterEach(cleanup);

// Each hidden number written so its 4-significant-figure form can be searched for.
const HIDDEN = ['0.4321', '43.21', '0.03217', '0.3123', '0.5123', '0.6543', '0.6432', '65.43'];

const shownCoef = (term: string, estimate: number): Extract<CoefView, { state: 'shown' }> => ({
  state: 'shown',
  term,
  estimate,
  se: 0.0052,
  classicalSe: 0.0051,
  t: 5.154,
  p: 0.0001,
  ci: [0.0166, 0.037],
});

const revealed = (runId: string, focus: string): RunView => ({
  runId,
  visibility: 'revealed',
  n: 526,
  df: 522,
  rowsLost: {},
  seType: 'HC1',
  mde: 0.02,
  coefs: [
    { ...shownCoef(focus, 0.4321), t: 43.21, p: 0.03217, ci: [0.3123, 0.5123] },
    shownCoef('exper', 0.0268),
    shownCoef('const', 0.2843),
  ],
  fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f: { stat: 65.43, p: 0.00001, df: [2, 522], robust: true } },
});

const hidden = (runId: string): RunView => ({
  runId,
  visibility: 'hidden',
  n: 526,
  df: 521,
  rowsLost: { tenure: 3 },
  seType: 'HC1',
  mde: 0.02,
  coefs: [{ state: 'hidden', term: 'educ', se: 0.0074, classicalSe: 0.0072 }, shownCoef('exper', 0.0271), shownCoef('tenure', 0.0169), shownCoef('const', 0.3101)],
  fit: { state: 'hidden' },
});

/** The SE type changed after a look: the estimate and R² show, while t, p, CI and F wait (rule 10). */
const seOnly = (runId: string): RunView => ({
  runId,
  visibility: 'estimate',
  n: 526,
  df: 522,
  rowsLost: {},
  seType: 'HC3',
  mde: 0.02,
  coefs: [
    { state: 'estimate', term: 'educ', estimate: 0.0827, se: 0.0081, classicalSe: 0.0072 },
    shownCoef('exper', 0.0268),
    shownCoef('const', 0.2843),
  ],
  fit: { state: 'estimate', r2: 0.3157, adjR2: 0.3131 },
});

function page(): string {
  const parts = [document.body.textContent];
  for (const el of document.body.querySelectorAll('*')) for (const attr of el.attributes) parts.push(attr.value);
  return parts.join('\n');
}

const table = (...props: Parameters<typeof ResultsTable>) =>
  render(
    <TipProvider>
      <ResultsTable {...props[0]} />
    </TipProvider>,
  );

describe('ResultsTable, one run', () => {
  test('a hidden row has no cell at all, and the fit waits', () => {
    table({ runs: [hidden('r1')], focus: ['educ'] });
    expect(screen.queryByRole('rowheader', { name: 'educ' })).toBeNull();
    expect(page()).not.toContain('0.0074');
    expect(page()).not.toMatch(/R²|F\(/);
    expect(screen.getByRole('rowheader', { name: 'exper' })).toBeTruthy();
  });

  test('after an SE-type-only change the estimate and R² show, and t, p, CI and F are absent', () => {
    table({ runs: [seOnly('r1')], focus: ['educ'] });
    const row = screen.getByRole('row', { name: /^educ/ });
    const cells = within(row).getAllByRole('cell').map((c) => c.textContent);
    expect(cells).toEqual(['0.08270', '0.008100', '', '', '']);
    expect(page()).toContain('R² = 0.3157');
    expect(page()).not.toMatch(/F\(/);
  });

  test('a revealed run fills its rows, the F with the engine’s degrees of freedom', () => {
    table({ runs: [revealed('r1', 'educ')], focus: ['educ'] });
    for (const number of HIDDEN) expect(page()).toContain(number);
    expect(page()).toContain('F(2, 522) = 65.43');
  });
});

describe('ResultsTable, several runs', () => {
  test('a run not looked at stays masked cell by cell beside a revealed one, with the focus row pinned under each run’s own name', () => {
    const before = revealed('r1', 'schooling');
    table({ runs: [before, hidden('r2')], focus: ['schooling', 'educ'], titles: ['Run 1', 'Run 2'], classical: true });
    const focusRow = screen.getByRole('row', { name: /^schooling \/ educ/ });
    const [first, second] = within(focusRow).getAllByRole('cell');
    expect(first?.textContent).toContain('0.4321');
    expect(first?.textContent).toContain('43.21');
    expect(second?.textContent).toBe('(0.007400)classical (0.007200)');
    expect(screen.queryByRole('rowheader', { name: 'educ' })).toBeNull();
    const r2 = within(screen.getByRole('row', { name: /^R²/ })).getAllByRole('cell');
    expect(r2.map((c) => c.textContent)).toEqual(['0.6543', '']);
    const f = within(screen.getByRole('row', { name: /^F/ })).getAllByRole('cell');
    expect(f[1]?.textContent).toBe('');
    expect(within(screen.getByRole('row', { name: /^rows lost/ })).getAllByRole('cell')[1]?.textContent).toBe('tenure 3');
  });

  test('the SE-type-only state shows the estimate and R², not t, p, CI or F', () => {
    table({ runs: [hidden('r1'), seOnly('r2')], focus: ['educ', 'educ'] });
    const [, cell] = within(screen.getByRole('row', { name: /^educ/ })).getAllByRole('cell');
    expect(cell?.textContent).toBe('0.08270(0.008100)');
    expect(within(screen.getByRole('row', { name: /^R²/ })).getAllByRole('cell')[1]?.textContent).toBe('0.3157');
    expect(within(screen.getByRole('row', { name: /^F/ })).getAllByRole('cell')[1]?.textContent).toBe('');
  });

  test('the HC3 column shows beside a small-sample run, never beside a clustered one', () => {
    const small = (run: RunView): RunView => ({ ...run, coefs: run.coefs.map((c) => ({ ...c, hc3: { se: 0.0099, t: 1, p: 0.04, ci: [0.01, 0.02] } }) as CoefView) });
    const clustered: RunView = { ...revealed('r2', 'educ'), seType: 'cluster', clusterBy: 'female' };
    table({ runs: [small(revealed('r1', 'educ')), clustered], focus: ['educ', 'educ'] });
    const [first, second] = within(screen.getByRole('row', { name: /^exper/ })).getAllByRole('cell');
    expect(first?.textContent).toContain('HC3 (0.009900)');
    expect(second?.textContent).not.toContain('HC3');
  });
});

describe('TestList', () => {
  const result = (test: TestView['test'], extra: Partial<Extract<TestView, { state: 'shown' }>> = {}): TestView => ({
    state: 'shown',
    test,
    statistic: 4.2,
    df: [2, 520],
    p: 0.015,
    reading: `${test} reading.`,
    ...extra,
  });
  const nestedRequest: TestRequest = {
    kind: 'nested',
    against: { runId: 'r1', spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64) },
  };
  const all: { request: TestRequest; view: TestView }[] = [
    { request: { kind: 'reset' }, view: result('reset', { classical: { statistic: 4.1, p: 0.02 } }) },
    { request: { kind: 'breuschPagan' }, view: result('breuschPagan', { df: [3] }) },
    { request: { kind: 'white' }, view: result('white', { df: [2] }) },
    { request: { kind: 'jarqueBera' }, view: result('jarqueBera', { df: [2] }) },
    { request: { kind: 'joint', terms: ['exper', 'tenure'] }, view: result('joint') },
    { request: { kind: 'linear', combination: [{ term: 'exper', weight: 1 }], value: 0 }, view: result('linear', { df: [520] }) },
    {
      request: { kind: 'restrictions', restrictions: [{ combination: [{ term: 'exper', weight: 1 }], value: 0 }] },
      view: result('restrictions', { df: [1, 520] }),
    },
    {
      request: nestedRequest,
      view: result('nested', {
        terms: ['tenure'],
        reading: 'tenure matters at the 5 percent level. The smaller run used 526 rows and this one 523; the test uses this run’s rows.',
      }),
    },
    { request: { kind: 'joint', terms: ['educ', 'educsq'] }, view: { state: 'withheld', test: 'joint', terms: ['educ', 'educsq'] } },
  ];

  test('shows every kind the engine returns, each with its question, reading and null, and nothing of a withheld one', () => {
    render(<TestList tests={all} seLabel="HC1" />);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(8);
    expect(items.map((li) => li.querySelector('b')?.textContent)).toEqual([
      'Is the functional form right? (RESET)',
      'Is the error variance the same in every row? (Breusch-Pagan)',
      'Is the error variance the same in every row? (White)',
      'Are the errors normal? (Jarque-Bera)',
      'Do exper and tenure matter together?',
      'Is exper different from 0?',
      'Does this restriction hold?',
      'Test the difference: does tenure matter?',
    ]);
    for (const li of items) expect(li.querySelector('.formula')?.textContent).toMatch(/^H0: \S/);
    expect(items[1]?.textContent).toContain('Var(u | x₁, …, xₖ) = Var(u)');
    expect(items[1]?.textContent).toContain('LM(3) = 4.200');
    expect(items[0]?.textContent).toContain('HC1 F(2, 520)');
    expect(items[7]?.textContent).toContain('The smaller run used 526 rows');
    expect(items[7]?.querySelector('.formula')?.textContent).toBe('H0: βtenure = 0');
    expect(page()).not.toContain('educsq');
  });
});
