// @vitest-environment jsdom
// Check over the real store and bridge, with the engine's far side faked: rule 5 on the step (criterion 7), statuses
// following the current run's tests (criterion 10), the lock and Why switch (criterion 8, 4.3), the reasoning cards'
// content (criterion 13) and MLR.2's cluster suggestion (criterion 24).
import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type Channel, type LogEntry, type ModelSpec, type NoSe, type Project, type RunView, type TestRequest } from '@ceteris/contracts';
import { confirmCard, draftOf, threadOf } from '@ceteris/project';
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { EngineFailure } from '@ceteris/engine-bridge';
import { clock } from '../../../ui/format';
import { UNTOUCHED, type Draft } from '../model/draft';

const hash = 'a'.repeat(64);
let columns: { name: string; kind: string; recipe?: unknown }[] = [];
const WAGE1 = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'firm', kind: 'categorical' },
  { name: 'female', kind: 'binary' },
  { name: 'leduc', kind: 'log', recipe: { kind: 'log', inputs: ['educ'], params: {} } },
];
// Numbers rule 5 hides, each chosen so the form it shows in (section 10) can be searched for in the page.
const SECRET = { educ: 0.4321, educT: 43.21, educP: 0.03217, ci: [0.3123, 0.5123], r2: 0.6543, adjR2: 0.6432, f: 65.43 };
const secrets = ['0.432', '43.21', '0.032', '0.312', '0.512', '0.6543', '0.6432', '65.43'];

/** Each diagnostic's p value and the engine's verdict on it; a test left out passes with p 0.5. */
let p: Record<string, { p: number; rejects: boolean }> = {};
let n = 526;
let written: Project | undefined;
// Tests the engine refuses or fails on, by kind, each with the error it answers.
let refused: Record<string, EngineFailure> = {};
let diagnoseRefusal: EngineFailure | null = null;
// Why the last row has no studentized residual, when the engine leaves it out.
let noStudentized: string | null = null;
// Which of diagnose's rows that is: by its place, the last one unless a test says.
let without = 3;
// The statistics a test carries beside the model's own, by kind, as the engine sends them (rule 10).
let beside: Record<string, { classical?: { statistic: number; df: number[]; p: number }; hc3?: { statistic: number; df: number[]; p: number } }> = {};
// The VIFs diagnose sends.
const VIFS = [
  { term: 'educ', value: 1.138, seFactor: 1.067 },
  { term: 'years_of_schooling', value: 1.2, seFactor: 1.095 },
  { term: 'exper', value: 14.21, seFactor: 3.77 },
];
let vif = VIFS;
// The minimum detectable effect the engine answers, and the loaded columns' recipes each estimate request sent.
// A 2SLS model's first-stage F of the instruments, or why the data can't give it; its reduced form, which rule 5 hides.
let firstF: number | string = 49.53;
const REDUCED = { estimate: 0.7171, f: 81.81 };
let mde: RunView['mde'] | null = null;
let sentRecipes: unknown[] = [];
// Why the data can't give the variable of interest's SEs, column by column (section 8).
let noSe: { own?: string; classical?: string; hc3?: string } = {};
// The closest pairs diagnose sends.
let pairs: { terms: [string, string]; correlation: number }[] = [];
// The variable of interest, whose numbers are the SECRET ones.
let focus = 'educ';
// The regressors the engine finds are exactly 0 and 1.
let zeroOne = ['female'];
// The columns the engine finds are built from the variable of interest row by row, with no recipe recorded (5.1).
let inferred: string[] = [];
let checking: Promise<void> | null = null;
// The Hausman test's answer on a panel model, beside its robust statistic, and its request.
let hausman: { terms: string[]; textbook: unknown } = { terms: [], textbook: null };
let asked: TestRequest[] = [];
let rowsPerUnit = [8, 8, 8];
let noTerms = false;
// The next models' fits held, to act while one is estimated.
let fitting: Promise<undefined> | null = null;
// Writes of the working copy held, to see the step while a change is half made.
let writing: Promise<void> | null = null;
// The units or clusters the engine counts under clustered SEs.
let clusters = 545;
// Every entry appended to the project's log, and appends held, to act while a lock is in flight.
let appended: LogEntry[] = [];
let appending: Promise<void> | null = null;
// Each diagnostic's reading, worded as the engine words it.
const READINGS: Record<string, string> = {
  breuschPagan: 'Breusch-Pagan rejects at the 5 percent level: the error variance changes with the regressors (heteroskedasticity). Handled by robust SEs, which this model uses.',
  jarqueBera: "Jarque-Bera doesn't reject at the 5 percent level: no evidence against normally distributed residuals. With robust SEs and 526 rows, inference rests on large-sample results, not on normality.",
};

async function engine(type: string, payload: Record<string, unknown>): Promise<unknown> {
  switch (type) {
    case 'init':
      return { versions: { python: '3.14.2', pyodide: '314.0.8', numpy: '2', scipy: '1', pandas: '3', statsmodels: '0.14.6', patsy: '1' }, loadMs: 1 };
    case 'loadDataset':
      return { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns };
    case 'applyPipeline':
      // Each pipeline and recipe list of another length hashes apart, as the engine's do.
      return { meta: { name: 'wage1.csv', format: 'csv', rows: 520, hash, reading: READING, columns }, pipelineHash: String((payload.clean as unknown[]).length).repeat(64), recipeHash: String((payload.terms as unknown[]).length).repeat(64), effects: [], warnings: [] };
    case 'estimate': {
      if (fitting) await fitting;
      sentRecipes.push(payload.recipes);
      const spec = payload.spec as ModelSpec;
      const hc3 = (se: number) => (payload.smallSample ? { hc3: { se: se * 1.5, t: 1.5, p: 0.2, ci: [0.01, 0.02] } } : {});
      const coefs = [...spec.regressors, 'const'].map((term) =>
        term === focus
          ? {
              term,
              estimate: SECRET.educ,
              classicalSe: noSe.classical ? { unavailable: noSe.classical } : 0.0072,
              ...(noSe.own ? { unavailable: noSe.own } : { se: 0.0074, t: SECRET.educT, p: SECRET.educP, ci: SECRET.ci, ownSignificant: true }),
              ...(payload.smallSample && noSe.hc3 ? { hc3: { unavailable: noSe.hc3 } } : hc3(0.0074)),
              ...(!noSe.own && !(payload.smallSample && noSe.hc3) && { conclusion: { significant: true, borderline: false } }),
            }
          : { term, estimate: 0.0268, se: 0.0052, classicalSe: 0.0051, t: 5.154, p: 0.0001, ci: [0.0166, 0.037], ...hc3(0.0052), ownSignificant: true, conclusion: { significant: true, borderline: false } },
      );
      const { kind } = spec.estimator;
      if (spec.estimator.kind === '2sls') {
        const { endogenous, instruments } = spec.estimator;
        const stage = (estimate: number) => ['const', ...spec.regressors.filter((t) => t !== endogenous), ...instruments].map((term) => ({ term, estimate, se: 0.0444, classicalSe: 0.0455, t: 6.01, p: 0.0001, ci: [0.111, 0.222], ownSignificant: true, conclusion: { significant: true, borderline: false } }));
        const F = (stat: number) => ({ stat, p: 0.00001, df: [instruments.length, 423], classical: { statistic: 55.4, df: [instruments.length, 1423], p: 0.00001 } });
        return {
          estimator: kind,
          ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters }),
          n,
          df: n - coefs.length,
          rowsLost: {},
          coefs,
          binary: [],
          f: { stat: SECRET.f, p: 0.00001, df: [coefs.length - 1, n - coefs.length], robust: true },
          seType: spec.se,
          mde: { value: 0.02072, se: 0.0074, unit: 'level' },
          firstStage: {
            coefs: stage(0.2681),
            f: typeof firstF === 'number' ? F(firstF) : { kind: 'too-few-clusters', unavailable: firstF },
            partialR2: 0.2076,
            ...(typeof firstF === 'number' && { weak: firstF < 10 }),
          },
          reducedForm: { coefs: stage(REDUCED.estimate), f: F(REDUCED.f) },
        };
      }
      return {
        estimator: kind,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters }),
        ...(kind !== 'ols' && { panel: { units: 545, rowsPerUnit, belowMost: 0, singletons: 0, absorbed: 545, unitShare: 0.5 } }),
        n,
        df: n - coefs.length,
        rowsLost: {},
        coefs,
        binary: spec.regressors.filter((r) => zeroOne.includes(r)),
        r2: SECRET.r2,
        ...(kind === 'ols' && { adjR2: SECRET.adjR2 }),
        f: { stat: SECRET.f, p: 0.00001, df: [coefs.length - 1, n - coefs.length], robust: true },
        seType: spec.se,
        mde: mde ?? { value: payload.smallSample ? 0.03108 : 0.02072, se: 0.0074, unit: 'level' },
      };
    }
    case 'builtFromFocus':
      return { built: inferred, releasable: [] };
    case 'runTest': {
      const test = payload.test as TestRequest;
      asked.push(test);
      if (checking) await checking;
      const failure = refused[test.kind];
      if (failure) throw new (await import('@ceteris/engine-bridge')).EngineError(failure);
      const { p: value, rejects } = p[test.kind] ?? { p: 0.5, rejects: false };
      if (test.kind === 'hausman') return { test: 'hausman', statistic: 9.96, df: [3, 544], p: value, reading: '', ...hausman, conclusion: { significant: rejects, borderline: false } };
      return { test: test.kind, statistic: 1.56, df: [2, 515], p: value, reading: READINGS[test.kind] ?? `${test.kind} reading`, ...beside[test.kind], conclusion: { significant: rejects, borderline: false } };
    }
    case 'panelShape':
      return { units: 545, rowsPerUnit: [8, 8, 8], noUnit: { count: 0, rows: [] }, periods: { count: 8, balanced: true, repeats: { count: 0, rows: [] }, noTime: { count: 0, rows: [] } } };
    case 'fixedEffectsTerms':
      if (noTerms) throw new Error('The engine stopped.');
      return { neverChange: ['educ', 'black'].filter((t) => (payload.spec as ModelSpec).regressors.includes(t)), collinear: [] };
    case 'diagnose':
      if (checking) await checking;
      if (diagnoseRefusal) throw new (await import('@ceteris/engine-bridge')).EngineError(diagnoseRefusal);
      return {
        rows: [10, 11, 12, 13],
        fitted: [1, 2, 3, 4],
        residuals: [0.1, -0.2, 0.15, -0.05],
        leverage: [0.1, 0.2, 0.3, 0.9],
        cooks: [0.01, 0.6, 0.03, 2.5],
        studentized: [0.5, -1.2, 0.8, 3.141].map((r, i) => (noStudentized !== null && i === without ? null : r)),
        // The engine's cut-off and rows, which 4/n here (1) would not give: Check reads them, never works them out.
        influential: { cutoff: 0.5, rows: [11, 13] },
        qq: { theoretical: [-1, 0, 1, 2], sample: [-1.1, 0, 0.9, 2.2] },
        skewness: 0.7654,
        kurtosis: 5.678,
        vif,
        pairs,
        ...(noStudentized !== null && { noStudentized }),
      };
    default:
      throw new Error(`not implemented: ${type}`);
  }
}

function fakeMain() {
  const answer = (channel: Channel): unknown => {
    switch (channel) {
      case 'settings:get':
        return { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
      case 'project:recent':
      case 'groups:list':
      case 'project:recoverable':
        return [];
      default:
        return undefined;
    }
  };
  return {
    async invoke(channel: Channel, input?: unknown) {
      const parsed = channels[channel].input.parse(input);
      if (channel === 'project:create' || channel === 'project:write') {
        if (writing) await writing;
        written = (parsed as { project: Project }).project;
      }
      if (channel === 'project:appendLog') {
        if (appending) await appending;
        appended.push(...channels['project:appendLog'].input.parse(input).entries);
      }
      return channels[channel].output.parse(answer(channel));
    },
    on: () => () => undefined,
  };
}

vi.mock('@ceteris/engine-bridge', async (original) => {
  const bridge = await original<typeof import('@ceteris/engine-bridge')>();
  return {
    ...bridge,
    createBridge: (options: Parameters<typeof bridge.createBridge>[0]) =>
      new bridge.Bridge({
        ...options,
        engine: { request: engine, cancel: () => undefined } as never,
      }),
  };
});

let store: typeof import('../../../state');
let Check: typeof import('./Check').Check;
let ui: { TipProvider: typeof import('../../../ui/buttons').TipProvider; PlaceContext: typeof import('../../../ui/place').PlaceContext };

beforeEach(async () => {
  columns = WAGE1;
  asked = [];
  rowsPerUnit = [8, 8, 8];
  noTerms = false;
  p = {};
  refused = {};
  diagnoseRefusal = null;
  noStudentized = null;
  without = 3;
  beside = {};
  vif = VIFS;
  inferred = [];
  focus = 'educ';
  zeroOne = ['female'];
  n = 526;
  mde = null;
  clusters = 545;
  firstF = 49.53;
  noSe = {};
  sentRecipes = [];
  pairs = [{ terms: ['exper', 'tenure'], correlation: 0.4991 }];
  checking = null;
  fitting = null;
  writing = null;
  appended = [];
  appending = null;
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.resetModules();
  store = await import('../../../state');
  ({ Check } = await import('./Check'));
  ui = { TipProvider: (await import('../../../ui/buttons')).TipProvider, PlaceContext: (await import('../../../ui/place')).PlaceContext };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** What a screen reader hears with a cell beside its text: the reason it is described by. */
const heard = (cell: Element | null | undefined) => document.getElementById(cell?.getAttribute('aria-describedby') ?? '')?.textContent;

const model = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' });

/** Opens the estimand's step in the store: an estimate's model comes on screen on Model alone (5.5). */
const open = (threadId: string, step: 'model' | 'check') => { store.actions.navigate({ screen: 'estimand', threadId, step }); };

async function ready(reading: 'causal' | 'association' = 'causal'): Promise<string> {
  await store.actions.start({ question: 'Does schooling raise wages?', dataset: { file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) } }, groupId: null });
  const threadId = written?.threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: focus },
    unit: 'person',
    reading,
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  await store.actions.setCard(threadId, () => confirmCard(threadOf(written as Project, threadId)));
  open(threadId, 'model');
  await store.actions.estimate(threadId, draftOf(model([focus, 'exper', 'tenure'])));
  return threadId;
}

/** The cards answered on Check: the estimand's page saves one of its own. */
const answered = () => written?.threads[0]?.cards.filter((c) => c.card !== 'built-from');

/** Check as it opens: on what needs the user (5.6). */
function showNeeds(threadId: string) {
  return render(
    <ui.TipProvider>
      <ui.PlaceContext value={`project/estimand/${threadId}/check`}>
        <Check threadId={threadId} />
      </ui.PlaceContext>
    </ui.TipProvider>,
  );
}
/** Check with every card in its group. */
function show(threadId: string) {
  const shown = showNeeds(threadId);
  const all = screen.queryByRole('button', { name: 'View all assumptions' });
  if (all) fireEvent.click(all);
  return shown;
}

/** Everything the page holds: its text, every attribute value and so every accessible name. */
function page(): string {
  const parts = [document.body.textContent];
  for (const el of document.body.querySelectorAll('*')) for (const attr of el.attributes) parts.push(attr.value);
  return parts.join('\n');
}

// hidden: rows stay readable while the peek is open over them.
const row = (name: string) => screen.getByRole('button', { name: new RegExp(`^(?!Expand ).*${name}`), hidden: true });
const statusOf = (name: string) => within(row(name)).getAllByRole('img', { hidden: true })[0]?.getAttribute('aria-label');

async function settled() {
  await waitFor(() => {
    expect(statusOf('MLR.6 Normality')).not.toBe('Not checked');
    expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toMatch(/^No exact combination|^VIF didn't finish/);
  });
}

const bar = () => document.querySelector('.decision-bar')?.textContent ?? '';
/** The bar's detectable-effect rows as label and value, each row's tooltip holding both in full (reason: what a marked value stands for). */
const mdeRows = (reason?: string) =>
  [...document.querySelectorAll('.decision-bar .check-mde-row')].map((row) => {
    const pair = [row.querySelector('dt')?.textContent ?? '', row.querySelector('dd')?.textContent ?? ''];
    expect(row.getAttribute('title')).toBe(reason && pair[0] === 'Smallest detectable effect' ? `${pair[0]}: ${reason}` : pair.join(': '));
    return pair;
  });
const peekTitle = () => screen.getByRole('dialog').querySelector('h2')?.textContent ?? '';
const expanded = () => document.querySelector<HTMLElement>('.xcard');

async function closeExpanded(user: ReturnType<typeof userEvent.setup>) {
  await user.click(within(expanded() ?? document.body).getByRole('button', { name: 'Close' }));
  await waitFor(() => {
    expect(expanded()).toBeNull();
  });
}

/** Answers a picker in the open side peek. */
async function pick(user: ReturnType<typeof userEvent.setup>, label: string | RegExp, option: string) {
  within(screen.getByRole('dialog')).getByRole('combobox', { name: label }).focus();
  await user.keyboard('{ArrowDown}');
  await user.click(await screen.findByRole('option', { name: option }));
}

/** Every reasoning card marked reasoned through on ready()'s model and every test passing: no card is left open. */
async function allReasoned(threadId: string) {
  for (const card of ['mlr2', 'mlr4-omitted', 'mlr4-measurement', 'mlr4-proxy']) await store.actions.setCard(threadId, () => ({ card, status: 'reasoned', answers: {} }));
  await store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { covers: [{ column: 'exper' }, { column: 'tenure' }] } }));
}

