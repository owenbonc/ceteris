// @vitest-environment jsdom
// The shared pieces show exactly what a masked view carries (rule 5, rule 10): a withheld number leaves its cell empty,
// with no placeholder, in one run's table, in several runs side by side, and in the list of tests.
import type { CoefView, Estimator, Run, RunView, SeType, TestRequest, TestView } from '@ceteris/contracts';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { TipProvider } from '../../../ui/buttons';
import { expectOff } from '../../../ui/tips.testing';
import { Helpers, type HelperItem } from './helpers';
import { noSeReasons } from './noSe';
import { CoefTable, ResultsTable, testsUnderWideTable, type Column, type ResultsTableProps, type RowGroups } from './ResultsTable';
import { Division } from './Stages';
import { TestBuilder, TestList } from './tests';

// The store behind Teach asks the main process for the settings once.
beforeEach(() => {
  // jsdom has no layout to scroll.
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('ceteris', {
    invoke: (channel: string) => Promise.resolve(channel === 'settings:get' ? { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} } : []),
    on: () => () => undefined,
  });
});
afterEach(cleanup);

// Each hidden number as it shows (section 10), so it can be searched for: estimate, t, p, interval, R², adjusted R², F.
const HIDDEN = ['0.432', '43.21', '0.032', '0.312', '0.512', '0.6543', '0.6432', '65.43'];

const shownCoef = (term: string, estimate: number): Extract<CoefView, { state: 'shown' }> => ({
  state: 'shown',
  term,
  estimate,
  se: 0.0052,
  classicalSe: 0.0051,
  t: 5.154,
  p: 0.0001,
  ci: [0.0166, 0.037],
  ownSignificant: true,
  conclusion: { significant: true, borderline: false },
});

const revealed = (runId: string, focus: string): RunView => ({
  runId,
  visibility: 'revealed',
  estimator: 'ols',
  n: 526,
  df: 522,
  rowsLost: {},
  binary: [],
  seType: 'HC1',
  mde: { value: 0.02, se: 0.0074, unit: 'level' },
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
  estimator: 'ols',
  n: 526,
  df: 521,
  rowsLost: { tenure: 3 },
  binary: [],
  seType: 'HC1',
  mde: { value: 0.02, se: 0.0074, unit: 'level' },
  coefs: [{ state: 'hidden', term: 'educ', se: 0.0074, classicalSe: 0.0072 }, shownCoef('exper', 0.0271), shownCoef('tenure', 0.0169), shownCoef('const', 0.3101)],
  fit: { state: 'hidden' },
});

/** The SE type changed after a look: the estimate and R² show, while t, p, CI and F wait (rule 10). */
const seOnly = (runId: string): RunView => ({
  runId,
  visibility: 'estimate',
  estimator: 'ols',
  n: 526,
  df: 522,
  rowsLost: {},
  binary: [],
  seType: 'HC3',
  mde: { value: 0.02, se: 0.0074, unit: 'level' },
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

/** Each row's cells' text, headings included. */
const rowsOf = (root: HTMLElement) =>
  within(root)
    .getAllByRole('row')
    .map((r) => [...(r as HTMLTableRowElement).cells].map((c) => c.textContent));

/** The fit block's label and value pairs. */
const fit = () => Object.fromEntries([...document.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]));

/** A run asked for as its view says, unit being its panel's column, and groups what its clustered SEs group by: that column, or another. */
const runOf = ({ runId, estimator: kind, seType }: RunView, { unit = 'nr', groups = 'units', pooled = false }: { unit?: string; groups?: RowGroups; pooled?: boolean } = {}): Run => {
  const estimator: Estimator = kind === 'ols' ? { kind } : kind === '2sls' ? { kind, endogenous: 'educ', instruments: ['motheduc'] } : { kind, unit };
  const byUnit = seType === 'cluster' && groups === 'units';
  const se = seType === 'cluster' ? { se: seType, clusterBy: byUnit ? unit : 'another column' } : { se: seType };
  const spec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator, ...se };
  return { id: runId, threadId: 't1', createdAt: '2026-01-01T00:00:00Z', spec, pipelineHash: 'p', recipeHash: 'r', panel: pooled || byUnit || 'unit' in estimator ? { unit, time: null } : null, columnRecipes: {}, tests: [] };
};

/** A run under these SEs. */
const under = (seType: SeType, groups?: RowGroups) => runOf({ ...revealed('r1', 'educ'), seType }, { groups });

type Shown = Omit<ResultsTableProps, 'columns'> & { runs: RunView[]; focus: Column['focus'][]; units?: string[]; groups?: RowGroups[]; pooled?: boolean[]; titles?: string[] };
const table = ({ runs, focus, units, groups, pooled, titles, ...props }: Shown) =>
  render(
    <TipProvider>
      <ResultsTable columns={runs.map((view, i) => ({ run: runOf(view, { unit: units?.[i], groups: groups?.[i], pooled: pooled?.[i] }), view, focus: focus[i] ?? null, title: titles?.[i] }))} {...props} />
    </TipProvider>,
  );

