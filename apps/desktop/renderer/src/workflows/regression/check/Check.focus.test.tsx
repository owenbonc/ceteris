// @vitest-environment jsdom
// Check never guesses the variable of interest: when the run's own snapshots don't name it, the step shows nothing
// that depends on it and asks the engine for nothing.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
  session: null as { project: Project; log: []; path: null; warnings: string[] } | null,
  run: null as Run | null,
  actions: { runView: vi.fn(() => new Promise<never>(() => undefined)), hidden: vi.fn(() => new Promise<never>(() => undefined)), runTest: vi.fn(), navigate: vi.fn(), fail: vi.fn() },
  request: vi.fn(() => new Promise<never>(() => undefined)),
}));

vi.mock('../../../state', () => ({
  useSession: () => store.session,
  useShownRun: () => store.run,
  useReadyRun: () => null,
  useSettings: () => ({ explanations: 'concise', tipsDone: [] }),
  useTipsDone: () => [],
  onProjectClosed: () => undefined,
  onKeepTyped: () => () => undefined,
  plainMessage: (error: unknown) => String(error),
  failureKind: () => undefined,
  actions: store.actions,
  engine: { request: store.request, frame: store.request },
}));

const { TipProvider } = await import('../../../ui/buttons');
const { PlaceContext } = await import('../../../ui/place');
const { Check } = await import('./Check');

const hash = 'a'.repeat(64);
const run: Run = { id: 'r1', threadId: 't1', createdAt: '2026-12-13T09:00:00.000Z', spec: { outcome: 'lwage', regressors: ['exper', 'educ'], estimator: { kind: 'ols' }, se: 'HC1' }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };

/** clean: the dataset's current pipeline; snapshots: false when the run's own pipeline and recipe snapshots are missing. */
function show(focus: VariableRef | null, { clean = [] as CleanBlock[], snapshots = true } = {}) {
  const thread: Thread = {
    id: 't1',
    dataset: hash,
    estimand: { text: 'Does schooling raise wages?', outcome: { column: 'lwage' }, focus, unit: 'person', reading: 'causal', expected: null },
    smallSample: false,
    lockedRunId: null,
    reached: ['estimand', 'model', 'check'],
    lockLog: [],
    cards: [],
    robustness: {},
    released: [],
  };
  store.session = {
    project: {
      ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T09:00:00.000Z' }),
      datasets: [{ meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns: ['lwage', 'exper', 'educ'].map((name) => ({ name, kind: 'numeric' as const })) }, clean, terms: [], overlap: [], recipeHistory: [], panel: null }],
      threads: [thread],
      runs: [run],
      pipelines: snapshots ? { [run.pipelineHash]: [] } : {},
      recipes: snapshots ? { [run.recipeHash]: [] } : {},
    },
    log: [],
    path: null,
    warnings: [],
  };
  store.run = run;
  render(
    <TipProvider>
      <PlaceContext value="project/estimand/t1/check">
        <Check threadId="t1" />
      </PlaceContext>
    </TipProvider>,
  );
}

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

test.each([
  ['the estimand has no variable of interest', null],
  ['the run’s term recipes lack it', { term: 'gone' }],
] as const)('when %s, Check shows no card, bar or lock, names no regressor in its place, and asks for no result', (_why, focus) => {
  show(focus);
  expect(document.body.textContent).not.toMatch(/exper|educ|MLR/);
  expect(store.actions.runView).not.toHaveBeenCalled();
  expect(store.request).not.toHaveBeenCalled();
  expect(screen.queryByRole('button', { name: /Lock/ })).toBeNull();
  expect(document.querySelector('.decision-bar')).toBeNull();
  expect(screen.queryByText('The variable of interest can’t be found')).not.toBeNull();
  expect(screen.queryByText('The built variable it names no longer exists.')).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Go to Model' })).not.toBeNull();
});

test('with the variable of interest in the run’s frame, the step opens and asks for the run’s view', () => {
  show({ column: 'educ' });
  expect(screen.queryByText('The variable of interest can’t be found')).toBeNull();
  expect(store.actions.runView).toHaveBeenCalledWith('r1');
});

test('without the run’s snapshots, Check names the variable of interest from the same pipeline its cards use', async () => {
  const rename: CleanBlock = { id: 'r', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } };
  show({ column: 'educ' }, { clean: [rename], snapshots: false });
  await userEvent.setup().click(screen.getByRole('button', { name: /MLR\.4/ }));
  expect(document.querySelector('.check-fails')?.textContent).toContain('the estimate on schooling is biased');
});
