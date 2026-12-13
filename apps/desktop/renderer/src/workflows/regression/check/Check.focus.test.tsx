// @vitest-environment jsdom
// Check never guesses the variable of interest: when the run's own snapshots don't name it, the step shows nothing
// that depends on it and asks the engine for nothing.
import type { Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
  session: null as { project: Project; log: []; path: null; warnings: string[] } | null,
  run: null as Run | null,
  actions: { runView: vi.fn(() => new Promise<never>(() => undefined)), runTest: vi.fn(), navigate: vi.fn(), fail: vi.fn() },
  request: vi.fn(() => new Promise<never>(() => undefined)),
}));

vi.mock('../../../state', () => ({
  useSession: () => store.session,
  useShownRun: () => store.run,
  useSettings: () => ({ explanations: 'concise', tipsDone: [] }),
  useTipsDone: () => [],
  onProjectClosed: () => undefined,
  plainMessage: (error: unknown) => String(error),
  actions: store.actions,
  engine: { request: store.request },
}));

const { TipProvider } = await import('../../../ui/buttons');
const { PlaceContext } = await import('../../../ui/place');
const { Check } = await import('./Check');

const hash = 'a'.repeat(64);
const run: Run = { id: 'r1', threadId: 't1', createdAt: '2026-12-13T09:00:00.000Z', spec: { outcome: 'lwage', regressors: ['exper', 'educ'], se: 'HC1' }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };

function show(focus: VariableRef | null) {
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
  };
  store.session = {
    project: {
      ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T09:00:00.000Z' }),
      datasets: [{ meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash, columns: ['lwage', 'exper', 'educ'].map((name) => ({ name, kind: 'numeric' as const })) }, clean: [], terms: [], overlap: [], logHistory: [] }],
      threads: [thread],
      runs: [run],
      pipelines: { [run.pipelineHash]: [] },
      recipes: { [run.recipeHash]: [] },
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
  expect(screen.queryByText('This model doesn’t include the variable of interest')).not.toBeNull();
  expect(screen.queryByRole('button', { name: 'Go to Model' })).not.toBeNull();
});

test('with the variable of interest in the run’s frame, the step opens and asks for the run’s view', () => {
  show({ column: 'educ' });
  expect(screen.queryByText('This model doesn’t include the variable of interest')).toBeNull();
  expect(store.actions.runView).toHaveBeenCalledWith('r1');
});