describe('ResultsTable, one run', () => {
  test.each([
    [39, 'units', 'Only 39 units: clustered SEs tend to be too small with under 40.'],
    [2, 'clusters', 'Only 2 clusters: clustered SEs tend to be too small with under 40.'],
    [40, 'units', undefined],
    [undefined, 'units', undefined],
  ] as const)('a model of %s clusters warns beside the reason for its SEs under 40, and only then (P2-6)', (clusters, groups, warning) => {
    table({ runs: [{ ...revealed('r1', 'educ'), seType: 'cluster', clusterBy: 'nr', clusters }], focus: ['educ'], groups: [groups] });
    expect(document.querySelector('.res-sample .res-few')?.textContent).toBe(warning);
  });

  test('an overall F the data can’t give says why in its place, the HC3 one’s beside the F’s that are there', () => {
    const why = 'There is no overall F: too little variation.';
    const none = { kind: 'too-little-variation' as const, unavailable: why };
    const run = revealed('r1', 'educ');
    const { unmount } = table({ runs: [{ ...run, fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f: none } }], focus: ['educ'] });
    expect(screen.queryAllByText(why)).toHaveLength(1);
    expect(Object.keys(fit())).toEqual(['Number of obs', 'Residual df', 'R-squared', 'Adj R-squared']);
    unmount();
    const f = { stat: 70.1, p: 0.00001, df: [2, 522] as [number, number], robust: true, classical: { statistic: 71.3, df: [2, 522], p: 0.00001 }, hc3: none };
    table({ runs: [{ ...run, fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f } }], focus: ['educ'] });
    expect(screen.queryAllByText(why)).toHaveLength(1);
    expect(screen.getAllByRole('columnheader').slice(-2).map((h) => h.textContent)).toEqual(['HC1', 'classical']);
  });

  test('a fixed effects model’s F stands in its Fit group, under its own SEs alone', () => {
    const f = { stat: 46.59, p: 0.00001, df: [10, 544] as [number, number], robust: true, classical: { statistic: 83.85, df: [10, 3805], p: 0.00001 } };
    const panel = { units: 545, rowsPerUnit: [8, 8, 8] as [number, number, number], belowMost: 0 };
    table({ runs: [{ ...revealed('r1', 'educ'), estimator: 'fe', seType: 'cluster', clusterBy: 'nr', panel, fit: { state: 'shown', r2: 0.1806, f, panel: { unitShare: 0.5547 } } } as RunView], focus: ['educ'], units: ['nr'] });
    const group = screen.getByRole('group', { name: 'Fit' });
    expect([...group.querySelectorAll('dl > div')].map((d) => d.textContent)).toEqual(['R-squared (within)0.1806', 'Error variance from units0.5547', 'F(10, 544)46.59', 'Prob > F< 0.001']);
    expect(document.body.textContent).not.toContain('83.85');
    expect(screen.getByRole('group', { name: 'Sample' }).textContent).not.toContain('units with fewer');
  });

  test('an unbalanced panel’s Sample group counts the units with fewer rows than the most', () => {
    const panel = { units: 545, rowsPerUnit: [3, 7.4403, 8] as [number, number, number], belowMost: 1112, singletons: 0, absorbed: 545 };
    table({ runs: [{ ...revealed('r1', 'educ'), estimator: 'fe', seType: 'cluster', clusterBy: 'nr', panel }], focus: ['educ'], units: ['nr'] });
    expect([...screen.getByRole('group', { name: 'Sample' }).querySelectorAll('dl > div')].map((d) => d.textContent)).toContain('units with fewer than 81,112');
  });

  test('a panel model’s t tests count its units, or its clusters where the SEs cluster above them', () => {
    const panel = { units: 545, rowsPerUnit: [8, 8, 8] as [number, number, number], belowMost: 0, singletons: 0 };
    const label = (run: Partial<RunView>, groups: 'units' | 'clusters' = 'units') => {
      cleanup();
      table({ runs: [{ ...revealed('r1', 'educ'), estimator: 'fe', panel, ...run }], focus: ['educ'], units: ['nr'], groups: [groups] });
      return screen.getByRole('group', { name: 'Sample' }).querySelector('dl > div:last-child')?.textContent;
    };
    expect(label({ seType: 'cluster', clusterBy: 'nr' })).toMatch(/^Units − 1 \(df for t\)/);
    expect(label({ seType: 'cluster', clusterBy: 'region' }, 'clusters')).toMatch(/^Clusters − 1 \(df for t\)/);
    expect(label({ seType: 'classical' })).toMatch(/^Residual df/);
    expect(label({ seType: 'classical', estimator: 're' })).toMatch(/^Units − 1 \(df for t\)/);
  });

  test('a pooled model’s t tests count units where its SEs cluster by the panel’s unit, as its warning does (P2.2)', () => {
    const run: RunView = { ...revealed('r1', 'educ'), estimator: 'ols', seType: 'cluster', clusterBy: 'nr', clusters: 25 };
    const said = (groups: 'units' | 'clusters') => {
      cleanup();
      table({ runs: [run], focus: ['educ'], groups: [groups] });
      return [Object.keys(fit()).filter((name) => name.endsWith('(df for t)')), document.querySelector('.res-few')?.textContent];
    };
    expect(said('units')).toEqual([['Units − 1 (df for t)'], 'Only 25 units: clustered SEs tend to be too small with under 40.']);
    expect(said('clusters')).toEqual([['Clusters − 1 (df for t)'], 'Only 25 clusters: clustered SEs tend to be too small with under 40.']);
  });

  // The bridge's views have no field for a hidden number; these carry one anyway, so the table is shown to render by state.
  const smuggled = { estimate: 0.4321, t: 43.21, p: 0.03217, ci: [0.3123, 0.5123] };
  const builtHidden = (): RunView => {
    const run = hidden('r1');
    return {
      ...run,
      coefs: [
        { ...run.coefs[0], ...smuggled } as CoefView,
        run.coefs[1] as CoefView,
        { state: 'hidden', term: 'educsq', se: 0.00041, classicalSe: 0.0004, ...smuggled },
        ...run.coefs.slice(2),
      ],
    };
  };
  const cellsOf = (term: string) =>
    within(screen.getByRole('row', { name: new RegExp(`^${term} `) }))
      .getAllByRole('cell')
      .map((c) => c.textContent);
  const waits = (term: string) => {
    const id = screen.getByRole('row', { name: new RegExp(`^${term} `) }).getAttribute('aria-describedby') ?? '';
    return document.getElementById(id)?.textContent;
  };

  test('before the look the variable of interest’s row is pinned with its standard error, and nothing of its estimate, t, p or CI is in the page', () => {
    table({ runs: [builtHidden()], focus: ['educ'] });
    const head = screen.getAllByRole('rowgroup')[0];
    expect(within(head as HTMLElement).getByRole('rowheader', { name: 'educ' })).toBeTruthy();
    // In the empty estimate cell's place, a quiet note with the lock rule's info link (5.5); other hidden rows stay empty.
    expect(cellsOf('educ')).toEqual(['shows at the lock', '0.007', '', '', '', '']);
    expect(within(screen.getByRole('row', { name: /^educ / })).getByRole('button', { name: 'Why: Why the result waits for the lock' })).toBeTruthy();
    expect(waits('educ')).toBe('shown when you lock the model');
    // A term built from it says the same in words, without a second info link (5.5).
    expect(cellsOf('educsq')).toEqual(['shows at the lock', '0.00041', '', '', '', '']);
    expect(within(screen.getByRole('row', { name: /^educsq / })).queryByRole('button')).toBeNull();
    expect(waits('educsq')).toBe('shown when you lock the model');
    // A copy carries every digit of what is shown, and only that: the SEs, never a hidden cell.
    for (const term of ['educ', 'educsq'])
      expect([...screen.getByRole('row', { name: new RegExp(`^${term} `) }).querySelectorAll('[data-exact]')].map((el) => el.closest('td')?.cellIndex)).toEqual([2]);
    expect(document.querySelector('.res-focus [data-exact]')?.getAttribute('data-exact')).toBe('0.0074');
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['educ', 'exper', 'educsq', 'tenure', 'constant']);
    for (const number of HIDDEN) expect(page()).not.toContain(number);
    expect(page()).not.toMatch(/R-squared|F\(|Prob/);
    expect(fit()).toEqual({ 'Number of obs': '526', 'Residual df': '521' });
    expect(waits('exper')).toBeUndefined();
  });

  test('after an SE-type-only change the estimate and R² show, and t, p, CI and F are absent', () => {
    const run = seOnly('r1');
    table({ runs: [{ ...run, coefs: [{ ...smuggled, ...run.coefs[0] } as CoefView, ...run.coefs.slice(1)] }], focus: ['educ'] });
    expect(cellsOf('educ')).toEqual(['0.083', '0.008', '', '', '', '']);
    expect(page()).not.toContain('shows at the lock');
    for (const number of ['43.21', '0.032', '0.312', '0.512']) expect(page()).not.toContain(number);
    expect(waits('educ')).toBe('shown when you lock the model');
    expect(fit()).toEqual({ 'Number of obs': '526', 'Residual df': '522', 'R-squared': '0.3157', 'Adj R-squared': '0.3131' });
    expect(page()).not.toMatch(/F\(|Prob/);
  });

  test('a revealed run fills its rows, the F with the engine’s degrees of freedom', () => {
    table({ runs: [revealed('r1', 'educ')], focus: ['educ'] });
    expect(cellsOf('educ')).toEqual(['0.432', '0.005', '43.21', '0.032', '0.312', '0.512']);
    expect([...screen.getByRole('row', { name: /^educ / }).querySelectorAll('[data-exact]')].map((el) => el.getAttribute('data-exact'))).toEqual([
      '0.4321',
      '0.0052',
      '43.21',
      '0.03217',
      '0.3123',
      '0.5123',
    ]);
    expect(screen.getByRole('columnheader', { name: '[95% conf. interval]' }).getAttribute('colspan')).toBe('2');
    for (const number of HIDDEN) expect(page()).toContain(number);
    expect(fit()).toEqual({
      'Number of obs': '526',
      'Residual df': '522',
      'R-squared': '0.6543',
      'Adj R-squared': '0.6432',
      'F(2, 522)': '65.43',
      'Prob > F': '< 0.001',
    });
    expect(page()).not.toContain('shown when you lock the model');
    expect(page()).not.toContain('shows at the lock');
  });

  test.each([
    ['HC1', ['SE (HC1)', 'SE (classical)']],
    ['classical', ['SE (classical)']],
  ] as const)('rule 10: with classical SEs asked for, a %s model shows them once', (seType, heads) => {
    table({ runs: [{ ...revealed('r1', 'educ'), seType }], focus: ['educ'], classical: true });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent).filter((head) => head.startsWith('SE'))).toEqual(heads);
  });

  test('with several SE types, F and Prob > F take a column per type; the small-sample interval names HC3', () => {
    const run = revealed('r1', 'educ');
    const small: RunView = {
      ...run,
      coefs: run.coefs.map((c) => ({ ...c, hc3: { se: 0.0099, t: 1, p: 0.04, ci: [0.01, 0.02] } }) as CoefView),
      fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f: { stat: 65.43, p: 0.00001, df: [2, 522], robust: true, hc3: { statistic: 61.2, df: [2, 522], p: 0.0002 }, classical: { statistic: 70.1, df: [2, 522], p: 0.00001 } } },
    };
    table({ runs: [small], focus: ['educ'] });
    expect(screen.getByRole('columnheader', { name: '[95% conf. interval, HC3]' })).toBeTruthy();
    expect(cellsOf('educ').slice(-2)).toEqual(['0.010', '0.020']);
    expect(screen.getAllByRole('columnheader').slice(-3).map((h) => h.textContent)).toEqual(['HC1', 'HC3', 'classical']);
    expect(cellsOf('F\\(2, 522\\)')).toEqual(['65.43', '61.20', '70.10']);
    expect(cellsOf('Prob > F')).toEqual(['< 0.001', '< 0.001', '< 0.001']);
    expect(fit()['F(2, 522)']).toBeUndefined();
    expect(screen.queryByText('Degrees of freedom')).toBeNull();
  });

  test('a clustered model’s F and the classical one have their own degrees of freedom', () => {
    const f = { stat: 28.78, p: 0.00001, df: [3, 59] as [number, number], robust: true, classical: { statistic: 31.94, df: [3, 272], p: 0.00001 } };
    table({ runs: [{ ...revealed('r1', 'educ'), seType: 'cluster', clusterBy: 'firm', fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f } }], focus: ['educ'], groups: ['clusters'] });
    expect(cellsOf('F')).toEqual(['28.78', '31.94']);
    expect(cellsOf('Degrees of freedom')).toEqual(['3, 59', '3, 272']);
    expect(Object.keys(fit())).toContain('Clusters − 1 (df for t)');
    expect(Object.keys(fit())).not.toContain('Residual df');
    expect(cellsOf('Prob > F')).toEqual(['< 0.001', '< 0.001']);
  });

  test.each([
    ['classical', ['classical', 'HC3']],
    ['HC3', ['HC3', 'classical']],
  ] as const)('rule 10: beside a %s model the F block lists no SE type twice', (seType, heads) => {
    const run = revealed('r1', 'educ');
    const f = { stat: 65.43, p: 0.00001, df: [2, 522] as [number, number], robust: seType !== 'classical', hc3: { statistic: 61.2, df: [2, 522], p: 0.0002 }, classical: { statistic: 70.1, df: [2, 522], p: 0.00001 } };
    table({ runs: [{ ...run, seType, fit: { state: 'shown', r2: 0.6543, adjR2: 0.6432, f } }], focus: ['educ'] });
    expect(within(document.querySelector<HTMLElement>('.res-ftable') ?? document.body).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(heads);
  });
});