describe('Check', () => {
  // Each walk opens every card and scans the whole page dozens of times: under load that alone outlasts the default 5 s.
  test.each(['concise', 'detailed'] as const)('rule 5: before the lock the bar shows the SE and the MDE, and no hidden number is in the list, any card, tab, expanded view or note (%s)', async (explanations) => {
    const threadId = await ready();
    show(threadId);
    await settled();
    expect(bar()).toContain('0.021');
    expect(bar()).toContain('0.007');
    expect(bar()).toContain('HC1');
    const user = userEvent.setup();
    const clean = () => {
      const all = page();
      for (const secret of secrets) expect(all, secret).not.toContain(secret);
    };
    await act(() => store.actions.setSettings({ explanations }));
    clean();
    await user.click(screen.getByRole('button', { name: 'Expand Assumptions' }));
    await waitFor(() => {
      expect(expanded()?.textContent).toContain('MLR.6 Normality');
    });
    clean();
    await closeExpanded(user);
    await user.click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    await waitFor(() => {
      expect(expanded()).not.toBeNull();
    });
    clean();
    await closeExpanded(user);

    await user.click(row('MLR.1 Linear'));
    const seen = new Set<string>();
    for (let i = 0; i < 7; i++) {
      const peek = await screen.findByRole('dialog');
      seen.add(peekTitle());
      clean();
      for (const tab of within(peek).queryAllByRole('tab')) {
        await user.click(tab);
        clean();
      }
      const expand = within(peek).queryByRole('button', { name: /^Expand MLR|^Expand Influential/ });
      if (expand) {
        await user.click(expand);
        await waitFor(() => {
          expect(expanded()).not.toBeNull();
        });
        clean();
        await closeExpanded(user);
      }
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Next card/ }));
    }
    expect(seen.size).toBe(7);
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  }, 30_000);

  test('5.5: the bar reads the detectable effect in the units of the result’s reading, at the mean it is read at with the SE it was made from, full in the expanded view, and shows no hidden number', async () => {
    const readings: [Exclude<RunView['mde'], NoSe>, string][] = [
      [{ value: 0.02072, se: 0.0074, unit: 'level' }, '0.021 of lwage per one more educ'],
      [{ value: 2.0723456, se: 0.0074, unit: 'percent' }, 'about 2.07% of wage per one more educ'],
      [{ value: 0.1234, se: 0.0074, unit: 'elasticity' }, 'an elasticity of 0.123: a 1% rise in educ goes with a 0.12% change in wage'],
      [{ value: 0.4, se: 0.0074, unit: 'perPercent' }, '0.400 of lwage per 1% more educ'],
    ];
    const threadId = await ready();
    expect(sentRecipes[0]).toEqual({ lwage: { kind: 'log', inputs: ['wage'], params: {} }, leduc: { kind: 'log', inputs: ['educ'], params: {} } });
    for (const [answer, words] of readings) {
      mde = answer;
      await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper', 'tenure']), se: answer.unit === 'level' ? 'HC1' : answer.unit === 'percent' ? 'HC0' : answer.unit === 'elasticity' ? 'HC2' : 'HC3' }));
      const { unmount } = show(threadId);
      await settled();
      expect(mdeRows()[0]).toEqual(['Smallest detectable effect', words]);
      expect(mdeRows()[1]?.[0]).toMatch(/^SE of educ \(HC[0-3]\)$/);
      for (const secret of secrets) expect(page(), secret).not.toContain(secret);
      unmount();
    }
    await store.actions.changeTerms(hash, () => [{ id: 'sq', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } }]);
    // A binary column held is read at its share.
    mde = { value: 2.0723456, se: 0.0131, unit: 'percent', at: { educ: 12.5634, female: 0.4791 } };
    await store.actions.estimate(threadId, draftOf(model(['educ', 'educsq', 'female'])));
    const both = show(threadId);
    await settled();
    expect(bar()).toContain('about 2.07% of wage per one more educ, at the average educ (12.563) and the share of female (0.479)');
    both.unmount();
    mde = { value: 2.0723456, se: 0.0131, unit: 'percent', at: { educ: 12.5634 } };
    await store.actions.estimate(threadId, draftOf(model(['educ', 'educsq', 'exper'])));
    show(threadId);
    await settled();
    expect(bar()).toContain('about 2.07% of wage per one more educ, at the average educ (12.563)');
    // The SE beside it is the one the effect at the mean was made from, not educ's own 0.0074.
    expect(mdeRows()).toEqual([
      ['Smallest detectable effect', 'about 2.07% of wage per one more educ, at the average educ (12.563)'],
      ['SE of educ’s effect (HC1)', '0.013'],
    ]);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    await waitFor(() => {
      expect(expanded()?.textContent).toContain('about 2.0723456% of wage per one more educ, at the average educ (12.563400)');
    });
    for (const secret of secrets) expect(page(), secret).not.toContain(secret);
  });

  test('a right-to-left name in the detectable effect is isolated, in the bar and expanded, so the numbers beside it keep their order', async () => {
    const threadId = await ready();
    mde = { value: 0.5, se: 0.0074, unit: 'level', at: { عمر: 17.0234, دخل: 3 } };
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    const isolated = (rows: string) => [...document.querySelectorAll(`${rows} dd bdi`)].map((name) => name.textContent);
    expect(bar()).toContain('at the average عمر (17.023) and the average دخل (3.000)');
    expect(isolated('.decision-bar')).toEqual(['عمر', 'دخل']);
    expect(document.querySelector('.decision-bar .check-mde-row')?.getAttribute('title')).toContain('at the average \u2068عمر\u2069 (17.023) and the average \u2068دخل\u2069 (3.000)');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    await waitFor(() => {
      expect(isolated('.check-mde-full')).toEqual(['عمر', 'دخل']);
    });
  });

  test('5.5: with no SE to make it from, the detectable effect gives the engine’s reason in its place, before the lock and in the expanded view (section 8)', async () => {
    const why = 'The outcome doesn’t vary in the rows that decide the effect of educ.';
    mde = { unavailable: why };
    noSe = { own: why };
    const threadId = await ready();
    show(threadId);
    await settled();
    // The bar never cuts a reason off: it marks the effect and keeps the reason in the tooltip and the expanded view.
    expect(mdeRows(why)).toEqual([
      ['Smallest detectable effect', 'can’t be given'],
      ['The SE it needs (HC1)', 'can’t be given'],
    ]);
    expect(screen.getByRole('button', { name: 'Lock and see result' }).getAttribute('aria-disabled')).toBe('false');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    await waitFor(() => {
      expect(expanded()?.textContent).toContain(why);
    });
    for (const secret of secrets) expect(page(), secret).not.toContain(secret);
    expect(page()).not.toMatch(/undefined|NaN/);
  });

  test('MLR.5’s SE table marks each column the data can’t give, with the reason once under it (section 8)', async () => {
    n = 120;
    const why = 'The outcome doesn’t vary in the rows that decide the effect of educ.';
    const cellsOf = async () => {
      show(await ready());
      await settled();
      await userEvent.setup().click(row('MLR.5 Homo'));
      const peek = within(await screen.findByRole('dialog'));
      const line = peek.getByText('educ', { selector: 'td' }).closest('tr');
      expect(peek.getAllByText(`educ: ${why}`)).toHaveLength(1);
      for (const cell of line?.cells ?? []) expect(heard(cell)).toBe(cell.textContent === 'can’t be given' ? `educ: ${why}` : undefined);
      // The intercept is named as the other tables name it.
      expect(peek.getByText('constant', { selector: 'td' })).toBeTruthy();
      expect(peek.queryByText('const', { selector: 'td' })).toBeNull();
      for (const secret of secrets) expect(page(), secret).not.toContain(secret);
      cleanup();
      return [...(line?.cells ?? [])].map((c) => c.textContent);
    };
    const mark = 'can’t be given';
    // SE (HC1), SE (HC3), SE (classical), as the results table orders them.
    noSe = { classical: why };
    expect(await cellsOf()).toEqual(['educ', '0.007', '0.011', mark]);
    noSe = { own: why };
    expect(await cellsOf()).toEqual(['educ', mark, '0.011', '0.007']);
    noSe = { hc3: why };
    expect(await cellsOf()).toEqual(['educ', '0.007', mark, '0.007']);
  });

  test.each([
    ['classical', { own: true, classical: true }, ['can’t be given', '0.011']],
    ['HC3', { own: true, hc3: true }, ['can’t be given', '0.007']],
  ] as const)('MLR.5’s SE table marks a %s model’s SE the data can’t give in its one column (rule 10, section 8)', async (se, none, ses) => {
    n = 120;
    const why = `There is no ${se} SE.`;
    // The column not drawn has a reason of its own, which nothing on the card would explain.
    noSe = Object.fromEntries(Object.keys(none).map((column) => [column, column === 'own' ? why : 'The same, in other words.']));
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se }));
    show(threadId);
    await settled();
    await userEvent.setup().click(row('MLR.5 Homo'));
    const peek = within(await screen.findByRole('dialog'));
    const line = peek.getByText('educ', { selector: 'td' }).closest('tr');
    expect([...(line?.cells ?? [])].map((c) => c.textContent)).toEqual(['educ', ...ses]);
    expect(peek.getAllByText(`educ: ${why}`)).toHaveLength(1);
    expect(peek.queryByText(/in other words/)).toBeNull();
  });

  test('MLR.5’s SE table has no HC3 column outside a small-sample estimand (rule 10)', async () => {
    show(await ready());
    await settled();
    await userEvent.setup().click(row('MLR.5 Homo'));
    const table = within(await screen.findByRole('dialog')).getByText('educ', { selector: 'td' }).closest('table');
    expect(within(table as HTMLElement).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Term', 'HC1', 'Classical']);
  });

  test('5.7: a 0/1 variable of interest’s detectable effect compares its two groups, and no hidden number of it shows before the lock', async () => {
    focus = 'female';
    show(await ready());
    await settled();
    expect(mdeRows()).toEqual([
      ['Smallest detectable effect', '0.021 of lwage for female = 1 against female = 0'],
      ['SE of female (HC1)', '0.007'],
    ]);
    for (const secret of secrets) expect(page(), secret).not.toContain(secret);
  });

  test('5.7: a column typed binary that the engine finds isn’t 0 and 1 has a detectable effect per one more of it', async () => {
    focus = 'female';
    zeroOne = [];
    show(await ready());
    await settled();
    expect(mdeRows()[0]).toEqual(['Smallest detectable effect', '0.021 of lwage per one more female']);
  });

  test('nothing in Check calls reveal, imports the bridge or reads a full result', () => {
    const dir = import.meta.dirname;
    for (const file of readdirSync(dir).filter((f) => /\.tsx?$/.test(f) && !f.includes('.test.'))) {
      const source = readFileSync(path.join(dir, file), 'utf8');
      expect(source, file).not.toMatch(/\breveal\s*\(|\.reveal\b|engine-bridge|EstimateResult|RunResults|TestResult\b|contracts\/src\/engine/);
    }
  });

  test("criterion 10: each testable card's status follows its test at 5 percent on the current run, and changes with the run", async () => {
    p = { reset: { p: 0.2111, rejects: false }, breuschPagan: { p: 0.01, rejects: true }, white: { p: 0.2, rejects: false }, jarqueBera: { p: 0.0001, rejects: true } };
    const threadId = await ready();
    const first = show(threadId);
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe('Looks fine');
    expect(statusOf('MLR.5 Homo')).toBe('Violated');
    // HC1 makes normality unneeded, so Jarque-Bera's rejection stays inside the card (5.6).
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(statusOf('MLR.3 No perfect')).toBe('Looks fine');
    expect(statusOf('MLR.2 Random')).toBe("Can't be tested");
    expect(statusOf('MLR.4 Zero')).toBe("Can't be tested");
    expect(row('MLR.5 Homo').textContent).toContain('Handled by robust SEs');
    first.unmount();

    p = { reset: { p: 0.003, rejects: true }, breuschPagan: { p: 0.3, rejects: false }, white: { p: 0.4, rejects: false }, jarqueBera: { p: 0.6, rejects: false } };
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe('Violated');
    expect(statusOf('MLR.5 Homo')).toBe('Looks fine');
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    // The card says what the rejection means and how strong it is at this n, and its table carries no heading of its own.
    await userEvent.setup().click(row('MLR.1 Linear'));
    const card = await screen.findByRole('dialog');
    expect(card.textContent).toContain('RESET rejects the functional form (p\u00a0=\u00a00.003, n\u00a0=\u00a0526). A square, a log or an interaction may be missing; the model is still linear in its parameters.');
    expect(within(card).queryByRole('heading', { name: /^Tests?$/ })).toBeNull();
  });

  test('5.6: MLR.6 looks fine on a Jarque-Bera rejection; the card still leads with the rejection', async () => {
    p = { jarqueBera: { p: 0.0001, rejects: true } };
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    const robust = show(threadId);
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').textContent).toContain('Not needed: robust SEs, 526 rows');
    const user = userEvent.setup();
    await user.click(row('MLR.6 Normality'));
    const card = await screen.findByRole('dialog');
    expect(card.querySelector('.peek-title [role="img"]')?.getAttribute('aria-label')).toBe('Looks fine');
    expect(card.querySelector('.read')?.textContent).toBe('Jarque-Bera rejects normal residuals. Not needed: robust SEs.');
    expect(card.textContent).toContain('Skewness of the residuals');
    expect(card.textContent).toContain('Kurtosis of the residuals');
    expect(within(card).getByText('Q-Q plot of the residuals')).toBeTruthy();
    await user.keyboard('{Escape}');
    // The lock records the same status: MLR.6 isn't open.
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).not.toContain('MLR.6');
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[2]).toEqual(['mlr2', 'mlr4']);
    robust.unmount();

    // P2.1: classical SEs with no HC3 column mean 250 rows or more, so the tests rest on large-sample results.
    await store.actions.unlock(threadId);
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se: 'classical' }));
    show(threadId);
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').textContent).toContain('Not needed: 526 rows');
    await user.click(row('MLR.6 Normality'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe('Jarque-Bera rejects normal residuals. Not needed: with 526 rows the tests rest on large-sample results.');
  });

  test('5.6: classical SEs in a small-sample estimand: the conclusion follows HC3, so normality is not needed, and the row and card name HC3', async () => {
    n = 120;
    p = { jarqueBera: { p: 0.0001, rejects: true } };
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se: 'classical' }));
    show(threadId);
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').textContent).toContain('Not needed: HC3 SEs, 120 rows');
    const user = userEvent.setup();
    await user.click(row('MLR.6 Normality'));
    const card = await screen.findByRole('dialog');
    expect(card.querySelector('.read')?.textContent).toBe('Jarque-Bera rejects normal residuals. Not needed: the conclusion follows the HC3 SEs.');
  });

  test.each([
    { ses: 'robust SEs', se: 'HC1', rows: 526, says: 'Not needed: robust SEs, 526 rows', card: 'Not needed: robust SEs.' },
    { ses: 'classical SEs beside HC3', se: 'classical', rows: 120, says: 'Not needed: HC3 SEs, 120 rows', card: 'Not needed: the conclusion follows the HC3 SEs.' },
    { ses: 'classical SEs in a large sample', se: 'classical', rows: 526, says: 'Not needed: 526 rows', card: 'Not needed: with 526 rows the tests rest on large-sample results.' },
  ] as const)('5.6: with $ses MLR.6 reads not needed when Jarque-Bera doesn’t reject too, and its card says why', async ({ se, rows, says, card }) => {
    n = rows;
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se }));
    show(threadId);
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').querySelector('.check-found')?.textContent).toBe(says);
    await userEvent.setup().click(row('MLR.6 Normality'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe(`No evidence against normal residuals. ${card}`);
  });

  test('5.6: robust SEs in a small-sample estimand: MLR.6 keeps the robust wording beside an HC3 column', async () => {
    n = 120;
    p = { jarqueBera: { p: 0.0001, rejects: true } };
    show(await ready());
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').textContent).toContain('Not needed: robust SEs, 120 rows');
    await userEvent.setup().click(row('MLR.6 Normality'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe('Jarque-Bera rejects normal residuals. Not needed: robust SEs.');
  });

  test('5.6: robust SEs in a small-sample estimand: MLR.5 keeps the robust wording beside an HC3 column', async () => {
    n = 120;
    p = { breuschPagan: { p: 0.01, rejects: true } };
    show(await ready());
    await settled();
    expect(statusOf('MLR.5 Homo')).toBe('Violated');
    expect(row('MLR.5 Homo').textContent).toContain('Handled by robust SEs');
    await userEvent.setup().click(row('MLR.5 Homo'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe("Breusch-Pagan rejects equal spread; White doesn't. Handled by robust SEs.");
  });

  test('5.6: classical SEs in a small-sample estimand: an MLR.5 rejection is handled by the HC3 column, and the status still follows the test', async () => {
    n = 120;
    p = { breuschPagan: { p: 0.01, rejects: true } };
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se: 'classical' }));
    show(threadId);
    await settled();
    expect(statusOf('MLR.5 Homo')).toBe('Violated');
    expect(row('MLR.5 Homo').textContent).toContain('Handled by HC3 SEs');
    await userEvent.setup().click(row('MLR.5 Homo'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe("Breusch-Pagan rejects equal spread; White doesn't. Handled by the HC3 SEs.");
  });

  test('5.6: the MLR.5 card says robust SEs handle a rejection, and MLR.6 says what inference rests on whatever the test found', async () => {
    p = { breuschPagan: { p: 0.01, rejects: true } };
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.5 Homo'));
    // Concise leads with a short line in words; the engine's full sentences wait for Detailed.
    const mlr5 = await screen.findByRole('dialog');
    expect(within(mlr5).getByText("Breusch-Pagan rejects equal spread; White doesn't.").tagName).toBe('B');
    expect(mlr5.textContent).toContain('Handled by robust SEs.');
    expect(mlr5.textContent).not.toContain('at the 5 percent level');
    await user.click(screen.getByRole('button', { name: /^Next card/ }));
    await waitFor(() => {
      expect(peekTitle()).toContain('MLR.6 Normality');
    });
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(screen.getByRole('dialog').textContent).toContain('No evidence against normal residuals.');
    expect(screen.getByRole('dialog').textContent).not.toContain('inference rests on large-sample results');
    await act(() => store.actions.setSettings({ explanations: 'detailed' }));
    expect(within(screen.getByRole('dialog')).getByRole('complementary', { name: 'Notes' }).textContent).toContain('inference rests on large-sample results, not on normality');
  });

  test("5.6: the engine's diagnostics as it sends them: VIF with SE ×, the closest pairs, skewness and kurtosis, and the influential rows at its cut-off", async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    // The engine names rows 11 and 13 (counted from 0) above its cut-off of 0.5; 4/n here would give one row.
    expect(row('Influential points').textContent).toContain('2 above the cut-off');
    const user = userEvent.setup();
    await user.click(row('MLR.3 No perfect'));
    const mlr3 = await screen.findByRole('dialog');
    expect(within(mlr3).getByRole('columnheader', { name: 'SE ×' })).toBeTruthy();
    expect(within(mlr3).getByRole('row', { name: /exper 14.21 3.77/ })).toBeTruthy();
    expect(within(mlr3).getByRole('row', { name: /exper, tenure 0.499/ })).toBeTruthy();
    // No pair has a reason to move together, so there is no Why column.
    expect(within(mlr3).queryByRole('columnheader', { name: 'Why' })).toBeNull();
    expect(mlr3.querySelectorAll('svg.bar')).toHaveLength(3);
    // A long name may break after each underscore, never inside a word.
    const cell = within(within(mlr3).getByRole('row', { name: /^years_of_schooling 1.20/ })).getAllByRole('cell')[0];
    expect(cell?.textContent).toBe('years_of_schooling');
    expect(cell?.innerHTML).toBe('years_<wbr>of_<wbr>schooling');
    // Expanded, the two-column view keeps the VIF bars.
    await user.click(within(mlr3).getByRole('button', { name: 'Expand MLR.3 No perfect collinearity' }));
    await waitFor(() => {
      expect(expanded()).not.toBeNull();
    });
    expect(within(expanded() ?? document.body).getByRole('columnheader', { name: /^0 to 15/ })).toBeTruthy();
    expect(expanded()?.querySelectorAll('svg.bar')).toHaveLength(3);
    await closeExpanded(user);
    await user.click(row('MLR.6 Normality'));
    await waitFor(() => {
      expect(peekTitle()).toContain('MLR.6 Normality');
    });
    expect(within(screen.getByRole('dialog')).getByRole('row', { name: /Skewness of the residuals 0.77/ })).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('row', { name: /Kurtosis of the residuals 5.68/ })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /^Next card/ }));
    await waitFor(() => {
      expect(peekTitle()).toContain('Influential points');
    });
    const influence = screen.getByRole('dialog');
    expect(influence.textContent).toContain('2 points above the cut-off');
    expect(within(influence).getByRole('columnheader', { name: 'Studentized residual' })).toBeTruthy();
    expect(within(influence).getByRole('row', { name: 'row 14 0.900 2.500 3.141' })).toBeTruthy();
    expect(within(influence).getByRole('row', { name: /^row 12 0.200 0.600 .1.200$/ })).toBeTruthy();
    expect(within(influence).getByRole('img', { name: /2 rows lie above it/ }).textContent).toContain('0.500');
  });

  test('MLR.3: the closest pairs show a Why column once some pair has a reason, such as a variable and its log', async () => {
    pairs = [
      { terms: ['wage', 'lwage'], correlation: 0.9512 },
      { terms: ['exper', 'tenure'], correlation: 0.4991 },
    ];
    const threadId = await ready();
    show(threadId);
    await settled();
    await userEvent.setup().click(row('MLR.3 No perfect'));
    const mlr3 = await screen.findByRole('dialog');
    expect(within(mlr3).getByRole('columnheader', { name: 'Why' })).toBeTruthy();
    expect(within(mlr3).getByRole('row', { name: 'wage, lwage 0.951 a variable and its log' })).toBeTruthy();
    expect(within(mlr3).getByRole('row', { name: 'exper, tenure 0.499' })).toBeTruthy();
  });

  test('MLR.3: a pair’s reason reads the recipes the columns had when the run was asked for, whatever they are named since (5.1)', async () => {
    pairs = [{ terms: ['wage', 'lwage'], correlation: 0.9512 }];
    const threadId = await ready();
    await store.actions.setColumnRecipe(hash, 'lwage', null);
    show(threadId);
    await settled();
    await userEvent.setup().click(row('MLR.3 No perfect'));
    expect(within(await screen.findByRole('dialog')).getByRole('row', { name: 'wage, lwage 0.951 a variable and its log' })).toBeTruthy();
  });

  test('criterion 8: the lock dialog lists the open cards, Lock anyway calls lock once with them, and Why switch comes only after a look on another model', async () => {
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    const first = show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    expect(lock).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Lock with 2 assumptions open?');
    expect(dialog.textContent).toContain('MLR.2 Random sampling');
    expect(dialog.textContent).toContain('MLR.4 Zero conditional mean');
    expect(dialog.textContent).toContain('Pre-specified');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe('Back to the assumptions');
    });
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).not.toBeNull();
    });
    expect(lock).toHaveBeenCalledTimes(1);
    expect(lock.mock.calls[0]?.slice(1, 3)).toEqual([written?.runs[0]?.id, ['mlr2', 'mlr4']]);
    await waitFor(() => {
      expect(written?.runs[0]?.lookedAt).toBeDefined();
    });
    first.unmount();

    // Changing the model unlocks it; locking the new one, after the first look, asks why and names the label it would get.
    await store.actions.unlock(threadId);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const again = await screen.findByRole('alertdialog');
    expect(again.textContent).toContain('Chosen after looking at 1 of 2 models');
    expect(again.textContent).not.toContain('Pre-specified');
    await user.type(within(again).getByRole('textbox', { name: /Why switch to this model\?/ }), 'tenure is a channel of education');
    await user.click(within(again).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(2);
    });
    expect(lock.mock.calls[1]?.[3]).toBe('tenure is a channel of education');
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  });

  test.each([
    ['today: the time alone', 0],
    ['another day: the date with the time', 2],
  ])('the lock dialog dates the last look as the clock does, %s', async (_, daysLater) => {
    const lookedAt = '2026-12-13T09:30:00.000Z';
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(lookedAt));
    const threadId = await ready();
    await store.actions.lock(threadId, store.shownRun(threadId)?.id ?? '', []);
    await store.actions.unlock(threadId);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    const now = new Date(Date.parse(lookedAt) + daysLater * 86_400_000);
    vi.setSystemTime(now);
    show(threadId);
    await settled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toMatch(/You saw Run \d+'s result at /);
    expect(dialog.textContent).toContain(`'s result at ${clock(lookedAt, now)}. `);
  });

  test('criterion 9: relocking the model locked at the first look asks no Why switch', async () => {
    const threadId = await ready();
    const a = store.shownRun(threadId)?.id ?? '';
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    const b = (await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, b, []);
    await store.actions.unlock(threadId);
    store.actions.showRun(threadId, a);
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).queryByRole('textbox')).toBeNull();
    expect(dialog.textContent).not.toContain('Chosen after looking');
  });

  test('4.3: the dialog opens on the first look even with every card reasoned through, Enter goes back, and a later lock of the same model goes straight to Result', async () => {
    const threadId = await ready();
    await allReasoned(threadId);
    const lock = vi.spyOn(store.actions, 'lock');
    const first = show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    expect(lock).not.toHaveBeenCalled();
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Lock this model and see the result on educ?');
    expect(dialog.textContent).toContain('First lock in this estimand: Pre-specified if it is the model you report');
    expect(within(dialog).getByRole('button', { name: 'Why: Why lock before looking' })).toBeTruthy();
    await waitFor(() => {
      expect(document.activeElement?.textContent).toBe('Back to Check');
    });
    await user.keyboard('{Enter}');
    await waitFor(() => {
      expect(screen.queryByRole('alertdialog')).toBeNull();
    });
    expect(lock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock and see result' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    await waitFor(() => {
      expect(written?.runs[0]?.lookedAt).toBeDefined();
    });
    first.unmount();

    await store.actions.unlock(threadId);
    show(threadId);
    await settled();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(2);
    });
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  });

  test("a lock that fails keeps the Why switch answer for the next try", async () => {
    const threadId = await ready();
    const a = store.shownRun(threadId)?.id ?? '';
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    vi.spyOn(store.actions, 'lock').mockRejectedValueOnce(new Error('The disk is full.'));
    const fail = vi.spyOn(store.actions, 'fail');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await user.type(within(await screen.findByRole('alertdialog')).getByRole('textbox', { name: /Why switch/ }), 'tenure belongs');
    await user.click(screen.getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(fail).toHaveBeenCalledWith(new Error('The disk is full.'));
    });
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    expect(within(await screen.findByRole('alertdialog')).getByRole('textbox', { name: /Why switch/ })).toHaveProperty('value', 'tenure belongs');
  });

  test.each([
    ['the first look, through the dialog', false],
    ['a relock, straight from the bar', true],
  ])('rules 2 and 5: Lock keeps focus while it locks, and however often it is pressed makes one lock and at most one look (%s)', async (_, relock) => {
    const threadId = await ready();
    await allReasoned(threadId);
    if (relock) {
      await store.actions.lock(threadId, store.shownRun(threadId)?.id ?? '', []);
      await store.actions.unlock(threadId);
    }
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await settled();
    const from = appended.length;
    const { promise, resolve: release } = Promise.withResolvers<undefined>();
    appending = promise;
    const user = userEvent.setup();
    const button = screen.getByRole('button', { name: 'Lock and see result' });
    await user.click(button);
    if (!relock) await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock and see result' }));
    await waitFor(() => {
      expect(button.getAttribute('aria-disabled')).toBe('true');
    });
    expect(document.activeElement).toBe(button);
    expect(button.getAttribute('aria-description')).toBe('Locking…');
    await user.click(button);
    expect(screen.queryByRole('alertdialog')).toBeNull();
    await user.keyboard('{Enter}');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    appending = null;
    release(undefined);
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).not.toBeNull();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(lock).toHaveBeenCalledTimes(1);
    const since = appended.slice(from);
    expect(since.filter((e) => e.type === 'lock')).toHaveLength(1);
    expect(since.filter((e) => e.type === 'look')).toHaveLength(relock ? 0 : 1);
  });

  test('rules 2 and 5: two presses on the dialog’s own lock button before React re-renders make one lock and one look', async () => {
    const threadId = await ready();
    await allReasoned(threadId);
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await settled();
    const from = appended.length;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const button = within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock and see result' });
    // In the app the popup stays clickable through its exit; jsdom unmounts it, so both presses land in one act.
    act(() => {
      button.click();
      button.click();
    });
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).not.toBeNull();
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(lock).toHaveBeenCalledTimes(1);
    const since = appended.slice(from);
    expect(since.filter((e) => e.type === 'lock')).toHaveLength(1);
    expect(since.filter((e) => e.type === 'look')).toHaveLength(1);
  });

  test('a lock that fails leaves Lock usable: the next press locks', async () => {
    const threadId = await ready();
    await allReasoned(threadId);
    show(threadId);
    await settled();
    const lock = vi.spyOn(store.actions, 'lock').mockRejectedValueOnce(new Error('The disk is full.'));
    const fail = vi.spyOn(store.actions, 'fail');
    const user = userEvent.setup();
    const press = async () => {
      await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock and see result' }));
    };
    await press();
    await waitFor(() => {
      expect(fail).toHaveBeenCalledWith(new Error('The disk is full.'));
    });
    await press();
    expect(lock).toHaveBeenCalledTimes(2);
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).not.toBeNull();
    });
  });

  test('locking before the checks answer lists the testable cards as still checking, and records them open', async () => {
    const threadId = await ready();
    checking = new Promise(() => undefined);
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await waitFor(() => {
      expect(bar()).toContain('0.021');
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    for (const card of ['MLR.1 Linear in parameters', 'MLR.3 No perfect collinearity', 'MLR.5 Homoskedasticity', 'MLR.6 Normality']) expect(dialog.textContent).toContain(`${card} · still checking`);
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[2]).toEqual(['mlr1', 'mlr3', 'mlr2', 'mlr4', 'mlr5', 'mlr6']);
  });

  test.each([
    ['classical', ['classical', 'HC3'], ['Term', 'Classical', 'HC3']],
    ['HC3', ['HC3', 'classical'], ['Term', 'HC3', 'Classical']],
    ['HC1', ['HC1', 'HC3', 'classical'], ['Term', 'HC1', 'HC3', 'Classical']],
  ] as const)("rule 10: beside a %s model no SE type shows twice, in RESET's rows or in MLR.5's standard errors, the model's own first, then HC3, then classical", async (se, resetRows, seColumns) => {
    n = 120;
    beside = { reset: { classical: { statistic: 0.6, df: [2, 1515], p: 0.554 }, hc3: { statistic: 0.47, df: [2, 1514], p: 0.627 } } };
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se }));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.1 Linear'));
    const mlr1 = await screen.findByRole('dialog');
    const cells = (table: HTMLElement) => within(table).getAllByRole('row').map((r) => [...(r as HTMLTableRowElement).cells].map((c) => c.textContent));
    const reset = cells(within(mlr1).getByRole('table')).slice(1);
    expect(reset.map((r) => r[1])).toEqual(resetRows);
    expect(reset.find((r) => r[1] === 'classical')?.[2]).toBe(se === 'classical' ? 'F(2, 515) = 1.56' : 'F(2, 1,515) = 0.60');
    expect(reset.find((r) => r[1] === 'HC3')?.[2]).toBe(se === 'HC3' ? 'F(2, 515) = 1.56' : 'F(2, 1,514) = 0.47');
    await user.click(row('MLR.5 Homo'));
    await waitFor(() => {
      expect(peekTitle()).toContain('MLR.5 Homoskedasticity');
    });
    const [, ses] = within(screen.getByRole('dialog')).getAllByRole('table');
    expect(cells(ses as HTMLElement)[0]).toEqual(seColumns);
  });

  test('rule 10: from 250 rows MLR.5’s standard errors have no HC3 column', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    await userEvent.setup().click(row('MLR.5 Homo'));
    const [, ses] = within(await screen.findByRole('dialog')).getAllByRole('table');
    expect(within(ses as HTMLElement).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Term', 'HC1', 'Classical']);
  });

  test("rule 10: MLR.1's lead gives the p its verdict follows, HC3's in a small-sample estimand, as its row in the list does", async () => {
    n = 40;
    p = { reset: { p: 0.554, rejects: false } };
    beside = { reset: { classical: { statistic: 0.6, df: [2, 1515], p: 0.554 }, hc3: { statistic: 0.47, df: [2, 1514], p: 0.627 } } };
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se: 'classical' }));
    show(threadId);
    await settled();
    expect(row('MLR.1 Linear').textContent).toContain('RESET p = 0.627');
    await userEvent.setup().click(row('MLR.1 Linear'));
    expect((await screen.findByRole('dialog')).querySelector('.read')?.textContent).toBe('RESET finds no missing nonlinearity (p\u00a0=\u00a00.627, n\u00a0=\u00a040).');
  });

  test("5.6: MLR.3's row says what its tick is for, no exact combination, before the highest VIF, however large", async () => {
    vif = [
      { term: 'year', value: 39_399_827_339_671.19, seFactor: 6_276_928.18 },
      { term: 'year2', value: 39_399_000_000_000, seFactor: 6_276_862.27 },
    ];
    show(await ready());
    await settled();
    expect(statusOf('MLR.3 No perfect')).toBe('Looks fine');
    expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe('No exact combination · highest VIF 39,399,827,339,671.19');
    await userEvent.setup().click(row('MLR.3 No perfect'));
    expect((await screen.findByRole('dialog')).textContent).toContain('Highest VIF 39,399,827,339,671.19 · year · a precision cost, not a violation');
  });

  test('5.6: coming back to Check on the same run shows its plots and tables without asking the engine again, so a lock lists no card as still checking', async () => {
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    const first = show(threadId);
    await settled();
    first.unmount();
    // A test or diagnose asked of the engine now would never answer.
    checking = new Promise(() => undefined);
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).not.toContain('still checking');
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[2]).toEqual(['mlr2', 'mlr4']);
  });

  test("5.6: another model's plots and tables are asked for, never answered with the last model's", async () => {
    const threadId = await ready();
    const first = show(threadId);
    await settled();
    first.unmount();
    vif = VIFS.map((v) => ({ ...v, value: v.value * 2 }));
    await store.actions.estimate(threadId, draftOf(model([focus, 'exper'])));
    show(threadId);
    await waitFor(() => {
      expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe('No exact combination · highest VIF 28.42');
    });
  });

  test("5.6: plots and tables that failed are asked for again on coming back to Check", async () => {
    diagnoseRefusal = { kind: 'internal', message: 'The engine stopped.' };
    const threadId = await ready();
    const first = show(threadId);
    await settled();
    expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe("VIF didn't finish");
    first.unmount();
    diagnoseRefusal = null;
    show(threadId);
    await waitFor(() => {
      expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe('No exact combination · highest VIF 14.21');
    });
  });

  /** Opens MLR.1 from its row, then its expanded view, checking each says lead and why, with no table, dash or loading state. */
  async function mlr1Says(user: ReturnType<typeof userEvent.setup>, lead: string, why: string) {
    await user.click(row('MLR.1 Linear'));
    const card = await screen.findByRole('dialog');
    expect(card.querySelector('.peek-main .read')?.textContent).toBe(`${lead}. ${why}`);
    expect(card.querySelector('[aria-busy]')).toBeNull();
    expect(within(card).queryByRole('table')).toBeNull();
    await waitFor(() => {
      expect(card.querySelector('svg.plot')).not.toBeNull();
    });
    await user.click(within(card).getByRole('button', { name: /^Expand / }));
    await waitFor(() => {
      expect(expanded()?.querySelector('.read')?.textContent).toBe(`${lead}. ${why}`);
    });
    await closeExpanded(user);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  }

  test("5.6: when the data can't give RESET, MLR.1 can't be tested: its card says why beside the residual plot, and the lock dialog doesn't call it still checking", async () => {
    const why = 'Its squares and cubes add nothing new to this model.';
    refused = { reset: { kind: 'no-test', message: why } };
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe("Can't be tested");
    expect(row('MLR.1 Linear').querySelector('.check-found')?.textContent).toBe("RESET can't be run on this model");
    const user = userEvent.setup();
    await mlr1Says(user, "RESET can't be run on this model", why);
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain("MLR.1 Linear in parameters · RESET can't be run on this model");
    expect(dialog.textContent).not.toContain('still checking');
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[2]).toEqual(['mlr1', 'mlr2', 'mlr4']);
  });

  test('a test that fails leaves no card loading: the card says what went wrong where its test would be, and the others still answer', async () => {
    const why = 'The engine couldn’t finish this, so there is no answer.';
    refused = { reset: { kind: 'internal', message: why }, white: { kind: 'internal', message: why } };
    show(await ready());
    await settled();
    expect(statusOf('MLR.1 Linear')).toBe('Not checked');
    expect(row('MLR.1 Linear').querySelector('.check-found')?.textContent).toBe("RESET didn't finish");
    const user = userEvent.setup();
    await mlr1Says(user, "RESET didn't finish", why);
    await user.click(row('MLR.5 Homoskedasticity'));
    const card = await screen.findByRole('dialog');
    // The lead is what the test that did answer found; why the other has no numbers follows.
    expect([...card.querySelectorAll('.read')].map((line) => line.textContent)).toEqual(["Breusch-Pagan doesn't reject equal spread.", `White (special form) didn't finish. ${why}`]);
    expect(within(card).getAllByRole('table')[0]?.textContent).toContain('Breusch-Pagan');
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain("MLR.1 Linear in parameters · RESET didn't finish");
    expect(dialog.textContent).not.toContain('still checking');
  });

  test('a row whose studentized residual the engine leaves out reads can’t be given, with the reason under the table, and the VIFs and plots still show (5.6)', async () => {
    noStudentized = 'A studentized residual is the row’s residual in standard deviations estimated without that row. Without row 14 the model fits every other row exactly, within rounding, so there is no such standard deviation.';
    const threadId = await ready();
    show(threadId);
    await settled();
    await waitFor(() => {
      expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toMatch(/highest VIF 14\.21$/i);
    });
    expect(statusOf('MLR.3 No perfect')).toBe('Looks fine');
    expect(row('Influential points').textContent).toContain('2 above the cut-off');
    const user = userEvent.setup();
    await user.click(row('Influential points'));
    const influence = await screen.findByRole('dialog');
    const withheld = within(influence).getByRole('row', { name: 'row 14 0.900 2.500 can’t be given' });
    expect(heard(withheld.lastElementChild)).toBe(noStudentized);
    expect(within(influence).getByRole('row', { name: /^row 12 0.200 0.600 .1.200$/ })).toBeTruthy();
    expect(within(influence).getByText(noStudentized)).toBeTruthy();
    expect(within(influence).getByRole('img', { name: /2 rows lie above it/ })).toBeTruthy();
  });

  test('why a studentized residual is left out isn’t said when every row the table shows has one', async () => {
    noStudentized = 'Without row 11 the model fits every other row exactly.';
    without = 0;
    show(await ready());
    await settled();
    await userEvent.setup().click(row('Influential points'));
    const influence = within(await screen.findByRole('dialog'));
    expect(influence.getByRole('row', { name: 'row 14 0.900 2.500 3.141' })).toBeTruthy();
    expect(influence.queryByText(noStudentized)).toBeNull();
    expect(influence.queryByText('can’t be given')).toBeNull();
  });

  test('when diagnose fails, no card that reads it keeps loading or looks fine: each says what went wrong, and the tests still answer', async () => {
    const why = "Perfectly collinear: exper and tenure. One is an exact combination of the others, so their separate effects can't be estimated (MLR.3). Leave one of them out.";
    diagnoseRefusal = { kind: 'collinear', message: why, terms: ['exper', 'tenure'] };
    const threadId = await ready();
    const fail = vi.spyOn(store.actions, 'fail');
    show(threadId);
    await settled();
    await waitFor(() => {
      expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe("VIF didn't finish");
    });
    expect(statusOf('MLR.3 No perfect')).toBe('Not checked');
    expect(row('Influential points').querySelector('.check-found')?.textContent).toBe("Cook's distance didn't finish");
    expect(statusOf('MLR.1 Linear')).toBe('Looks fine');
    expect(fail).not.toHaveBeenCalledWith(expect.objectContaining({ message: why }));
    const user = userEvent.setup();
    const says = {
      'MLR.1 Linear': `The residual plot didn't finish. ${why}`,
      'MLR.3 No perfect': `VIF didn't finish. ${why}`,
      'MLR.5 Homoskedasticity': `The residual plot didn't finish. ${why}`,
      'MLR.6 Normality': `Skewness, kurtosis and the Q-Q plot didn't finish. ${why}`,
      'Influential points': `Cook's distance didn't finish. ${why}`,
    };
    for (const [name, said] of Object.entries(says)) {
      await user.click(row(name));
      const card = await screen.findByRole('dialog');
      expect([...card.querySelectorAll('.read')].map((read) => read.textContent), name).toContain(said);
      expect(card.querySelector('[aria-busy], .skeleton'), name).toBeNull();
      expect(card.querySelector('svg.plot'), name).toBeNull();
      if (name === 'MLR.3 No perfect') {
        await user.click(within(card).getByRole('button', { name: /^Expand / }));
        await waitFor(() => {
          expect(expanded()?.querySelector('.read')?.textContent).toBe(said);
        });
        expect(expanded()?.querySelector('[aria-busy], .skeleton')).toBeNull();
        await closeExpanded(user);
      }
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    }
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain("MLR.3 No perfect collinearity · VIF didn't finish");
    expect(dialog.textContent).not.toContain('still checking');
  });

  async function cardsSay(says: Record<string, string[]>) {
    const user = userEvent.setup();
    const messages = (card: HTMLElement | null) => [...(card?.querySelectorAll('.read') ?? [])].map((read) => read.textContent);
    for (const [name, said] of Object.entries(says)) {
      await user.click(row(name));
      const card = await screen.findByRole('dialog');
      expect(messages(card), name).toEqual(said);
      expect(card.querySelector('[aria-busy], .skeleton, table, svg.plot'), name).toBeNull();
      await user.click(within(card).getByRole('button', { name: /^Expand / }));
      await waitFor(() => {
        expect(messages(expanded())[0], name).toBe(said[0]);
      });
      expect(expanded()?.querySelector('[aria-busy], .skeleton, table'), name).toBeNull();
      await closeExpanded(user);
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    }
  }

  test("5.6: when the run's view and diagnose both fail, every data check says it didn't finish, in its row, its card and the lock dialog", async () => {
    const why = 'The engine stopped.';
    diagnoseRefusal = { kind: 'internal', message: why };
    const threadId = await ready();
    const fail = vi.spyOn(store.actions, 'fail');
    vi.spyOn(store.actions, 'runView').mockRejectedValue(new Error(why));
    show(threadId);
    const found = {
      'MLR.1 Linear': "RESET didn't finish",
      'MLR.3 No perfect': "VIF didn't finish",
      'MLR.5 Homoskedasticity': "Breusch-Pagan didn't finish",
      'MLR.6 Normality': "Jarque-Bera didn't finish",
      'Influential points': "Cook's distance didn't finish",
    };
    await waitFor(() => {
      expect(row('MLR.3 No perfect').querySelector('.check-found')?.textContent).toBe("VIF didn't finish");
    });
    for (const [name, said] of Object.entries(found)) expect(row(name).querySelector('.check-found')?.textContent, name).toBe(said);
    for (const name of ['MLR.1 Linear', 'MLR.3 No perfect', 'MLR.5 Homoskedasticity', 'MLR.6 Normality']) expect(statusOf(name), name).toBe('Not checked');
    expect(document.querySelector('[aria-busy], .skeleton')).toBeNull();
    expect(document.querySelector('.decision-note')).toBeNull();
    expect(fail).toHaveBeenCalledWith(expect.objectContaining({ message: why }));
    await cardsSay({
      'MLR.1 Linear': [`RESET didn't finish. ${why}`, `The residual plot didn't finish. ${why}`],
      'MLR.3 No perfect': [`VIF didn't finish. ${why}`],
      'MLR.5 Homoskedasticity': [`Breusch-Pagan didn't finish. ${why}`, `White (special form) didn't finish. ${why}`, `The residual plot didn't finish. ${why}`],
      'MLR.6 Normality': [`Jarque-Bera didn't finish. ${why}`, `Skewness, kurtosis and the Q-Q plot didn't finish. ${why}`],
      'Influential points': [`Cook's distance didn't finish. ${why}`],
    });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    for (const line of ["MLR.1 Linear in parameters · RESET didn't finish", "MLR.3 No perfect collinearity · VIF didn't finish", "MLR.5 Homoskedasticity · Breusch-Pagan didn't finish", "MLR.6 Normality · Jarque-Bera didn't finish"])
      expect(dialog.textContent).toContain(line);
    expect(dialog.textContent).not.toContain('still checking');
  });

  test('5.6: with Jarque-Bera alone failing, MLR.6 says why and keeps skewness and kurtosis', async () => {
    refused = { jarqueBera: { kind: 'internal', message: 'The engine stopped.' } };
    show(await ready());
    await waitFor(() => {
      expect(row('MLR.6 Normality').querySelector('.check-found')?.textContent).toBe("Jarque-Bera didn't finish");
    });
    await userEvent.setup().click(row('MLR.6 Normality'));
    const card = await screen.findByRole('dialog');
    expect([...card.querySelectorAll('.check-said')].map((p) => p.textContent)).toEqual(["Jarque-Bera didn't finish. The engine stopped."]);
    expect(within(card).getAllByRole('row').slice(1).map((r) => r.textContent)).toEqual(['Skewness of the residuals0.77', 'Kurtosis of the residuals5.68']);
  });

  test.each(['before', 'after'])("5.6: when the run's view fails %s diagnose answers, MLR.3's row and card agree VIF didn't finish and none of diagnose's numbers show", async (order) => {
    const why = 'The engine stopped.';
    const threadId = await ready();
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    if (order === 'before') checking = held;
    let failView: () => void = () => undefined;
    vi.spyOn(store.actions, 'runView').mockReturnValue(
      new Promise((_, reject) => {
        failView = () => {
          reject(new Error(why));
        };
      }),
    );
    show(threadId);
    const found = () => row('MLR.3 No perfect').querySelector('.check-found')?.textContent;
    if (order === 'after')
      await waitFor(() => {
        expect(found()).toBe('No exact combination · highest VIF 14.21');
      });
    act(failView);
    await waitFor(() => {
      expect(found()).toBe("VIF didn't finish");
    });
    answer();
    // Lets a held diagnose answer land, so what follows reads the step after both.
    await act(() => new Promise((resolve) => setTimeout(resolve, 20)));
    expect(found()).toBe("VIF didn't finish");
    expect(row('Influential points').querySelector('.check-found')?.textContent).toBe("Cook's distance didn't finish");
    expect(statusOf('MLR.3 No perfect')).toBe('Not checked');
    await cardsSay({
      'MLR.3 No perfect': [`VIF didn't finish. ${why}`],
      'MLR.6 Normality': [`Jarque-Bera didn't finish. ${why}`, `Skewness, kurtosis and the Q-Q plot didn't finish. ${why}`],
      'Influential points': [`Cook's distance didn't finish. ${why}`],
    });
  });

  test("MLR.2's row says nothing about rows lost before the run's view arrives, or after it fails", async () => {
    const threadId = await ready();
    let failView: () => void = () => undefined;
    vi.spyOn(store.actions, 'runView').mockReturnValue(
      new Promise((_, reject) => {
        failView = () => {
          reject(new Error('The engine stopped.'));
        };
      }),
    );
    show(threadId);
    const found = () => row('MLR.2 Random').querySelector('.check-found');
    expect(found()?.textContent).toBe('');
    expect(found()?.querySelector('.skeleton')).not.toBeNull();
    act(failView);
    await waitFor(() => {
      expect(found()?.querySelector('.skeleton')).toBeNull();
    });
    expect(found()?.textContent).toBe('');
  });

  test("MLR.1, MLR.5 and MLR.6 show their loading state while the run's view is still to come", async () => {
    const threadId = await ready();
    vi.spyOn(store.actions, 'runView').mockReturnValue(new Promise(() => undefined));
    show(threadId);
    const user = userEvent.setup();
    for (const name of ['MLR.1 Linear', 'MLR.5 Homoskedasticity', 'MLR.6 Normality']) {
      await user.click(row(name));
      const card = await screen.findByRole('dialog');
      expect(card.querySelector('[aria-busy]'), name).not.toBeNull();
      await user.click(within(card).getByRole('button', { name: 'Done' }));
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
    }
  });

  test('5.6: a drawn diagram says it is an illustration; a plot of the run’s residuals does not', async () => {
    show(await ready());
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const caption = within(await screen.findByRole('dialog')).getByText('Illustration, not your data');
    expect(caption.closest('figure')?.querySelector('svg[role="img"]')).not.toBeNull();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    await user.click(row('MLR.1 Linear'));
    await screen.findByRole('dialog');
    expect(screen.getByRole('dialog').querySelector('svg.plot')).not.toBeNull();
    expect(screen.getByRole('dialog').textContent).not.toContain('Illustration');
  });

  test('rule 5: the residual plot carries no values on its axes until the lock, then its ends and 0', async () => {
    const threadId = await ready();
    const before = show(threadId);
    await settled();
    const user = userEvent.setup();
    const ticks = async () => {
      await user.click(row('MLR.1 Linear'));
      const card = await screen.findByRole('dialog');
      await waitFor(() => {
        expect(card.querySelector('svg.plot')).not.toBeNull();
      });
      return [...card.querySelectorAll('.plot-ticks text')].map((t) => t.textContent);
    };
    expect(await ticks()).toEqual([]);
    before.unmount();
    await store.actions.lock(threadId, store.shownRun(threadId)?.id ?? '', []);
    show(threadId);
    await settled();
    expect(await ticks()).toEqual(['−0.200', '0.150', '0.000', '1.000', '4.000']);
  });

  test('after the lock the step offers Unlock plainly: one unlock of this estimand and no other action, then Lock and see result again', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await user.click(await screen.findByRole('button', { name: 'Lock anyway' }));
    const unlockButton = await screen.findByRole('button', { name: 'Unlock' });
    const spies = Object.fromEntries(Object.keys(store.actions).map((name) => [name, vi.spyOn(store.actions, name as keyof typeof store.actions)]));
    await user.click(unlockButton);
    expect(await screen.findByRole('button', { name: 'Lock and see result' })).toBeTruthy();
    expect(spies.unlock).toHaveBeenCalledTimes(1);
    expect(spies.unlock).toHaveBeenCalledWith(threadId);
    for (const [name, spy] of Object.entries(spies)) if (name !== 'unlock') expect(spy, name).not.toHaveBeenCalled();
  });

  test('Check shows and locks the run on screen: after relocking an earlier run and unlocking, it stays on that run', async () => {
    const threadId = await ready();
    const a = store.shownRun(threadId)?.id ?? '';
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    // Cards are open, so the dialog comes first, even on a later lock that asks no Why switch.
    expect(lock).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[1]).toBe(a);
  });

  test('when Model reopens an earlier run, Check follows it', async () => {
    const threadId = await ready();
    const a = store.shownRun(threadId)?.id ?? '';
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    await act(() => store.actions.estimate(threadId, draftOf(model(['educ', 'exper', 'tenure']))));
    await settled();
    const lock = vi.spyOn(store.actions, 'lock');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    // Cards are open, so the dialog comes first, even on a later lock that asks no Why switch.
    expect(lock).not.toHaveBeenCalled();
    await user.click(await screen.findByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(lock).toHaveBeenCalledTimes(1);
    });
    expect(lock.mock.calls[0]?.[1]).toBe(a);
  });

  /** Check on Run 1 with Run 2 (+ female) asked for on Model just before: answers lets it in. */
  async function asked() {
    const threadId = await ready();
    const first = store.shownRun(threadId)?.id ?? '';
    const gate = Promise.withResolvers<undefined>();
    fitting = gate.promise;
    const estimating = store.actions.estimate(threadId, draftOf(model(['educ', 'exper', 'tenure', 'female'])), { parentId: first });
    open(threadId, 'check');
    show(threadId);
    await settled();
    const answers = async () => {
      gate.resolve(undefined);
      return (await act(() => estimating)).run.id;
    };
    return { threadId, first, answers, estimating, release: () => { gate.resolve(undefined); } };
  }
  const named = () => document.querySelector('.check-list .res-run')?.textContent;
  /** Mounted once: a hook mounted inside waitFor changes the page, which asks waitFor again without end. */
  const route = () => renderHook(() => store.useRoute()).result;

  test('5.6, rule 5: a model estimated while the lock dialog is open leaves it open on the run it names, and that is the run locked', async () => {
    const { threadId, first, answers } = await asked();
    const at = route();
    const user = userEvent.setup();
    expect(named()).toBe('Run 1: educ, exper, tenure');
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Run 1: educ, exper, tenure');
    const second = await answers();
    expect(second).not.toBe(first);
    expect(screen.getByRole('alertdialog')).toBe(dialog);
    expect(dialog.textContent).toContain('Run 1: educ, exper, tenure');
    expect(named()).toBe('Run 1: educ, exper, tenure');
    expect(screen.getByText('Run 2 is ready. Showing Run 1.')).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBe(first);
    });
    expect(appended.flatMap((e) => (e.type === 'look' ? [e.runId] : []))).toEqual([first]);
    await waitFor(() => {
      expect(at.current).toEqual({ screen: 'estimand', threadId, step: 'result' });
    });
  });

  test('5.6: the first model, asked for on Model and answered on Check, is just the one shown', async () => {
    const threadId = await ready();
    await store.actions.unlock(threadId);
    open(threadId, 'check');
    show(threadId);
    await act(() => store.actions.estimate(threadId, draftOf(model([focus, 'exper', 'tenure']))));
    expect(named()).toBe('Run 1: educ, exper, tenure');
    expect(screen.queryByText(/is ready/)).toBeNull();
  });

  test.each(['card', 'lock dialog'])('5.6, rule 10: an open %s stays open when the new model switches the small-sample rule on, and the readings follow it', async (what) => {
    const { answers } = await asked();
    const user = userEvent.setup();
    expect(bar()).toContain('0.021 of lw');
    if (what === 'card') await user.click(row('MLR.5 Homoskedasticity'));
    else await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const opened = await screen.findByRole(what === 'card' ? 'dialog' : 'alertdialog');
    n = 100;
    await answers();
    expect(screen.queryByRole(what === 'card' ? 'dialog' : 'alertdialog')).toBe(opened);
    expect(named()).toBe('Run 1: educ, exper, tenure');
    await waitFor(() => {
      expect(bar()).toContain('0.031 of lw');
    });
  });

  test('4.3: a Why switch reason typed for one run is not offered for the next one shown', async () => {
    const threadId = await ready();
    await store.actions.lock(threadId, store.shownRun(threadId)?.id ?? '', []);
    await store.actions.unlock(threadId);
    const [two, three] = [(await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])))).run.id, (await store.actions.estimate(threadId, draftOf(model(['educ'])))).run.id];
    show(threadId);
    const user = userEvent.setup();
    const why = async (runId: string) => {
      act(() => { store.actions.showRun(threadId, runId); });
      await settled();
      await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
      return within(await screen.findByRole('alertdialog')).getByRole('textbox', { name: /Why switch/ });
    };
    await user.type(await why(two), 'exper belongs');
    await user.click(screen.getByRole('button', { name: 'Back to the assumptions' }));
    expect(await why(three)).toHaveProperty('value', '');
    await user.click(screen.getByRole('button', { name: 'Back to the assumptions' }));
    expect(await why(two)).toHaveProperty('value', 'exper belongs');
  });

  test('5.6: an open card stays open on its run when another model is ready, and Show moves Check to that one', async () => {
    const { answers } = await asked();
    const user = userEvent.setup();
    await user.click(row('MLR.5 Homoskedasticity'));
    await screen.findByRole('dialog');
    mde = { value: 0.0999, se: 0.0074, unit: 'level' };
    const second = await answers();
    expect(peekTitle()).toContain('MLR.5');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Done' }));
    await user.click(await screen.findByRole('button', { name: 'Show Run 2' }));
    expect(named()).toBe('Run 2: + female');
    expect(screen.queryByText(/is ready/)).toBeNull();
    expect(document.activeElement).toBe(document.querySelector('.check-list'));
    await settled();
    expect(bar()).toContain('0.100 of lw');
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('Run 2: + female');
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBe(second);
    });
  });

  test.each(['left Check', 'shown another run there'])('5.6: a lock made once the user has %s opens nothing over them', async (how) => {
    const { threadId, first, answers } = await asked();
    const second = await answers();
    const gate = Promise.withResolvers<undefined>();
    appending = gate.promise;
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    await user.click(await screen.findByRole('button', { name: 'Lock anyway' }));
    if (how === 'left Check') act(() => { open(threadId, 'model'); });
    else await user.click(await screen.findByRole('button', { name: 'Show Run 2' }));
    const at = route();
    const was = at.current;
    await act(async () => {
      gate.resolve(undefined);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBe(first);
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(at.current).toEqual(was);
    expect(store.shownRun(threadId)?.id).toBe(second);
  });

  test('5.6: after a Clean change Check says its run is on the old data, in Model’s words, and points to Model', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    expect(screen.queryByText(/changed since Run/)).toBeNull();
    await act(() => store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'wage', op: '>', value: 0 } }]));
    expect(screen.getByText('Data changed since Run 1. Showing Run 1.')).toBeTruthy();
    for (const secret of secrets) expect(page()).not.toContain(secret);
    const navigate = vi.spyOn(store.actions, 'navigate');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate on Model' }));
    expect(navigate).toHaveBeenCalledWith({ screen: 'estimand', threadId, step: 'model' });
  });

  test('when the small-sample rule switches on, the step reloads the run on screen under it', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    expect(bar()).toContain('(HC1)');
    // A small model switches the rule on; the step still shows the first run while the change is half made.
    const { promise, resolve: release } = Promise.withResolvers<undefined>();
    writing = promise;
    n = 200;
    const estimated = store.actions.estimate(threadId, draftOf(model(['educ'])));
    await waitFor(() => {
      expect(bar()).toContain('(HC3)');
    });
    expect(bar()).toContain('0.031');
    writing = null;
    release(undefined);
    await act(() => estimated);
  });

  test('a lock pressed while the run is fitted again under the small-sample rule counts no reading from before it as checked (rule 10)', async () => {
    const { first, estimating, release } = await asked();
    const lock = vi.spyOn(store.actions, 'lock');
    const user = userEvent.setup();
    expect(row('MLR.1 Linear').textContent).toContain('0.500');
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).not.toContain('MLR.1');
    const gate = Promise.withResolvers<undefined>();
    checking = gate.promise;
    n = 100;
    // Not awaited: the estimate ends once the refits and their tests, held here, do.
    release();
    await waitFor(() => {
      expect(written?.threads[0]?.smallSample).toBe(true);
    });
    await waitFor(() => {
      expect(statusOf('MLR.1 Linear')).toBe('Not checked');
    });
    expect(row('MLR.1 Linear').textContent).not.toContain('0.500');
    expect(dialog.textContent).toContain('MLR.1');
    await user.click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    expect(lock.mock.calls[0]?.slice(0, 3)).toEqual([expect.any(String), first, expect.arrayContaining(['mlr1', 'mlr5'])]);
    checking = null;
    gate.resolve(undefined);
    await act(() => estimating);
    await waitFor(() => {
      expect(written?.threads[0]?.lockedRunId).toBe(first);
    });
  });

  test('an expanded detectable effect says why when the run gets no answer under the small-sample rule', async () => {
    const { answers } = await asked();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Expand the minimum detectable effect' }));
    const wide = () => document.querySelector('.check-x')?.textContent;
    expect(wide()).toContain('Smallest detectable effect');
    vi.spyOn(store.actions, 'runView').mockRejectedValue(new Error('No answer came.'));
    n = 100;
    await answers();
    await waitFor(() => {
      expect(wide()).toContain('No answer came.');
    });
  });

  test('a run whose first read failed shows its readings once the small-sample rule reads it again', async () => {
    const threadId = await ready();
    open(threadId, 'check');
    const read = store.actions.runView;
    const view = vi.spyOn(store.actions, 'runView').mockRejectedValue(new Error('No answer came.'));
    show(threadId);
    await waitFor(() => {
      expect(row('MLR.1 Linear').textContent).toContain('finish');
    });
    view.mockImplementation(read);
    n = 100;
    await act(() => store.actions.estimate(threadId, draftOf(model(['educ']))));
    await settled();
    expect(row('MLR.1 Linear').textContent).toContain('RESET p');
  });

  test('when the run gets no answer under the small-sample rule, its readings from before the rule go', async () => {
    const threadId = await ready();
    open(threadId, 'check');
    show(threadId);
    await settled();
    expect(bar()).toContain('0.021');
    vi.spyOn(store.actions, 'runView').mockRejectedValue(new Error('No answer came.'));
    n = 200;
    await act(() => store.actions.estimate(threadId, draftOf(model(['educ']))));
    await waitFor(() => {
      expect(bar()).not.toContain('0.021');
    });
  });

  test("5.6: MLR.1 keeps Wooldridge's name, with the quiet subtitle on its row and its card", async () => {
    show(await ready());
    await settled();
    expect(row('MLR.1 Linear').querySelector('.check-name')?.textContent).toBe('MLR.1 Linear in parametersfunctional form (RESET)');
    expect(row('MLR.1 Linear').querySelector('.check-sub')?.textContent).toBe('functional form (RESET)');
    expect(document.querySelectorAll('.check-item .check-sub')).toHaveLength(1);
    await userEvent.setup().click(row('MLR.1 Linear'));
    await screen.findByRole('dialog');
    expect(peekTitle()).toContain('MLR.1 Linear in parametersfunctional form (RESET)');
  });

  test('the up and down keys leave the card alone while a part that scrolls has focus, and move on from anywhere else', async () => {
    show(await ready());
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.3 No perfect'));
    const card = await screen.findByRole('dialog');
    const table = await within(card).findByRole('group', { name: 'Variance inflation, by term' });
    // jsdom lays nothing out; a browser focuses a box because it scrolls.
    table.style.overflowY = 'auto';
    table.tabIndex = 0;
    const height = vi.spyOn(table, 'scrollHeight', 'get').mockReturnValue(400);
    table.focus();
    await user.keyboard('{ArrowDown}{ArrowUp}{ArrowDown}');
    expect(peekTitle()).toContain('MLR.3');
    height.mockReturnValue(0);
    await user.keyboard('{ArrowDown}');
    expect(peekTitle()).toContain('MLR.2');
    await user.keyboard('{ArrowUp}');
    expect(peekTitle()).toContain('MLR.3');
  });

  test('the up and down keys leave the cards alone while an expanded view is open on top', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.1 Linear'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Expand MLR.1 Linear in parameters' }));
    await waitFor(() => {
      expect(expanded()).not.toBeNull();
    });
    await user.keyboard('{ArrowDown}');
    await closeExpanded(user);
    expect(peekTitle()).toContain('MLR.1 Linear in parameters');
  });

  test("rule 7: a reasoning card's primary is Mark as reasoned through, with no Done; only the user's press marks it", async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    const footer = () => [...(screen.getByRole('dialog').querySelector('.peek-foot')?.querySelectorAll('button') ?? [])];
    const reasoned = (card: string) => written?.threads[0]?.cards.find((c) => c.card === card)?.status === 'reasoned';
    // A testable card keeps Fix in Model and the primary Done.
    row('MLR.1 Linear').focus();
    await user.keyboard('{Enter}');
    await screen.findByRole('dialog');
    expect(footer().map((b) => b.textContent)).toEqual(['Fix in Model', 'Done']);
    expect(footer().at(-1)?.className).toContain('btn-primary');
    // Down twice reaches MLR.2: Done is gone, focus stays in the panel and never rests on the mark.
    await user.keyboard('{ArrowDown}{ArrowDown}');
    await waitFor(() => {
      expect(peekTitle()).toContain('MLR.2 Random sampling');
    });
    for (const card of ['mlr2', 'mlr4'] as const) {
      const mark = within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' });
      expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Done' })).toBeNull();
      expect(footer().at(-1)).toBe(mark);
      expect(mark.className).toContain('btn-primary');
      expect(mark.getAttribute('aria-pressed')).toBe('false');
      expect(mark).not.toHaveProperty('disabled', true);
      expect(screen.getByRole('dialog').contains(document.activeElement)).toBe(true);
      expect(document.activeElement).not.toBe(mark);
      // Opening and moving onto the card marks nothing.
      expect(reasoned(card === 'mlr2' ? 'mlr2' : 'mlr4-omitted')).toBe(false);
      expect(statusOf(card === 'mlr2' ? 'MLR.2 Random' : 'MLR.4 Zero')).toBe("Can't be tested");
      if (card === 'mlr2') await user.keyboard('{ArrowDown}');
      await waitFor(() => {
        expect(peekTitle()).toContain('MLR.4 Zero');
      });
    }
    // Marked, it shows today's marked state, still with no Done.
    await user.keyboard('{ArrowUp}');
    await waitFor(() => {
      expect(peekTitle()).toContain('MLR.2 Random sampling');
    });
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => {
      expect(reasoned('mlr2')).toBe(true);
    });
    const marked = within(screen.getByRole('dialog')).getByRole('button', { name: 'Reasoned through' });
    expect(marked.getAttribute('aria-pressed')).toBe('true');
    expect(marked.className).not.toContain('btn-primary');
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: 'Done' })).toBeNull();
    expect(statusOf('MLR.2 Random')).toBe('Reasoned through');
    // Escape still closes a reasoning card and returns focus to its row.
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
    expect(document.activeElement).toBe(row('MLR.2 Random'));
    // Opened straight from its row, MLR.4 puts focus in the panel, never on the mark.
    row('MLR.4 Zero').focus();
    await user.keyboard('{Enter}');
    const peek = await screen.findByRole('dialog');
    await waitFor(() => {
      expect(peek.contains(document.activeElement)).toBe(true);
    });
    expect(document.activeElement).not.toBe(within(peek).getByRole('button', { name: 'Mark as reasoned through' }));
    expect(reasoned('mlr4-omitted')).toBe(false);
  });

  test("criterion 13: each reasoning card's required content is there, and answers save with the estimand", async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    const peek = await screen.findByRole('dialog');
    // Omitted variables: a named candidate, the formula's components, the sign table, the caveat with the sign flip, the diagram.
    await user.click(within(peek).getByRole('button', { name: 'Name a variable left out of the model' }));
    await user.type(within(peek).getByRole('textbox', { name: 'Name a candidate' }), 'ability{Enter}');
    await user.click(await within(peek).findByRole('radio', { name: 'Raises it' }));
    await user.click(within(peek).getByRole('radio', { name: 'Together' }));
    await waitFor(() => {
      expect(peek.textContent).toContain('Likely upward bias');
    });
    expect(within(peek).getByRole('math', { name: 'Cov(educ, ability) divided by Var(educ)' })).toBeTruthy();
    expect(peek.textContent).toContain('effect of ability on lwage');
    for (const cell of ['upward bias', 'downward bias']) expect(within(peek).getAllByRole('cell', { name: cell })).toHaveLength(2);
    expect(peek.textContent).toContain('the sign can flip');
    expect(within(peek).getByRole('img', { name: /ability, left out of the model, points to educ and to lwage/ })).toBeTruthy();
    expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-omitted')?.answers).toEqual({ candidates: [{ name: 'ability', effect: '+', moves: '+' }], selected: 'ability' });

    // Measurement error: the simple and the with-controls attenuation factors, and the flattened line.
    await user.click(within(peek).getByRole('tab', { name: 'Measurement error' }));
    expect(within(peek).getByRole('math', { name: 'Var(true educ) divided by Var(true educ) + Var(error)' })).toBeTruthy();
    expect(within(peek).getByRole('math', { name: 'Var(true educ net of controls) divided by Var(true educ net of controls) + Var(error)' })).toBeTruthy();
    expect(within(peek).getByRole('img', { name: /flatter/ })).toBeTruthy();

    // Proxy variables: the two conditions.
    await user.click(within(peek).getByRole('tab', { name: 'Proxy variables' }));
    expect(within(peek).getByRole('radiogroup', { name: '1 · The proxy stays out of the ideal error' })).toBeTruthy();
    expect(within(peek).getByRole('radiogroup', { name: /2 · Given the proxy, the other regressors don't predict/ })).toBeTruthy();

    // Bad controls: channels (mediators) and controls caused by the outcome, for each control, with the path diagram.
    await user.click(within(peek).getByRole('tab', { name: 'Bad controls' }));
    expect(within(peek).getByRole('group', { name: 'Bad controls' }).querySelector('table')).toBeTruthy();
    expect(within(peek).getByRole('combobox', { name: 'Is exper a channel of educ?' })).toBeTruthy();
    expect(within(peek).getByRole('combobox', { name: 'Is tenure caused by lwage?' })).toBeTruthy();
    expect(within(peek).getByRole('img', { name: /a channel/ })).toBeTruthy();

    // Marking it reasoned through is per reasoning card; MLR.4 stays can't be tested until all four are.
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => {
      expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-bad')?.status).toBe('reasoned');
    });
    expect(statusOf('MLR.4 Zero')).toBe("Can't be tested");

    // Sample selection: the two-panel diagram and its questions.
    await user.keyboard('{ArrowUp}');
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('MLR.2 Random sampling');
    });
    expect(within(screen.getByRole('dialog')).getByRole('img', { name: /Two scatter plots of y against x/ })).toBeTruthy();
    expect(within(screen.getByRole('dialog')).getByRole('radiogroup', { name: 'Was the sample cut on anything?' })).toBeTruthy();
  });

  describe('reasoning cards save what the user did, also while an earlier change is still being written', () => {
    async function holding(tab: string) {
      const threadId = await ready();
      show(threadId);
      await settled();
      const user = userEvent.setup();
      await user.click(row('MLR.4 Zero'));
      const peek = await screen.findByRole('dialog');
      await user.click(within(peek).getByRole('tab', { name: tab }));
      /** The answers wait behind another card's change, whose write is held, so none is drawn before the last is given. */
      const whileWriting = async (give: () => Promise<void> | void) => {
        const held = Promise.withResolvers<undefined>();
        writing = held.promise;
        const earlier = store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: {} }));
        await give();
        writing = null;
        held.resolve(undefined);
        await act(() => earlier);
      };
      return { user, peek, whileWriting };
    }
    const saved = (card: string) => answered()?.find((c) => c.card === card)?.answers;
    const name = async (user: ReturnType<typeof userEvent.setup>, peek: HTMLElement, typed: string) => {
      await user.click(within(peek).getByRole('button', { name: 'Name a variable left out of the model' }));
      await user.type(within(peek).getByRole('textbox', { name: 'Name a candidate' }), typed);
    };

    test('omitted variables: two candidates, one named twice, then two guesses with another candidate picked between them', async () => {
      const { user, peek, whileWriting } = await holding('Omitted variables');
      await whileWriting(async () => {
        await name(user, peek, 'ability{Enter}');
        await name(user, peek, 'motivation{Enter}');
        await name(user, peek, 'ability{Enter}');
      });
      await waitFor(() => {
        expect(saved('mlr4-omitted')).toEqual({ candidates: [{ name: 'ability', effect: '?', moves: '?' }, { name: 'motivation', effect: '?', moves: '?' }], selected: 'ability' });
      });
      const motivation = await within(peek).findByRole('button', { name: 'motivation' });
      await whileWriting(() => {
        fireEvent.click(within(peek).getByRole('radio', { name: 'Raises it' }));
        fireEvent.click(motivation);
        fireEvent.click(within(peek).getByRole('radio', { name: 'Together' }));
      });
      await waitFor(() => {
        expect(saved('mlr4-omitted')).toEqual({ candidates: [{ name: 'ability', effect: '+', moves: '+' }, { name: 'motivation', effect: '?', moves: '?' }], selected: 'motivation' });
      });
    });

    test('omitted variables: a guess clicked with a candidate still in the naming field is about the one on screen', async () => {
      const { user, peek } = await holding('Omitted variables');
      await name(user, peek, 'motivation{Enter}');
      await name(user, peek, 'ability');
      // The field stays open under the press, so nothing moves before the release.
      const box = () => within(peek).getByRole<HTMLInputElement>('textbox', { name: 'Name a candidate' });
      const guess = within(peek).getByRole('radio', { name: 'Raises it' });
      await user.pointer({ keys: '[MouseLeft>]', target: guess });
      expect(box().value).toBe('ability');
      await user.pointer({ keys: '[/MouseLeft]', target: guess });
      await waitFor(() => {
        expect(saved('mlr4-omitted')).toEqual({ candidates: [{ name: 'motivation', effect: '+', moves: '?' }], selected: 'motivation' });
      });
      expect(box().value).toBe('ability');
      await user.type(box(), '{Enter}');
      await name(user, peek, 'grit');
      await user.pointer({ keys: '[MouseLeft>]', target: within(peek).getByRole('button', { name: 'motivation' }) });
      expect(box().value).toBe('grit');
    });

    test('omitted variables: a guess clicked straight after a note is typed saves both', async () => {
      const { user, peek } = await holding('Omitted variables');
      await name(user, peek, 'motivation{Enter}');
      await user.type(within(peek).getByRole('textbox', { name: 'Note for the report' }), 'IQ is noisy');
      await user.click(within(peek).getByRole('radio', { name: 'Raises it' }));
      await waitFor(() => {
        expect(answered()?.find((c) => c.card === 'mlr4-omitted')).toMatchObject({ answers: { candidates: [{ name: 'motivation', effect: '+' }] }, note: 'IQ is noisy' });
      });
    });

    test('omitted variables: Tab from the naming field into the questions adds the candidate, and they stay about the one on screen', async () => {
      const { user, peek } = await holding('Omitted variables');
      await name(user, peek, 'motivation{Enter}');
      await name(user, peek, 'ability');
      await user.tab();
      await within(peek).findByRole('button', { name: 'ability' });
      await user.keyboard('{ArrowRight}');
      await waitFor(() => {
        expect(saved('mlr4-omitted')).toEqual({ candidates: [{ name: 'motivation', effect: '+', moves: '?' }, { name: 'ability', effect: '?', moves: '?' }], selected: 'motivation' });
      });
    });

    test('omitted variables: a guess pressed as another candidate comes on screen is saved on neither', async () => {
      const { user, peek, whileWriting } = await holding('Omitted variables');
      await name(user, peek, 'motivation{Enter}');
      const guess = () => within(peek).getByRole('radio', { name: 'Raises it' });
      await whileWriting(async () => {
        await name(user, peek, 'ability{Enter}');
        await user.pointer({ keys: '[MouseLeft>]', target: guess() });
      });
      await within(peek).findByRole('radiogroup', { name: 'Ability\'s effect on lwage' });
      await user.pointer({ keys: '[/MouseLeft]', target: guess() });
      await act(() => store.actions.setCard(written?.threads[0]?.id ?? '', () => ({ card: 'mlr2', status: 'reasoned', answers: {} })));
      expect(saved('mlr4-omitted')).toEqual({ candidates: [{ name: 'motivation', effect: '?', moves: '?' }, { name: 'ability', effect: '?', moves: '?' }], selected: 'ability' });
    });

    test('omitted variables: the naming field adds nothing when left empty or while an input method is composing, and Escape closes it alone', async () => {
      const { user, peek } = await holding('Omitted variables');
      const box = () => within(peek).queryByRole('textbox', { name: 'Name a candidate' });
      await name(user, peek, '{Enter}');
      await name(user, peek, 'neng');
      fireEvent.keyDown(within(peek).getByRole('textbox', { name: 'Name a candidate' }), { key: 'Enter', isComposing: true });
      expect(box()).not.toBeNull();
      await user.keyboard('{Escape}');
      expect(box()).toBeNull();
      expect(screen.queryByRole('dialog')).not.toBeNull();
      await act(() => store.actions.setCard(written?.threads[0]?.id ?? '', () => ({ card: 'mlr2', status: 'reasoned', answers: {} })));
      expect(answered()?.map((c) => c.card)).toEqual(['mlr2']);
    });

    test('omitted variables: naming one already listed picks it, by Enter or by leaving the field', async () => {
      const { user, peek } = await holding('Omitted variables');
      const shown = (candidate: string) => within(peek).findByRole('radiogroup', { name: `${candidate}'s effect on lwage` });
      await name(user, peek, 'motivation{Enter}');
      await name(user, peek, 'ability{Enter}');
      await shown('Ability');
      await name(user, peek, 'motivation{Enter}');
      await shown('Motivation');
      await name(user, peek, 'ability');
      await user.click(within(peek).getByRole('heading', { name: 'Bias on educ' }));
      await shown('Ability');
      expect(saved('mlr4-omitted')?.candidates).toHaveLength(2);
    });

    test.each([
      ['Omitted variables', 'Note for the report', () => answered()?.find((c) => c.card === 'mlr4-omitted')?.note],
      ['Proxy variables', 'Standing in for', () => saved('mlr4-proxy')?.for ?? undefined],
    ])('%s: “%s” written and then cleared before the first is saved ends empty', async (tab, field, kept) => {
      const { user, peek, whileWriting } = await holding(tab);
      const box = within(peek).getByRole('textbox', { name: field });
      await whileWriting(async () => {
        await user.type(box, 'IQ is noisy');
        await user.tab();
        await user.clear(box);
        await user.tab();
      });
      await waitFor(() => {
        expect(answered()?.some((c) => c.card === (tab === 'Proxy variables' ? 'mlr4-proxy' : 'mlr4-omitted'))).toBe(true);
      });
      expect(kept()).toBeUndefined();
    });

    test.each([
      ['Omitted variables', 'Note for the report', () => answered()?.find((c) => c.card === 'mlr4-omitted')?.note],
      ['Proxy variables', 'Standing in for', () => saved('mlr4-proxy')?.for],
    ])('%s: Escape while typing in “%s” puts back what it held, even before that is saved, and the next closes the card', async (tab, field, kept) => {
      const { user, peek, whileWriting } = await holding(tab);
      const box = within(peek).getByRole<HTMLInputElement>('textbox', { name: field });
      await whileWriting(async () => {
        await user.type(box, 'IQ is noisy');
        await user.tab();
        await user.type(box, ', and old');
        // An input method's own Escape leaves only its unfinished character.
        fireEvent.keyDown(box, { key: 'Escape', isComposing: true });
        expect(box.value).toBe('IQ is noisy, and old');
        await user.keyboard('{Escape}');
        expect(box.value).toBe('IQ is noisy');
        expect(document.activeElement).toBe(box);
      });
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('dialog')).toBeNull();
      });
      expect(kept()).toBe('IQ is noisy');
    });

    const note = () => answered()?.find((c) => c.card === 'mlr4-omitted')?.note;
    const FIELDS = [
      ['Omitted variables', 'Note for the report', note],
      ['Proxy variables', 'Standing in for', () => saved('mlr4-proxy')?.for],
      ['Omitted variables', 'Name a candidate', () => (saved('mlr4-omitted')?.candidates as { name: string }[] | undefined)?.map((c) => c.name).join()],
    ] as const;
    const typing = async (tab: string, field: string, words: string) => {
      const held = await holding(tab);
      if (field === 'Name a candidate') await held.user.click(within(held.peek).getByRole('button', { name: 'Name a variable left out of the model' }));
      const box = within(held.peek).getByRole<HTMLInputElement>('textbox', { name: field });
      await held.user.type(box, words);
      return { ...held, box };
    };

    describe.each([
      ['the project is saved', 'project:save', () => store.actions.saveProject(false)],
      ['the project is closed', 'project:close', () => store.actions.closeProject()],
      ['another project is started', 'project:close', () => store.actions.start({ question: 'Another question', dataset: null, groupId: null })],
      ['the app quits', 'project:close', () => import('../../../state/session').then(({ quit }) => quit())],
    ] as const)('as %s', (_what, channel, act_) => {
      test.each(FIELDS)('%s: what is being typed in “%s” is saved first (5.6)', async (tab, field, kept) => {
        await typing(tab, field, 'ability');
        const main = window.ceteris;
        let then: unknown = 'never asked';
        vi.stubGlobal('ceteris', { ...main, invoke: (...call: Parameters<typeof main.invoke>) => {
          if (call[0] === channel) then = kept();
          return call[0] === 'project:save' ? Promise.resolve(null) : main.invoke(...call);
        } });
        await act(act_);
        expect(then).toBe('ability');
      });
    });

    test('saving leaves the cursor in the note, Escape still puts back what it held, and that is what is saved', async () => {
      const { user, box } = await typing('Omitted variables', 'Note for the report', 'IQ is noisy');
      const main = window.ceteris;
      vi.stubGlobal('ceteris', { ...main, invoke: (...call: Parameters<typeof main.invoke>) => (call[0] === 'project:save' ? Promise.resolve(null) : main.invoke(...call)) });
      await act(() => store.actions.saveProject(false));
      expect(document.activeElement).toBe(box);
      expect(note()).toBe('IQ is noisy');
      await user.keyboard('{Escape}');
      expect(box.value).toBe('');
      await user.tab();
      await waitFor(() => { expect(note()).toBeUndefined(); });
    });

    test.each(FIELDS)('%s: words typed in “%s” while the project closes, too late to be saved, are said to be lost (5.11)', async (tab, field, kept) => {
      const { user, peek } = await holding(tab);
      const said = vi.spyOn(store.actions, 'fail');
      const main = window.ceteris;
      const closing = Promise.withResolvers<undefined>();
      vi.stubGlobal('ceteris', { ...main, invoke: async (...call: Parameters<typeof main.invoke>) => {
        if (call[0] === 'project:close') await closing.promise;
        return main.invoke(...call);
      } });
      const step = within(peek);
      const closed = store.actions.closeProject();
      if (field === 'Name a candidate') await user.click(step.getByRole('button', { name: 'Name a variable left out of the model' }));
      await user.type(step.getByRole('textbox', { name: field }), 'ability');
      closing.resolve(undefined);
      await closed;
      cleanup();
      await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
      expect(kept()).toBeUndefined();
      const words = said.mock.calls.map(([error]) => (error as Error).message);
      expect(words.filter((w) => w === 'The project was closed before this finished, so nothing was changed.')).toHaveLength(1);
      expect(words).not.toContain('No project is open.');
    });

    test.each(FIELDS)('%s: what is being typed in “%s” when the step is left is saved then (5.6)', async (tab, field, kept) => {
      await typing(tab, field, 'ability');
      cleanup();
      await waitFor(() => { expect(kept()).toBe('ability'); });
    });

    test('a field left alone, or already saved, is saved by nothing again', async () => {
      const { user } = await typing('Omitted variables', 'Note for the report', 'IQ is noisy');
      await user.tab();
      await waitFor(() => { expect(note()).toBe('IQ is noisy'); });
      const setCard = vi.spyOn(store.actions, 'setCard');
      await act(() => store.actions.closeProject());
      cleanup();
      expect(setCard).not.toHaveBeenCalled();
    });

    test('a note whose save failed is saved by leaving its field again', async () => {
      const { user, box } = await typing('Omitted variables', 'Note for the report', 'IQ is noisy');
      const setCard = vi.spyOn(store.actions, 'setCard').mockRejectedValueOnce(new Error('the disk is full'));
      await user.tab();
      expect(setCard).toHaveBeenCalledOnce();
      expect(note()).toBeUndefined();
      await user.click(box);
      await user.tab();
      await waitFor(() => { expect(note()).toBe('IQ is noisy'); });
    });

    test('omitted variables: a naming field with nothing in it stays open as the project is saved', async () => {
      const { user, peek } = await holding('Omitted variables');
      await user.click(within(peek).getByRole('button', { name: 'Name a variable left out of the model' }));
      const main = window.ceteris;
      vi.stubGlobal('ceteris', { ...main, invoke: (...call: Parameters<typeof main.invoke>) => (call[0] === 'project:save' ? Promise.resolve(null) : main.invoke(...call)) });
      await act(() => store.actions.saveProject(false));
      expect(within(peek).queryByRole('textbox', { name: 'Name a candidate' })).not.toBeNull();
    });

    test('omitted variables: switching to another app while naming one leaves the name in its field and adds nothing (5.6)', async () => {
      const { user, box } = await typing('Omitted variables', 'Name a candidate', 'abil');
      // The window loses the focus and the field keeps it: a blur with the field still the active element.
      fireEvent.blur(box);
      expect(box.isConnected && box.value).toBe('abil');
      fireEvent.focus(box);
      await user.type(box, 'ity{Enter}');
      await waitFor(() => { expect(saved('mlr4-omitted')?.candidates).toMatchObject([{ name: 'ability' }]); });
    });

    test('omitted variables: a name put away with Escape is added by nothing', async () => {
      const { user } = await typing('Omitted variables', 'Name a candidate', 'abil');
      await user.keyboard('{Escape}');
      await act(() => store.actions.closeProject());
      cleanup();
      expect(saved('mlr4-omitted')).toBeUndefined();
    });

    test('measurement error: how two variables were recorded', async () => {
      const { peek, whileWriting } = await holding('Measurement error');
      const recorded = (question: string, how: string) => {
        fireEvent.click(within(within(peek).getByRole('radiogroup', { name: question })).getByRole('radio', { name: how }));
      };
      await whileWriting(() => {
        recorded('How was educ recorded?', 'Rounded');
        recorded('How was lwage recorded?', 'Estimated');
      });
      await waitFor(() => {
        expect(saved('mlr4-measurement')).toEqual({ recorded: [{ variable: { column: 'educ' }, how: 'rounded' }, { variable: { column: 'lwage' }, how: 'estimated' }] });
      });
    });

    test('bad controls: both questions about a control, then two controls marked debatable', async () => {
      const { user, peek, whileWriting } = await holding('Bad controls');
      await whileWriting(async () => {
        await pick(user, 'Is exper a channel of educ?', 'Maybe');
        await pick(user, 'Is exper caused by lwage?', 'No');
        await pick(user, 'Is tenure a channel of educ?', 'Unsure');
      });
      const controls = [{ variable: { column: 'exper' }, channel: 'maybe', caused: 'no' }, { variable: { column: 'tenure' }, channel: 'unsure' }];
      await waitFor(() => {
        expect(saved('mlr4-bad')).toEqual({ controls });
      });
      const marks = await within(peek).findAllByRole('button', { name: /as debatable$/ });
      await whileWriting(() => {
        for (const mark of marks) fireEvent.click(mark);
      });
      await waitFor(() => {
        expect(saved('mlr4-bad')).toEqual({ controls, debatable: [{ column: 'exper' }, { column: 'tenure' }] });
      });
    });
  });

  test('rule 7: an untestable card’s verdict says what the user answered, never that the data found nothing wrong', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const selection = await screen.findByRole('dialog');
    await user.click(within(within(selection).getByRole('radiogroup', { name: 'Was the sample cut on anything?' })).getByRole('radio', { name: 'Not cut' }));
    expect(await within(selection).findByText(/^Not cut, as you answered\./)).toBeTruthy();
    expect(selection.textContent).toContain('your reasoning, not evidence from the data');
    expect(selection.textContent).not.toMatch(/No sign of/);
    await user.keyboard('{Escape}');
    await user.click(row('MLR.4 Zero'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Bad controls' }));
    await pick(user, 'Is exper a channel of educ?', 'No');
    await pick(user, 'Is exper caused by lwage?', 'No');
    const bad = screen.getByRole('dialog');
    expect(await within(bad).findByText(/^No control is a channel of educ or caused by lwage, as you answered:/)).toBeTruthy();
    expect(bad.textContent).toContain('your reasoning, not evidence from the data');
    expect(bad.textContent).not.toContain('No bad controls');
  });

  test('rule 7: the Selection verdict never says there is no selection to worry about while rows may be missing for a reason', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper'])));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const selection = await screen.findByRole('dialog');
    const answer = async (question: string, option: string) => {
      await user.click(within(within(selection).getByRole('radiogroup', { name: question })).getByRole('radio', { name: option }));
    };
    const verdict = () => selection.querySelector('.check-verdict .read')?.textContent;
    const untestable = ' The data can’t test this, so it is your reasoning, not evidence from the data.';
    await answer('Was the sample cut on anything?', 'Not cut');
    await waitFor(() => {
      expect(verdict()).toBe(`Not cut, as you answered.${untestable}`);
    });
    await answer('Could rows be missing for a reason?', 'No');
    await waitFor(() => {
      expect(verdict()).toBe(`Not cut and no rows missing for a reason, as you answered: no selection on the outcome to worry about.${untestable}`);
    });
    await answer('Could rows be missing for a reason?', 'Yes');
    await waitFor(() => {
      expect(verdict()).toBe(`Not cut, as you answered, but rows missing for a reason act like a cut on whatever drives them.${untestable}`);
    });
    await answer('Could rows be missing for a reason?', 'Unsure');
    await waitFor(() => {
      expect(verdict()).toBe(`Not cut, as you answered.${untestable}`);
    });
    await answer('Was the sample cut on anything?', 'On the outcome');
    await answer('Could rows be missing for a reason?', 'Yes');
    await waitFor(() => {
      expect(verdict()).toBe('Selection on the outcome: the estimate is likely biased. Rows missing for a reason act like a cut on whatever drives them.');
    });
  });

  test('5.6: Bad controls never lists a column the data show is built from the variable of interest, with no recipe recorded (rule 5, 5.1)', async () => {
    inferred = ['tenure'];
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper', 'tenure'])));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Bad controls' }));
    const peek = screen.getByRole('dialog');
    await waitFor(() => {
      expect(within(peek).queryByRole('combobox', { name: 'Is tenure a channel of educ?' })).toBeNull();
    });
    expect(within(peek).getByRole('combobox', { name: 'Is exper a channel of educ?' })).toBeTruthy();
  });

  test('5.6: Bad controls asks once per variable, and a control answered Maybe or Unsure can be marked debatable', async () => {
    const threadId = await ready();
    await store.actions.changeTerms(hash, () => [{ id: 'sq', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }]);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'exper', 'expersq', 'tenure', 'leduc'])));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Bad controls' }));
    const peek = screen.getByRole('dialog');
    // A log of the variable of interest is built from it, never a control.
    expect(within(peek).getAllByRole('combobox')).toHaveLength(4);
    expect(within(peek).getByRole('combobox', { name: 'Is exper, expersq a channel of educ?' })).toBeTruthy();
    expect(within(peek).queryByRole('button', { name: /as debatable/ })).toBeNull();
    await pick(user, 'Is tenure a channel of educ?', 'Maybe');
    await user.click(await within(screen.getByRole('dialog')).findByRole('button', { name: 'Mark tenure as debatable' }));
    await waitFor(() => {
      expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-bad')?.answers.debatable).toEqual([{ column: 'tenure' }]);
    });
    const { debatableControls } = await import('./index');
    expect(debatableControls(written?.threads[0]?.cards ?? [], 'ols')).toEqual([{ column: 'tenure' }]);
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark tenure as debatable' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('5.6: a control added since Bad controls was marked opens it again and is named, with every answer kept; a model without it stays reasoned through', async () => {
    const threadId = await ready();
    const estimate = (regressors: string[]) => store.actions.estimate(threadId, draftOf(model(regressors)));
    await estimate(['educ', 'exper']);
    await allReasoned(threadId);
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'cant-test', answers: {} }));
    const bad = () => written?.threads[0]?.cards.find((c) => c.card === 'mlr4-bad');
    const user = userEvent.setup();
    const openBad = async () => {
      show(threadId);
      await settled();
      await user.click(row('MLR.4 Zero'));
      await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Bad controls' }));
      return screen.getByRole('dialog');
    };
    const found = () => row('MLR.4 Zero').querySelector('.check-found')?.textContent;

    await openBad();
    await pick(user, 'Is exper a channel of educ?', 'No');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => { expect(statusOf('MLR.4 Zero')).toBe('Reasoned through'); });
    cleanup();

    // A square of a control it covers is no new control.
    await store.actions.changeTerms(hash, () => [{ id: 'sq', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }]);
    await estimate(['educ', 'exper', 'expersq']);
    show(threadId);
    await settled();
    expect(statusOf('MLR.4 Zero')).toBe('Reasoned through');
    cleanup();

    await estimate(['educ', 'exper', 'tenure', 'female']);
    let peek = await openBad();
    expect([statusOf('MLR.4 Zero'), found()]).toEqual(["Can't be tested", '3 of 4 reasoned · tenure and female are new']);
    expect(peek.textContent).toContain('New since you marked this: tenure, female. Your other answers are kept.');
    expect(within(peek).getByRole('combobox', { name: 'Is exper a channel of educ?' }).textContent).toContain('No');
    // An answer is no mark.
    await pick(user, 'Is tenure a channel of educ?', 'Maybe');
    expect(statusOf('MLR.4 Zero')).toBe("Can't be tested");
    await user.keyboard('{Escape}');
    await user.click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain('MLR.4 Zero conditional mean · 3 of 4 reasoned · tenure and female are new');
    cleanup();

    await estimate(['educ', 'exper']);
    show(threadId);
    await settled();
    expect(statusOf('MLR.4 Zero')).toBe('Reasoned through');
    cleanup();

    await estimate(['educ', 'exper', 'tenure', 'female']);
    peek = await openBad();
    await user.click(within(peek).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => { expect(statusOf('MLR.4 Zero')).toBe('Reasoned through'); });
    expect(peek.textContent).not.toContain('New since you marked this');
    expect(bad()?.answers.controls).toEqual([{ variable: { column: 'exper' }, channel: 'no' }, { variable: { column: 'tenure' }, channel: 'maybe' }]);

    // Taking the mark back forgets what it covered, so a mark given in a smaller model covers that model alone.
    await user.click(within(peek).getByRole('button', { name: 'Reasoned through' }));
    await waitFor(() => { expect(statusOf('MLR.4 Zero')).toBe("Can't be tested"); });
    expect(bad()?.answers.covers).toEqual([]);
  }, 20_000);

  /** The list as it opens: its heading, each row's status, words and action, and the folded line's parts. */
  const needs = () => ({
    heading: document.querySelector('.check-needs h4')?.textContent,
    rows: [...document.querySelectorAll('.check-needs .check-item')].map((b) => [b.querySelector('[role=img]')?.getAttribute('aria-label'), b.querySelector('.check-name')?.childNodes[0]?.textContent, b.querySelector('.check-found')?.textContent, b.querySelector('.check-act')?.textContent]),
    folded: [...document.querySelectorAll('.check-folded li')].map((li) => li.textContent),
  });
  const TO_REASON = [
    ["Can't be tested", 'MLR.2 Random sampling', "The data can't test it. No reasoning yet.", 'Reason through'],
    ["Can't be tested", 'MLR.4 Zero conditional mean', "The data can't test it. 0 of 4 reasoned.", 'Reason through'],
  ];

  test('5.6: Check opens on what needs the user, with the rest folded and one press away', async () => {
    p = { reset: { p: 0.0002, rejects: true }, breuschPagan: { p: 0.01, rejects: true } };
    showNeeds(await ready());
    // A violated MLR.5 the robust SEs handle needs nothing.
    await waitFor(() => {
      expect(needs()).toEqual({
        heading: '3 need your attention',
        rows: [['Violated', 'MLR.1 Linear in parameters', 'RESET rejects the functional form. A square, a log or an interaction may be missing.', 'Review'], ...TO_REASON],
        folded: ['2 look fine: MLR.3, MLR.6', '1 violated, handled by the SEs: MLR.5', 'Influential points: 2 above the cut-off'],
      });
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'View all assumptions' }));
    expect(document.querySelectorAll('.check-group .check-item')).toHaveLength(7);
    expect(screen.getByRole('list', { name: 'Assumption statuses' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Show what needs you' }));
    expect(needs().rows).toHaveLength(3);
  });

  test('5.6: a violated MLR.5 that classical SEs rest on needs the user', async () => {
    p = { breuschPagan: { p: 0.01, rejects: true } };
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf({ ...model(['educ', 'exper']), se: 'classical' }));
    showNeeds(threadId);
    await waitFor(() => {
      expect(needs().rows).toEqual([...TO_REASON, ['Violated', 'MLR.5 Homoskedasticity', 'Equal spread is rejected, and classical SEs assume it.', 'Review']]);
    });
  });

  test('5.6: a card still being checked is neither listed nor folded, and one whose check fails is listed with why', async () => {
    const held = Promise.withResolvers<undefined>();
    checking = held.promise;
    refused = { reset: { kind: 'internal', message: 'The engine stopped.' } as unknown as EngineFailure };
    showNeeds(await ready());
    await waitFor(() => { expect(needs()).toEqual({ heading: '2 need your attention · still checking 4', rows: TO_REASON, folded: [] }); });
    held.resolve(undefined);
    await waitFor(() => {
      expect(needs()).toEqual({
        heading: '3 need your attention',
        rows: [['Not checked', 'MLR.1 Linear in parameters', "RESET didn't finish.", 'Review'], ...TO_REASON],
        folded: ['3 look fine: MLR.3, MLR.5, MLR.6', 'Influential points: 2 above the cut-off'],
      });
    });
  });

  test('5.6: marking a card folds it with the panel still open, the arrows keep their order, and closing it puts focus on the folded line’s button', async () => {
    const threadId = await ready();
    await allReasoned(threadId);
    await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'cant-test', answers: {} }));
    showNeeds(threadId);
    await waitFor(() => { expect(needs().heading).toBe('1 needs your attention'); });
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => {
      expect(needs()).toEqual({
        heading: 'Nothing left to act on, and every reasoning card is reasoned through.',
        rows: [],
        folded: ['4 look fine: MLR.1, MLR.3, MLR.5, MLR.6', '2 reasoned through: MLR.2, MLR.4', 'Influential points: 2 above the cut-off'],
      });
    });
    expect(peekTitle()).toContain('MLR.2');
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Next card/ }));
    expect(peekTitle()).toContain('MLR.4');
    await user.keyboard('{Escape}');
    await waitFor(() => { expect(document.activeElement?.textContent).toBe('View all assumptions'); });
  });

  test('5.6, 4.3: the lock dialog names violated cards apart from open ones, also when nothing is open, and the report’s open cards leave them out', async () => {
    p = { reset: { p: 0.0002, rejects: true }, breuschPagan: { p: 0.01, rejects: true } };
    const threadId = await ready();
    const lock = vi.spyOn(store.actions, 'lock');
    const listed = async () => {
      await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
      const dialog = await screen.findByRole('alertdialog');
      return { dialog, title: within(dialog).getByRole('heading').textContent, cards: [...dialog.querySelectorAll('.lock-open li')].map((li) => li.textContent) };
    };
    show(threadId);
    await settled();
    const first = await listed();
    expect(first.title).toBe('Lock with 1 assumption violated and 2 open?');
    expect(first.cards).toEqual([expect.stringMatching(/^MLR\.1 Linear in parameters · RESET p\s<\s0\.001$/), 'MLR.2 Random sampling · no reasoning yet', 'MLR.4 Zero conditional mean · 0 of 4 reasoned']);
    cleanup();

    await allReasoned(threadId);
    show(threadId);
    await settled();
    const { dialog, title } = await listed();
    expect(title).toBe('Lock with 1 assumption violated?');
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    await waitFor(() => { expect(lock.mock.calls[0]?.[2]).toEqual([]); });
    await waitFor(() => { expect(written?.runs[0]?.lookedAt).toBeDefined(); });
    cleanup();

    // Past the first look, a violated card still brings the dialog up.
    await store.actions.unlock(threadId);
    show(threadId);
    await settled();
    expect((await listed()).title).toBe('Lock with 1 assumption violated?');
  });

  test('5.6: a control the engine finds is built from the variable of interest is never called new', async () => {
    inferred = ['tenure'];
    const threadId = await ready();
    await allReasoned(threadId);
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { covers: [{ column: 'exper' }] } }));
    showNeeds(threadId);
    await waitFor(() => { expect(needs().heading).toBe('Nothing left to act on, and every reasoning card is reasoned through.'); });
    expect(document.body.textContent).not.toContain('is new');
  });

  test('a new control’s right-to-left name is isolated in the lock dialog (section 10)', async () => {
    const threadId = await ready();
    await allReasoned(threadId);
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { covers: [] } }));
    await store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } }]);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'خبرة'])));
    show(threadId);
    await settled();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    expect((await screen.findByRole('alertdialog')).textContent).toContain('3 of 4 reasoned · \u2068خبرة\u2069 is new');
  });

  test('two right-to-left terms of one control keep their order where Bad controls names it (section 10)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } }]);
    await store.actions.changeTerms(hash, () => [{ id: 'sq', name: 'مربع', kind: 'power', inputs: ['خبرة'], params: { power: 2 } }]);
    await store.actions.estimate(threadId, draftOf(model(['educ', 'خبرة', 'مربع'])));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Bad controls' }));
    expect(within(screen.getByRole('dialog')).getByRole('combobox', { name: 'Is \u2068خبرة\u2069, \u2068مربع\u2069 a channel of educ?' })).toBeTruthy();
  });

  test('an answer about a variable stays with it through a Rename, under its new name once the model is estimated again (5.6)', async () => {
    const threadId = await ready();
    const before = show(threadId);
    await settled();
    const user = userEvent.setup();
    const tab = async (name: string) => {
      await user.keyboard('{Escape}');
      await user.click(row('MLR.4 Zero'));
      await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name }));
      return screen.getByRole('dialog');
    };
    await user.click(row('MLR.2 Random'));
    await screen.findByRole('dialog');
    await pick(user, /Do observations come in groups\?/, 'firm');
    await tab('Proxy variables');
    await pick(user, 'Proxy column', 'exper');
    const recorded = await tab('Measurement error');
    await user.click(within(within(recorded).getByRole('radiogroup', { name: 'How was educ recorded?' })).getByRole('radio', { name: 'Rounded' }));
    await user.click(within(within(recorded).getByRole('radiogroup', { name: 'How was lwage recorded?' })).getByRole('radio', { name: 'Estimated' }));
    await tab('Bad controls');
    await pick(user, 'Is tenure a channel of educ?', 'Maybe');
    before.unmount();

    // exper's old name goes to another column, which no answer is about.
    const to = { firm: 'employer', educ: 'schooling', lwage: 'logpay', tenure: 'years', exper: 'work', female: 'exper' };
    await store.actions.changeClean(hash, () => Object.entries(to).map(([from, name], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to: name } })));
    await store.actions.estimate(threadId, draftOf({ ...model(['schooling', 'work', 'years']), outcome: 'logpay' }));
    show(threadId);
    await settled();
    await user.click(row('MLR.2 Random'));
    const selection = await screen.findByRole('dialog');
    expect(selection.textContent).toContain('cluster-robust SEs by employer suit this model');
    expect(within(selection).getByRole('combobox', { name: /Do observations come in groups\?/ }).textContent).toContain('employer');
    const proxy = within(await tab('Proxy variables')).getByRole('combobox', { name: 'Proxy column' });
    expect(proxy.textContent).toContain('work');
    // Neither the outcome nor the variable of interest is offered as a proxy, under the names they have now.
    proxy.focus();
    await user.keyboard('{ArrowDown}');
    const offered = (await screen.findAllByRole('option')).map((option) => option.textContent);
    expect(offered).toEqual(expect.arrayContaining(['work', 'years', 'exper']));
    expect(offered).not.toEqual(expect.arrayContaining(['schooling']));
    expect(offered).not.toEqual(expect.arrayContaining(['logpay']));
    await user.keyboard('{Escape}');
    const measured = await tab('Measurement error');
    const chosen = (question: string) => within(within(measured).getByRole('radiogroup', { name: question })).getByRole('radio', { checked: true }).textContent;
    expect(chosen('How was schooling recorded?')).toBe('Rounded');
    expect(chosen('How was logpay recorded?')).toBe('Estimated');
    const bad = await tab('Bad controls');
    expect(within(bad).getByRole('combobox', { name: 'Is years a channel of schooling?' }).textContent).toContain('Maybe');
    expect(within(bad).getByRole('combobox', { name: 'Is work a channel of schooling?' }).textContent).toContain('Choose');
  });

  test('a grouping column saved under a bare name is no choice, and MLR.2 says so until it is chosen again (5.6)', async () => {
    const threadId = await ready();
    await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: 'firm' } }));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const peek = await screen.findByRole('dialog');
    expect(peek.textContent).toContain('can’t be matched to your data: the grouping column (firm)');
    expect(within(peek).getByRole('button', { name: 'Mark as reasoned through' })).toBeTruthy();
    expect(peek.textContent).not.toContain('suit this model');
    await pick(user, /Do observations come in groups\?/, 'firm');
    await waitFor(() => { expect(screen.getByRole('dialog').textContent).toContain('cluster-robust SEs by firm suit this model'); });
    expect(screen.getByRole('dialog').textContent).not.toContain('can’t be matched');
  });

  test('answers saved by name leave their card open until it is marked again, the ones not given again still listed (5.6)', async () => {
    const threadId = await ready();
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-measurement', status: 'reasoned', answers: { recorded: { educ: 'rounded', lwage: 'estimated' } } }));
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.4 Zero'));
    await user.click(within(await screen.findByRole('dialog')).getByRole('tab', { name: 'Measurement error' }));
    const listed = 'can’t be matched to your data: how variables were recorded (educ, lwage)';
    expect(screen.getByRole('dialog').textContent).toContain(listed);
    await user.click(within(screen.getByRole('radiogroup', { name: 'How was educ recorded?' })).getByRole('radio', { name: 'Rounded' }));
    await waitFor(() => { expect(within(screen.getByRole('radiogroup', { name: 'How was educ recorded?' })).getByRole('radio', { checked: true }).textContent).toBe('Rounded'); });
    expect(screen.getByRole('dialog').textContent).toContain(listed);
    await user.click(screen.getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Reasoned through' })).toBeTruthy(); });
    expect(screen.getByRole('dialog').textContent).not.toContain('can’t be matched');
    expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr4-measurement')).toEqual({ card: 'mlr4-measurement', status: 'reasoned', answers: { recorded: [{ variable: { column: 'educ' }, how: 'rounded' }] } });
  });

  test('criterion 24: MLR.2 suggests cluster-robust SEs by the grouping column the user names, and No grouping column takes it back', async () => {
    const threadId = await ready();
    show(threadId);
    await settled();
    const user = userEvent.setup();
    await user.click(row('MLR.2 Random'));
    const peek = await screen.findByRole('dialog');
    expect(peek.textContent).not.toContain('cluster-robust SEs by firm');
    await pick(user, /Do observations come in groups\?/, 'firm');
    await waitFor(() => {
      expect(screen.getByRole('dialog').textContent).toContain('cluster-robust SEs by firm suit this model');
    });
    expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr2')?.answers.groups).toEqual({ column: 'firm' });
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
    await pick(user, /Do observations come in groups\?/, 'No grouping column');
    await waitFor(() => {
      expect(written?.threads[0]?.cards.find((c) => c.card === 'mlr2')?.answers.groups).toBeNull();
    });
    expect(screen.getByRole('dialog').textContent).not.toContain('cluster-robust SEs by firm');
  });
});

