// @vitest-environment jsdom
// The card ids Check writes to a project, a lock's open cards and each reasoning card's answers: users' files hold them, so
// none ever changes. And the tab each family's reasoning card opens on.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { CardState, Project, Run, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, expect, test, vi } from 'vitest';
import { cardName } from './index';

const store = vi.hoisted(() => {
  const never = () => new Promise<never>(() => undefined);
  return {
    session: null as { project: Project; log: []; path: null; warnings: string[] } | null,
    run: null as Run | null,
    actions: { runView: never, hidden: never, setCard: vi.fn<(threadId: string, change: (cards: CardState[]) => CardState) => Promise<void>>(() => Promise.resolve()), lock: vi.fn<(threadId: string, runId: string, openCards: string[]) => Promise<void>>(() => Promise.resolve()) },
    request: never,
  };
});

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

function show(estimator: Run['spec']['estimator']) {
  const panel = 'unit' in estimator ? { unit: 'firm', time: null } : null;
  const run: Run = {
    id: 'r1',
    threadId: 't1',
    createdAt: '2026-12-13T09:00:00.000Z',
    spec: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator, se: 'classical' },
    pipelineHash: 'b'.repeat(64),
    recipeHash: 'c'.repeat(64),
    panel,
    columnRecipes: {},
    tests: [],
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
  const columns = ['lwage', 'exper', 'educ', 'tenure', 'firm'].map((name) => ({ name, kind: 'numeric' as const }));
  store.session = {
    project: {
      ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T09:00:00.000Z' }),
      datasets: [{ meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns }, clean: [], terms: [], overlap: [], recipeHistory: [], panel }],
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

const MLR4 = ['mlr4-omitted', 'mlr4-measurement', 'mlr4-proxy', 'mlr4-bad'];
const FE4 = ['fe4-omitted', 'fe4-measurement', 'fe4-bad', 'fe4-feedback', 'fe4-lagged'];

test.each([
  ['OLS', { kind: 'ols' }, ['mlr1', 'mlr3', 'mlr2', 'mlr4', 'mlr5', 'mlr6'], ['mlr2', ...MLR4]],
  ['fixed effects', { kind: 'fe', unit: 'firm' }, ['fe1', 'fe3', 'hausman', 'fe2', 'fe4', 'fe5', 'fe6', 'fe7'], ['fe1', 'fe2', ...FE4]],
  ['random effects', { kind: 're', unit: 'firm' }, ['fe1', 're3', 'hausman', 'fe2', 're4', 're5', 'fe6'], ['fe1', 'fe2', ...FE4, 're4-unit']],
  ['2SLS', { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] }, ['iv1', 'endogeneity', 'iv2', 'iv3', 'iv4', 'iv5'], ['iv1', 'iv2', 'iv4']],
] satisfies [string, Run['spec']['estimator'], string[], string[]][])('%s: the ids a lock leaves open and the ids its answers are saved under', async (_name, estimator, open, answered) => {
  show(estimator);
  const user = userEvent.setup();
  const marks = async (dialog: HTMLElement) => {
    const mark = within(dialog).queryByRole('button', { name: 'Mark as reasoned through' });
    if (mark) await user.click(mark);
  };
  // The choice outlasts a case, as it does a visit.
  const all = screen.queryByRole('button', { name: 'View all assumptions' });
  if (all) await user.click(all);
  await user.click(document.querySelector('.check-item') as HTMLElement);
  const peek = await screen.findByRole('dialog');
  for (let i = document.querySelectorAll('.check-item').length; i > 0; i--) {
    const tabs = within(peek).queryAllByRole('tab').length;
    for (let at = 0; at < tabs; at++) {
      await user.click(within(peek).getAllByRole('tab')[at] as HTMLElement);
      await marks(peek);
    }
    if (tabs === 0) await marks(peek);
    await user.click(within(peek).getByRole('button', { name: /^Next card/ }));
  }
  expect(store.actions.setCard.mock.calls.map(([, change]) => change([]).card)).toEqual(answered);

  await user.click(within(peek).getByRole('button', { name: 'Close' }));
  await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
  await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock anyway' }));
  expect(store.actions.lock.mock.calls[0]?.[2]).toEqual(open);
});

test('the tab left open is kept for MLR.4 and for the panel cards apart, and fixed effects never opens on random effects’ own', async () => {
  const user = userEvent.setup();
  const selected = async (estimator: Run['spec']['estimator'], name: RegExp, choose?: string) => {
    cleanup();
    show(estimator);
    await user.click(screen.getByRole('button', { name }));
    const peek = await screen.findByRole('dialog');
    if (choose) await user.click(within(peek).getByRole('tab', { name: choose }));
    return within(peek).getByRole('tab', { selected: true }).textContent;
  };
  await selected({ kind: 're', unit: 'firm' }, /RE\.4/, 'Unit effect');
  expect(await selected({ kind: 'fe', unit: 'firm' }, /FE\.4/)).toBe('Omitted variables');
  await selected({ kind: 'ols' }, /MLR\.4/, 'Proxy variables');
  expect(await selected({ kind: 're', unit: 'firm' }, /RE\.4/)).toBe('Unit effect');
  expect(await selected({ kind: 'ols' }, /MLR\.4/)).toBe('Proxy variables');
});

test('the report names every card a lock can have left open', () => {
  const ids = ['mlr1', 'mlr2', 'mlr3', 'mlr4', 'mlr5', 'mlr6', 'influence', 'fe1', 'fe2', 'fe3', 'fe4', 'fe5', 'fe6', 'fe7', 're3', 're4', 're5', 'hausman', 'iv1', 'iv2', 'iv3', 'iv4', 'iv5', 'endogeneity'];
  expect(ids.map(cardName)).toEqual([
    'MLR.1 Linear in parameters',
    'MLR.2 Random sampling',
    'MLR.3 No perfect collinearity',
    'MLR.4 Zero conditional mean',
    'MLR.5 Homoskedasticity',
    'MLR.6 Normality',
    'Influential points',
    'FE.1 Linear, with a unit effect',
    'FE.2 Random sampling',
    'FE.3 Variation over time',
    'FE.4 Strict exogeneity',
    'FE.5 Homoskedasticity',
    'FE.6 No serial correlation',
    'FE.7 Normality',
    'RE.3 No perfect collinearity',
    'RE.4 Strict exogeneity, and a unit effect unrelated to the regressors',
    'RE.5 Homoskedasticity',
    'Fixed or random effects',
    '2SLS.1 Linear in parameters',
    '2SLS.2 Random sampling',
    '2SLS.3 Rank condition',
    '2SLS.4 Exogenous instruments',
    '2SLS.5 Homoskedasticity',
    'OLS or 2SLS',
  ]);
});
