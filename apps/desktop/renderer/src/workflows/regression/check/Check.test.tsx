// @vitest-environment jsdom
// Check over the real store and bridge, with the engine's far side faked: rule 5 on the step (criterion 7), statuses
// following the current run's tests (criterion 10), the lock and Why switch (criterion 8, 4.3), the reasoning cards'
// content (criterion 13) and MLR.2's cluster suggestion (criterion 24).
import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type Channel, type LogEntry, type ModelSpec, type NoSe, type Project, type RunView, type TestRequest } from '@ceteris/contracts';
import { confirmCard, threadOf } from '@ceteris/project';
import { act, cleanup, render, renderHook, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import type { EngineFailure } from '@ceteris/engine-bridge';
import { clock } from '../../../ui/format';

const hash = 'a'.repeat(64);
const columns = [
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
// The next models' fits held, to act while one is estimated.
let fitting: Promise<undefined> | null = null;
// Writes of the working copy held, to see the step while a change is half made.
let writing: Promise<void> | null = null;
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
      return {
        n,
        df: n - coefs.length,
        rowsLost: {},
        coefs,
        binary: spec.regressors.filter((r) => zeroOne.includes(r)),
        r2: SECRET.r2,
        adjR2: SECRET.adjR2,
        f: { stat: SECRET.f, p: 0.00001, df: [coefs.length - 1, n - coefs.length], robust: true },
        seType: spec.se,
        mde: mde ?? { value: payload.smallSample ? 0.03108 : 0.02072, se: 0.0074, unit: 'level' },
      };
    }
    case 'builtFromFocus':
      return { built: inferred, releasable: [] };
    case 'runTest': {
      const test = payload.test as TestRequest;
      if (checking) await checking;
      const failure = refused[test.kind];
      if (failure) throw new (await import('@ceteris/engine-bridge')).EngineError(failure);
      const { p: value, rejects } = p[test.kind] ?? { p: 0.5, rejects: false };
      return { test: test.kind, statistic: 1.56, df: [2, 515], p: value, reading: READINGS[test.kind] ?? `${test.kind} reading`, ...beside[test.kind], conclusion: { significant: rejects, borderline: false } };
    }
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

const model = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, se: 'HC1' });

/** Opens the estimand's step in the store: an estimate's model comes on screen on Model alone (5.5). */
const open = (threadId: string, step: 'model' | 'check') => { store.actions.navigate({ screen: 'estimand', threadId, step }); };

async function ready(): Promise<string> {
  await store.actions.start({ question: 'Does schooling raise wages?', dataset: { file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) } }, groupId: null });
  const threadId = written?.threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: focus },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  await store.actions.setCard(threadId, confirmCard(threadOf(written as Project, threadId)));
  open(threadId, 'model');
  await store.actions.estimate(threadId, model([focus, 'exper', 'tenure']));
  return threadId;
}

function show(threadId: string) {
  return render(
    <ui.TipProvider>
      <ui.PlaceContext value={`project/estimand/${threadId}/check`}>
        <Check threadId={threadId} />
      </ui.PlaceContext>
    </ui.TipProvider>,
  );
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

/** Every reasoning card marked reasoned through and every test passing: no card is left open. */
async function allReasoned(threadId: string) {
  for (const card of ['mlr2', 'mlr4-omitted', 'mlr4-measurement', 'mlr4-proxy', 'mlr4-bad']) await store.actions.setCard(threadId, { card, status: 'reasoned', answers: {} });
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
      await store.actions.estimate(threadId, { ...model(['educ', 'exper', 'tenure']), se: answer.unit === 'level' ? 'HC1' : answer.unit === 'percent' ? 'HC0' : answer.unit === 'elasticity' ? 'HC2' : 'HC3' });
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
    await store.actions.estimate(threadId, model(['educ', 'educsq', 'female']));
    const both = show(threadId);
    await settled();
    expect(bar()).toContain('about 2.07% of wage per one more educ, at the average educ (12.563) and the share of female (0.479)');
    both.unmount();
    mde = { value: 2.0723456, se: 0.0131, unit: 'percent', at: { educ: 12.5634 } };
    await store.actions.estimate(threadId, model(['educ', 'educsq', 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se });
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se: 'classical' });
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se: 'classical' });
    show(threadId);
    await settled();
    expect(statusOf('MLR.6 Normality')).toBe('Looks fine');
    expect(row('MLR.6 Normality').textContent).toContain('Not needed: HC3 SEs, 120 rows');
    const user = userEvent.setup();
    await user.click(row('MLR.6 Normality'));
    const card = await screen.findByRole('dialog');
    expect(card.querySelector('.read')?.textContent).toBe('Jarque-Bera rejects normal residuals. Not needed: the conclusion follows the HC3 SEs.');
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se: 'classical' });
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    const b = (await store.actions.estimate(threadId, model(['educ', 'exper']))).run.id;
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se });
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, { ...model(['educ', 'exper']), se: 'classical' });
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
    await store.actions.estimate(threadId, model([focus, 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
    show(threadId);
    await settled();
    await act(() => store.actions.estimate(threadId, model(['educ', 'exper', 'tenure'])));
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
    const estimating = store.actions.estimate(threadId, model(['educ', 'exper', 'tenure', 'female']), { parentId: first });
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
    await act(() => store.actions.estimate(threadId, model([focus, 'exper', 'tenure'])));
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
    const [two, three] = [(await store.actions.estimate(threadId, model(['educ', 'exper']))).run.id, (await store.actions.estimate(threadId, model(['educ']))).run.id];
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
    const estimated = store.actions.estimate(threadId, model(['educ']));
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
    await act(() => store.actions.estimate(threadId, model(['educ'])));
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
    await act(() => store.actions.estimate(threadId, model(['educ'])));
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

  test('rule 7: an untestable card’s verdict says what the user answered, never that the data found nothing wrong', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper', 'tenure']));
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
    await store.actions.estimate(threadId, model(['educ', 'exper', 'expersq', 'tenure', 'leduc']));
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
    expect(debatableControls(written?.threads[0]?.cards ?? [])).toEqual([{ column: 'tenure' }]);
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Mark tenure as debatable' }).getAttribute('aria-pressed')).toBe('true');
  });

  test('two right-to-left terms of one control keep their order where Bad controls names it (section 10)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } }]);
    await store.actions.changeTerms(hash, () => [{ id: 'sq', name: 'مربع', kind: 'power', inputs: ['خبرة'], params: { power: 2 } }]);
    await store.actions.estimate(threadId, model(['educ', 'خبرة', 'مربع']));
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
    await store.actions.estimate(threadId, { outcome: 'logpay', regressors: ['schooling', 'work', 'years'], se: 'HC1' });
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
    await store.actions.setCard(threadId, { card: 'mlr2', status: 'reasoned', answers: { groups: 'firm' } });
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
    await store.actions.setCard(threadId, { card: 'mlr4-measurement', status: 'reasoned', answers: { recorded: { educ: 'rounded', lwage: 'estimated' } } });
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