/** The lock dialog open on the run Check shows while a model of next, too few rows for the rule not to switch on, is estimated. */
function lockWhileRuleSwitchesOn(threadId: string, next: ModelSpec) {
  const shownId = store.shownRun(threadId)?.id ?? '';
  const [fits, tests] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
  fitting = fits.promise;
  const estimating = store.actions.estimate(threadId, draftOf(next), { parentId: shownId });
  open(threadId, 'check');
  show(threadId);
  const row = (name: string) => [...document.querySelectorAll('.check-item')].find((item) => item.querySelector('.check-name')?.textContent.startsWith(name));
  const statusIn = (name: string) => row(name)?.querySelector('[role=img]')?.getAttribute('aria-label');
  const dialog = async () => {
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    return screen.findByRole('alertdialog');
  };
  /** Lets the model in and holds what is read of the shown run under the rule. */
  const switchOn = async () => {
    checking = tests.promise;
    n = 100;
    fits.resolve(undefined);
    await waitFor(() => { expect(written?.threads[0]?.smallSample).toBe(true); });
  };
  const finish = async () => {
    checking = null;
    tests.resolve(undefined);
    await act(() => estimating);
  };
  return { shownId, statusIn, dialog, switchOn, finish };
}

describe('a panel model’s cards (P2-7, P2-9)', () => {
  const BOTH = { terms: ['union', 'married'], textbook: { statistic: 28.12, df: 3, p: 0.000003 } };
  /** WAGEPAN's shape, estimated by kind on union (or educ), married and what else is named. */
  async function panel(kind: 'ols' | 'fe' | 're', { regressors = ['union', 'married'], se = 'cluster', clusterBy = 'nr' } = {}, time: string | null = 'year'): Promise<string> {
    columns = [
      ...['nr', 'year', 'lwage', 'educ', 'married', 'union', 'black'].map((name) => ({ name, kind: 'numeric' })),
      ...[1981, 1982].map((year) => ({ name: `d${String(year - 1900)}`, kind: 'binary', recipe: { kind: 'dummies', inputs: ['year'], params: { values: [year] } } })),
    ];
    focus = regressors[0] ?? 'union';
    n = 4360;
    zeroOne = [];
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time });
    const spec = { outcome: 'lwage', regressors, estimator: kind === 'ols' ? { kind } : { kind, unit: 'nr' }, ...(se === 'cluster' ? { se, clusterBy } : { se }) } as ModelSpec;
    await store.actions.estimate(threadId, draftOf(spec));
    return threadId;
  }
  const rowsOf = () => [...document.querySelectorAll('.check-item')].map((b) => [b.querySelector('.check-name')?.childNodes[0]?.textContent, b.querySelector('[role=img]')?.getAttribute('aria-label'), b.querySelector('.check-found')?.textContent]);
  const openRow = async (name: RegExp) => {
    await userEvent.setup().click(screen.getByRole('button', { name }));
    return screen.findByRole('dialog');
  };

  test('FE.1 reads as a straight line only by the user’s own No to both questions (rule 7)', async () => {
    show(await panel('fe'));
    const card = await openRow(/FE\.1/);
    const user = userEvent.setup();
    const said = () => card.textContent.includes('A straight line for every group, as you answered');
    expect(said()).toBe(false);
    for (const [question, answer, straight] of [
      ['Could the effect of union bend?', 'No', false],
      ['Could it differ between groups?', 'Unsure', false],
      ['Could it differ between groups?', 'No', true],
      ['Could the effect of union bend?', 'Unsure', false],
    ] as const) {
      const option = within(within(card).getByRole('radiogroup', { name: question })).getByRole('radio', { name: answer });
      await user.click(option);
      await waitFor(() => { expect(option.getAttribute('aria-checked')).toBe('true'); });
      expect([question, answer, said()]).toEqual([question, answer, straight]);
    }
  });

  test.each(['fe', 're'] as const)('the small-sample rule switched on by a model asked for before takes the tests of %s from before it, also from an open lock dialog, and locks the run it names (5.6, rule 10)', async (kind) => {
    hausman = BOTH;
    const threadId = await panel(kind);
    const spec = store.shownRun(threadId)?.spec;
    if (!spec) throw new Error('no run');
    const { shownId, statusIn, dialog, switchOn, finish } = lockWhileRuleSwitchesOn(threadId, { ...spec, regressors: [...spec.regressors, 'black'] });
    await waitFor(() => { expect(statusIn('Fixed or random effects')).toBe('Looks fine'); });
    const lock = vi.spyOn(store.actions, 'lock');
    const open = await dialog();
    expect(open.textContent).toContain('Run 2: ');
    expect(open.textContent).not.toContain('Fixed or random effects');
    await switchOn();
    await waitFor(() => { expect(statusIn('Fixed or random effects')).toBe('Not checked'); });
    expect(screen.getByRole('alertdialog')).toBe(open);
    expect(open.textContent).toContain('Fixed or random effects');
    await userEvent.setup().click(within(open).getByRole('button', { name: 'Lock anyway' }));
    expect(lock.mock.calls[0]?.slice(0, 3)).toEqual([threadId, shownId, expect.arrayContaining(['hausman'])]);
    await finish();
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBe(shownId); });
  });

  test('fixed effects shows its own cards in their groups, runs only their tests, and none of the MLR ones', async () => {
    hausman = BOTH;
    p = { hausman: { p: 0.000002, rejects: true } };
    show(await panel('fe'));
    await waitFor(() => {
      expect(rowsOf()).toEqual([
        ['FE.1 Linear, with a unit effect', "Can't be tested", 'No test for these estimators'],
        ['FE.3 Variation over time', 'Looks fine', 'No exact combination · highest VIF 14.21'],
        ['Fixed or random effects', 'Looks fine', 'Consistent with fixed effects'],
        ['FE.2 Random sampling', "Can't be tested", 'No rows lost to missing values'],
        ['FE.4 Strict exogeneity', "Can't be tested", '0 of 5 reasoned'],
        ['FE.5 Homoskedasticity', 'Handled by the SEs', 'Handled by the SEs clustered by nr'],
        ['FE.6 No serial correlation', 'Handled by the SEs', 'Handled by the SEs clustered by nr'],
        ['FE.7 Normality', 'Looks fine', 'Not needed: SEs clustered by nr'],
      ]);
    });
    expect(asked).toEqual([{ kind: 'hausman', time: 'year' }, { kind: 'jarqueBera' }]);
    expect(page()).not.toMatch(/MLR\.|RESET|Influential/);
    expect(screen.getByRole('list', { name: 'Assumption statuses' }).textContent).toContain('Handled by the SEs');
    for (const secret of secrets) expect(page()).not.toContain(secret);
  });

  test('random effects has RE.3 to RE.5, no normality card, and a rejection reads violated with both tests and the way to Model', async () => {
    hausman = BOTH;
    p = { hausman: { p: 0.000002, rejects: true } };
    show(await panel('re', { regressors: ['union', 'married', 'educ', 'd81', 'd82'] }));
    await waitFor(() => {
      expect(rowsOf().map(([name]) => name)).toEqual(['FE.1 Linear, with a unit effect', 'RE.3 No perfect collinearity', 'Fixed or random effects', 'FE.2 Random sampling', 'RE.4 Strict exogeneity, and a unit effect unrelated to the regressors', 'RE.5 Homoskedasticity', 'FE.6 No serial correlation']);
      expect(rowsOf()[2]).toEqual(['Fixed or random effects', 'Violated', 'Rejects: the estimates differ']);
    });
    const card = await openRow(/Fixed or random effects/);
    await waitFor(() => {
      expect(card.textContent).toContain('Compares union and married. Leaves out educ, which never changes within nr, and the period dummies, which are the same for every nr in a year.');
    });
    expect(card.textContent).toContain('The robust test rejects: the fixed and random effects estimates differ. Evidence that what is fixed about each nr is related to a regressor, which random effects rules out.');
    expect([...card.querySelectorAll('tbody tr')].map((r) => [...(r as HTMLTableRowElement).cells].map((c) => c.textContent))).toEqual([
      ['Robustsets the status', 'nothing about how errors move within nr', 'F(3, 544) = 9.96', '< 0.001'],
      ['Textbook Hausman', 'no heteroskedasticity, no serial correlation', 'χ²(3) = 28.12', '< 0.001'],
    ]);
    expect(card.textContent).toContain('Choose the estimator by reasoning (RE.4), not by this test');
    expect(card.textContent).toContain('If it fails · random effects estimates are biased');
    expect(within(card).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
  });

  test('on fixed effects no rejection leaves the choice to the user, and the card says nothing of failing', async () => {
    hausman = { terms: ['union', 'married'], textbook: { unavailable: 'Not positive definite.' } };
    show(await panel('fe'));
    await waitFor(() => {
      expect(rowsOf()[2]).toEqual(['Fixed or random effects', 'Looks fine', 'No evidence that they differ']);
    });
    const card = await openRow(/Fixed or random effects/);
    expect(card.textContent).toContain('No evidence that they differ. Random effects would be more precise; the choice is yours.');
    expect(card.textContent).toContain('Can’t be computed here: the difference between the two estimates’ variances isn’t positive definite');
    expect(card.textContent).not.toContain('If it fails');
    expect(within(card).queryByRole('button', { name: 'Fix in Model' })).toBeNull();
  });

  test('a variable of interest that never changes within the unit: the card opens with what the test can’t say', async () => {
    hausman = { ...BOTH, terms: ['married'] };
    p = { hausman: { p: 0.000002, rejects: true } };
    show(await panel('re', { regressors: ['educ', 'married'] }));
    await waitFor(() => {
      expect(rowsOf()[2]).toEqual(['Fixed or random effects', 'Violated', 'Can’t speak for educ; rejects for the rest']);
    });
    const card = await openRow(/Fixed or random effects/);
    expect(card.textContent).toContain('This test can’t speak for educ, your variable of interest: it never changes within nr, so fixed effects has no estimate of it to compare.');
    expect(card.textContent).toContain('For the other regressors, the robust test rejects: the two estimates differ.');
  });

  test('the card says it can’t speak for the variable of interest though the reason hasn’t come, and names what it left out', async () => {
    hausman = { ...BOTH, terms: ['married'] };
    p = { hausman: { p: 0.000002, rejects: true } };
    noTerms = true;
    show(await panel('re', { regressors: ['educ', 'married'] }));
    await waitFor(() => {
      expect(rowsOf()[2]?.[2]).toBe('Can’t speak for educ; rejects for the rest');
    });
    const card = await openRow(/Fixed or random effects/);
    expect(card.textContent).toContain('This test can’t speak for educ, your variable of interest, which its comparison leaves out.');
    expect(card.textContent).toContain('Compares married. Leaves out educ.');
  });

  test.each([
    { why: 'nothing to compare', kind: 'nothing-to-compare', message: 'The model has no regressor that changes within nr.', lead: 'The Hausman test has nothing to compare' },
    { why: 'too few units', kind: 'no-test', message: 'Random effects needs more units than coefficients.', lead: "The Hausman test can't be run on this model" },
  ] as const)('$why can’t be tested, says why, and is left open at the lock, which names the test', async ({ kind, message, lead }) => {
    refused = { hausman: { kind, message } };
    const threadId = await panel('re');
    const lock = vi.spyOn(store.actions, 'lock');
    show(threadId);
    await waitFor(() => {
      expect(rowsOf()[2]).toEqual(['Fixed or random effects', "Can't be tested", lead]);
    });
    const card = await openRow(/Fixed or random effects/);
    expect(card.textContent).toContain(`${lead}. ${message}`);
    await userEvent.setup().keyboard('{Escape}');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect([...dialog.querySelectorAll('.lock-open li')].map((li) => li.textContent)).toEqual([
      'FE.1 Linear, with a unit effect · no reasoning yet',
      `Fixed or random effects · ${lead}`,
      'FE.2 Random sampling · no reasoning yet',
      'RE.4 Strict exogeneity, and a unit effect unrelated to the regressors · 0 of 6 reasoned',
    ]);
    // What the report lists under "Assumptions open at lock".
    await userEvent.setup().click(within(dialog).getByRole('button', { name: 'Lock anyway' }));
    expect(lock.mock.calls[0]?.[2]).toEqual(['fe1', 'hausman', 'fe2', 're4']);
  });

  test.each([
    { kind: 'fe', card: /FE\.3/, lead: 'Every regressor changes within nr, and none is an exact combination: the model estimated.' },
    { kind: 're', card: /RE\.3/, lead: 'No exact combination: the model estimated.' },
  ] as const)('FE.1’s plot is of the transformed model and the VIFs are the transformed regressors’ on $kind; only FE.3 says every regressor changes within the unit (P2.2)', async ({ kind, card, lead }) => {
    hausman = BOTH;
    show(await panel(kind));
    await waitFor(() => { expect(rowsOf()[1]?.[1]).toBe('Looks fine'); });
    const shape = await openRow(/FE\.1/);
    expect(within(shape).getByRole('img', { name: /^Scatter/ }).getAttribute('aria-label')).toBe("Scatter of the transformed model's residuals against its fitted values, with a dashed line at zero.");
    await userEvent.setup().keyboard('{Escape}');
    const varies = await openRow(card);
    expect(varies.querySelector('.read')?.textContent).toBe(lead);
    expect(within(varies).getByRole('heading', { name: /^Variance inflation/ }).textContent).toBe('Variance inflation, by term, on the transformed regressors');
  });

  test('FE.3 isn’t checked until its VIFs have answered', async () => {
    hausman = BOTH;
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const threadId = await panel('fe');
    checking = promise;
    show(threadId);
    await waitFor(() => {
      expect(rowsOf()[5]?.[1]).toBe('Handled by the SEs');
    });
    expect(rowsOf()[1]?.slice(0, 2)).toEqual(['FE.3 Variation over time', 'Not checked']);
    resolve(undefined);
    await waitFor(() => {
      expect(rowsOf()[1]?.[1]).toBe('Looks fine');
    });
  });

  test('a pooled model whose SEs follow the panel’s unit says its data changed once another unit is declared', async () => {
    show(await panel('ols'));
    await screen.findByRole('button', { name: /MLR\.4/ });
    expect(screen.queryByText(/changed since Run/)).toBeNull();
    await act(() => store.actions.setPanel(hash, { unit: 'black', time: 'year' }));
    expect(screen.getByText('Data changed since Run 2. Showing Run 2.')).toBeTruthy();
  });

  test.each([
    ['another time column', { unit: 'nr', time: 'black' }],
    ['another unit', { unit: 'black', time: 'year' }],
    ['no panel', null],
  ])('a fixed effects run’s Hausman test is over the panel the run records, so %s declared since gives it no second one', async (_, declared) => {
    hausman = BOTH;
    const threadId = await panel('fe', { regressors: ['union', 'married', 'd81', 'd82'] });
    const tests = () => written?.runs.at(-1)?.tests.filter((t) => t.kind === 'hausman');
    const first = show(threadId);
    await waitFor(() => { expect(tests()).toEqual([{ kind: 'hausman', time: 'year' }]); });
    first.unmount();
    asked = [];
    await store.actions.setPanel(hash, declared);
    show(threadId);
    const card = await openRow(/Fixed or random effects/);
    await waitFor(() => { expect(rowsOf()[2]?.[2]).toBe('No evidence that they differ'); });
    expect(tests()).toEqual([{ kind: 'hausman', time: 'year' }]);
    await waitFor(() => { expect(card.textContent).toContain('the period dummies, which are the same for every nr in a year.'); });
    await userEvent.setup().keyboard('{ArrowDown}');
    await waitFor(() => { expect(card.textContent).toContain('Yes, by nr, the panel’s unit'); });
  });

  test('a run asked for under no time column leaves out no period dummies of one declared since', async () => {
    hausman = BOTH;
    const threadId = await panel('fe', { regressors: ['union', 'married', 'd81', 'd82'] }, null);
    await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    show(threadId);
    const card = await openRow(/Fixed or random effects/);
    await waitFor(() => { expect(card.textContent).toContain('Leaves out d81 and d82'); });
    expect(card.textContent).not.toContain('period dummies');
  });

  test('the notes beside a random effects model’s cards are of random effects and of its SEs', async () => {
    hausman = BOTH;
    await store.actions.setSettings({ explanations: 'detailed' });
    show(await panel('re', { se: 'classical' }));
    const card = await openRow(/RE\.4/);
    expect(card.textContent).toContain('Random effects doesn’t hold constant what is fixed about it');
    await userEvent.setup().keyboard('{ArrowDown}');
    await waitFor(() => {
      expect(card.textContent).toContain('RE.5');
    });
    expect(card.textContent).toContain('Classical SEs need it, and this model uses them.');
  });

  test('with classical SEs FE.5 and FE.6 aren’t checked and point to Model', async () => {
    hausman = BOTH;
    show(await panel('fe', { se: 'classical' }));
    await waitFor(() => {
      expect(rowsOf().slice(5, 7)).toEqual([
        ['FE.5 Homoskedasticity', 'Not checked', 'Classical SEs assume it'],
        ['FE.6 No serial correlation', 'Not checked', 'Classical SEs assume it'],
      ]);
    });
    const card = await openRow(/FE\.6/);
    expect(card.textContent).toContain('Not checked: classical SEs assume it.');
    expect(within(card).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
  });

  test('SEs clustered above the unit are named by their column, and answer the unit’s grouping too', async () => {
    hausman = BOTH;
    show(await panel('fe', { clusterBy: 'black' }));
    await waitFor(() => {
      expect(rowsOf().slice(5, 7).map((row) => row[2])).toEqual(['Handled by the SEs clustered by black', 'Handled by the SEs clustered by black']);
    });
    const said = async (name: RegExp) => {
      const text = (await openRow(name)).textContent;
      await userEvent.setup().keyboard('{Escape}');
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
      return text;
    };
    expect(await said(/FE\.6/)).toContain('Handled by the SEs clustered by black.');
    expect(await said(/Fixed or random/)).toContain('nothing about how errors move within black');
    const groups = await said(/FE\.2/);
    expect(groups).toContain('This model already uses cluster-robust SEs by black.');
    expect(groups).not.toContain('Fix in Model');
  });

  test.each([
    ['nr', 39, 'Only 39 units: clustered SEs tend to be too small with under 40.'],
    ['black', 39, 'Only 39 clusters: clustered SEs tend to be too small with under 40.'],
    ['nr', 40, undefined],
  ])('FE.5 and FE.6, handled by SEs clustered by %s, warn under 40 of them: %i (P2-6)', async (clusterBy, count, said) => {
    hausman = BOTH;
    clusters = count;
    show(await panel('fe', { clusterBy }));
    for (const name of [/FE\.5/, /FE\.6/]) {
      const card = await openRow(name);
      await waitFor(() => { expect(card.textContent).toContain(`Handled by the SEs clustered by ${clusterBy}.`); });
      expect(card.querySelector('.res-few')?.textContent).toBe(said);
      await userEvent.setup().keyboard('{Escape}');
      await waitFor(() => { expect(screen.queryByRole('dialog')).toBeNull(); });
    }
  });

  test.each([
    [39, 'Only 39 units: clustered SEs tend to be too small with under 40.'],
    [40, undefined],
  ])('pooled OLS’s MLR.5, beside its clustered SEs, warns under 40 units: %i (P2-6)', async (count, said) => {
    clusters = count;
    show(await panel('ols'));
    const card = await openRow(/MLR\.5/);
    await waitFor(() => { expect(card.textContent).toContain('No test picks the SE type'); });
    expect(card.querySelector('.res-few')?.textContent).toBe(said);
  });

  test('FE.4’s five questions are saved apart from MLR.4’s, and each is marked on its own', async () => {
    hausman = BOTH;
    show(await panel('fe'));
    const card = await openRow(/FE\.4/);
    const user = userEvent.setup();
    expect(within(card).getAllByRole('tab').map((t) => t.textContent)).toEqual(['Omitted variables', 'Measurement error', 'Bad controls', 'Feedback', 'Lagged outcome']);
    await user.click(within(card).getByRole('tab', { name: 'Feedback' }));
    await user.click(within(within(card).getByRole('radiogroup', { name: 'Could a shock to lwage change union, or another regressor, in a later period?' })).getByRole('radio', { name: 'Yes' }));
    expect(card.textContent).toContain('Feedback from lwage: the estimate is biased');
    await user.click(within(card).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => {
      expect(answered()).toEqual([{ card: 'fe4-feedback', status: 'reasoned', answers: { answer: 'yes' } }]);
    });
    expect(rowsOf()[4]?.[2]).toBe('1 of 5 reasoned');
  });

  test('FE.4’s answers about a variable stay with it through a Rename, its debatable mark too, and one saved under a bare name is asked for again (5.6)', async () => {
    hausman = BOTH;
    const threadId = await panel('fe');
    const before = show(threadId);
    let card = await openRow(/FE\.4/);
    const user = userEvent.setup();
    await user.click(within(card).getByRole('tab', { name: 'Measurement error' }));
    await user.click(within(within(card).getByRole('radiogroup', { name: 'How was union recorded?' })).getByRole('radio', { name: 'Rounded' }));
    await user.click(within(card).getByRole('tab', { name: 'Bad controls' }));
    await pick(user, 'Is married a channel of union?', 'Maybe');
    await user.click(await within(card).findByRole('button', { name: 'Mark married as debatable' }));
    before.unmount();

    // married's old name goes to another column, which no answer is about.
    const to = { married: 'wed', union: 'member', black: 'married' };
    await store.actions.changeClean(hash, () => Object.entries(to).map(([from, name], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to: name } })));
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['member', 'wed', 'married'], estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' }));
    const after = show(threadId);
    card = await openRow(/FE\.4/);
    await user.click(within(card).getByRole('tab', { name: 'Measurement error' }));
    expect(within(within(card).getByRole('radiogroup', { name: 'How was member recorded?' })).getByRole('radio', { checked: true }).textContent).toBe('Rounded');
    await user.click(within(card).getByRole('tab', { name: 'Bad controls' }));
    expect(within(card).getByRole('combobox', { name: 'Is wed a channel of member?' }).textContent).toContain('Maybe');
    expect(within(card).getByRole('combobox', { name: 'Is married a channel of member?' }).textContent).toContain('Choose');
    expect(within(card).getByRole('button', { name: 'Mark wed as debatable' }).getAttribute('aria-pressed')).toBe('true');
    after.unmount();

    await store.actions.setCard(threadId, () => ({ card: 'fe4-bad', status: 'reasoned', answers: { controls: { married: { channel: 'maybe' } } } }));
    show(threadId);
    card = await openRow(/FE\.4/);
    await user.click(within(card).getByRole('tab', { name: 'Bad controls' }));
    expect(card.textContent).toContain('can’t be matched to your data: the questions about controls in FE.4 or RE.4 (married)');
    expect(within(card).getByRole('combobox', { name: 'Is married a channel of member?' }).textContent).toContain('Choose');
    expect(within(card).getByRole('button', { name: 'Mark as reasoned through' })).toBeTruthy();
  });

  test('FE.2 asks why units are missing periods only on an unbalanced panel, and the unit answers the grouping question', async () => {
    hausman = BOTH;
    const first = show(await panel('fe'));
    let card = await openRow(/FE\.2/);
    expect(card.textContent).toContain('Yes, by nr, the panel’s unit');
    expect(card.textContent).not.toContain('missing periods');
    first.unmount();
    rowsPerUnit = [2, 7.5, 8];
    show(await panel('fe'));
    card = await openRow(/FE\.2/);
    await userEvent.setup().click(within(within(card).getByRole('radiogroup', { name: 'Are units missing periods for a reason related to lwage?' })).getByRole('radio', { name: 'Yes' }));
    expect(card.textContent).toContain('Units that leave for a reason related to lwage select the sample on it: the estimate is likely biased.');
    for (const [question, answer] of [['Was the sample cut on anything?', 'Not cut'], ['Could rows be missing for a reason?', 'No']] as const)
      await userEvent.setup().click(within(within(card).getByRole('radiogroup', { name: question })).getByRole('radio', { name: answer }));
    expect(card.textContent).toContain('Not cut, as you answered.');
    expect(card.textContent).not.toContain('no selection on the outcome to worry about');
  });

  test('pooled OLS on a panel keeps the MLR cards and their tests, with MLR.2 answered by the unit', async () => {
    show(await panel('ols'));
    await waitFor(() => {
      expect(rowsOf().map(([name]) => String(name).slice(0, 5))).toEqual(['MLR.1', 'MLR.3', 'MLR.2', 'MLR.4', 'MLR.5', 'MLR.6', 'Influ']);
    });
    expect(screen.getByRole('list', { name: 'Assumption statuses' }).textContent).not.toContain('Handled');
    const card = await openRow(/MLR\.2/);
    expect(card.textContent).toContain('Yes, by nr, the panel’s unit');
    expect(card.textContent).toContain('This model already uses cluster-robust SEs by nr.');
  });
});

