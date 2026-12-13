// @vitest-environment jsdom
// The Datasets steps over a stand-in store: the Log picker stores loaded-file names, a Clean change after a look asks
// first (rule 3), and Summary leads with the estimand's pair before any look.
import type { CleanBlock, Dataset, LogEntry, Project, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
  session: null as { project: Project; log: LogEntry[]; path: null; warnings: string[] } | null,
  requests: [] as { type: string; payload: Record<string, unknown> }[],
  actions: {
    setColumnType: vi.fn(() => Promise.resolve()),
    changeClean: vi.fn(() => Promise.resolve()),
    reach: vi.fn(() => Promise.resolve()),
    navigate: vi.fn(),
    setSource: vi.fn(() => Promise.resolve()),
    describeColumn: vi.fn(() => Promise.resolve()),
    newEstimand: vi.fn(() => Promise.resolve()),
    retireTip: vi.fn(() => Promise.resolve()),
    setSettings: vi.fn(() => Promise.resolve()),
    fail: vi.fn(),
  },
}));

vi.mock('../../state', () => ({
  useSession: () => store.session,
  useLoadingDataset: () => null,
  useSettings: () => ({ explanations: 'concise', tipsDone: [] }),
  useTipsDone: () => [],
  actions: store.actions,
  plainMessage: (error: unknown) => String(error),
  onProjectClosed: () => undefined,
  engine: {
    request(type: string, payload: Record<string, unknown>) {
      store.requests.push({ type, payload });
      return Promise.resolve(answer(type, payload));
    },
  },
}));

const { Data } = await import('./Data');
const { Clean } = await import('./Clean');
const { Summary } = await import('./Summary');

const hash = 'a'.repeat(64);
const columns = ['wage', 'lwage', 'educ'];

function answer(type: string, payload: Record<string, unknown>): unknown {
  const key = { dataset: hash, pipeline: 'b'.repeat(64), recipes: 'c'.repeat(64) };
  switch (type) {
    case 'applyPipeline':
      return {
        meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash, columns: columns.map((name) => ({ name, kind: 'numeric' })) },
        pipelineHash: key.pipeline,
        recipeHash: key.recipes,
        effects: (payload.clean as CleanBlock[]).filter((b) => b.enabled).map((b) => ({ block: b.id, dropped: 1, changed: 0 })),
        warnings: [],
      };
    case 'rows':
      return { total: 3, positions: [0, 1, 2], values: [[3.1, 1.131, 11], [3.24, 1.175, 12], [3, 1.099, 11]] };
    case 'healthCheck':
      return { missing: [], codes: [], duplicates: 0, constant: [] };
    case 'summarize': {
      const asked = payload.columns as { name: string }[];
      const correlate = payload.correlate as string[];
      const scatter = payload.scatter as [string, string][];
      return {
        columns: asked.map(({ name }) => ({ kind: 'numeric', name, count: 3, missing: 0, mean: 1, sd: 1, min: 0, q1: 0, median: 1, q3: 2, max: 3, histogram: { edges: [0, 1, 2], counts: [1, 2] } })),
        correlations: { columns: correlate, matrix: correlate.map((_, i) => correlate.map((_, j) => (i === j ? 1 : 0.4059))) },
        scatter: scatter.map(([x, y]) => ({ x, y, xs: [11, 12], ys: [1.1, 1.2] })),
      };
    }
    default:
      throw new Error(`not in this test: ${type}`);
  }
}

const rename: CleanBlock = { id: 'r1', enabled: true, kind: 'rename', params: { from: 'wage', to: 'hourly_wage' } };
const filter: CleanBlock = { id: 'f1', enabled: true, kind: 'filter', params: { column: 'hourly_wage', op: '<', value: 20 } };