/** What a screen reader hears with a cell beside its text: the reason it is described by. */
const heard = (cell: Element | null | undefined) => document.getElementById(cell?.getAttribute('aria-describedby') ?? '')?.textContent;

describe('a standard error the data can’t give (section 8)', () => {
  const why = 'The outcome doesn’t vary in the rows that decide it.';
  const mark = 'can’t be given';
  const none = { unavailable: why };
  const small = { se: 0.0099, t: 1.5, p: 0.04, ci: [0.01, 0.02] as [number, number] };
  const noSe = (term: string, change: Partial<Extract<CoefView, { state: 'shown'; unavailable: string }>> = {}): CoefView => ({ state: 'shown', term, estimate: 0.0268, classicalSe: 0.0051, ...none, ...change });
  const with3 = (coef: CoefView, hc3: typeof small | typeof none = small) => ({ ...coef, hc3 }) as CoefView;
  const run = (coefs: CoefView[], change: Partial<RunView> = {}): RunView => ({ ...revealed('r1', 'educ'), coefs, ...change });
  const cellsOf = (term: string) => within(screen.getByRole('row', { name: new RegExp(`^${term} `) })).getAllByRole('cell').map((c) => c.textContent);

  test('the model’s column: the estimate stays, the SE is marked, t, p and the interval are empty, and the reason names its terms once', () => {
    table({ runs: [run([shownCoef('educ', 0.4321), noSe('d1'), noSe('const')])], focus: ['educ'] });
    expect(cellsOf('d1')).toEqual(['0.027', mark, '', '', '', '']);
    expect(cellsOf('educ')).toEqual(['0.432', '0.005', '5.15', '< 0.001', '0.017', '0.037']);
    expect(screen.getAllByText(`d1 and constant: ${why}`)).toHaveLength(1);
    // A copy carries the estimate alone at every digit.
    expect([...screen.getByRole('row', { name: /^d1 / }).querySelectorAll('[data-exact]')].map((el) => el.getAttribute('data-exact'))).toEqual(['0.0268']);
  });

  test('each column on its own: HC3’s, the model’s beside HC3’s, and the classical one', () => {
    const hc3None: CoefView = { state: 'shown', term: 'exper', estimate: 0.0268, se: 0.0052, classicalSe: 0.0051, t: 5.154, p: 0.0001, ci: [0.0166, 0.037], ownSignificant: true, hc3: none };
    const coefs = [with3(shownCoef('educ', 0.4321)), hc3None, with3(noSe('d1')), { ...with3(shownCoef('d2', 0.0268)), classicalSe: none } as CoefView];
    table({ runs: [run(coefs)], focus: ['educ'], classical: true });
    // Estimate, SE (HC1), SE (HC3), SE (classical), p (HC1), p (HC3), the HC3 interval.
    expect(cellsOf('exper')).toEqual(['0.027', '0.005', mark, '0.005', '< 0.001', '', '', '']);
    expect(cellsOf('d1')).toEqual(['0.027', mark, '0.010', '0.005', '', '0.040', '0.010', '0.020']);
    expect(cellsOf('d2')).toEqual(['0.027', '0.005', '0.010', mark, '< 0.001', '0.040', '0.010', '0.020']);
    expect(screen.getAllByText(new RegExp(why)).map((p) => p.textContent)).toEqual([`exper, d1 and d2: ${why}`]);
    cleanup();
    // The classical column hidden, its reason goes with it.
    table({ runs: [run([{ ...shownCoef('educ', 0.4321), classicalSe: none }])], focus: ['educ'] });
    expect(page()).not.toContain(why);
  });

  test('rule 10: an HC3 model has one HC3 column, though the engine gives HC3 beside its own SE too', () => {
    table({ runs: [run([with3(shownCoef('educ', 0.4321)), with3(noSe('d1'), none)], { seType: 'HC3' })], focus: ['educ'] });
    expect(cellsOf('educ')).toEqual(['0.432', '0.005', '5.15', '< 0.001', '0.017', '0.037']);
    expect(cellsOf('d1')).toEqual(['0.027', mark, '', '', '', '']);
  });

  test('before the lock the variable of interest’s SE cell is marked and its reason shows, with nothing else of its result', () => {
    const coefs: CoefView[] = [{ state: 'hidden', term: 'educ', ...none, classicalSe: 0.0072 }, shownCoef('exper', 0.0271)];
    table({ runs: [{ ...hidden('r1'), coefs }], focus: ['educ'] });
    expect(cellsOf('educ')).toEqual(['shows at the lock', mark, '', '', '', '']);
    expect(screen.getAllByText(`educ: ${why}`)).toHaveLength(1);
    expect(screen.getByRole('row', { name: /^educ / }).querySelector('[data-exact]')).toBeNull();
  });

  test('the box a wide table scrolls in has a name for the keyboard’s focus', () => {
    table({ runs: [revealed('a', 'educ')], focus: ['educ'] });
    expect(screen.getByRole('group', { name: 'Results table' }).querySelector('table')).not.toBeNull();
  });

  test('in Compare a cell says its SE can’t be given, under the estimate or, before the look, alone', () => {
    const before: CoefView = { state: 'hidden', term: 'educ', ...none, classicalSe: 0.0072 };
    table({ runs: [run([noSe('educ')]), { ...hidden('r2'), coefs: [before] }], focus: ['educ', 'educ'] });
    expect(within(screen.getByRole('row', { name: /^educ/ })).getAllByRole('cell').map((c) => c.textContent)).toEqual([`0.027(${mark})`, `(${mark})`]);
  });

  test('worst case: 40 terms with no SE in any column share one very long reason, printed once with the first names and a count', () => {
    const long = `${'The outcome doesn’t vary in the rows that decide this coefficient, '.repeat(20)}so there is no standard error.`;
    const all = Array.from({ length: 40 }, (_, i) => noSe(`x${String(i + 1)}`, { unavailable: long, classicalSe: { unavailable: long }, hc3: { unavailable: long } }));
    table({ runs: [run(all, { mde: { unavailable: long } })], focus: ['x1'], classical: true });
    expect(screen.getAllByText(new RegExp('so there is no standard error')).map((p) => p.textContent)).toEqual([`x1, x2, x3 and 37 more: ${long}`]);
    expect(screen.getAllByText(mark)).toHaveLength(120);
    for (const x of ['x1', 'x40']) expect(cellsOf(x)).toEqual(['0.027', mark, mark, mark, '', '', '', '']);
    expect(page()).not.toMatch(/undefined|NaN/);
  });

  test('two reasons print two lines, each with its own terms', () => {
    const other = 'This term is almost an exact combination of the others.';
    table({ runs: [run([noSe('d1'), noSe('d2', { unavailable: other }), noSe('d3')])], focus: [null] });
    expect([...document.querySelectorAll('.no-se > p')].map((p) => p.textContent)).toEqual([`d1 and d3: ${why}`, `d2: ${other}`]);
  });

  test('a screen reader hears a marked cell with its own column’s reason, and no other cell with any', () => {
    const [own, hc3, classical] = ['There is no HC1 SE.', 'There is no HC3 SE.', 'There is no classical SE.'].map((unavailable) => ({ unavailable })) as [typeof none, typeof none, typeof none];
    table({ runs: [run([with3(shownCoef('educ', 0.4321)), noSe('d1', { ...own, hc3, classicalSe: classical })])], focus: ['educ'], classical: true });
    const heardIn = (term: string) => within(screen.getByRole('row', { name: new RegExp(`^${term} `) })).getAllByRole('cell').map(heard);
    expect(heardIn('d1')).toEqual([undefined, 'd1: There is no HC1 SE.', 'd1: There is no HC3 SE.', 'd1: There is no classical SE.', undefined, undefined, undefined, undefined]);
    expect(heardIn('educ')).toEqual(Array(8).fill(undefined));
  });

  test('rule 10: asked for the classical SEs, a classical model shows its one SE column, and its reason once', () => {
    table({ runs: [run([shownCoef('educ', 0.4321), noSe('d1', { classicalSe: { unavailable: 'The same, in other words.' } })], { seType: 'classical' })], focus: ['educ'], classical: true });
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Term', 'Estimate', 'SE (classical)', 't', 'p', '[95% conf. interval]']);
    expect([...document.querySelectorAll('.no-se > p')].map((p) => p.textContent)).toEqual([`d1: ${why}`]);
  });
});