describe('a 2SLS model’s cards (P2.3)', () => {
  async function iv(instruments: string[], se: 'HC1' | 'classical' | 'cluster' = 'HC1'): Promise<string> {
    const threadId = await ready();
    const spec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments }, ...(se === 'cluster' ? { se, clusterBy: 'firm' } : { se }) } as ModelSpec;
    asked = [];
    await store.actions.estimate(threadId, draftOf(spec));
    return threadId;
  }
  const rowsOf = () => [...document.querySelectorAll('.check-item')].map((b) => [b.querySelector('.check-name')?.textContent, b.querySelector('[role=img]')?.getAttribute('aria-label'), b.querySelector('.check-found')?.textContent]);
  const found = (name: string) => rowsOf().find(([n]) => n?.startsWith(name))?.slice(1);
  const openRow = async (name: RegExp) => {
    await userEvent.setup().click(screen.getByRole('button', { name }));
    return screen.findByRole('dialog');
  };
  const cells = (card: HTMLElement) => [...card.querySelectorAll('tbody tr')].map((r) => [...(r as HTMLTableRowElement).cells].map((c) => c.textContent));
  const ONLY = (name: string) => `Does ${name} affect lwage only through educ?`;
  const UNRELATED = (name: string) => `Is ${name} unrelated to what the model leaves out, such as ability?`;

  test('the small-sample rule switched on by a model asked for before takes the instruments’ readings from before it, also from an open lock dialog, and locks the run it names (5.6, rule 10)', async () => {
    const threadId = await iv(['tenure', 'female']);
    const spec = store.shownRun(threadId)?.spec;
    if (!spec) throw new Error('no run');
    const { shownId, statusIn, dialog, switchOn, finish } = lockWhileRuleSwitchesOn(threadId, { ...spec, regressors: ['educ'] });
    await waitFor(() => { expect(statusIn('OLS or 2SLS')).toBe('Looks fine'); });
    await waitFor(() => { expect(found('2SLS.3')).toEqual(['Looks fine', expect.stringContaining('49.5')]); });
    const lock = vi.spyOn(store.actions, 'lock');
    const open = await dialog();
    expect(open.textContent).toContain('Run 2: ');
    expect(open.textContent).not.toContain('OLS or 2SLS');
    await switchOn();
    await waitFor(() => { expect(statusIn('OLS or 2SLS')).toBe('Not checked'); });
    expect(screen.getByRole('alertdialog')).toBe(open);
    expect(open.textContent).toContain('OLS or 2SLS');
    await userEvent.setup().click(within(open).getByRole('button', { name: 'Lock anyway' }));
    expect(lock.mock.calls[0]?.slice(0, 3)).toEqual([threadId, shownId, expect.arrayContaining(['endogeneity'])]);
    await finish();
    await waitFor(() => { expect(written?.threads[0]?.lockedRunId).toBe(shownId); });
  });

  test('2SLS.2’s grouping column stays with its column through a Rename, and one saved under a bare name is no choice (5.6)', async () => {
    const threadId = await iv(['tenure']);
    const before = show(threadId);
    let card = await openRow(/2SLS\.2/);
    const user = userEvent.setup();
    await pick(user, /Do observations come in groups\?/, 'firm');
    await waitFor(() => { expect(answered()).toEqual([{ card: 'iv2', status: 'cant-test', answers: { groups: { column: 'firm' } } }]); });
    before.unmount();

    await store.actions.changeClean(hash, () => Object.entries({ firm: 'employer', female: 'firm', tenure: 'years' }).map(([from, to], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to } })));
    await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['years'] }, se: 'HC1' }));
    const after = show(threadId);
    card = await openRow(/2SLS\.2/);
    const chosen = () => within(card).getByRole('combobox', { name: /Do observations come in groups\?/ }).textContent;
    expect(chosen()).toContain('employer');
    after.unmount();

    await store.actions.setCard(threadId, () => ({ card: 'iv2', status: 'reasoned', answers: { groups: 'firm' } }));
    show(threadId);
    card = await openRow(/2SLS\.2/);
    expect(chosen()).not.toContain('firm');
    expect(card.textContent).toContain('can’t be matched to your data: the grouping column in 2SLS.2 (firm)');
    expect(within(card).getByRole('button', { name: 'Mark as reasoned through' })).toBeTruthy();
  });

  test.each([
    [39, 'Only 39 clusters: clustered SEs tend to be too small with under 40.'],
    [40, undefined],
  ])('2SLS.5, handled by clustered SEs, warns under 40 clusters: %i (P2-6)', async (count, said) => {
    clusters = count;
    show(await iv(['tenure'], 'cluster'));
    const card = await openRow(/2SLS\.5/);
    await waitFor(() => { expect(card.textContent).toContain('Handled by the SEs clustered by firm.'); });
    expect(card.querySelector('.res-few')?.textContent).toBe(said);
  });

  test('it has its own cards in their groups, runs only their tests, and none of the MLR ones', async () => {
    show(await iv(['tenure', 'female']));
    await waitFor(() => {
      expect(rowsOf()).toEqual([
        ['2SLS.1 Linear in parameters', "Can't be tested", 'No test for this estimator'],
        ['OLS or 2SLSendogeneity test', 'Looks fine', 'No evidence they differ'],
        ['2SLS.2 Random sampling', "Can't be tested", 'No rows lost to missing values'],
        ['2SLS.3 Rank conditionrelevance', 'Looks fine', 'First-stage F 49.53'],
        ['2SLS.4 Exogenous instrumentsexclusion', "Can't be tested", '0 of 2 reasoned'],
        ['2SLS.5 Homoskedasticity', 'Handled by the SEs', 'Handled by robust SEs'],
      ]);
    });
    expect(asked).toEqual([{ kind: 'overid' }, { kind: 'endogeneity' }]);
    expect(page()).not.toMatch(/MLR\.|RESET|Influential|didn't finish/);
    // 2SLS is estimated on the data as they are, so its plot names no transformed model.
    expect(within(await openRow(/2SLS\.1/)).getByRole('img', { name: /^Scatter/ }).getAttribute('aria-label')).toBe("Scatter of the model's residuals against its fitted values, with a dashed line at zero.");
  });

  test.each(['concise', 'detailed'] as const)('rule 5: no card, expanded view or note holds a hidden number, nor any of the reduced form (%s)', async (explanations) => {
    show(await iv(['tenure', 'female']));
    await waitFor(() => { expect(found('OLS or 2SLS')?.[0]).toBe('Looks fine'); });
    await act(() => store.actions.setSettings({ explanations }));
    const user = userEvent.setup();
    const clean = () => {
      const all = page();
      for (const secret of [...secrets, '0.717', '81.81']) expect(all, secret).not.toContain(secret);
      expect(all).not.toMatch(/reduced form ·/i);
    };
    clean();
    await openRow(/2SLS\.1/);
    const seen = new Set<string>();
    for (let i = 0; i < 6; i++) {
      seen.add(peekTitle());
      clean();
      const expand = within(screen.getByRole('dialog')).queryByRole('button', { name: 'Expand' });
      if (expand) {
        await user.click(expand);
        await waitFor(() => { expect(expanded()).not.toBeNull(); });
        clean();
        await closeExpanded(user);
      }
      await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /^Next card/ }));
    }
    expect(seen.size).toBe(6);
  });

  test('relevance: strong enough with a row per SE type; under 10 violated, with the way to Model and the warning under the detectable effect', async () => {
    const first = show(await iv(['tenure', 'female']));
    await waitFor(() => { expect(found('2SLS.3')?.[0]).toBe('Looks fine'); });
    let card = await openRow(/2SLS\.3/);
    expect(card.textContent).toContain('Strong enough by the rule of thumb of 10. The instruments move educ.');
    expect(cells(card)).toEqual([
      ['tenure, female', 'HC1', 'F(2, 423) = 49.53', '< 0.001'],
      ['', 'classical', 'F(2, 1,423) = 55.40', '< 0.001'],
    ]);
    expect(card.textContent).toContain('If it fails · 2SLS has nothing to work with');
    expect(within(card).queryByRole('button', { name: 'Fix in Model' })).toBeNull();
    expect(bar()).not.toContain('Weak');
    first.unmount();
    firstF = 4.95;
    show(await iv(['tenure']));
    await waitFor(() => { expect(found('2SLS.3')).toEqual(['Violated', 'Weak: first-stage F 4.95']); });
    expect(bar()).toContain('Weak instruments: built on a standard error that can’t be trusted');
    card = await openRow(/2SLS\.3/);
    expect(card.textContent).toContain('Weak instruments by the rule of thumb of 10: the estimate leans toward OLS’s and its standard error can’t be trusted.');
    expect(within(card).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
  });

  test('without a first-stage F relevance can’t be tested, says why, and nothing calls the instruments weak', async () => {
    firstF = 'Three clusters are too few for this F.';
    show(await iv(['tenure', 'female'], 'cluster'));
    await waitFor(() => { expect(found('2SLS.3')).toEqual(["Can't be tested", 'First-stage F can’t be given']); });
    expect(bar()).not.toContain('Weak');
    expect((await openRow(/2SLS\.3/)).textContent).toContain('Three clusters are too few for this F.');
  });

  test('exclusion: two questions for each instrument, one mark for them all, which an instrument added later opens again', async () => {
    p = { overid: { p: 0.505, rejects: false } };
    const threadId = await iv(['tenure', 'female']);
    const first = show(threadId);
    await waitFor(() => { expect(found('2SLS.4')).toEqual(["Can't be tested", '0 of 2 reasoned']); });
    let card = await openRow(/2SLS\.4/);
    const user = userEvent.setup();
    expect(card.textContent).toContain('The instruments agree with each other. That can’t show that any of them is valid.');
    expect(cells(card)).toEqual([['Wooldridge’s robust score test (HC1)', 'χ²(2, 515) = 1.56', '0.505']]);
    const say = async (question: string, answer: string) => {
      await user.click(within(within(card).getByRole('radiogroup', { name: question })).getByRole('radio', { name: answer }));
    };
    await say(ONLY('tenure'), 'Yes');
    await user.type(within(card).getByRole('textbox', { name: `Why? ${ONLY('tenure')}` }), 'No other route');
    await say(UNRELATED('female'), 'No');
    expect(card.textContent).toContain('female can’t be a valid instrument, as you answered: 2SLS is biased.');
    expect(found('2SLS.4')).toEqual(["Can't be tested", '0 of 2 reasoned']);
    await user.click(within(card).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => { expect(found('2SLS.4')).toEqual(['Reasoned through', '2 of 2 reasoned']); });
    expect(answered()).toEqual([
      {
        card: 'iv4',
        status: 'reasoned',
        answers: {
          instruments: [
            { instrument: { column: 'tenure' }, endogenous: { column: 'educ' }, only: 'yes', onlyWhy: 'No other route', reasoned: true },
            { instrument: { column: 'female' }, endogenous: { column: 'educ' }, unrelated: 'no', reasoned: true },
          ],
        },
      },
    ]);
    first.unmount();
    // Another set of instruments: tenure keeps its answers and its mark, firm has none.
    const spec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure', 'firm'] }, se: 'HC1' } as ModelSpec;
    await act(async () => { await store.actions.estimate(threadId, draftOf(spec)); });
    show(threadId);
    await waitFor(() => { expect(found('2SLS.4')).toEqual(["Can't be tested", '1 of 2 reasoned']); });
    card = await openRow(/2SLS\.4/);
    expect(within(card).getByRole<HTMLInputElement>('textbox', { name: `Why? ${ONLY('tenure')}` }).value).toBe('No other route');
    expect(within(card).getByRole('button', { name: 'Mark as reasoned through' })).toBeTruthy();
    await say(ONLY('firm'), 'Yes');
    await waitFor(() => { expect(answered()?.map((c) => [c.status, (c.answers.instruments as { reasoned: boolean }[]).map((i) => i.reasoned)])).toEqual([['cant-test', [true, true, false]]]); });
  });

  test('exclusion: a Why? written and then cleared before the first is saved ends empty, and Escape puts back what it held', async () => {
    const threadId = await iv(['tenure', 'female']);
    show(threadId);
    const card = await openRow(/2SLS\.4/);
    const user = userEvent.setup();
    const why = within(card).getByRole<HTMLInputElement>('textbox', { name: `Why? ${ONLY('tenure')}` });
    const kept = () => (answered()?.find((c) => c.card === 'iv4')?.answers.instruments as { onlyWhy?: string }[] | undefined)?.[0]?.onlyWhy;
    await user.type(why, 'No other route ');
    await user.tab();
    await waitFor(() => { expect(kept()).toBe('No other route'); });
    await user.type(why, ', I think{Escape}');
    expect(why.value).toBe('No other route ');
    await user.clear(why);
    await user.tab();
    await waitFor(() => { expect(kept()).toBe(''); });
    const held = Promise.withResolvers<undefined>();
    writing = held.promise;
    const earlier = store.actions.setCard(threadId, () => ({ card: 'iv2', status: 'reasoned', answers: {} }));
    await user.type(why, 'No other route');
    await user.tab();
    await user.clear(why);
    await user.tab();
    writing = null;
    held.resolve(undefined);
    await act(() => earlier);
    await act(() => store.actions.setCard(threadId, () => ({ card: 'iv2', status: 'reasoned', answers: {} })));
    expect(kept()).toBe('');
  });

  test('exclusion: a Why? stays with its instrument when a Rename gives that name to another, and shows again once the project is reopened', async () => {
    const threadId = await iv(['tenure', 'female']);
    const user = userEvent.setup();
    const first = show(threadId);
    const why = (card: HTMLElement, instrument: string) => within(card).getByRole<HTMLInputElement>('textbox', { name: `Why? ${ONLY(instrument)}` });
    let card = await openRow(/2SLS\.4/);
    await user.type(why(card, 'tenure'), 'About tenure');
    await user.type(why(card, 'female'), 'About female');
    await user.tab();
    first.unmount();
    await act(async () => {
      await store.actions.changeClean(hash, () => Object.entries({ tenure: 'years', female: 'tenure' }).map(([from, to], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to } })));
      const spec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['years', 'tenure'] }, se: 'HC1' } as ModelSpec;
      await store.actions.estimate(threadId, draftOf(spec));
    });
    const renamed = show(threadId);
    card = await openRow(/2SLS\.4/);
    expect([why(card, 'years').value, why(card, 'tenure').value]).toEqual(['About tenure', 'About female']);
    renamed.unmount();
    (await import('../../../ui/place')).forgetProjectPlaces();
    show(threadId);
    card = await openRow(/2SLS\.4/);
    expect([why(card, 'years').value, why(card, 'tenure').value]).toEqual(['About tenure', 'About female']);
  });

  test('exclusion reads as valid only by the user’s own Yes to both questions about every instrument (rule 7)', async () => {
    p = { overid: { p: 0.505, rejects: false } };
    show(await iv(['tenure', 'female']));
    const card = await openRow(/2SLS\.4/);
    const user = userEvent.setup();
    const said = () => card.textContent.includes('Valid, as you answered');
    expect(said()).toBe(false);
    for (const [question, answer, valid] of [
      [ONLY('tenure'), 'Yes', false],
      [UNRELATED('tenure'), 'Yes', false],
      [ONLY('female'), 'Yes', false],
      [UNRELATED('female'), 'Unsure', false],
      [UNRELATED('female'), 'Yes', true],
      [ONLY('tenure'), 'Unsure', false],
    ] as const) {
      const option = within(within(card).getByRole('radiogroup', { name: question })).getByRole('radio', { name: answer });
      await user.click(option);
      await waitFor(() => { expect(option.getAttribute('aria-checked')).toBe('true'); });
      expect([question, answer, said()]).toEqual([question, answer, valid]);
    }
  });

  test('exclusion expands to its test and its diagram, and its questions stay in the panel', async () => {
    p = { overid: { p: 0.505, rejects: false } };
    show(await iv(['tenure', 'female']));
    await waitFor(() => { expect(found('2SLS.4')?.[1]).toBe('0 of 2 reasoned'); });
    const card = await openRow(/2SLS\.4/);
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Expand 2SLS.4 Exogenous instruments' }));
    const expanded = await waitFor(() => {
      const view = document.querySelector<HTMLElement>('.check-x');
      if (!view) throw new Error('not open');
      return view;
    });
    expect(expanded.textContent).toContain('Wooldridge’s robust score test (HC1)');
    expect(expanded.querySelector('.dg')).toBeTruthy();
    expect(expanded.querySelectorAll('input')).toHaveLength(0);
    expect(card.querySelectorAll('.iv-ask')).toHaveLength(2);
  });

  test('an answer given while the last one is still being written keeps both, on every reasoning card', async () => {
    const threadId = await iv(['tenure', 'female']);
    show(threadId);
    await waitFor(() => { expect(found('2SLS.4')?.[1]).toBe('0 of 2 reasoned'); });
    const held = Promise.withResolvers<undefined>();
    writing = held.promise;
    const answer = (card: HTMLElement, question: string | RegExp, option: string) => {
      fireEvent.click(within(within(card).getByRole('radiogroup', { name: question })).getByRole('radio', { name: option }));
    };
    const exclusion = await openRow(/2SLS\.4/);
    answer(exclusion, ONLY('tenure'), 'Yes');
    answer(exclusion, UNRELATED('tenure'), 'Yes');
    answer(exclusion, ONLY('female'), 'No');
    await userEvent.setup().keyboard('{Escape}');
    const sample = await openRow(/2SLS\.2/);
    answer(sample, 'Was the sample cut on anything?', 'Not cut');
    answer(sample, 'Could rows be missing for a reason?', 'No');
    held.resolve(undefined);
    await waitFor(() => {
      expect(answered()?.map((c) => c.answers)).toEqual([
        {
          instruments: [
            expect.objectContaining({ instrument: { column: 'tenure' }, only: 'yes', unrelated: 'yes' }),
            expect.objectContaining({ instrument: { column: 'female' }, only: 'no' }),
          ],
        },
        { cut: 'none', missing: 'no' },
      ]);
    });
  });

  test('exclusion with one instrument says nothing can test it; a rejection with two is violated, and the lock still asks for the reasoning', async () => {
    const first = show(await iv(['tenure']));
    await waitFor(() => { expect(found('2SLS.4')).toEqual(["Can't be tested", '0 of 1 reasoned']); });
    expect(asked).toEqual([{ kind: 'endogeneity' }]);
    const card = await openRow(/2SLS\.4/);
    expect(card.textContent).toContain('One instrument: nothing in the data can test it. It rests on your reasoning.');
    expect(within(card).getByRole('img', { name: /^tenure points to educ, which points to lwage\..*must not exist/ })).toBeTruthy();
    first.unmount();
    p = { overid: { p: 0.001, rejects: true } };
    show(await iv(['tenure', 'female']));
    await waitFor(() => { expect(found('2SLS.4')).toEqual(['Violated', 'Rejects: the instruments don’t agree']); });
    const rejected = await openRow(/2SLS\.4/);
    expect(rejected.textContent).toContain('At least one instrument, or the model, is wrong.');
    expect(rejected.textContent).toContain('If it fails · 2SLS is biased, and more data doesn\'t fix it');
    expect(within(rejected).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
    await userEvent.setup().keyboard('{Escape}');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(within(dialog).getByRole('heading').textContent).toBe('Lock with 1 assumption violated and 2 open?');
    expect([...dialog.querySelectorAll('.lock-open li')].map((li) => li.textContent)).toEqual([
      '2SLS.1 Linear in parameters · no reasoning yet',
      '2SLS.2 Random sampling · no reasoning yet',
      '2SLS.4 Exogenous instruments · Rejects: the instruments don’t agree · 0 of 2 reasoned',
    ]);
  });

  test('OLS or 2SLS never chooses: a rejection is consistent with instruments, and the card says when it means something', async () => {
    p = { endogeneity: { p: 0.001, rejects: true } };
    beside = { endogeneity: { classical: { statistic: 2.79, df: [2, 1515], p: 0.095 } } };
    show(await iv(['tenure', 'female']));
    await waitFor(() => { expect(found('OLS or 2SLS')).toEqual(['Looks fine', 'Consistent with using instruments']); });
    const card = await openRow(/OLS or 2SLS/);
    expect(card.textContent).toContain('OLS and 2SLS differ. That is consistent with using instruments.');
    expect(cells(card)).toEqual([
      ['Endogeneity of educ', 'HC1', 'F(2, 515) = 1.56', '0.001'],
      ['', 'classical', 'F(2, 1,515) = 2.79', '0.095'],
    ]);
    expect(card.textContent).toContain('Means something only if the instruments are valid (2SLS.4) and strong (2SLS.3).');
    expect(card.textContent).not.toContain('If it fails');
  });

  test('with classical SEs 2SLS.5 isn’t checked and points to Model', async () => {
    show(await iv(['tenure', 'female'], 'classical'));
    await waitFor(() => { expect(found('2SLS.5')).toEqual(['Not checked', 'Classical SEs assume it']); });
    const card = await openRow(/2SLS\.5/);
    expect(card.textContent).toContain('Not checked: classical SEs assume it.');
    expect(within(card).getByRole('button', { name: 'Fix in Model' })).toBeTruthy();
  });

  test('5.6: when the run’s result fails, every card that reads it says so and the lock names no check as running', async () => {
    const threadId = await iv(['tenure', 'female'], 'classical');
    vi.spyOn(store.actions, 'runView').mockRejectedValue(new Error('The engine stopped.'));
    show(threadId);
    await waitFor(() => { expect(found('2SLS.3')).toEqual(['Not checked', "This check didn't finish"]); });
    expect(found('2SLS.5')).toEqual(['Not checked', "This check didn't finish"]);
    for (const name of [/2SLS\.1/, /2SLS\.3/, /2SLS\.5/]) {
      const card = await openRow(name);
      expect(card.textContent).toContain("This check didn't finish. The engine stopped.");
      expect(card.querySelector('[aria-busy]')).toBeNull();
      await userEvent.setup().keyboard('{Escape}');
    }
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    const dialog = await screen.findByRole('alertdialog');
    expect(dialog.textContent).toContain("2SLS.5 Homoskedasticity · This check didn't finish");
    expect(dialog.textContent).not.toContain('still checking');
  });

  test('the lock says what classical SEs assume and that an F can’t be given, never that either is still checking', async () => {
    firstF = 'Too few rows for this F.';
    show(await iv(['tenure', 'female'], 'classical'));
    await waitFor(() => { expect(found('OLS or 2SLS')?.[0]).toBe('Looks fine'); });
    await userEvent.setup().click(screen.getByRole('button', { name: 'Lock and see result' }));
    expect([...(await screen.findByRole('alertdialog')).querySelectorAll('.lock-open li')].map((li) => li.textContent).filter((text) => /2SLS\.[35]/.test(text))).toEqual([
      '2SLS.3 Rank condition · First-stage F can’t be given',
      '2SLS.5 Homoskedasticity · Classical SEs assume it',
    ]);
  });

  test('an instrument’s answers are for the regressor it stood in for, and none carry over to another', async () => {
    const threadId = await iv(['tenure']);
    const answers = { instruments: [{ instrument: { column: 'tenure' }, endogenous: { column: 'exper' }, only: 'yes', reasoned: true }] };
    await store.actions.setCard(threadId, () => ({ card: 'iv4', status: 'reasoned', answers }));
    show(threadId);
    await waitFor(() => { expect(found('2SLS.4')).toEqual(["Can't be tested", '0 of 1 reasoned']); });
    const card = await openRow(/2SLS\.4/);
    expect(within(card).queryByRole('radio', { checked: true })).toBeNull();
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Mark as reasoned through' }));
    await waitFor(() => { expect(found('2SLS.4')).toEqual(['Reasoned through', '1 of 1 reasoned']); });
    expect(answered()?.[0]?.answers.instruments).toEqual([...answers.instruments, { instrument: { column: 'tenure' }, endogenous: { column: 'educ' }, reasoned: true }]);
  });

  test.each([
    ['those already chosen for it', 'educ', ['tenure']],
    ['none chosen for another regressor', 'exper', []],
  ])('Use an instrument keeps the equation left on Model and %s, and grows from the run Check shows', async (_what, endogenous, kept) => {
    const threadId = await ready();
    const { leaveDraft, draftLeft } = await import('../../../ui/place');
    const line = ['educ', 'exper', 'firm'].map((column) => ({ column }));
    leaveDraft(`project/estimand/${threadId}/model`, 'draft', { line, instruments: { endogenous: { column: endogenous }, instruments: [{ column: 'tenure' }] }, grows: UNTOUCHED.grows });
    show(threadId);
    await settled();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    expect(draftLeft(`project/estimand/${threadId}/model`, 'draft')).toEqual({
      line,
      instruments: { endogenous: { column: 'educ' }, instruments: kept.map((column) => ({ column })) },
      grows: { of: 0, from: store.shownRun(threadId)?.id, chosen: null, own: true },
    });
  });

  test('Use an instrument keeps the run that an equation left on Model comes from, though Check shows another (5.10)', async () => {
    const threadId = await ready();
    const { leaveDraft, draftLeft } = await import('../../../ui/place');
    const place = `project/estimand/${threadId}/model`;
    leaveDraft(place, 'draft', { line: ['educ', 'firm'].map((column) => ({ column })), grows: { of: 0, from: 'another', chosen: null } });
    show(threadId);
    await settled();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    expect((draftLeft(place, 'draft') as Draft).grows).toEqual({ of: 0, from: store.shownRun(threadId)?.id, parent: 'another', chosen: null, own: true });
  });

  test('Use an instrument is for the run’s variable of interest, though another variable has its name since', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => Object.entries({ educ: 'schooling', exper: 'educ' }).map(([from, to], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to } })));
    const { draftLeft } = await import('../../../ui/place');
    show(threadId);
    await settled();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    expect((draftLeft(`project/estimand/${threadId}/model`, 'draft') as Draft).instruments).toEqual({ endogenous: { column: 'educ' }, instruments: [] });
  });

  test('Use an instrument opens on the model Check shows, though another was asked for on Model before and is ready (5.6)', async () => {
    columns = ['lwage', 'educ', 'exper', 'tenure', 'nr'].map((name) => ({ name, kind: 'numeric' }));
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: null });
    const pooled = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' } as ModelSpec;
    const { run } = await store.actions.estimate(threadId, draftOf(pooled));
    open(threadId, 'check');
    show(threadId);
    await settled();
    await act(() => store.actions.estimate(threadId, draftOf({ ...pooled, regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' }), { parentId: run.id }));
    expect(screen.getByText('Run 3 is ready. Showing Run 2.')).toBeTruthy();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    cleanup();
    const { Model } = await import('../model/Model');
    render(<ui.TipProvider><ui.PlaceContext value={`project/estimand/${threadId}/model`}><Model threadId={threadId} /></ui.PlaceContext></ui.TipProvider>);
    expect(await screen.findByRole('group', { name: 'Instruments for educ' })).toBeTruthy();
    expect(store.shownRun(threadId)?.id).toBe(run.id);
    expect(screen.getByRole('button', { name: /^Estimator: pooled OLS/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^Standard error type: HC1/ })).toBeTruthy();
  });

  test('Use an instrument is off, with why, on a run asked for under no panel, until Pooled OLS is chosen on Model (P2.2, P2.3)', async () => {
    columns = ['lwage', 'educ', 'exper', 'tenure', 'nr'].map((name) => ({ name, kind: 'numeric' }));
    const threadId = await ready();
    await store.actions.setPanel(hash, { unit: 'nr', time: null });
    const { draftLeft, leaveDraft } = await import('../../../ui/place');
    const place = `project/estimand/${threadId}/model`;
    leaveDraft(place, 'draft', { grows: { of: 0, from: null, chosen: 'fe' } });
    show(threadId);
    await settled();
    const button = within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' });
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(document.getElementById(button.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Choose Pooled OLS as the estimator on Model first.');
    await userEvent.setup().click(button);
    expect((draftLeft(place, 'draft') as Draft).instruments).toBeUndefined();
    cleanup();
    // Chosen there, and waiting for Estimate.
    const lock = 3;
    leaveDraft(place, 'draft', { grows: { of: 0, from: null, chosen: 'ols', changes: lock } });
    show(threadId);
    await settled();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    // The lock that choice replaces goes with it (4.3).
    expect((draftLeft(place, 'draft') as Draft).grows).toMatchObject({ chosen: 'ols', changes: lock });
    cleanup();
    const { Model } = await import('../model/Model');
    render(<ui.TipProvider><ui.PlaceContext value={place}><Model threadId={threadId} /></ui.PlaceContext></ui.TipProvider>);
    expect(await screen.findByRole('group', { name: 'Instruments for educ' })).toBeTruthy();
    expect(screen.getByText('Pooled OLS until the row holds an instrument')).toBeTruthy();
  });

  test.each([[], ['tenure']])('Use an instrument puts the keyboard in the instruments row, so Enter in the tray adds there (P2.3), over %j', async (...chosen) => {
    const threadId = await ready();
    const { leaveDraft } = await import('../../../ui/place');
    if (chosen.length > 0) leaveDraft(`project/estimand/${threadId}/model`, 'draft', { instruments: { endogenous: { column: 'educ' }, instruments: chosen.map((column) => ({ column })) }, grows: UNTOUCHED.grows });
    show(threadId);
    await settled();
    await userEvent.setup().click(within(await openRow(/MLR\.4/)).getByRole('button', { name: 'Use an instrument' }));
    cleanup();
    const { Model } = await import('../model/Model');
    const model = () => render(<ui.TipProvider><ui.PlaceContext value={`project/estimand/${threadId}/model`}><Model threadId={threadId} /></ui.PlaceContext></ui.TipProvider>);
    model();
    expect(document.activeElement).toBe(within(screen.getByRole('group', { name: 'Instruments for educ' })).getByRole('button', { name: /^Add an instrument for educ/ }));
    expect(screen.getAllByRole('button', { name: /Enter adds it to the instruments for educ$/ }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: /Enter adds it to the equation$/ })).toBeNull();
    // This once: Model opened again later leaves the keyboard alone.
    cleanup();
    model();
    expect(document.activeElement).toBe(document.body);
  });

  test('MLR.4’s omitted variables lead to Model with an instruments row open, for a causal question only', async () => {
    const threadId = await ready();
    const thread = written?.threads[0];
    if (!thread) throw new Error('no estimand');
    await store.actions.setCard(threadId, () => confirmCard(thread));
    show(threadId);
    await settled();
    const card = await openRow(/MLR\.4/);
    await userEvent.setup().click(within(card).getByRole('button', { name: 'Use an instrument' }));
    cleanup();
    const { useDraft } = await import('../../../ui/place');
    expect(renderHook(() => [store.useRoute(), useDraft<Draft | null>(`project/estimand/${threadId}/model`, 'draft', null)[0]?.instruments]).result.current).toEqual([
      { screen: 'estimand', threadId, step: 'model' },
      { endogenous: { column: 'educ' }, instruments: [] },
    ]);
    show(await ready('association'));
    await settled();
    expect(within(await openRow(/MLR\.4/)).queryByRole('button', { name: 'Use an instrument' })).toBeNull();
  });
});
