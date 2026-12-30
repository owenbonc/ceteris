// @vitest-environment jsdom
// Check's load, its answers given by hand: one that fails after the user has left the step says nothing on the next one,
// and a test that didn't finish never hides that another found its assumption violated.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Project, Run, RunView, TestRequest, TestView, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const store = vi.hoisted(() => ({
  session: null as { project: Project; log: []; path: null; warnings: string[] } | null,
  run: null as Run | null,
  actions: { runView: vi.fn<() => Promise<unknown>>(), hidden: vi.fn(() => new Promise<never>(() => undefined)), runTest: vi.fn<(id: string, test: TestRequest) => Promise<unknown>>(), navigate: vi.fn(), fail: vi.fn() },
  request: vi.fn<(type: string) => Promise<unknown>>(),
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
  engine: { request: store.request, frame: () => store.request('applyPipeline') },
}));

const { TipProvider } = await import('../../../ui/buttons');
const { PlaceContext } = await import('../../../ui/place');
const { Check } = await import('./Check');

const never = () => new Promise<never>(() => undefined);
const hash = 'a'.repeat(64);
const run: Run = { id: 'r1', threadId: 't1', createdAt: '2026-12-13T09:00:00.000Z', spec: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
const view: RunView = {
  runId: 'r1',
  visibility: 'hidden',
  estimator: 'ols',
  n: 526,
  df: 523,
  rowsLost: {},
  seType: 'HC1',
  binary: [],
  mde: { value: 0.02, se: 0.007, unit: 'level' },
  coefs: [{ term: 'educ', state: 'hidden', se: 0.007, classicalSe: 0.007 }],
  fit: { state: 'hidden' },
};
const thread: Thread = {
  id: 't1',
  dataset: hash,
  estimand: { text: 'Does schooling raise wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: null },
  smallSample: false,
  lockedRunId: null,
  reached: ['estimand', 'model', 'check'],
  lockLog: [],
  cards: [],
  robustness: {},
  released: [],
};

const show = () =>
  render(
    <TipProvider>
      <PlaceContext value="project/estimand/t1/check">
        <Check threadId="t1" />
      </PlaceContext>
    </TipProvider>,
  );

beforeEach(() => {
  store.actions.runView.mockImplementation(never);
  store.actions.runTest.mockImplementation(never);
  store.request.mockImplementation(never);
  store.run = run;
  store.session = {
    project: {
      ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T09:00:00.000Z' }),
      datasets: [{ meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns: ['lwage', 'exper', 'educ'].map((name) => ({ name, kind: 'numeric' as const })) }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }],
      threads: [thread],
      runs: [run],
      pipelines: { [run.pipelineHash]: [] },
      recipes: { [run.recipeHash]: [] },
    },
    log: [],
    path: null,
    warnings: [],
  };
});

afterEach(() => {
  cleanup();
  vi.resetAllMocks();
});

/** The load's requests that say a failure across the app, each set to fail when told to. */
const LOADS = [
  ['the run’s result', (answer: () => Promise<never>) => store.actions.runView.mockImplementation(answer)],
  ['the cleaned data', (answer: () => Promise<never>) => store.request.mockImplementation((type) => (type === 'applyPipeline' ? answer() : never()))],
] as const;

test.each(LOADS)('%s failing after the user has left Check raises no notice on the next step', async (_what, failWith) => {
  const { promise, reject } = Promise.withResolvers<never>();
  failWith(() => promise);
  const { unmount } = show();
  unmount();
  await act(async () => {
    reject(new Error('the engine stopped'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  expect(store.actions.fail).not.toHaveBeenCalled();
});

test.each(LOADS)('%s failing on Check raises the notice there', async (_what, failWith) => {
  failWith(() => Promise.reject(new Error('the engine stopped')));
  show();
  await waitFor(() => {
    expect(store.actions.fail).toHaveBeenCalledOnce();
  });
});

test('MLR.5’s row says how the violation is handled though White didn’t finish', async () => {
  store.actions.runView.mockResolvedValue(view);
  store.actions.runTest.mockImplementation((_id, { kind }) => {
    if (kind === 'white') return Promise.reject(new Error('the engine stopped'));
    const answer: TestView = { state: 'shown', test: kind, statistic: 20, p: 0.0001, reading: 'rejects', conclusion: { significant: true, borderline: false } };
    return Promise.resolve(answer);
  });
  show();
  await userEvent.setup().click(screen.getByRole('button', { name: 'View all assumptions' }));
  const row = await screen.findByRole('button', { name: /MLR\.5/ });
  await waitFor(() => {
    expect(row.textContent).toContain('Handled by robust SEs');
  });
  expect(row.textContent).not.toContain("didn't finish");
});