describe('ResultsTable, several runs', () => {
  const cells = (row: RegExp) => within(screen.getByRole('row', { name: row })).getAllByRole('cell').map((c) => c.textContent);

  test('etable’s shape: the estimate over its SE in parentheses, the variable of interest first, the constant last, then Observations, R-squared and SE type', () => {
    table({ runs: [revealed('r1', 'educ'), revealed('r2', 'educ')], focus: ['educ', 'educ'], titles: ['Run 1', 'Run 2'] });
    expect(screen.getAllByRole('rowheader').map((h) => h.textContent)).toEqual(['educ', 'exper', 'constant', 'Observations', 'R-squared', 'SE type']);
    expect(cells(/^educ/)).toEqual(['0.432(0.005)', '0.432(0.005)']);
    expect(cells(/^Observations/)).toEqual(['526', '526']);
    expect(cells(/^SE type/)).toEqual(['HC1', 'HC1']);
    // Nothing but the estimate and its SE: each run's own table has its t, p and interval.
    for (const number of ['43.21', '0.032', '0.312', '0.512', '65.43']) expect(document.querySelector('table')?.textContent).not.toContain(number);
  });

  test('an OLS run beside a 2SLS one: a row says which is which', () => {
    table({ runs: [revealed('r1', 'educ'), { ...revealed('r2', 'educ'), estimator: '2sls' }], focus: ['educ', 'educ'], titles: ['Run 1', 'Run 2'] });
    expect(cells(/^Estimator/)).toEqual(['OLS', '2SLS']);
    cleanup();
    table({ runs: [revealed('r1', 'educ'), { ...revealed('r2', 'educ'), estimator: '2sls' }], focus: ['educ', 'educ'], pooled: [true, false], titles: ['Run 1', 'Run 2'] });
    expect(cells(/^Estimator/)).toEqual(['Pooled OLS', '2SLS']);
  });

  test('a panel run’s within R-squared stands in its own row alone, never in the plain one beside OLS’s, nor OLS’s in the within row (P2.2)', () => {
    const panel = { units: 545, rowsPerUnit: [8, 8, 8] as [number, number, number], belowMost: 0, singletons: 0 };
    const f = { stat: 46.59, p: 0.00001, df: [10, 544] as [number, number], robust: true };
    const fe: RunView = { ...revealed('r2', 'educ'), estimator: 'fe', panel, fit: { state: 'shown', r2: 0.1806, f, panel: { unitShare: 0.5547 } } };
    const re: RunView = { ...fe, runId: 'r3', estimator: 're', fit: { state: 'shown', r2: 0.1828, f, panel: { unitShare: 0.4694, r2: { within: 0.1799, between: 0.186, overall: 0.1828 } } } };
    table({ runs: [revealed('r1', 'educ'), fe, re], focus: ['educ', 'educ', 'educ'] });
    const named = (name: string) => within(screen.getByRole('rowheader', { name }).closest('tr') as HTMLElement).getAllByRole('cell').map((c) => c.textContent);
    expect(named('R-squared')).toEqual(['0.6543', '', '']);
    expect(named('R-squared (within)')).toEqual(['', '0.1806', '0.1799']);
  });

  test('a run not looked at stays masked cell by cell beside a revealed one, with no placeholder and no digits to copy', () => {
    table({ runs: [revealed('r1', 'schooling'), hidden('r2')], focus: ['schooling', 'educ'], titles: ['Run 1', 'Run 2'], classical: true });
    expect(cells(/^schooling \/ educ/)).toEqual(['0.432(0.005)', '(0.007)']);
    expect(screen.queryByRole('rowheader', { name: 'educ' })).toBeNull();
    expect(cells(/^R-squared/)).toEqual(['0.6543', '']);
    const r2 = within(screen.getByRole('row', { name: /^R-squared/ })).getAllByRole('cell')[1];
    expect(r2?.innerHTML).toBe('');
    const [, masked] = within(screen.getByRole('row', { name: /^schooling \/ educ/ })).getAllByRole('cell');
    expect([...(masked?.querySelectorAll('[data-exact]') ?? [])].map((el) => el.getAttribute('data-exact'))).toEqual(['0.0074']);
    expect(masked?.children).toHaveLength(1);
  });

  test('the SE-type-only state shows the estimate and R-squared', () => {
    table({ runs: [hidden('r1'), seOnly('r2')], focus: ['educ', 'educ'] });
    expect(cells(/^educ/)).toEqual(['(0.007)', '0.083(0.008)']);
    expect(cells(/^R-squared/)).toEqual(['', '0.3157']);
    expect(cells(/^SE type/)).toEqual(['HC1', 'HC3']);
  });

  test('a clustered run names its column in the SE type row', () => {
    table({ runs: [revealed('r1', 'educ'), { ...revealed('r2', 'educ'), seType: 'cluster', clusterBy: 'female' }], focus: ['educ', 'educ'] });
    expect(cells(/^SE type/)).toEqual(['HC1', 'clustered by female']);
  });

  test('a clustered run of under 40 units or clusters gives their number there, and one line under the table warns of them all (P2-6)', () => {
    const clustered = (id: string, clusters: number): RunView => ({ ...revealed(id, 'educ'), seType: 'cluster', clusterBy: 'nr', clusters });
    const show = (runs: RunView[], groups: RowGroups[]) => table({ runs, groups, focus: runs.map(() => 'educ') });
    show([revealed('r1', 'educ'), clustered('r2', 39), clustered('r3', 40), clustered('r4', 8)], ['clusters', 'units', 'units', 'clusters']);
    expect(cells(/^SE type/)).toEqual(['HC1', 'clustered by nr only 39 units', 'clustered by nr', 'clustered by nr only 8 clusters']);
    expect(screen.getByText('Clustered SEs tend to be too small with under 40 units or clusters.')).toBeTruthy();
    cleanup();
    show([clustered('r2', 39), clustered('r3', 40)], ['units', 'clusters']);
    expect(screen.getByText('Clustered SEs tend to be too small with under 40 units.')).toBeTruthy();
    cleanup();
    show([revealed('r1', 'educ'), clustered('r3', 40)], ['clusters', 'units']);
    expect(document.body.textContent).not.toContain('too small');
  });
});

describe('Division (P2.3)', () => {
  const only = [{ ...shownCoef('fatheduc', 0.2684) }];
  const f = { stat: 88.84, p: 0.00001, df: [1, 426] as [number, number], classical: { statistic: 88.84, df: [1, 426], p: 0.00001 } };
  const iv = (educ: CoefView): RunView => ({
    ...revealed('r1', 'educ'),
    estimator: '2sls',
    coefs: [educ],
    firstStage: { coefs: only, f, partialR2: 0.17, weak: false },
    reducedForm: { coefs: [{ ...shownCoef('fatheduc', 0.0159) }], f },
  });
  const said = (educ: CoefView) => {
    cleanup();
    render(<Division run={iv(educ)} endogenous="educ" instruments={['fatheduc']} precision="display" />);
    return document.body.textContent;
  };

  test('says the estimate as the reduced form over the first stage only where the estimate shows, even handed a reduced form before the look (rule 5)', () => {
    expect(said(shownCoef('educ', 0.0592))).toContain('0.016 ÷ 0.268 = 0.059');
    const errors = { term: 'educ', se: 0.0351, classicalSe: 0.0351 };
    expect(said({ state: 'hidden', ...errors })).toBe('');
    expect(said({ state: 'estimate', ...errors, estimate: 0.0592 })).toBe('');
  });
});