function open(clean: CleanBlock[], threads: Thread[] = [], log: LogEntry[] = []) {
  const dataset: Dataset = {
    meta: { name: 'wage1.csv', format: 'csv', rows: 3, hash, columns: columns.map((name) => ({ name, kind: 'numeric' as const })) },
    clean,
    terms: [],
    overlap: [],
    logHistory: [],
  };
  store.session = { project: { ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T00:00:00.000Z' }), datasets: [dataset], threads }, log, path: null, warnings: [] };
}

const thread = (outcome: string, focus: string): Thread => ({
  id: 't1',
  dataset: hash,
  estimand: { text: 'q', outcome: { column: outcome }, focus: { column: focus }, unit: null, reading: null, expected: null },
  smallSample: false,
  lockedRunId: null,
  reached: ['estimand'],
  lockLog: [],
  cards: [],
  robustness: [],
});

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  store.requests = [];
  for (const action of Object.values(store.actions)) action.mockClear();
});
afterEach(cleanup);

describe('Data', () => {
  test('Log asks which variable, and stores its loaded-file name even after a Rename block', async () => {
    const user = userEvent.setup();
    open([rename]);
    render(<Data dataset={hash} />);
    const type = await screen.findByRole('combobox', { name: 'Type of lwage' });
    await user.click(type);
    await user.click(await screen.findByRole('option', { name: 'log' }));
    expect(store.actions.setColumnType).not.toHaveBeenCalled();
    await user.click(screen.getByRole('combobox', { name: 'lwage is the log of' }));
    const wage = await screen.findByRole('option', { name: /^wage/ });
    expect(wage.textContent).toContain('now hourly_wage');
    await user.click(wage);
    expect(store.actions.setColumnType).toHaveBeenCalledWith(hash, 'lwage', { kind: 'log', logOf: 'wage' });
  });
});

describe('Clean', () => {
  test('a change turns a block off at once while no estimand on the dataset has been looked at', async () => {
    const user = userEvent.setup();
    open([rename, filter]);
    render(<Clean dataset={hash} />);
    await user.click(await screen.findByRole('switch', { name: 'Filter on' }));
    expect(store.actions.changeClean).toHaveBeenCalledWith(hash, [rename, { ...filter, enabled: false }]);
  });

  test('after a look, a change says first that the report lists it as a sample change (rule 3)', async () => {
    const user = userEvent.setup();
    const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
    open([rename, filter], [thread('wage', 'educ')], [look]);
    render(<Clean dataset={hash} />);
    // The filter cuts the sample on the outcome, under its renamed name.
    expect(await screen.findByText(/On the outcome: selection risk/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete Filter' }));
    expect(store.actions.changeClean).not.toHaveBeenCalled();
    expect(screen.getByRole('alertdialog').textContent).toContain('sample change');
    await user.click(screen.getByRole('button', { name: 'Apply change' }));
    expect(store.actions.changeClean).toHaveBeenCalledWith(hash, [rename]);
  });
});

describe('Summary', () => {
  test('leads with the outcome against the variable of interest and their raw correlation, with no look', async () => {
    open([], [thread('lwage', 'educ')]);
    render(<Summary dataset={hash} />);
    await waitFor(() => {
      expect(screen.getByText(/Raw correlation/).textContent).toContain('0.4059');
    });
    expect(screen.getByRole('combobox', { name: 'Vertical axis' }).textContent).toContain('lwage');
    expect(screen.getByRole('combobox', { name: 'Horizontal axis' }).textContent).toContain('educ');
    expect(store.requests.some((r) => r.type === 'summarize' && JSON.stringify(r.payload.scatter) === JSON.stringify([['educ', 'lwage']]))).toBe(true);
    await act(() => Promise.resolve());
  });

  test('with no estimand naming both, no pair leads', async () => {
    open([]);
    render(<Summary dataset={hash} />);
    expect(await screen.findByText('Summary statistics')).toBeTruthy();
    expect(screen.queryByText(/Raw correlation/)).toBeNull();
  });
});