describe('the run a column holds beside its view (rule 5)', () => {
  const masked = hidden('r2');
  // Looked at, tested and noted, with a revealed view's every number under the names the view has them by.
  const { visibility, coefs, fit, mde } = revealed('r2', 'educ');
  const loaded = { ...runOf(masked), lookedAt: '2026-01-02T00:00:00Z', note: '0.432', tests: [{ kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 43.21 }], visibility, coefs, fit, mde } as Run;
  const drawn = (columns: Column[], props: Omit<ResultsTableProps, 'columns'> = {}) => {
    cleanup();
    render(<TipProvider><ResultsTable columns={columns} {...props} /></TipProvider>);
    return [document.body.textContent, ...[...document.querySelectorAll('[data-exact]')].map((el) => el.getAttribute('data-exact'))];
  };

  test.each(['display', 'full', 'exact'] as const)('a masked column alone shows nothing its view withholds, whatever its run holds (%s)', (precision) => {
    const column = (run: Run): Column => ({ run, view: masked, focus: 'educ' });
    const shown = drawn([column(loaded)], { precision, classical: true });
    for (const number of HIDDEN) expect(page()).not.toContain(number);
    expect(page()).not.toMatch(/R-squared|F\(|Prob/);
    expect(shown).toEqual(drawn([column(runOf(masked))], { precision, classical: true }));
  });

  test('nor does one beside a revealed run', () => {
    const beside: Column = { run: runOf(revealed('r1', 'other')), view: { ...revealed('r1', 'other'), coefs: [shownCoef('other', 0.1)], fit: { state: 'shown', r2: 0.1, f: { stat: 1, p: 0.5, df: [2, 522], robust: true } } }, focus: 'other', title: 'Run 1' };
    const column = (run: Run): Column => ({ run, view: masked, focus: 'educ', title: 'Run 2' });
    const shown = drawn([beside, column(loaded)]);
    for (const number of HIDDEN) expect(page()).not.toContain(number);
    expect(within(screen.getByRole('row', { name: /^other \/ educ/ })).getAllByRole('cell').map((c) => c.textContent)).toEqual(['0.100(0.005)', '(0.007)']);
    expect(shown).toEqual(drawn([beside, column(runOf(masked))]));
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
    conclusion: { significant: true, borderline: false },
    ...extra,
  });
  const nestedRequest: TestRequest = {
    kind: 'nested',
    against: { runId: 'r1', spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'HC1' }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64) },
  };
  const all: { request: TestRequest; view: TestView }[] = [
    { request: { kind: 'reset' }, view: result('reset', { classical: { statistic: 4.1, df: [2, 520], p: 0.02 } }) },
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
    render(<TestList tests={all} run={under('HC1')} binary={new Set()} />);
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
    for (const li of items) expect(li.querySelector('.null')?.textContent).toMatch(/^H0: \S/);
    expect(items[1]?.textContent).toContain('Var(u | x₁, …, xₖ) = Var(u)');
    const rows = (li: HTMLElement | undefined) => rowsOf(li as HTMLElement);
    // A p cell carries its own label, which shows only where the card is too narrow for the table's headings.
    expect(rows(items[1])).toEqual([
      ['Test', 'Statistic', 'p'],
      ['Breusch-Pagan', 'LM(3) = 4.20', 'p 0.015'],
    ]);
    expect(rows(items[0])).toEqual([
      ['SEs', 'Statistic', 'p'],
      ['HC1', 'F(2, 520) = 4.20', 'p 0.015'],
      ['classical', 'F(2, 520) = 4.10', 'p 0.020'],
    ]);
    expect(items[7]?.textContent).toContain('The smaller run used 526 rows');
    expect(items[7]?.querySelector('.null')?.textContent).toBe('H0: βtenure = 0');
    expect(page()).not.toContain('educsq');
  });

  test('a test the data can’t give keeps its question and null, naming a nested test’s extra terms, with the reason in place of its numbers', () => {
    const why = 'These terms vary too little to test them together.';
    const tests: { request: TestRequest; view: TestView }[] = [
      { request: { kind: 'joint', terms: ['exper', 'tenure'] }, view: { state: 'shown', test: 'joint', unavailable: why, terms: ['exper', 'tenure'] } },
      { request: nestedRequest, view: { state: 'shown', test: 'nested', unavailable: why, terms: ['exper', 'tenure'] } },
      { request: { kind: 'reset' }, view: { state: 'shown', test: 'reset', unavailable: why, terms: [] } },
    ];
    render(<TestList tests={tests} run={under('HC1')} binary={new Set()} />);
    expect(screen.getAllByRole('listitem').map((li) => [...li.children].map((part) => part.textContent))).toEqual([
      ['Do exper and tenure matter together?', why, 'H0: βexper = βtenure = 0'],
      ['Test the difference: do exper and tenure matter together?', why, 'H0: βexper = βtenure = 0'],
      ['Is the functional form right? (RESET)', why, 'H0: βŷ² = βŷ³ = 0'],
    ]);
    expect(page()).not.toMatch(/undefined|NaN/);
  });

  test.each([
    ['classical', ['classical', 'HC3']],
    ['HC3', ['HC3', 'classical']],
  ] as const)('rule 10: a test on a %s model lists no SE type twice', (seLabel, ses) => {
    const small = result('joint', { classical: { statistic: 4.1, df: [2, 520], p: 0.02 }, hc3: { statistic: 3.9, df: [2, 520], p: 0.021 } });
    render(<TestList tests={[{ request: { kind: 'joint', terms: ['exper', 'tenure'] }, view: small }]} run={under(seLabel)} binary={new Set()} />);
    expect(rowsOf(screen.getByRole('listitem')).slice(1).map((row) => row[0])).toEqual(ses);
  });

  test('a test that doesn’t depend on the SE type is named for itself, never for the model’s SEs (5.7)', () => {
    render(<TestList tests={all.slice(0, 5)} run={under('cluster')} binary={new Set()} />);
    expect(screen.getAllByRole('listitem').map((li) => rowsOf(li).map((row) => row[0]))).toEqual([
      ['SEs', 'clustered', 'classical'],
      ['Test', 'Breusch-Pagan'],
      ['Test', 'White (special form)'],
      ['Test', 'Jarque-Bera'],
      ['SEs', 'clustered'],
    ]);
  });

  test('each SE type’s row has its own degrees of freedom', () => {
    const clustered = result('joint', { df: [2, 59], hc3: { statistic: 3.9, df: [2, 270], p: 0.021 }, classical: { statistic: 8.38, df: [2, 271], p: 0.0003 } });
    render(<TestList tests={[{ request: { kind: 'joint', terms: ['exper', 'tenure'] }, view: clustered }]} run={under('cluster')} binary={new Set()} />);
    expect(rowsOf(screen.getByRole('listitem')).slice(1).map((row) => row[1])).toEqual(['F(2, 59) = 4.20', 'F(2, 270) = 3.90', 'F(2, 271) = 8.38']);
  });

  test.each([
    [4, ['exper', 'tenure'], 'units', 'Only 4 units identify these terms, so this clustered test tends to reject too often.'],
    [9, ['exper'], 'clusters', 'Only 9 clusters identify this term, so this clustered test tends to reject too often.'],
    [1, ['exper'], 'units', 'Only 1 unit identifies this term, so this clustered test tends to reject too often.'],
    [10, ['exper'], 'units', null],
    [null, ['exper'], 'units', null],
    [undefined, ['exper'], 'units', null],
  ] as const)('a test that %s units identify warns under 10, and only then (P2-6)', (identifyingUnits, terms, groups, warning) => {
    render(<TestList tests={[{ request: { kind: 'joint', terms: [...terms] }, view: result('joint', { terms: [...terms], identifyingUnits }) }]} run={under('cluster', groups)} binary={new Set()} />);
    expect(screen.getByRole('listitem').querySelector('.tl-few')?.textContent.trim() ?? null).toBe(warning);
  });

  test('a test’s SE types come in the results table’s order: the model’s own, HC3, then classical', () => {
    const small = result('joint', { classical: { statistic: 4.1, df: [2, 520], p: 0.02 }, hc3: { statistic: 3.9, df: [2, 520], p: 0.021 } });
    render(<TestList tests={[{ request: { kind: 'joint', terms: ['exper', 'tenure'] }, view: small }]} run={under('HC1')} binary={new Set()} />);
    expect(rowsOf(screen.getByRole('listitem')).map((row) => row[0])).toEqual(['SEs', 'HC1', 'HC3', 'classical']);
  });

});

describe('TestBuilder', () => {
  test.each([
    ['HC1', 'HC1 · classical alongside'],
    ['classical', 'classical'],
  ])('rule 10: on a %s model the builder’s caption names classical once', (seLabel, caption) => {
    render(
      <TipProvider>
        <TestBuilder terms={['exper', 'tenure']} seLabel={seLabel} binary={new Set()} onRun={() => Promise.resolve()} onClose={() => undefined} />
      </TipProvider>,
    );
    expect(document.querySelector('.tb-formula')?.lastElementChild?.textContent).toBe(caption);
  });

  test('Escape closes the builder in one press while a tooltip shows, and only the list of a picker open in it', async () => {
    const onClose = vi.fn();
    const user = userEvent.setup();
    render(
      <TipProvider>
        <TestBuilder terms={['exper', 'tenure']} ask="value" seLabel="HC1" binary={new Set()} onRun={() => Promise.resolve()} onClose={onClose} />
      </TipProvider>,
    );
    await user.click(screen.getByRole('combobox', { name: 'Coefficient' }));
    await screen.findByRole('listbox');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull(); });
    expect(onClose).not.toHaveBeenCalled();
    act(() => { screen.getByRole('button', { name: 'Close' }).focus(); });
    await waitFor(() => { expect(document.querySelector('.tip')?.textContent).toBe('Close'); });
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledOnce();
  });

  test('Run test says it is testing while it runs, and with no term to test why it is off (section 10)', async () => {
    const asked = Promise.withResolvers<undefined>();
    const builder = (terms: string[]) => (
      <TipProvider>
        <TestBuilder terms={terms} seLabel="HC1" binary={new Set()} onRun={() => asked.promise} onClose={() => undefined} />
      </TipProvider>
    );
    const { rerender } = render(builder([]));
    await expectOff(screen.getByRole('button', { name: 'Run test' }), 'Add a term to the equation to test it.');
    rerender(builder(['exper', 'tenure']));
    for (const name of ['exper', 'tenure']) fireEvent.click(screen.getByRole('button', { name }));
    fireEvent.click(screen.getByRole('button', { name: 'Run test' }));
    expect((await screen.findByRole('button', { name: 'Testing…' })).getAttribute('aria-disabled')).toBe('true');
    await act(async () => { asked.resolve(undefined); await asked.promise; });
  });

  test('Escape in an input method’s composition leaves the builder open', () => {
    const onClose = vi.fn();
    render(
      <TipProvider>
        <TestBuilder terms={['exper', 'tenure']} ask="value" seLabel="HC1" binary={new Set()} onRun={() => Promise.resolve()} onClose={onClose} />
      </TipProvider>,
    );
    const [field] = screen.getAllByRole('textbox');
    if (!field) throw new Error('no field');
    fireEvent.keyDown(field, { key: 'Escape', isComposing: true });
    expect(onClose).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledOnce();
  });
});

describe('Helpers', () => {
  const ci = { se: 0.5, ci: [1, 3] as [number, number] };
  // A combination of coefficients carries its own t, p and conclusion.
  const told = { ...ci, t: 4, p: 0.0001, ownSignificant: true, conclusion: { significant: true, borderline: false } };
  const logs = (term: string): HelperItem => ({
    request: { kind: 'logs', term },
    view: { state: 'shown', kind: 'logs', form: 'log-level', effect: { estimate: 2.68, ...told }, exact: { estimate: 2.716, ...ci } },
  });
  const quadratic: HelperItem = {
    request: { kind: 'quadratic', term: 'exper', square: 'expersq' },
    view: { state: 'shown', kind: 'quadratic', form: 'level', at: 17.02, marginal: { estimate: 0.012, ...told }, turningPoint: { estimate: 24.4, ...ci }, sharePast: 0.4 },
  };
  const shownHelpers = (items: HelperItem[], props: Partial<Parameters<typeof Helpers>[0]> = {}) =>
    render(
      <TipProvider>
        <Helpers helpers={items} seType="HC1" binary={new Set()} level={(term) => term} {...props} />
      </TipProvider>,
    );

  test('two right-to-left names in one row’s name are isolated each, so a list of them keeps its order', () => {
    const { reasons } = noSeReasons('why', [{ name: 'Run 2: Without خبرة, عمر', ses: [{ unavailable: 'no HC1 SE' }] }], ['خبرة', 'عمر']);
    const { container } = render(reasons);
    expect(container.textContent).toBe('Run 2: Without خبرة, عمر: no HC1 SE');
    expect([...container.querySelectorAll('bdi')].map((name) => name.textContent)).toEqual(['خبرة', 'عمر']);
  });

  test('a control named focus is no variable of interest: only the variable of interest’s row is drawn as one', () => {
    const run = (id: string): RunView => {
      const view = revealed(id, 'educ');
      return { ...view, coefs: view.coefs.map((c) => (c.term === 'exper' ? { ...c, term: 'focus' } : c)) };
    };
    table({ runs: [run('a'), run('b')], focus: ['educ', 'educ'] });
    expect(screen.getByRole('rowheader', { name: 'focus' })).toBeTruthy();
    expect([...document.querySelectorAll('.res-focus-name')].map((name) => name.textContent)).toEqual(['educ']);
  });

  test('two right-to-left variables of interest compared keep their order in the row, its tooltip and its accessible name', () => {
    table({ runs: [revealed('a', 'خبرة'), revealed('b', 'عمر')], focus: ['خبرة', 'عمر'] });
    const both = '\u2068خبرة\u2069 / \u2068عمر\u2069';
    expect(screen.getByTitle(both).getAttribute('aria-label')).toBe(both);
    expect(screen.getByTitle(both).textContent).toBe(both);
  });

  test('a right-to-left variable of interest read at a number keeps its order in the row’s tooltip and accessible name', () => {
    render(<TipProvider><CoefTable run={revealed('a', 'عمر')} focus="عمر" only={[{ label: 'عمر, at 0', where: '', effect: { estimate: 0.3, ...told } }]} /></TipProvider>);
    expect(screen.getByTitle('\u2068عمر\u2069, at 0').getAttribute('aria-label')).toBe('\u2068عمر\u2069, at 0');
  });

  test('a right-to-left name is isolated in a reading, a test and its formula, so the number beside it keeps its order', () => {
    const isolated = () => [...document.querySelectorAll('bdi')].map((name) => name.textContent);
    const view: HelperItem['view'] = { state: 'shown', kind: 'interaction', form: 'level', effects: [{ at: -0.077, estimate: 0.54, ...told }] };
    const { container, unmount } = shownHelpers([{ request: { kind: 'interaction', term: 'educ', by: 'عمر', interaction: 'educ_age' }, view }]);
    expect(container.textContent).toContain('Effect of one more educ at عمر = −0.077 (its mean)');
    expect(isolated()).toEqual(['عمر']);
    unmount();
    const lost = table({ runs: [{ ...revealed('a', 'educ'), rowsLost: { عمر: 12, دخل: 3 } }], focus: ['educ'] });
    expect(lost.container.querySelector('.res-sample')?.textContent).toContain('Rows lost to missing values: عمر 12, دخل 3');
    expect([...lost.container.querySelectorAll('.res-sample bdi')].map((name) => name.textContent)).toEqual(['عمر', 'دخل']);
    lost.unmount();
    shownHelpers([{ request: { kind: 'logs', term: 'لوغ' }, view: { state: 'shown', kind: 'logs', form: 'level-log', effect: { estimate: 0.01, ...told } } }], { level: () => 'عمر' });
    expect(isolated()).toEqual(['عمر']);
    cleanup();
    shownHelpers([{ request: { kind: 'gap', term: 'fm' }, view: { state: 'shown', kind: 'gap', of: 'متزوج', at: 'أنثى', effect: { estimate: 0.3, ...told } } }]);
    expect(isolated()).toEqual(['متزوج', 'متزوج', 'أنثى', 'أنثى']);
    cleanup();
    const test: TestView = { state: 'shown', test: 'linear', statistic: 2.1, p: 0.04, df: [90], reading: 'عمر is different from -2.', conclusion: { significant: true, borderline: false } };
    render(<TestList tests={[{ request: { kind: 'linear', combination: [{ term: 'عمر', weight: 1 }], value: -2 }, view: test }]} run={under('HC1')} binary={new Set()} />);
    expect(screen.getByRole('listitem').textContent).toContain('Is عمر different from −2?');
    expect(isolated()).toEqual(['عمر', 'عمر', 'عمر']);
  });

  test('an extra gap read at the averages is named as one', () => {
    const view: HelperItem['view'] = { state: 'shown', kind: 'average', form: 'level', at: { educ: 12.56 }, effect: { estimate: 0.3, ...told } };
    shownHelpers([{ request: { kind: 'average', term: 'fm' }, view }], { gap: { term: 'fm', of: 'married', at: 'female' } });
    expect(rowsOf(document.body)[1]?.[0]).toBe('Gap between married = 1 and married = 0, at female = 1 against female = 0, at the average educ (12.560)');
  });

  test('two readings show inline as rows of the results table’s columns, the exact change its own row', () => {
    shownHelpers([logs('exper')]);
    expect(rowsOf(document.body)).toEqual([
      ['Reading', 'Estimate', 'SE', '[95% conf. interval]'],
      ['One more exper: % change in the outcome', '2.68', '0.50', '1.00', '3.00'],
      ['One more exper: exact % change', '2.72', '0.50', '1.00', '3.00'],
    ]);
    expect(screen.queryByRole('button', { name: /Readings/ })).toBeNull();
  });

  test('rule 10: on an HC3 model the readings give the interval once, with no second HC3 one', () => {
    shownHelpers([{ ...quadratic, view: { ...quadratic.view, marginal: { estimate: 0.012, ...told, hc3: { se: 0.5, ci: [1, 3] } } } as HelperItem['view'] }], { seType: 'HC3' });
    expect(rowsOf(document.body)[0]).toEqual(['Reading', 'Estimate', 'SE', '[95% conf. interval]']);
  });

  test('on an HC3 model a reading whose SE the data can’t give is marked in its one column, the reason once (rule 10, section 8)', () => {
    const why = 'There is no HC3 SE.';
    const view: HelperItem['view'] = { state: 'shown', kind: 'quadratic', form: 'level', at: 17.02, marginal: { estimate: 0.012, unavailable: why, hc3: { unavailable: why } }, turningPoint: { estimate: 24.4, ...ci, hc3: { se: 0.5, ci: [1, 3] } }, sharePast: 0.4 };
    shownHelpers([{ ...quadratic, view }], { seType: 'HC3' });
    expect(rowsOf(document.body).map((r) => r.slice(1))).toEqual([
      ['Estimate', 'SE', '[95% conf. interval]'],
      ['24.400', '0.500', '1.000', '3.000'],
      ['0.012', 'can’t be given', '', ''],
    ]);
    expect(screen.getAllByText(why)).toHaveLength(1);
  });

  test('an HC3 interval gets its own two columns, headed with HC3', () => {
    shownHelpers([{ ...quadratic, view: { ...quadratic.view, marginal: { estimate: 0.012, ...told, hc3: { se: 0.6, ci: [0.8, 3.2] } } } as HelperItem['view'] }]);
    expect(screen.getByRole('columnheader', { name: '[95% conf. interval, HC3]' }).getAttribute('colspan')).toBe('2');
    const [, turn, marginal] = rowsOf(document.body);
    expect(turn?.slice(1)).toEqual(['24.400', '0.500', '1.000', '3.000', '', '']);
    expect(marginal?.slice(1)).toEqual(['0.012', '0.500', '1.000', '3.000', '0.800', '3.200']);
  });

  test('a reading whose SE the data can’t give keeps its estimate, each column marked on its own, the reason once (section 8)', () => {
    const why = 'The data can’t give this combination’s SE.';
    const none = { unavailable: why };
    const small = { se: 0.6, t: 3, p: 0.003, ci: [0.8, 3.2] as [number, number] };
    const view: HelperItem['view'] = { state: 'shown', kind: 'quadratic', form: 'level', at: 17.02, marginal: { estimate: 0.012, ...none, hc3: small }, turningPoint: { estimate: 24.4, ...ci, hc3: none }, sharePast: 0.4 };
    shownHelpers([{ ...quadratic, view }]);
    const [, turn, marginal] = rowsOf(document.body);
    expect(turn?.slice(1)).toEqual(['24.400', '0.500', '1.000', '3.000', 'can’t be given']);
    expect(marginal?.slice(1)).toEqual(['0.012', 'can’t be given', '', '', '0.800', '3.200']);
    expect(screen.getAllByText(why)).toHaveLength(1);
  });

  test('a screen reader hears each marked reading with its own reason (section 8)', () => {
    const view: HelperItem['view'] = {
      state: 'shown',
      kind: 'quadratic',
      form: 'level',
      at: 17.02,
      marginal: { estimate: 0.012, unavailable: 'There is no HC1 SE.', hc3: { unavailable: 'There is no HC3 SE.' } },
      turningPoint: { unavailable: 'There is no turning point.' },
    };
    shownHelpers([{ ...quadratic, view }]);
    const cells = (name: RegExp) => within(screen.getByRole('row', { name })).getAllByRole('cell').map(heard);
    expect(cells(/^Turning point/)).toEqual(['There is no turning point.', undefined, undefined, undefined, undefined, undefined]);
    expect(cells(/can’t be given can’t be given/)).toEqual([undefined, 'There is no HC1 SE.', undefined, undefined, 'There is no HC3 SE.']);
  });

  test('a reading whose HC3 interval alone can’t be given says why, beside another reading’s own reason (section 8)', () => {
    const [own, small] = ['There is no HC1 SE.', 'There is no HC3 SE.'];
    const view: HelperItem['view'] = { state: 'shown', kind: 'quadratic', form: 'level', at: 17.02, marginal: { estimate: 0.012, ...told, hc3: { unavailable: small } }, turningPoint: { estimate: 24.4, unavailable: own }, sharePast: 0.4 };
    shownHelpers([{ ...quadratic, view }]);
    expect([screen.getAllByText(own), screen.getAllByText(small)].map((found) => found.length)).toEqual([1, 1]);
  });

  test('a square whose coefficient is 0 has why in its turning point’s place, with no share past it, and keeps its marginal effect (5.5)', () => {
    const why = 'There is no turning point, because the coefficient on expersq is 0: the effect of exper is the same at every value of exper.';
    const small = { se: 0.6, t: 3, p: 0.003, ci: [0.8, 3.2] as [number, number] };
    for (const hc3 of [undefined, small]) {
      const view: HelperItem['view'] = { state: 'shown', kind: 'quadratic', form: 'level', at: 17.02, marginal: { estimate: 0.012, ...told, ...(hc3 && { hc3 }) }, turningPoint: { unavailable: why } };
      const { unmount } = shownHelpers([{ ...quadratic, view }]);
      const [, turn, marginal] = rowsOf(document.body);
      expect(turn).toEqual(['Turning point of exper', 'can’t be given', '', '', '', ...(hc3 ? ['', ''] : [])]);
      expect(marginal).toEqual(['Effect of one more exper at exper = 17.020 (its mean)', '0.012', '0.500', '1.000', '3.000', ...(hc3 ? ['0.800', '3.200'] : [])]);
      expect(screen.getAllByText(why)).toHaveLength(1);
      expect(page()).not.toMatch(/Past the turning point|undefined|NaN/);
      unmount();
    }
  });

  test('an extra gap whose standard error the data can’t give keeps its estimate, with the reason under the readings (section 8)', () => {
    const why = 'The outcome doesn’t vary where female_married is 1.';
    shownHelpers([{ request: { kind: 'gap', term: 'female_married' }, view: { state: 'shown', kind: 'gap', of: 'married', at: 'female', effect: { estimate: -0.3006, unavailable: why } } }]);
    expect(rowsOf(document.body)[1]?.slice(1)).toEqual(['−0.301', 'can’t be given', '', '']);
    expect(screen.getAllByText(why)).toHaveLength(1);
  });

  test('more than two readings wait behind a closed disclosure that opens to the list; the expanded view shows them all', async () => {
    const many = [logs('exper'), logs('tenure'), logs('female')];
    const { unmount } = shownHelpers(many);
    const toggle = screen.getByRole('button', { name: 'Readings · 6' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByText(/One more tenure/)).toBeNull();
    await userEvent.setup().click(toggle);
    expect(screen.getAllByText(/One more tenure/)).toHaveLength(2);
    unmount();
    shownHelpers(many, { precision: 'full' });
    expect(screen.queryByRole('button', { name: /Readings/ })).toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(7);
  });

  test('Enter in an input method’s composition reads no effect', () => {
    const onAt = vi.fn();
    shownHelpers([quadratic], { onAt });
    const field = screen.getByRole('textbox', { name: /^Value of exper to read the effect at/ });
    fireEvent.change(field, { target: { value: '10' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(onAt).not.toHaveBeenCalled();
    fireEvent.keyDown(field, { key: 'Enter' });
    expect(onAt).toHaveBeenCalledOnce();
  });

  test('a quadratic’s marginal effect reads at a value of x: Enter then leaving the field asks once, and text that isn’t a number says so', async () => {
    const onAt = vi.fn();
    shownHelpers([quadratic], { onAt });
    const field = screen.getByRole('textbox', { name: /^Value of exper to read the effect at/ });
    // The mean the engine read it at is the field's value, not a placeholder.
    expect((field as HTMLInputElement).value).toBe('17.02');
    expect(field.getAttribute('placeholder')).toBeNull();
    await userEvent.setup().clear(field);
    const user = userEvent.setup();
    await user.clear(field);
    await user.type(field, 'ten{Enter}');
    expect(onAt).not.toHaveBeenCalled();
    expect((field as HTMLInputElement).value).toBe('ten');
    expect(screen.getByText('Give a number')).toBeTruthy();
    expect(field.getAttribute('aria-invalid')).toBe('true');
    await user.clear(field);
    await user.type(field, '10{Enter}');
    fireEvent.blur(field);
    expect(onAt).toHaveBeenCalledTimes(1);
    expect(onAt).toHaveBeenCalledWith(quadratic.request, { kind: 'quadratic', term: 'exper', square: 'expersq', at: 10 });
    expect(screen.queryByText('Give a number')).toBeNull();
  });

  test('an interaction with a 0/1 variable reads at 0 and at 1, two rows with no value to pick', () => {
    const effect = (at: number, estimate: number) => ({ at, estimate, ...told });
    shownHelpers(
      [
        {
          request: { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] },
          view: { state: 'shown', kind: 'interaction', form: 'level', effects: [effect(0, 0.08), effect(1, 0.05)] },
        },
      ],
      { onAt: vi.fn() },
    );
    expect(rowsOf(document.body).map((row) => row[0])).toEqual(['Reading', 'Effect of one more educ at female = 0', 'Effect of one more educ at female = 1']);
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  test('a 0/1 term reads as its two groups compared, never as one more of it (5.7)', () => {
    shownHelpers(
      [
        logs('female'),
        {
          request: { kind: 'interaction', term: 'female', by: 'educ', interaction: 'female_educ', at: [12] },
          view: { state: 'shown', kind: 'interaction', form: 'level', effects: [{ at: 12, estimate: -0.3, ...told }] },
        },
      ],
      { binary: new Set(['female']), precision: 'full' },
    );
    expect(rowsOf(document.body).map((row) => row[0])).toEqual([
      'Reading',
      'female = 1 against female = 0: % change in the outcome',
      'female = 1 against female = 0: exact % change',
      'Effect of female = 1 against female = 0 at educ = 12',
    ]);
  });

  test('P2.1: a product of two 0/1 variables of interest has one row, the extra gap in the outcome’s own units', () => {
    shownHelpers([{ request: { kind: 'gap', term: 'female_married' }, view: { state: 'shown', kind: 'gap', of: 'married', at: 'female', effect: { estimate: -0.3006, se: 0.072, t: -4.2, p: 0.0001, ci: [-0.442, -0.159], ownSignificant: true, conclusion: { significant: true, borderline: false } } } }], {
      binary: new Set(['female', 'married', 'female_married']),
    });
    expect(rowsOf(document.body).slice(1)).toEqual([['Gap between married = 1 and married = 0, at female = 1 against female = 0', '−0.301', '0.072', '−0.442', '−0.159']]);
  });

  test('with a logged outcome each effect of a square or an interaction is followed by its exact % change, in percent (C12)', () => {
    const effect = (at: number, estimate: number, exact: number) => ({ at, estimate, ...told, exact: { estimate: exact, ...ci } });
    shownHelpers(
      [
        {
          request: { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] },
          view: { state: 'shown', kind: 'interaction', form: 'log-level', effects: [effect(0, 0.09027, 9.448), effect(1, 0.08303, 8.658)] },
        },
        {
          request: { kind: 'quadratic', term: 'exper', square: 'expersq' },
          view: { state: 'shown', kind: 'quadratic', form: 'log-level', at: 17, marginal: { estimate: 0.01, ...told, exact: { estimate: 1.005, ...ci } }, turningPoint: { estimate: 24.4, ...ci }, sharePast: 0.4 },
        },
      ],
      { precision: 'full' },
    );
    const rows = rowsOf(document.body);
    expect(rows.map((row) => row[0])).toEqual([
      'Reading',
      'Effect of one more educ at female = 0',
      'One more educ at female = 0: exact % change',
      'Effect of one more educ at female = 1',
      'One more educ at female = 1: exact % change',
      'Turning point of exper · 40.00% of rows past it',
      'Effect of one more exper at exper = 17 (its mean)',
      'One more exper at exper = 17 (its mean): exact % change',
    ]);
    expect(rows.find((row) => row[0] === 'One more educ at female = 0: exact % change')?.[1]).toMatch(/^9\.448/);
  });

  test('with only the term logged each effect of a square or an interaction, and its log reading, is per 1% more of its level (5.5)', () => {
    shownHelpers(
      [
        { request: { kind: 'logs', term: 'lexper' }, view: { state: 'shown', kind: 'logs', form: 'level-log', effect: { estimate: 0.012, ...told } } },
        {
          request: { kind: 'interaction', term: 'lexper', by: 'female', interaction: 'lexper_female', at: [0] },
          view: { state: 'shown', kind: 'interaction', form: 'level-log', effects: [{ at: 0, estimate: 0.012, ...told }] },
        },
        {
          request: { kind: 'quadratic', term: 'lexper', square: 'lexpersq', at: 1 },
          view: { state: 'shown', kind: 'quadratic', form: 'level-log', at: 1, marginal: { estimate: 0.01, ...told }, turningPoint: { estimate: 3, ...ci }, sharePast: 0.1 },
        },
      ],
      { precision: 'full', level: (term) => (term === 'lexper' ? 'exper' : term) },
    );
    expect(rowsOf(document.body).map((row) => row[0])).toEqual([
      'Reading',
      '1% more exper: change in the outcome',
      'Effect of 1% more exper at female = 0',
      'Turning point of lexper · 10.00% of rows past it',
      'Effect of 1% more exper at lexper = 1',
    ]);
  });

  test('with the outcome and the term both logged the elasticity names the term’s level, and each effect of a square or an interaction is per 1% more of its level, as the reading says (5.5)', () => {
    shownHelpers(
      [
        { request: { kind: 'logs', term: 'lexper' }, view: { state: 'shown', kind: 'logs', form: 'log-log', effect: { estimate: 0.012, ...told } } },
        {
          request: { kind: 'interaction', term: 'lexper', by: 'female', interaction: 'lexper_female', at: [0] },
          view: { state: 'shown', kind: 'interaction', form: 'log-log', effects: [{ at: 0, estimate: 0.012, ...told }] },
        },
        {
          request: { kind: 'quadratic', term: 'lexper', square: 'lexpersq', at: 1 },
          view: { state: 'shown', kind: 'quadratic', form: 'log-log', at: 1, marginal: { estimate: 0.01, ...told }, turningPoint: { estimate: 3, ...ci }, sharePast: 0.1 },
        },
      ],
      { precision: 'full', level: (term) => (term === 'lexper' ? 'exper' : term) },
    );
    expect(rowsOf(document.body).map((row) => row[0])).toEqual([
      'Reading',
      'Elasticity of the outcome to exper',
      'Effect of 1% more exper at female = 0',
      'Turning point of lexper · 10.00% of rows past it',
      'Effect of 1% more exper at lexper = 1',
    ]);
  });
});

describe('testsUnderWideTable', () => {
  test('5.7: the tests go under the table while its columns don’t fit beside them, and back beside once they do, with no resize', async () => {
    // What each element's change of size sets off.
    const resized = new Map<Element, () => void>();
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(private readonly changed: () => void) {}
        observe(element: Element) {
          resized.set(element, this.changed);
        }
        disconnect() {}
      },
    );
    const step = document.createElement('div');
    step.className = 'step-body';
    step.innerHTML = '<div class="above"></div><div class="row"><div><div class="res-scroll"></div></div><div class="model-side"></div></div>';
    document.body.append(step);
    const row = step.querySelector('.row') as HTMLElement;
    const scroll = row.querySelector('.res-scroll') as HTMLElement;
    let needs = 900;
    let beside = 515;
    Object.defineProperty(scroll, 'scrollWidth', { get: () => needs });
    Object.defineProperty(scroll, 'clientWidth', { get: () => 800 });
    Object.defineProperty(row, 'offsetHeight', { get: () => beside });
    const stop = testsUnderWideTable(row);
    expect(row.dataset.stacked).toBe('');
    // Beside the tests the card has the row's height: under them it keeps it (5.7).
    expect(row.style.getPropertyValue('--beside')).toBe('515px');
    // Under the table the row's own size says nothing of the room: the window's height and the cards above do.
    for (const [changed, room] of [[step, 600], [step.querySelector('.above'), 640]] as const) {
      beside = room;
      resized.get(changed as Element)?.();
      expect(row.style.getPropertyValue('--beside')).toBe(`${String(room)}px`);
    }
    // A narrow workbench stacks the row by itself, and the table then has the row's width whatever its columns need.
    row.style.flexDirection = 'column';
    resized.get(row)?.();
    expect(row.dataset.stacked).toBeUndefined();
    row.style.flexDirection = '';
    resized.get(row)?.();
    expect(row.dataset.stacked).toBe('');
    needs = 800;
    scroll.append('a column fewer');
    await waitFor(() => {
      expect(row.dataset.stacked).toBeUndefined();
    });
    stop?.();
    needs = 900;
    scroll.append('a column more');
    await new Promise((done) => setTimeout(done));
    expect(row.dataset.stacked).toBeUndefined();
    step.remove();
    vi.unstubAllGlobals();
  });
});
