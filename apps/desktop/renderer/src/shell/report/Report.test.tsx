// @vitest-environment jsdom
// History, Compare and the Report over the real store and bridge, with the engine's far side faked: rule 5 in each of
// them and in the exported file (criterion 7), the label story of criterion 9, sample changes (criterion 3), and
// comparing, promoting and naming runs (criterion 15).
import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type Channel, type HelperRequest, type ModelSpec, type Project, type TermRecipe, type Thread } from '@ceteris/contracts';
import { draftOf } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { EngineFailure } from '@ceteris/engine-bridge';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { dateAndTime, formatP, formatR2, formatStat, formatValue } from '../../ui/format';
import { expectOff } from '../../ui/tips.testing';

const hash = 'a'.repeat(64);
const other = 'e'.repeat(64);
const columns = ['lwage', 'educ', 'exper', 'tenure', 'female', 'married', 'south'].map((name) => ({ name, kind: 'numeric' }));

// Each run's hidden numbers depend on its number of regressors k, so a run's own can be searched for in the page.
const secretsOf = (k: number) => ({
  estimate: 0.1111 * k,
  t: 11.11 * k,
  p: 0.00111 * k,
  ci: [0.1 * k + 0.0123, 0.1 * k + 0.0456] as [number, number],
  r2: 0.5 + 0.0101 * k,
});
// As each shows (section 10): the estimate, t, p and R².
const shown = (k: number) => {
  const s = secretsOf(k);
  return [formatValue(s.estimate), formatStat(s.t), formatP(s.p), formatR2(s.r2)];
};

// Each SE type's own numbers for the variable of interest, and HC3's beside them in a small-sample estimand (rule 10).
// significant: the engine's verdict on the row's own p. HC2's p is above 0.05 while HC3 concludes significant for every
// row (rule 10), so a report that borrowed HC3's conclusion would show it.
const SE_ROWS: Partial<Record<string, { se: number; p: number; ci: [number, number]; significant: boolean }>> = {
  classical: { se: 0.0071, p: 0.0211, ci: [0.0311, 0.0411], significant: true },
  HC0: { se: 0.0072, p: 0.0222, ci: [0.0322, 0.0422], significant: true },
  HC2: { se: 0.0073, p: 0.0633, ci: [0.0333, 0.0433], significant: false },
};
const CLUSTERED = { se: 0.0118, p: 0.0711, ci: [-0.0021, 0.0444] as [number, number], significant: false };
const HC3 = { se: 0.0099, t: 3.3, p: 0.0444, ci: [0.0511, 0.0611] as [number, number] };
// HC3's p in the model of educ alone, too small for three decimals.
const ALONE = 0.0000321;

let small = false;
// The Hausman test's textbook statistic (P2.2).
let textbook: object = {};
let written: Project | undefined;
let saved: { name: string; kind: string; content: string }[] = [];
let copied: { html: string; text: string }[] = [];
let packaged: { projectId: string; report: string; analysis: { python: string; helper: string; stata: string } }[] = [];
let tested: unknown[] = [];
// The tests of every run each script was asked for with.
let exported: unknown[] = [];
// While set, the engine answers runTest only once it resolves, so a test can act while one is in flight.
let held: Promise<undefined> | null = null;
// While set, the engine refuses every test with it.
let refused: EngineFailure | null = null;
// Why the engine can't read the declared panel.
let unreadable: EngineFailure | null = null;
// Why the data can't give educ's SE under an SE type (section 8).
let noSe: Partial<Record<string, string>> = {};
// The same for the HC3 column beside each in a small-sample estimand.
let noHc3: Partial<Record<string, string>> = {};
// What a 2SLS model's first stage holds in place of its usual answer.
let first: object = {};
let reduced: object = {};
// The regressors that never change within a unit, which fixed effects can't hold.
let neverChange: string[] = [];
// While true, educ's estimate is exactly 0 in every model.
let zero = false;
// The units or clusters the engine counts under clustered SEs, and how many identify a test's 0/1 terms.
let clusters = 545;
let identifyingUnits: number | null = null;
// The rows a cluster column's missing values cost, by column.
let lostRows: Record<string, number> = {};
// While true, a joint test's statistic and reading follow the SE type, as the engine's do, and HC3 is beside it and F in a small-sample estimand.
let bySe = false;
// While set, the data hold educ's square, and the engine answers its helper with this or refuses it.
let square: { turningPoint: object; marginal?: object } | EngineFailure | null = null;
// While set, the engine's answer to a helper in place of the fake's own.
let helps: ((helper: HelperRequest, spec: ModelSpec) => object) | null = null;
// The variable of interest as the engine finds it to be an extra gap.
let gap: { term: string; of: string; at: string } | null = null;
const educsq = { name: 'educsq', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } };

function engine(type: string, payload: Record<string, unknown>): unknown {
  switch (type) {
    case 'init':
      return { versions: { python: '3.14.2', pyodide: '314.0.8', numpy: '2', scipy: '1', pandas: '3', statsmodels: '0.14.6', patsy: '1' }, loadMs: 1 };
    case 'loadDataset':
      return { name: payload.name, format: 'csv', rows: 526, hash: payload.name === 'wage2.csv' ? other : hash, reading: READING, columns: square ? [...columns, educsq] : columns };
    case 'compareRows':
      return { share: 0 };
    case 'applyPipeline': {
      const clean = payload.clean as unknown[];
      return {
        meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash: payload.dataset, reading: READING, columns },
        pipelineHash: (clean.length > 0 ? 'd' : 'b').repeat(64),
        // A rename of a built term changes the recipes' hash, as the engine's does, so a run keeps its own.
        recipeHash: (JSON.stringify(payload.terms).includes('log_educ') ? 'f' : 'c').repeat(64),
        effects: [],
        warnings: [],
      };
    }
    case 'estimate': {
      const spec = payload.spec as ModelSpec;
      const k = spec.regressors.length;
      const s = { ...secretsOf(k), ...(zero && { estimate: 0 }) };
      const clustered = spec.se === 'cluster';
      const own = clustered ? CLUSTERED : SE_ROWS[spec.se];
      const none = noSe[spec.se];
      const small3 = noHc3[spec.se];
      const hc3 = payload.smallSample === true && spec.estimator.kind === 'ols';
      const coefs = [...spec.regressors, 'const'].map((term) => {
        if (term === 'educ' && none) return { term, estimate: s.estimate, classicalSe: 0.0072, unavailable: none, ...(hc3 && { hc3: small3 ? { unavailable: small3 } : HC3 }) };
        const ownSignificant = term !== 'educ' || (own?.significant ?? true);
        // HC3 leads the conclusion only in a small-sample estimand (rule 10).
        const significant = hc3 || ownSignificant;
        return {
          ...(term === 'educ'
            ? { term, estimate: s.estimate, se: own?.se ?? 0.0074, classicalSe: 0.0072, t: s.t, p: own?.p ?? s.p, ci: own?.ci ?? s.ci }
            : { term, estimate: 0.0268, se: 0.0052, classicalSe: 0.0051, t: 5.154, p: 0.0001, ci: [0.0166, 0.037] }),
          ownSignificant,
          ...(!(hc3 && term === 'educ' && small3) && { conclusion: { significant, borderline: significant !== ownSignificant } }),
          ...(hc3 && { hc3: term === 'educ' && small3 ? { unavailable: small3 } : { ...HC3, p: k === 1 ? ALONE : HC3.p } }),
        };
      });
      const { kind } = spec.estimator;
      if (kind === '2sls') {
        const { instruments, endogenous } = spec.estimator as { instruments: string[]; endogenous: string };
        // As the engine gives them: the equation's other regressors first, then the instruments.
        const on = (estimate: number) => ({
          coefs: ['const', ...spec.regressors.filter((r) => r !== endogenous), ...instruments].map((term, i) => ({ term, estimate: estimate + i / 1000, se: 0.0361, classicalSe: 0.0352, t: 7.42, p: 0.0002, ci: [0.1971, 0.3391], ownSignificant: true, conclusion: { significant: true, borderline: false } })),
          f: { stat: 49.5312, p: 0.00001, df: [instruments.length, 520], classical: { statistic: 55.4, df: [instruments.length, 520], p: 0.00001 } },
        });
        const second = on(0.7171);
        return { estimator: kind, n: 526 - k, df: 520, rowsLost: {}, coefs, binary: [], f: { stat: 65.43, p: 0.00001, df: [k, 520], robust: true }, seType: spec.se, mde: { value: 0.0207, se: 0.0074, unit: 'level' }, firstStage: { ...on(0.2681), partialR2: 0.207643, weak: false, ...first }, reducedForm: { ...second, f: { ...second.f, stat: 81.8123, p: 0.0777 }, ...reduced } };
      }
      return {
        estimator: kind,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters }),
        ...(kind !== 'ols' && { panel: { units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0 } }),
        n: small ? 200 : 526 - k,
        df: clustered ? 59 : 520,
        rowsLost: spec.se === 'cluster' ? Object.fromEntries(Object.entries(lostRows).filter(([column]) => column === spec.clusterBy)) : {},
        coefs,
        binary: spec.regressors.filter((r) => r === 'female'),
        ...(gap && { gap }),
        r2: s.r2,
        ...(kind === 'ols' && { adjR2: s.r2 - 0.001 }),
        f: { stat: 65.43 * k, p: 0.00001, df: [k, clustered ? 59 : 520], robust: true, ...(clustered && { classical: { statistic: 71.25, df: [k, 520], p: 0.00001 } }), ...(bySe && hc3 && { hc3: { statistic: 57.57, df: [k, 520], p: 0.00001 }, classical: { statistic: 71.25, df: [k, 520], p: 0.00001 } }) },
        seType: spec.se,
        mde: { value: 0.0207, se: 0.0074, unit: 'level' },
      };
    }
    case 'builtFromFocus':
      return { built: [], releasable: [] };
    case 'panelShape':
      return { units: 545, rowsPerUnit: [8, 8, 8], noUnit: { count: 0, rows: [] }, periods: { count: 8, balanced: true, repeats: { count: 0, rows: [] }, noTime: { count: 0, rows: [] } } };
    case 'fixedEffectsTerms':
      return { neverChange, collinear: [] };
    case 'runTest': {
      const clustered = (payload.spec as ModelSpec).se === 'cluster';
      tested.push(payload.test);
      if ((payload.test as { kind: string }).kind === 'hausman')
        return { test: 'hausman', statistic: 9.96, df: [3, 544], p: 0.00002, reading: 'The fixed and random effects estimates differ.', terms: ['south'], textbook, conclusion: { significant: true, borderline: false } };
      if (bySe && (payload.test as { kind: string }).kind === 'joint') {
        const { se } = payload.spec as ModelSpec;
        return { test: 'joint', statistic: { classical: 31.31, HC0: 32.32, HC1: 33.33, HC2: 34.34, HC3: 35.35, cluster: 36.36 }[se], df: [2, clustered ? 59 : 520], p: 0.0123, ...(clustered && { identifyingUnits: null }), classical: { statistic: 31.31, df: [2, 520], p: 0.0123 }, ...(payload.smallSample === true && { hc3: { statistic: 35.35, df: [2, 520], p: 0.0123 } }), reading: se === 'HC0' ? 'They don’t matter.' : 'They matter.', terms: (payload.test as { terms: string[] }).terms, conclusion: { significant: true, borderline: false } };
      }
      return { test: (payload.test as { kind: string }).kind, statistic: 24.61, df: [2, clustered ? 59 : 520], ...(clustered && { classical: { statistic: 23.94, df: [2, 520], p: 0.00002 }, identifyingUnits }), p: 0.00002, reading: 'tenure and south matter together at the 5 percent level.', conclusion: { significant: true, borderline: false } };
    }
    case 'helper':
      if (helps) return helps(payload.helper as HelperRequest, payload.spec as ModelSpec);
      return { kind: 'quadratic', form: 'level', at: 12.56, marginal: { estimate: 0.0912, se: 0.0074, t: 12.3, p: 0.0001, ci: [0.076, 0.105], ownSignificant: true, conclusion: { significant: true, borderline: false } }, ...square };
    case 'exportPython':
      exported.push((payload.project as Project).runs.map((r) => r.tests));
      return { script: '# analysis\n', helper: '# helper\n' };
    case 'exportStata':
      exported.push((payload.project as Project).runs.map((r) => r.tests));
      return { script: '* analysis\n' };
    default:
      throw new Error(`not implemented: ${type}`);
  }
}

function fakeMain() {
  const answer = (channel: Channel, input: unknown): unknown => {
    switch (channel) {
      case 'settings:get':
        return { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
      case 'sidebar:get':
        return { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };
      case 'project:recent':
      case 'project:archived':
      case 'groups:list':
      case 'project:recoverable':
        return [];
      case 'app:info':
        return { version: '0.1.0', electron: '1', chrome: '1', node: '1' };
      case 'file:save':
        saved.push(input as (typeof saved)[number]);
        return '/tmp/report.html';
      case 'project:exportPackage':
        packaged.push(input as (typeof packaged)[number]);
        return '/tmp/package.zip';
      case 'project:close':
        return undefined;
      case 'clipboard:table':
        copied.push(input as (typeof copied)[number]);
        return undefined;
      default:
        return undefined;
    }
  };
  return {
    invoke(channel: Channel, input?: unknown) {
      const parsed = channels[channel].input.parse(input);
      if (channel === 'project:create' || channel === 'project:write') written = (parsed as { project: Project }).project;
      return Promise.resolve(channels[channel].output.parse(answer(channel, parsed)));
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
        engine: {
          request: async (type: string, payload: Record<string, unknown>) => {
            if (type === 'runTest' && held) await held;
            if (type === 'runTest' && refused) throw new bridge.EngineError(refused);
            if (type === 'panelShape' && unreadable) throw new bridge.EngineError(unreadable);
            if (type === 'helper' && square && 'message' in square) throw new bridge.EngineError(square);
            return engine(type, payload);
          },
          cancel: () => undefined,
        } as never,
      }),
  };
});

let store: typeof import('../../state');
let ui: { TipProvider: typeof import('../../ui/buttons').TipProvider; PlaceContext: typeof import('../../ui/place').PlaceContext };
let exportAs: typeof import('./exports').exportAs;
let views: { Report: typeof import('./Report').Report; History: typeof import('../history/History').History; Compare: typeof import('../history/Compare').Compare };

beforeEach(async () => {
  small = false;
  clusters = 545;
  textbook = { statistic: 28.12, df: 3, p: 0.000003 };
  saved = [];
  copied = [];
  packaged = [];
  tested = [];
  exported = [];
  held = null;
  refused = null;
  unreadable = null;
  lostRows = {};
  bySe = false;
  noSe = {};
  noHc3 = {};
  first = {};
  reduced = {};
  neverChange = [];
  zero = false;
  square = null;
  helps = null;
  gap = null;
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.resetModules();
  store = await import('../../state');
  ui = { TipProvider: (await import('../../ui/buttons')).TipProvider, PlaceContext: (await import('../../ui/place')).PlaceContext };
  exportAs = (await import('./exports')).exportAs;
  views = {
    Report: (await import('./Report')).Report,
    History: (await import('../history/History')).History,
    Compare: (await import('../history/Compare')).Compare,
  };
});

afterEach(() => {
  cleanup();
});

const project = () => {
  if (!written) throw new Error('No project written yet.');
  return written;
};

async function ready(): Promise<string> {
  await store.actions.start({ question: 'Does schooling raise wages?', dataset: { file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) } }, groupId: null });
  const threadId = project().threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  return threadId;
}

const run = async (threadId: string, regressors: string[], parentId?: string, se: 'classical' | 'HC0' | 'HC1' | 'HC2' | 'HC3' = 'HC1') =>
  (await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se }), { parentId })).run.id;

const wrap = (threadId: string, node: React.ReactNode) => (
  <ui.TipProvider>
    <ui.PlaceContext value={`project/estimand/${threadId}/report`}>{node}</ui.PlaceContext>
  </ui.TipProvider>
);

/** Everything the page holds: its text, every attribute value and so every accessible name. */
function page(): string {
  const parts = [document.body.textContent];
  for (const el of document.body.querySelectorAll('*')) for (const attr of el.attributes) parts.push(attr.value);
  return parts.join('\n');
}

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

function History({ threadId, current = null, reopened = false }: { threadId: string; current?: string | null; reopened?: boolean }) {
  return wrap(threadId, <views.History threadId={threadId} current={current} reopened={reopened} compared={null} onCompare={() => undefined} onStart={() => undefined} />);
}

/** The open project as the menus read it. */
function session() {
  let open = null as ReturnType<typeof store.useSession>;
  function Read() {
    open = store.useSession();
    return null;
  }
  render(<Read />);
  cleanup();
  if (!open) throw new Error('No project is open.');
  return open;
}

describe('History', () => {
  test('shows only once there is a second run, names runs by what changed, and allows four runs side by side, not five', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    const view = render(<History threadId={threadId} current={r1} />);
    expect(screen.queryByRole('region', { name: 'History' })).toBeNull();
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    const r3 = await run(threadId, ['educ', 'exper', 'tenure'], r2);
    const r4 = await run(threadId, ['educ', 'exper', 'tenure', 'south'], r3);
    await run(threadId, ['educ', 'exper', 'tenure', 'south', 'female'], r4);
    view.rerender(<History threadId={threadId} current={r1} />);
    const history = screen.getByRole('region', { name: 'History' });
    expect(within(history).getByText('+ tenure')).toBeTruthy();
    expect(within(history).getByText('+ south')).toBeTruthy();
    const user = userEvent.setup();
    await expectOff(screen.getByRole('button', { name: 'Compare' }), 'Tick two to four runs to compare them');
    for (const n of [1, 2, 3, 4]) await user.click(screen.getByRole('checkbox', { name: `Compare Run ${String(n)}` }));
    expect(screen.getByRole('button', { name: 'Compare' }).getAttribute('aria-disabled')).toBe('false');
    const fifth = screen.getByRole<HTMLInputElement>('checkbox', { name: 'Compare Run 5' });
    await expectOff(fifth, 'Up to 4 runs side by side');
    expect(fifth.checked).toBe(false);
    await user.click(screen.getByRole('checkbox', { name: 'Compare Run 4' }));
    expect(fifth.getAttribute('aria-disabled')).toBe('false');
    await user.click(fifth);
    expect(fifth.checked).toBe(true);
  });

  test('a run becomes a robustness row in one click only once a model is locked, and that counts as its look', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    const view = render(<History threadId={threadId} current={r2} />);
    expect(screen.queryAllByRole('button', { name: /as a robustness row/ })).toHaveLength(0);
    expect(page()).not.toContain(shown(2)[0]);
    await store.actions.lock(threadId, r2, []);
    view.rerender(<History threadId={threadId} current={r2} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add Run 1 as a robustness row. Counts as a look' }));
    await waitFor(() => {
      expect(project().threads[0]?.robustness).toEqual({ [r2]: [{ runId: r1 }] });
    });
    expect(project().runs.find((r) => r.id === r1)?.lookedAt).toBeDefined();
    await settle();
    expect(within(screen.getByRole('region', { name: 'History' })).getAllByText(/robustness row/).length).toBeGreaterThan(0);
  });

  test('re-estimating an existing model shows its run reopened, while a new run is just current', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    const view = render(<History threadId={threadId} current={r2} />);
    const again = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'HC1' }), { parentId: r2 });
    expect(again.run.id).toBe(r1);
    view.rerender(<History threadId={threadId} current={again.run.id} reopened={again.reopened} />);
    expect(screen.getByText(/Run 1 · current · reopened/)).toBeTruthy();
    expect(screen.getByText('Reopened Run 1: the same model, so nothing was run again.')).toBeTruthy();
    const r3 = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }), { parentId: r1 });
    view.rerender(<History threadId={threadId} current={r3.run.id} reopened={r3.reopened} />);
    expect(screen.getByText(/Run 3 · current/).textContent).not.toContain('reopened');
    expect(screen.queryByText(/reopened/)).toBeNull();
  });

  test('the note field spends the Enter that saves it, so the key presses nothing that takes focus next', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    await run(threadId, ['educ', 'exper'], r1);
    render(<History threadId={threadId} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add a note to Run 1' }));
    expect(fireEvent.keyDown(screen.getByRole('textbox', { name: 'Note on Run 1' }), { key: 'Enter' })).toBe(false);
  });

  test('Enter and Escape in an input method’s composition stay in the note’s field, which saves nothing and keeps its words', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    await run(threadId, ['educ', 'exper'], r1);
    render(<History threadId={threadId} />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add a note to Run 1' }));
    const field = screen.getByRole<HTMLInputElement>('textbox', { name: 'Note on Run 1' });
    fireEvent.change(field, { target: { value: 'きほん' } });
    for (const key of ['Enter', 'Escape']) expect(fireEvent.keyDown(field, { key, isComposing: true })).toBe(true);
    expect(screen.queryByRole('textbox', { name: 'Note on Run 1' })).toBe(field);
    expect([document.activeElement, field.value]).toEqual([field, 'きほん']);
    expect(project().runs[0]?.note).toBeUndefined();
  });

  test('a note is kept on the run', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    await run(threadId, ['educ', 'exper'], r1);
    render(<History threadId={threadId} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add a note to Run 1' }));
    await user.type(screen.getByRole('textbox', { name: 'Note on Run 1' }), 'the textbook model{Enter}');
    await waitFor(() => {
      expect(project().runs[0]?.note).toBe('the textbook model');
    });
    expect(screen.queryByRole('textbox', { name: 'Note on Run 1' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Edit the note on Run 1' }));
    await user.type(screen.getByRole('textbox', { name: 'Note on Run 1' }), ', dropped{Escape}');
    expect(screen.queryByRole('textbox', { name: 'Note on Run 1' })).toBeNull();
    await settle();
    expect(project().runs[0]?.note).toBe('the textbook model');
    await user.click(screen.getByRole('button', { name: 'Add a note to Run 2' }));
    await user.type(screen.getByRole('textbox', { name: 'Note on Run 2' }), 'with experience');
    await user.click(document.body);
    await waitFor(() => {
      expect(project().runs[1]?.note).toBe('with experience');
    });
  });
});

describe('Compare', () => {
  test('rule 5: a run not looked at stays masked beside one looked at; Test the difference runs on the bigger run', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ', 'exper']);
    const r2 = await run(threadId, ['educ', 'exper', 'tenure', 'south'], r1);
    await store.actions.lock(threadId, r2, []);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    await screen.findByRole('table');
    await settle();
    for (const secret of shown(2)) expect(page()).not.toContain(secret);
    // etable's shape: the estimate over its SE, and R-squared; each run's own table has its t and p.
    const [estimate, t, p, rSquared] = shown(4);
    for (const secret of [estimate, rSquared]) expect(page()).toContain(secret);
    for (const secret of [t, p]) expect(page()).not.toContain(secret);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Test the difference' }));
    await user.click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    await screen.findByText('tenure and south matter together at the 5 percent level.');
    expect(tested).toMatchObject([{ kind: 'nested', against: { runId: r1 } }]);
    expect(project().runs.find((r) => r.id === r2)?.tests).toHaveLength(1);
  });

  test('rule 5: a difference whose extra terms include the variable of interest is withheld until the bigger run is looked at', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['exper']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    await screen.findByRole('table');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test the difference' }));
    await userEvent.setup().click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    await waitFor(() => {
      expect(page()).toContain('It tests the variable of interest’s terms, so it shows once Run 2 is looked at');
    });
    expect(page()).not.toContain('24.61');
    expect(page()).not.toContain('tenure and south matter together');
  });

  test.each(['no-test', 'bad-request'] as const)('rule 5: a refused difference (%s) reads as withheld while the bigger run is hidden, and says why once it is looked at', async (kind) => {
    const why = 'These terms vary too little to test them together.';
    refused = { kind, message: why };
    const threadId = await ready();
    const r1 = await run(threadId, ['exper']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    const Failure = () => <p role="alert">{store.useFailure()}</p>;
    render(wrap(threadId, <><views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} /><Failure /></>));
    await screen.findByRole('table');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Test the difference' }));
    await user.click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    await screen.findByText(/so it shows once Run 2 is looked at/);
    await settle();
    expect(page()).not.toContain(why);
    expect(screen.getByRole('alert').textContent).toBe('');
    // A test the data can't give is on the run's record; a request the engine refused is not.
    expect(project().runs.find((r) => r.id === r2)?.tests).toHaveLength(kind === 'no-test' ? 1 : 0);
    await act(() => store.actions.lock(threadId, r2, []));
    await settle();
    await user.click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    if (kind === 'no-test') expect((await screen.findByText(why)).closest('li')?.textContent).toContain('Test the difference: does educ matter?');
    else
      await waitFor(() => {
        expect(screen.getByRole('alert').textContent).toBe(why);
      });
  });

  test('a withheld difference is not left standing once the bigger run is looked at', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['exper']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    await screen.findByRole('table');
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Test the difference' }));
    await user.click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    await screen.findByText(/so it shows once Run 2 is looked at/);
    await act(() => store.actions.lock(threadId, r2, []));
    await settle();
    expect(screen.queryByText(/so it shows once Run 2 is looked at/)).toBeNull();
    await user.click(screen.getByRole('button', { name: "Test Run 2's extra terms" }));
    expect(await screen.findByText('tenure and south matter together at the 5 percent level.')).toBeTruthy();
  });

  test('Copy table is offered only once the table is there to copy', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ']);
    const r2 = await run(threadId, ['educ', 'exper'], r1);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    expect(screen.queryByRole('button', { name: 'Copy table' })).toBeNull();
    await screen.findByRole('table');
    expect(screen.getByRole('button', { name: 'Copy table' })).toBeTruthy();
  });

  test('runs that do not nest say why no F test applies', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ', 'exper']);
    const r2 = await run(threadId, ['educ', 'tenure'], r1);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    await screen.findByRole('table');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Test the difference' }));
    expect(await screen.findByText(/Neither run has every term of the other/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /extra terms/ })).toBeNull();
  });

  test('Test the difference floats from the header: closed at first, so the table takes the card; Escape closes it and focus returns to Σ, even while a test runs', async () => {
    const threadId = await ready();
    const r1 = await run(threadId, ['educ', 'exper']);
    const r2 = await run(threadId, ['educ', 'exper', 'tenure'], r1);
    render(wrap(threadId, <views.Compare threadId={threadId} runIds={[r1, r2]} onClose={() => undefined} />));
    await screen.findByRole('table');
    expect(screen.queryByRole('dialog', { name: 'Test the difference' })).toBeNull();
    const sigma = screen.getByRole('button', { name: 'Test the difference' });
    const user = userEvent.setup();
    await user.click(sigma);
    expect(sigma.getAttribute('aria-expanded')).toBe('true');
    const dialog = screen.getByRole('dialog', { name: 'Test the difference' });
    expect(dialog.contains(document.activeElement)).toBe(true);
    const { promise, resolve: release } = Promise.withResolvers<undefined>();
    held = promise;
    const testRun = within(dialog).getByRole('button', { name: "Test Run 2's extra terms" });
    await user.click(testRun);
    expect(testRun.textContent).toBe('Testing…');
    expect(testRun.getAttribute('aria-disabled')).toBe('true');
    expect(document.activeElement).toBe(testRun);
    await user.click(testRun);
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog', { name: 'Test the difference' })).toBeNull();
    expect(document.activeElement).toBe(sigma);
    release(undefined);
    await settle();
    expect(tested).toHaveLength(1);
  });
});

async function report(threadId: string) {
  render(wrap(threadId, <views.Report threadId={threadId} />));
  await screen.findByRole('heading', { name: 'Every model estimated' });
  await settle();
}

const label = () => screen.getByText(/^(Pre-specified|Chosen after)/).textContent;

describe('Report', () => {
  test('the combined report is off in a project with no estimand, and its line says why (section 10)', async () => {
    await ready();
    const [{ ExportMenu }, { Menu }] = await Promise.all([import('./exports'), import('../../ui/menu')]);
    render(<Menu label="Project" trigger={<button type="button">Open</button>}><ExportMenu session={{ ...session(), project: { ...project(), threads: [] } }} threadId={null} /></Menu>);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Open' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Export' }));
    const item = await screen.findByRole('menuitem', { name: /^Combined project report/ });
    expect([item.getAttribute('aria-disabled'), item.textContent]).toEqual(['true', 'Combined project reportOff until the project has an estimand']);
  });

  test('Export HTML is off until the report is read, says so, and saves nothing; then it goes straight to the save dialog (section 10)', async () => {
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ']), []);
    render(wrap(threadId, <views.Report threadId={threadId} />));
    const button = screen.getByRole('button', { name: 'Export HTML' });
    expect([button.getAttribute('aria-disabled'), button.getAttribute('aria-description')]).toEqual(['true', 'Once the report shows']);
    fireEvent.click(button);
    await screen.findByRole('heading', { name: 'Every model estimated' });
    expect(button.getAttribute('aria-disabled')).toBe('false');
    expect(saved).toEqual([]);
    fireEvent.click(button);
    await waitFor(() => { expect(saved).toHaveLength(1); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('criterion 9: lock A, unlock, lock B, unlock, relock A reads pre-specified, lists every model looked at or not, and covers this project only', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await run(threadId, ['educ', 'exper', 'tenure', 'south'], b);
    await store.actions.lock(threadId, a, []);
    await store.actions.unlock(threadId);
    await store.actions.lock(threadId, b, [], 'Tenure affects both education and pay.');
    await store.actions.unlock(threadId);
    await store.actions.lock(threadId, a, []);
    await report(threadId);
    expect(label()).toBe('Pre-specified');
    expect(screen.queryByText(/Why switch/)).toBeNull();
    expect(screen.getByText(/The label covers this project only/)).toBeTruthy();
    const models = within(screen.getByRole('heading', { name: 'Every model estimated' }).closest('section') as HTMLElement);
    expect(within(models.getAllByRole('table')[0] as HTMLElement).getAllByRole('row')).toHaveLength(4);
    expect(models.getByText('Not looked at')).toBeTruthy();
    expect(models.getByText('Reported model, shown above')).toBeTruthy();
    expect(models.getByText(/^Locked .*, then changed$/)).toBeTruthy();
  });

  test('the lock line carries its date even on the day of the lock, since a report is read on other days (5.10)', async () => {
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'exper']), []);
    await report(threadId);
    const at = project().threads.find((t) => t.id === threadId)?.lockLog.at(-1)?.at ?? '';
    expect(new Date(at).toDateString()).toBe(new Date().toDateString());
    expect(screen.getByText(`Locked at ${dateAndTime(at)}.`)).toBeTruthy();
  });

  test('a model chosen after looking carries its count and the reason for switching, or "no reason given"', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await store.actions.lock(threadId, a, []);
    await store.actions.lock(threadId, b, [], 'Tenure affects both education and pay.');
    await report(threadId);
    expect(label()).toBe('Chosen after looking at 1 of 2 models');
    expect(screen.getByText('“Tenure affects both education and pay.”')).toBeTruthy();
    cleanup();
    const c = await run(threadId, ['educ', 'exper', 'tenure', 'south'], b);
    await store.actions.lock(threadId, c, []);
    await report(threadId);
    expect(label()).toBe('Chosen after looking at 2 of 3 models');
    expect(screen.getByText('no reason given')).toBeTruthy();
  });

  test('criterion 3: a Clean change after the first look is a sample change in the report', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'educ', op: '>', value: 0 } }]);
    await report(threadId);
    expect(screen.getByRole('heading', { name: 'Sample changes after the first look' }).parentElement?.textContent).toContain('None.');
    cleanup();
    await store.actions.lock(threadId, a, []);
    await store.actions.changeClean(hash, (clean) => [...clean, { id: 'd1', enabled: true, kind: 'dropMissing', params: { columns: ['exper'] } }]);
    await store.actions.changeClean(hash, (clean) => [...clean, { id: 'r1', enabled: true, kind: 'rename', params: { from: 'south', to: 'region_south' } }]);
    await report(threadId);
    const changes = screen.getByRole('heading', { name: 'Sample changes after the first look' }).parentElement;
    expect(within(changes as HTMLElement).getAllByRole('listitem').map((li) => li.textContent.split(' at ')[0])).toEqual(['Drop missing: exper · added']);
    expect(changes?.textContent).toContain('Renamed: south → region_south');
  });

  test('right-to-left names keep their order beside a rename’s arrow, a filter’s number and each other, in the report and in History', async () => {
    const threadId = await ready();
    const first = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, first, []);
    const rename = (id: string, from: string, to: string) => ({ id, enabled: true, kind: 'rename' as const, params: { from, to } });
    await store.actions.changeClean(hash, () => [rename('r1', 'exper', 'خبرة'), rename('r2', 'خبرة', 'عمر'), { id: 'f1', enabled: true, kind: 'filter', params: { column: 'عمر', op: '>', value: 0 } }]);
    const second = await run(threadId, ['educ', 'عمر'], first);
    const isolated = (part: Element | null | undefined) => [...(part?.querySelectorAll('bdi') ?? [])].map((name) => name.textContent);
    const history = render(<History threadId={threadId} current={second} />);
    const name = history.container.querySelector('.hist-name');
    expect(name?.textContent).toContain('exper → عمر');
    expect(isolated(name)).toContain('عمر');
    expect(name?.getAttribute('title')).toContain('exper → \u2068عمر\u2069');
    cleanup();
    await report(threadId);
    const changes = screen.getByRole('heading', { name: 'Sample changes after the first look' }).parentElement;
    const items = [...(changes?.querySelectorAll('li') ?? [])];
    expect(items.map((li) => li.textContent.split(' · ')[0])).toEqual(['Rename: exper → خبرة', 'Rename: خبرة → عمر', 'Filter: عمر > 0']);
    expect(items.map(isolated)).toEqual([['خبرة'], ['خبرة', 'عمر'], ['عمر']]);
    expect(isolated(changes?.querySelector('p.small:last-child'))).toEqual(['خبرة', 'خبرة', 'عمر']);
  });

  test('each release on the Estimand page and each tick back is listed in the report (5.4)', async () => {
    const threadId = await ready();
    await report(threadId);
    expect(screen.queryByRole('heading', { name: 'Columns released before the lock' })).toBeNull();
    cleanup();
    await store.actions.release(threadId, 'married', true);
    await store.actions.release(threadId, 'married', false);
    await report(threadId);
    const released = screen.getByRole('heading', { name: 'Columns released before the lock' }).parentElement;
    expect(within(released as HTMLElement).getAllByRole('listitem').map((li) => li.textContent.split(' at ')[0])).toEqual(['married released', 'married hidden again']);
  });

  test('a release cleared by a new variable of interest is listed with why, so the list holds only releases in force (5.4)', async () => {
    const threadId = await ready();
    await store.actions.release(threadId, 'married', true);
    const { estimand } = written?.threads.find((t) => t.id === threadId) ?? {};
    if (!estimand) throw new Error('no estimand');
    await store.actions.editEstimand(threadId, { ...estimand, focus: { column: 'exper' } });
    await report(threadId);
    const released = screen.getByRole('heading', { name: 'Columns released before the lock' }).parentElement;
    expect(within(released as HTMLElement).getAllByRole('listitem').map((li) => li.textContent.split(' at ')[0])).toEqual([
      'married released',
      'married hidden again: the variable of interest changed',
    ]);
  });

  test('a released column is named as it is called today, after a Clean Rename, as the Estimand page names it (5.4)', async () => {
    const threadId = await ready();
    await store.actions.release(threadId, 'married', true);
    await store.actions.changeClean(hash, (clean) => [...clean, { id: 'r1', enabled: true, kind: 'rename', params: { from: 'married', to: 'wed' } }]);
    await report(threadId);
    const released = screen.getByRole('heading', { name: 'Columns released before the lock' }).parentElement;
    expect(within(released as HTMLElement).getAllByRole('listitem').map((li) => li.textContent.split(' at ')[0])).toEqual(['wed released']);
  });

  test('a release made on an earlier dataset is named by that dataset’s names, not those of the dataset picked since (5.4)', async () => {
    const threadId = await ready();
    await store.actions.release(threadId, 'married', true);
    await store.actions.addDataset({ file: { name: 'wage2.csv', format: 'csv', bytes: new Uint8Array([2]) } });
    await store.actions.pickDataset(threadId, other);
    await store.actions.changeClean(other, (clean) => [...clean, { id: 'r1', enabled: true, kind: 'rename', params: { from: 'married', to: 'wed' } }]);
    await report(threadId);
    const released = screen.getByRole('heading', { name: 'Columns released before the lock' }).parentElement;
    expect(within(released as HTMLElement).getAllByRole('listitem').map((li) => li.textContent.split(' at ')[0])).toEqual([
      'married released',
      'married hidden again: the dataset changed',
    ]);
  });

  test('criterion 7: the report and its exported file hold the locked run’s hidden numbers and none of a run not looked at', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await store.actions.runTest(a, { kind: 'joint', terms: ['educ', 'exper'] });
    await store.actions.lock(threadId, b, []);
    await report(threadId);
    for (const secret of shown(2)) expect(page()).not.toContain(secret);
    for (const secret of shown(3)) expect(page()).toContain(secret);
    expect(screen.getByText(/Holds in|No robustness rows/)).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export HTML' }));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    const file = saved[0]?.content ?? '';
    expect(saved[0]?.kind).toBe('html');
    expect(file).toMatch(/^<!DOCTYPE html>/);
    expect(file).toContain('Full precision');
    expect(file).not.toMatch(/<script|<link|src=/);
    for (const secret of shown(2)) expect(file).not.toContain(secret);
    for (const secret of shown(3)) expect(file).toContain(secret);
    // The full-precision copy carries every digit of the locked run's estimate, and still nothing of the other's.
    expect(file).toContain(String(secretsOf(3).estimate));
    expect(file).not.toContain(String(secretsOf(2).estimate));
  });

  test('in a small-sample estimand each SE robustness row prints its own SE, p and interval, not HC3’s (rule 10)', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    for (const se of ['classical', 'HC0', 'HC2'] as const) await store.actions.promote(threadId, main, await run(threadId, ['educ', 'exper'], main, se));
    await report(threadId);
    const section = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    const row = (se: string) => section.getAllByRole('row').find((r) => r.querySelectorAll('td')[0]?.textContent === se)?.textContent ?? '';
    for (const [se, own] of Object.entries(SE_ROWS)) {
      if (!own) continue;
      const cells = section.getAllByRole('row').find((r) => r.querySelectorAll('td')[0]?.textContent === se)?.querySelectorAll('td') ?? [];
      expect([...cells].slice(2, 6).map((c) => c.textContent)).toEqual([formatValue(own.se), formatP(own.p), formatValue(own.ci[0]), formatValue(own.ci[1])]);
      expect(row(se)).not.toContain(formatValue(HC3.se));
    }
  });

  test('a row HC3 judges, and the locked result, print HC3’s p, the one Holds rests on; a row its own SEs judge prints its own alone (5.8)', async () => {
    small = true;
    const threadId = await ready();
    // HC2's own p is above 0.05 where HC3 is significant, so its own p alone would stand beside a verdict it didn't give.
    const main = await run(threadId, ['educ', 'exper'], undefined, 'HC2');
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, ['educ'], main, 'HC2'));
    await store.actions.promote(threadId, main, await run(threadId, ['educ', 'exper'], main, 'HC0'));
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const heads = within(section).getAllByRole('columnheader').map((h) => h.textContent);
    // The interval's heading spans two cells, and the row's name is a heading of its own.
    const at = heads.indexOf('HC3 p');
    const cells = within(section).getAllByRole('row').slice(1).map((r) => [...r.querySelectorAll('td')].map((c) => c.textContent));
    expect(cells.map((c) => [c[0], c[3], c[at], c.at(-1)])).toEqual([
      ['HC2', formatP(0.0633), formatP(HC3.p), ''],
      ['HC2', formatP(0.0633), '< 0.001', 'Holds'],
      ['HC0', formatP(0.0222), '', 'Holds'],
    ]);
    expect(within(section).getByText('HC3 p judges each line that has one. Every other line is judged by its own p.')).toBeTruthy();
  });

  test('beside a 2SLS model, which has no HC3, its OLS row alone shows HC3’s p, and the line under the table is true of both (5.8)', async () => {
    small = true;
    const threadId = await ready();
    const estimate = async (estimator: ModelSpec['estimator'], parent?: string) => (await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator, se: 'HC1' }), { parentId: parent })).run.id;
    const main = await estimate({ kind: '2sls', endogenous: 'educ', instruments: ['south'] });
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await estimate({ kind: 'ols' }, main));
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const at = within(section).getAllByRole('columnheader').findIndex((h) => h.textContent === 'HC3 p');
    expect(within(section).getAllByRole('row').slice(1).map((r) => r.querySelectorAll('td')[at]?.textContent)).toEqual(['', formatP(HC3.p)]);
    expect(within(section).getByText('HC3 p judges each line that has one. Every other line is judged by its own p.')).toBeTruthy();
  });

  test('a clustered row names its cluster column and is judged by its own p, not HC3’s (5.8)', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    const { run: clustered } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'female' }), { parentId: main });
    await store.actions.promote(threadId, main, clustered.id);
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const row = within(section).getByRole('row', { name: /^SE: clustered/ });
    // HC3 finds the estimate significant, so its p on this row would hold.
    expect([...row.querySelectorAll('td')].map((c) => c.textContent)).toEqual(['clustered by female', formatValue(secretsOf(2).estimate), formatValue(CLUSTERED.se), formatP(CLUSTERED.p), ...CLUSTERED.ci.map(formatValue), '', '200', 'Doesn’t hold']);
    expect(row.querySelector('th')?.textContent).toBe('SE: clustered by female');
  });

  test('a clustered row under 40 clusters says so under its SE type, on the page and in the file, and none at 40 (P2-6)', async () => {
    clusters = 39;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    const { run: clustered } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'female' }), { parentId: main });
    await store.actions.promote(threadId, main, clustered.id);
    const WHY = 'Clustered SEs tend to be too small with under 40 clusters.';
    const section = () => screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const types = () => within(section()).getAllByRole('row').slice(1).map((r) => r.querySelector('td')?.textContent);
    await report(threadId);
    expect(types()).toEqual(['HC1', 'clustered by female only 39 clusters']);
    expect(within(section()).getByText(WHY)).toBeTruthy();
    await exportAs('report', session(), threadId);
    expect(saved.at(-1)?.content).toContain(WHY);
    cleanup();
    clusters = 40;
    const { run: enough } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'female' }), { parentId: main });
    await store.actions.promote(threadId, main, enough.id);
    await report(threadId);
    expect(types()).toEqual(['HC1', 'clustered by female only 39 clusters', 'clustered by female']);
  });

  test('with no SE of its own a row HC3 would judge can’t be tested, so it prints no HC3 p as if one were behind a verdict', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    noSe = { HC1: 'no HC1 SE here' };
    await store.actions.promote(threadId, main, await run(threadId, ['educ'], main));
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const cells = [...(within(section).getAllByRole('row').at(-1)?.querySelectorAll('td') ?? [])].map((c) => c.textContent);
    expect([cells[2], cells[6], cells.at(-1)]).toEqual(['can’t be given', '', 'Can’t be tested']);
  });

  test.each([
    ['outside a small-sample estimand', false, 'HC1'],
    ['when the locked model’s own SEs are HC3', true, 'HC3'],
  ] as const)('no HC3 p column %s: each row’s own p is the one that judges it', async (_, smallSample, se) => {
    small = smallSample;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper'], undefined, se);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, ['educ'], main, se));
    await report(threadId);
    const section = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    expect(section.queryByRole('columnheader', { name: 'HC3 p' })).toBeNull();
    expect(section.queryByText(/^HC3 p judges/)).toBeNull();
  });

  test('P2.1: the robustness summary and each row’s mark follow the row’s own verdict in a small-sample estimand, not HC3’s', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    for (const se of ['classical', 'HC0', 'HC2'] as const) await store.actions.promote(threadId, main, await run(threadId, ['educ', 'exper'], main, se));
    await report(threadId);
    const section = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    expect(section.getByText(/^Holds in/).parentElement?.textContent).toBe('Holds in 2 of 3 alternatives: same sign, significant at 5%');
    const mark = (se: string) => section.getAllByRole('row').find((r) => r.querySelectorAll('td')[0]?.textContent === se)?.querySelector('td:last-child')?.textContent;
    expect([mark('classical'), mark('HC0'), mark('HC2')]).toEqual(['Holds', 'Holds', 'Doesn’t hold']);
  });

  test.each([
    // A row under another SE type is judged by its own p, so why HC3 has none explains nothing on it.
    ['a row its own SEs judge', {}, { classical: 'no HC3 SE here' }, ['Holds', 'Holds'], []],
    ['such a row without its own SE either', { classical: 'no classical SE here' }, { classical: 'no HC3 SE here' }, ['Can’t be tested', 'Holds'], ['SE: classical: no classical SE here']],
    ['the locked result', {}, { HC1: 'no HC3 SE here' }, ['', ''], ['Main result (locked): no HC3 SE here']],
  ])('the robustness table says why HC3’s p can’t be given only where HC3 judges: %s (5.8)', async (_, own, hc3, marks, reasons) => {
    small = true;
    noSe = own;
    noHc3 = hc3;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    for (const se of ['classical', 'HC0'] as const) await store.actions.promote(threadId, main, await run(threadId, ['educ', 'exper'], main, se));
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    expect(within(section).getAllByRole('row').slice(2).map((r) => r.querySelector('td:last-child')?.textContent)).toEqual(marks);
    expect([...section.querySelectorAll('.no-se > p')].map((p) => p.textContent)).toEqual(reasons);
    // Each reason is heard with a cell of its row, and only there.
    expect([...section.querySelectorAll('[aria-describedby]')].map((c) => document.getElementById(c.getAttribute('aria-describedby') ?? '')?.textContent)).toEqual(reasons);
  });

  test('a robustness row HC3 judges, but whose HC3 SE the data can’t give, can’t be tested and says why (5.8)', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    noHc3 = { HC1: 'no HC3 SE here' };
    const other = await run(threadId, ['educ'], main);
    await store.actions.promote(threadId, main, other);
    await report(threadId);
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const mark = within(section).getAllByRole('row').at(-1)?.querySelector('td:last-child');
    expect(mark?.textContent).toBe('Can’t be tested');
    const why = within(section).getByText('can’t be given').closest('td');
    expect(document.getElementById(why?.getAttribute('aria-describedby') ?? '')?.textContent).toBe('Without exper: no HC3 SE here');
    expect([...section.querySelectorAll('.no-se > p')].map((p) => p.textContent)).toEqual(['Without exper: no HC3 SE here']);
  });

  test('5.1: reads each model by the recipes its columns had when it was asked for, whatever they are named since', async () => {
    const threadId = await ready();
    await store.actions.setColumnRecipe(hash, 'lwage', { kind: 'log', inputs: ['wage'], params: {} });
    helps = (helper) => ({ kind: helper.kind, form: 'log-level', effect: { estimate: 4.321, se: 0.1, ci: [4.1, 4.5] }, exact: { estimate: 4.416, se: 0.1, ci: [4.2, 4.6] } });
    await store.actions.lock(threadId, await run(threadId, ['educ']), []);
    const printed = async () => {
      await report(threadId);
      const text = screen.getByText('Reported model').closest('section')?.parentElement?.textContent;
      cleanup();
      return text;
    };
    const first = await printed();
    expect(first).toContain('4.42');
    await store.actions.setColumnRecipe(hash, 'lwage', null);
    expect(await printed()).toBe(first);
  });

  describe('the estimator and the panel (P2-11)', () => {
    const under = async (threadId: string, estimator: ModelSpec['estimator'], cluster = 'south') =>
      (await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator, se: 'cluster', clusterBy: cluster }))).run.id;
    const listed = () => within(screen.getByText('Every model estimated').closest('section') as HTMLElement).getAllByRole('table')[0] as HTMLElement;
    const cellsOf = (table: HTMLElement) => [...table.querySelectorAll('tr')].map((tr) => [...tr.cells].map((c) => c.textContent));

    test('the panel as declared, each model’s estimator, and both Hausman tests under a fixed or random effects model, never listed as run', async () => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      const pooled = await under(threadId, { kind: 'ols' });
      const re = await under(threadId, { kind: 're', unit: 'south' });
      await store.actions.lock(threadId, re, []);
      const before = project();
      tested = [];
      render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Reported model');
      expect(page()).toContain('Panel: south over female · 545 units · 8 periods · balanced');
      expect(screen.getByRole('heading', { name: 'lwage on educ, tenure · random effects by south' })).toBeTruthy();
      expect(cellsOf(listed()).map((row) => [row[0], row[2], row[4]])).toEqual([
        ['Run', 'Estimator', 'Tests run'],
        ['Run 1', 'Pooled OLS', 'None'],
        ['Run 2', 'Random effects', 'None'],
      ]);
      const tests = screen.getByText('Do the fixed and random effects estimates differ? (Hausman)').closest('li') as HTMLElement;
      expect(cellsOf(within(tests).getByRole('table'))).toEqual([
        ['Test', 'Statistic', 'p'],
        ['robust', 'F(3, 544) = 9.96', 'p < 0.001'],
        ['textbook', 'χ²(3) = 28.12', 'p < 0.001'],
      ]);
      // Asked once, for the random effects model alone, with the panel's time, and kept in no run.
      expect(tested).toEqual([{ kind: 'hausman', time: 'female' }]);
      expect(project()).toEqual(before);
      expect(project().runs.find((r) => r.id === pooled)?.tests).toEqual([]);
    });

    test('the models’ table names each estimator on a panel, whichever the models were asked for under, and not on a cross-section', async () => {
      const threadId = await ready();
      const alone = await run(threadId, ['educ']);
      const heads = async () => {
        await report(threadId);
        const row = cellsOf(listed()).map((cells) => cells[2]);
        cleanup();
        return row;
      };
      await store.actions.lock(threadId, alone, []);
      expect(await heads()).toEqual(['SE', 'HC1']);
      await store.actions.setPanel(hash, { unit: 'south', time: null });
      expect(await heads()).toEqual(['Estimator', 'OLS']);
      await under(threadId, { kind: 'ols' });
      await store.actions.setPanel(hash, null);
      expect(await heads()).toEqual(['Estimator', 'OLS', 'Pooled OLS']);
    });

    test('names a model by the panel it was asked for under, OLS under none and pooled OLS on one, in the report, Compare and why no F test applies', async () => {
      const threadId = await ready();
      const alone = await run(threadId, ['educ']);
      await store.actions.setPanel(hash, { unit: 'south', time: null });
      const pooled = await under(threadId, { kind: 'ols' });
      const fixed = await under(threadId, { kind: 'fe', unit: 'south' });
      await store.actions.lock(threadId, alone, []);
      await report(threadId);
      expect(screen.getByRole('heading', { level: 4, name: 'lwage on educ · OLS' })).toBeTruthy();
      expect(cellsOf(listed()).map((row) => row[2])).toEqual(['Estimator', 'OLS', 'Pooled OLS', 'Fixed effects']);
      cleanup();
      render(wrap(threadId, <views.Compare threadId={threadId} runIds={[alone, pooled, fixed]} onClose={() => undefined} />));
      const names = (await screen.findByRole('rowheader', { name: 'Estimator' })).closest('tr') as HTMLTableRowElement;
      expect([...names.cells].slice(1).map((c) => c.textContent)).toEqual(['OLS', 'Pooled OLS', 'Fixed effects']);
    });

    test('under 40 units the reported model and every other one warn once each, the test in its own words, on the page and in the file (P2-6)', async () => {
      const warnings = () => [...document.querySelectorAll('.res-few, .tl-few')].map((e) => e.textContent.trim());
      const WARNING = 'Only 25 units: clustered SEs tend to be too small with under 40.';
      clusters = 25;
      identifyingUnits = 4;
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: null });
      const pooled = await under(threadId, { kind: 'ols' });
      await store.actions.runTest(pooled, { kind: 'joint', terms: ['educ', 'tenure'] });
      const other = await under(threadId, { kind: 'ols' }, 'female');
      await store.actions.runTest(other, { kind: 'joint', terms: ['educ'] });
      await store.actions.lock(threadId, pooled, []);
      await store.actions.lock(threadId, other, []);
      await store.actions.lock(threadId, pooled, []);
      await report(threadId);
      expect(warnings()).toEqual([WARNING, 'Only 4 units identify these terms, so this clustered test tends to reject too often.', 'only 25 units', 'only 25 clusters', 'Only 4 clusters identify these terms, so this clustered test tends to reject too often.']);
      await exportAs('report', session(), threadId);
      expect(saved.at(-1)?.content).toContain(WARNING);
      cleanup();
      await store.actions.lock(threadId, other, []);
      await report(threadId);
      expect(warnings()[0]).toBe('Only 25 clusters: clustered SEs tend to be too small with under 40.');
      expect(warnings()).toContain('only 25 units');
      cleanup();
      clusters = 40;
      const enough = await under(threadId, { kind: 'fe', unit: 'south' });
      await store.actions.lock(threadId, enough, []);
      await report(threadId);
      expect(warnings()).not.toContain('Only 40 units: clustered SEs tend to be too small with under 40.');
    });

    test('a textbook statistic that can’t be computed says so, and a test with nothing to compare gives the engine’s reason', async () => {
      textbook = { unavailable: 'Not positive definite.' };
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: null });
      await store.actions.lock(threadId, await under(threadId, { kind: 'fe', unit: 'south' }), []);
      const first = render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Reported model');
      expect(screen.getByText(/^Can’t be computed here: the difference between the two estimates’ variances/)).toBeTruthy();
      first.unmount();
      cleanup();
      refused = { kind: 'nothing-to-compare', message: 'Fixed effects leaves no coefficient to compare.' };
      await store.actions.lock(threadId, await under(threadId, { kind: 're', unit: 'south' }), []);
      render(wrap(threadId, <views.Report threadId={threadId} />));
      expect(await screen.findByText('Fixed effects leaves no coefficient to compare.')).toBeTruthy();
    });

    test('a Hausman test the engine fails to answer says so, not that the model has none', async () => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: null });
      await store.actions.lock(threadId, await under(threadId, { kind: 'ols' }), []);
      await under(threadId, { kind: 're', unit: 'south' });
      refused = { kind: 'internal', message: 'No answer came.' };
      render(wrap(threadId, <views.Report threadId={threadId} />));
      expect(await screen.findByText('Couldn’t give every test on this model: No answer came.')).toBeTruthy();
      expect(screen.queryByText('Do the fixed and random effects estimates differ? (Hausman)')).toBeNull();
    });

    test('a Hausman test Check ran is listed as run and prints once', async () => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      const re = await under(threadId, { kind: 're', unit: 'south' });
      await store.actions.runTest(re, { kind: 'hausman', time: 'female' });
      await store.actions.lock(threadId, re, []);
      render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Reported model');
      expect(cellsOf(listed())[1]?.[4]).toContain('Hausman');
      expect(screen.getAllByText('Do the fixed and random effects estimates differ? (Hausman)')).toHaveLength(1);
    });

    test('both scripts are asked for the Hausman tests the report runs itself, however they are written, and the project keeps none (5.10)', async () => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      await under(threadId, { kind: 'ols' });
      const re = await under(threadId, { kind: 're', unit: 'south' });
      await store.actions.runTest(re, { kind: 'joint', terms: ['educ'] });
      await store.actions.lock(threadId, re, []);
      const before = project();
      for (const kind of ['python', 'stata', 'package'] as const) await exportAs(kind, session(), threadId);
      expect(exported).toEqual(Array(4).fill([[], [{ kind: 'joint', terms: ['educ'] }, { kind: 'hausman', time: 'female' }]]));
      expect(project()).toEqual(before);
    });

    test.each(['bad-request', 'not-a-time'] as const)('a panel the engine can’t read (%s) prints why in place of its units, and the rest of the report', async (kind) => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      await run(threadId, ['educ', 'tenure']);
      const message = 'female isn’t a time.';
      unreadable = kind === 'not-a-time' ? { kind, message, column: 'female' } : { kind, message };
      render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Every model estimated');
      expect(page()).toContain(`Panel: south over female · ${message}`);
    });

    test('rule 5: a 2SLS run not looked at puts nothing of its result or its reduced form in the report', async () => {
      const threadId = await ready();
      await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['south'] }, se: 'HC1' }));
      render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Every model estimated');
      expect(page()).toContain('Not looked at');
      for (const secret of ['81.81', '0.0777', '65.43', '0.717', '0.719']) expect(page()).not.toContain(secret);
      expect(page()).not.toMatch(/reduced form/i);
    });

    test.each(['fe', 're'] as const)('rule 5: the report and its file hold no estimate, R-squared or F of a %s run not looked at (P2-8)', async (kind) => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      const three = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure', 'exper'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'south' }));
      const two = await under(threadId, { kind, unit: 'south' });
      await store.actions.lock(threadId, three.run.id, []);
      const forms = async () => {
        await report(threadId);
        const onScreen = page();
        await exportAs('report', session(), threadId);
        cleanup();
        return [onScreen, saved.at(-1)?.content ?? ''];
      };
      // Its p is left out, since the shown run's interval has the same digits.
      const secrets = [formatValue(secretsOf(2).estimate), formatStat(secretsOf(2).t), formatR2(secretsOf(2).r2), '130.86'];
      for (const held of await forms()) {
        expect(held).toContain(kind === 'fe' ? 'Fixed effects' : 'Random effects');
        for (const secret of secrets) expect(held).not.toContain(secret);
      }
      // Looked at, the same run prints them, so the numbers above are what it would have shown.
      await store.actions.lock(threadId, two, []);
      for (const held of await forms()) for (const secret of secrets) expect(held).toContain(secret);
    });

    test('rule 5: under a locked OLS model, the report and its file hold no reduced form of a 2SLS run not looked at', async () => {
      const threadId = await ready();
      const main = await run(threadId, ['educ', 'tenure']);
      await store.actions.estimate(threadId, twoStage(['south']), { parentId: main });
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      const onScreen = page();
      await exportAs('report', session(), threadId);
      for (const held of [onScreen, saved.at(-1)?.content ?? '']) {
        expect(held).toContain('Run 2');
        expect(held).not.toMatch(/first stage ·|reasoning for the instruments/i);
        for (const secret of ['81.81', '0.0777', '0.717', '0.719']) expect(held).not.toContain(secret);
        expect(held).not.toMatch(/reduced form/i);
      }
    });

    test('a 2SLS model names its instruments beside an OLS one, and a report of OLS models alone has no Estimator column', async () => {
      const threadId = await ready();
      await run(threadId, ['educ', 'tenure']);
      const first = render(wrap(threadId, <views.Report threadId={threadId} />));
      await screen.findByText('Every model estimated');
      expect(cellsOf(listed())[0]).toEqual(['Run', 'What changed', 'SE', 'Tests run', 'Looked at', 'Role']);
      expect(page()).not.toContain('Panel:');
      first.unmount();
      cleanup();
      const iv = (await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['south'] }, se: 'HC1' }))).run.id;
      await store.actions.lock(threadId, iv, []);
      render(wrap(threadId, <views.Report threadId={threadId} />));
      expect(await screen.findByRole('heading', { name: 'lwage on educ, tenure · instruments: south · 2SLS' })).toBeTruthy();
      expect(cellsOf(listed()).map((row) => row[2])).toEqual(['Estimator', 'OLS', '2SLS']);
    });
  });

  const twoStageSpec = (instruments: string[]): ModelSpec => ({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: '2sls', endogenous: 'educ', instruments }, se: 'HC1' });
  const twoStage = (instruments: string[]) => draftOf(twoStageSpec(instruments));

  describe('a locked 2SLS model’s other two regressions and its instruments (P2-30)', () => {
    const lockedOn = async (instruments: string[]) => {
      const threadId = await ready();
      const { run: iv } = await store.actions.estimate(threadId, twoStage(instruments));
      await store.actions.lock(threadId, iv.id, []);
      return threadId;
    };
    const section = (heading: RegExp) => screen.getByRole('heading', { name: heading }).closest('section') as HTMLElement;
    const rowsOf = (table: Element | null | undefined) => [...(table?.querySelectorAll('tr') ?? [])].map((tr) => [...tr.cells].map((c) => c.textContent));

    test('the first stage and the reduced form print whole, the instruments first, between the result and the robustness table', async () => {
      await report(await lockedOn(['south', 'married']));
      const headings = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
      expect(headings.slice(headings.indexOf('Result'), headings.indexOf('Robustness') + 1)).toEqual(['Result', 'First stage · F = 49.53', 'Reduced form · F(2, 520) = 81.81', 'Reasoning for the instruments (2SLS.4)', 'Robustness']);
      const tables = section(/^First stage/).querySelectorAll('table');
      expect(rowsOf(tables[0])).toEqual([
        ['Term', 'Estimate', 'SE (HC1)', 't', 'p', '[95% conf. interval]'],
        ['south', '0.270', '0.036', '7.42', '< 0.001', '0.197', '0.339'],
        ['married', '0.271', '0.036', '7.42', '< 0.001', '0.197', '0.339'],
        ['tenure', '0.269', '0.036', '7.42', '< 0.001', '0.197', '0.339'],
        ['constant', '0.268', '0.036', '7.42', '< 0.001', '0.197', '0.339'],
      ]);
      expect(rowsOf(tables[1])).toEqual([['SEs', 'Statistic', 'p'], ['HC1', 'F(2, 520) = 49.53', '< 0.001'], ['classical', 'F(2, 520) = 55.40', '< 0.001']]);
      expect(section(/^First stage/).textContent).toContain('Do the instruments move educ? south, married together');
      expect(section(/^First stage/).textContent).toContain('Partial R-squared0.2076');
      expect(section(/^First stage/).textContent).not.toContain('Weak instruments');
      expect(rowsOf(section(/^Reduced form/).querySelector('table')).map((row) => row.slice(0, 2))).toEqual([['Term', 'Estimate'], ['south', '0.719'], ['married', '0.720'], ['tenure', '0.718'], ['constant', '0.717']]);
      expect(page()).not.toContain('With one instrument');
    });

    test('one instrument’s division stands under the reduced form, and the file’s Full precision reaches every number of both', async () => {
      const threadId = await lockedOn(['south']);
      await report(threadId);
      expect(section(/^Reduced form/).textContent).toContain('With one instrument, 2SLS is the reduced form divided by the first stage: 0.719 ÷ 0.270 = 0.222');
      await exportAs('report', session(), threadId);
      const file = new DOMParser().parseFromString(saved.at(-1)?.content ?? '', 'text/html');
      const [display, full] = ['display', 'full'].map((view) => [...file.querySelectorAll(`main.${view} section`)].map((el) => el.textContent));
      const named = (texts: string[] | undefined, heading: string) => texts?.find((text) => text.startsWith(heading)) ?? '';
      expect(named(display, 'First stage')).toMatch(/^First stage · F = 49\.53/);
      for (const exact of ['F = 49.5312', '0.2701', '0.0361', '0.1971', 'F(1, 520) = 49.5312', 'Partial R-squared0.207643']) expect(named(full, 'First stage')).toContain(exact);
      for (const exact of ['F(1, 520) = 81.8123', '0.7191', '0.0361', '0.1971', '0.7191 ÷ 0.2701 = 0.2222']) expect(named(full, 'Reduced form')).toContain(exact);
    });

    test('Copy table copies each one’s coefficients, with every digit', async () => {
      await report(await lockedOn(['south']));
      await userEvent.setup().click(within(section(/^Reduced form/)).getByRole('button', { name: 'Copy table' }));
      expect(copied.at(-1)?.text.split('\n')[1]).toBe(['south', '0.7191', '0.0361', '7.42', '0.0002', '0.1971', '0.3391'].join('\t'));
    });

    test('where the engine gives no F the heading says so and its reason stands in the tests’ place', async () => {
      first = { f: { kind: 'too-few-clusters', unavailable: 'Too few clusters for this F.' }, weak: undefined };
      await report(await lockedOn(['south']));
      const stage = section(/^First stage · F can’t be given$/);
      expect(within(stage).getByText('Too few clusters for this F.')).toBeTruthy();
      expect(stage.querySelectorAll('table')).toHaveLength(1);
      expect(stage.textContent).not.toMatch(/F\(|Weak instruments/);
    });

    test('a reduced form without an F says so in its heading and gives the reason under its table', async () => {
      reduced = { f: { kind: 'too-few-clusters', unavailable: 'Too few clusters for this F.' } };
      await report(await lockedOn(['south']));
      expect(section(/^Reduced form · F can’t be given$/).textContent).toContain('Too few clusters for this F.');
    });

    test('the answers follow a Rename made after the lock, and its undoing, under the names the run was estimated with', async () => {
      const threadId = await lockedOn(['south']);
      await store.actions.setCard(threadId, () => ({
        card: 'iv4',
        status: 'cant-test',
        answers: { instruments: [{ instrument: { column: 'south' }, endogenous: { column: 'educ' }, reasoned: true, only: 'yes' }] },
      }));
      await store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'south', to: 'region' } }]);
      await report(threadId);
      expect(section(/^Reasoning for the instruments/).textContent).toContain('Does south affect lwage only through educ? Yes');
      cleanup();
      const rename = await store.actions.estimate(threadId, twoStage(['region']));
      await store.actions.lock(threadId, rename.run.id, []);
      await report(threadId);
      cleanup();
      await store.actions.changeClean(hash, () => []);
      await report(threadId);
      expect(section(/^Reasoning for the instruments/).textContent).toContain('Does region affect lwage only through educ? Yes');
    });

    test('a weak first stage opens with 2SLS.3’s warning', async () => {
      first = { weak: true };
      await report(await lockedOn(['south']));
      expect(section(/^First stage/).textContent).toContain('Weak instruments by the rule of thumb of 10: the estimate leans toward OLS’s and its standard error can’t be trusted.');
    });

    test('Robustness marks the rows whose instruments are weak under their own SEs, and says once under its table what that means (P2.3)', async () => {
      const threadId = await lockedOn(['south']);
      first = { weak: true };
      const main = written?.runs[0]?.id ?? '';
      const row = await store.actions.estimateAlternative(threadId, main, { ...twoStageSpec(['south']), se: 'classical' }, true);
      await store.actions.promote(threadId, main, row?.id ?? '', true);
      await report(threadId);
      const robustness = section(/^Robustness$/);
      expect(within(robustness).getByRole('row', { name: /SE: classical/ }).textContent).toContain('weak instruments');
      expect(within(robustness).getAllByText(/its standard error can’t be trusted/)).toHaveLength(1);
    });

    test('2SLS.4’s two questions print for each instrument with the reasons as written, never as markup, on screen and in the file', async () => {
      const threadId = await lockedOn(['south', 'married']);
      const why = '<img src=x onerror="alert(1)"> & “أمي”  said so';
      const about = { endogenous: { column: 'educ' }, reasoned: true };
      await store.actions.setCard(threadId, () => ({
        card: 'iv4',
        status: 'cant-test',
        answers: {
          instruments: [
            { ...about, instrument: { column: 'female' }, only: 'yes', onlyWhy: 'No longer an instrument.' },
            { ...about, instrument: { column: 'married' }, unrelatedWhy: 'Not sure yet.' },
            { ...about, instrument: { column: 'south' }, only: 'no', onlyWhy: why, unrelated: 'unsure' },
          ],
        },
      }));
      await report(threadId);
      const lines = (root: ParentNode) => [...root.querySelectorAll('li p')].map((p) => p.textContent);
      const expected = [
        `Does south affect lwage only through educ? No · “${why}”`,
        'Is south unrelated to what the model leaves out, such as ability? Unsure',
        'Does married affect lwage only through educ? Not answered',
        'Is married unrelated to what the model leaves out, such as ability? Not answered · “Not sure yet.”',
      ];
      expect(lines(section(/^Reasoning for the instruments/))).toEqual(expected);
      expect(page()).not.toContain('No longer an instrument.');
      expect(document.querySelector('img')).toBeNull();
      await exportAs('report', session(), threadId);
      const file = new DOMParser().parseFromString(saved.at(-1)?.content ?? '', 'text/html');
      expect(file.querySelector('img')).toBeNull();
      expect(lines(file.querySelector('main.display') as Element)).toEqual(expect.arrayContaining(expected));
    });

    test('right-to-left names are isolated in the questions and in what the first stage asks', async () => {
      const threadId = await ready();
      await store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'south', to: 'منطقة' } }]);
      const { run: iv } = await store.actions.estimate(threadId, twoStage(['منطقة', 'married']));
      await store.actions.lock(threadId, iv.id, []);
      await report(threadId);
      const isolated = (el: Element | null) => [...(el?.querySelectorAll('bdi') ?? [])].map((name) => name.textContent);
      expect(isolated(screen.getByText(/^Does/, { selector: 'li p:has(bdi)' }))).toEqual(['منطقة']);
      expect(isolated(section(/^First stage/).querySelector('.stage-strength > p'))).toEqual(['educ', 'منطقة', 'married']);
    });

    test('an OLS model has none of the three', async () => {
      const threadId = await ready();
      await store.actions.lock(threadId, await run(threadId, ['educ', 'tenure']), []);
      await report(threadId);
      expect(page()).not.toMatch(/first stage|reduced form|instrument/i);
    });
  });

  describe('the rows Robustness leaves out (5.8, P2.2)', () => {
    const lines = () => [...(screen.getByRole('heading', { name: 'Robustness' }).closest('section')?.querySelectorAll('p') ?? [])].map((p) => p.textContent).filter((line) => /^(No .* row:|Couldn’t)/.test(line));
    const ols = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' as const } };

    test('each row the app couldn’t add under the reported model is named with its reason, until it is added or its choice goes', async () => {
      const threadId = await ready();
      const main = await run(threadId, ['educ', 'exper']);
      const switched = await run(threadId, ['educ', 'exper', 'tenure'], main);
      await store.actions.lock(threadId, main, []);
      await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'south' } } }));
      await store.actions.refuseRow(threadId, main, { ...ols, se: 'cluster', clusterBy: 'south' }, 'Only 2 clusters.');
      await store.actions.refuseRow(threadId, main, { ...ols, se: 'HC1', excludeRows: [3, 5] }, 'Too few rows.');
      await store.actions.refuseRow(threadId, main, { ...ols, se: 'HC2' }, 'You stopped it.');
      await store.actions.refuseRow(threadId, switched, { ...ols, regressors: [...ols.regressors, 'tenure'], se: 'HC0' }, 'Under another model.');
      await report(threadId);
      expect(lines()).toEqual(['Couldn’t add SE: clustered by south: Only 2 clusters.', 'Couldn’t add Without 2 influential points: Too few rows.', 'Couldn’t add SE: HC2: You stopped it.']);
      expect(screen.getByText('No robustness rows.')).toBeTruthy();

      const { run: reversed } = await act(() => store.actions.estimate(threadId, draftOf({ ...ols, regressors: ['exper', 'educ'], se: 'HC2' })));
      await act(() => store.actions.promote(threadId, main, reversed.id));
      await act(() => store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: {} })));
      await waitFor(() => { expect(lines()).toEqual(['Couldn’t add Without 2 influential points: Too few rows.']); });
      await exportAs('report', session(), threadId);
      expect(saved.at(-1)?.content).toContain('Couldn’t add Without 2 influential points: Too few rows.');
    });

    test('a 2SLS model’s refused row is named, a right-to-left name in it isolated from the reason after it', async () => {
      const threadId = await ready();
      await store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'south', to: 'منطقة' } }]);
      const { run: iv } = await store.actions.estimate(threadId, twoStage(['married']));
      await store.actions.lock(threadId, iv.id, []);
      await store.actions.setCard(threadId, () => ({ card: 'iv2', status: 'reasoned', answers: { groups: { column: 'south' } } }));
      await store.actions.refuseRow(threadId, iv.id, { ...iv.spec, se: 'cluster', clusterBy: 'منطقة' }, 'منطقة has 2 clusters.');
      await report(threadId);
      expect(lines()).toEqual(['Couldn’t add SE: clustered by منطقة: منطقة has 2 clusters.']);
      expect([...screen.getByText(/^Couldn’t add/).querySelectorAll('bdi')].map((name) => name.textContent)).toEqual(['منطقة', 'منطقة']);
    });

    const onPanel = async () => {
      const threadId = await ready();
      await store.actions.setPanel(hash, { unit: 'south', time: 'female' });
      const { run: re } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'tenure'], estimator: { kind: 're', unit: 'south' }, se: 'cluster', clusterBy: 'south' }));
      await store.actions.lock(threadId, re.id, []);
      return { threadId, re };
    };

    test('a row that can’t exist is named with why, in Robustness’s words', async () => {
      neverChange = ['educ'];
      const { threadId } = await onPanel();
      await report(threadId);
      expect(lines()).toEqual(['No fixed effects row: educ never changes within south, so fixed effects can’t estimate it.']);
    });

    test('a refused fixed effects row, which leaves out what never changes, is named as Robustness names it', async () => {
      neverChange = ['tenure'];
      const { threadId, re } = await onPanel();
      await store.actions.refuseRow(threadId, re.id, { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'fe', unit: 'south' }, se: 'cluster', clusterBy: 'south' }, 'You stopped it.');
      await report(threadId);
      expect(lines()).toEqual(['Couldn’t add Estimator: fixed effects; Without tenure: You stopped it.']);
    });

    test('a panel that can’t be read is said in the rows’ place', async () => {
      const { threadId } = await onPanel();
      unreadable = { kind: 'bad-request', message: 'female isn’t a time.' };
      await report(threadId);
      expect(lines()).toEqual(['Couldn’t read what the panel allows, so the rows under other panel estimators are missing. female isn’t a time.']);
    });
  });

  test('an estimate of exactly 0 is reported as zero beside the sign expected', async () => {
    zero = true;
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'exper']), []);
    await report(threadId);
    expect(screen.getByText(/^Expected/).textContent).toBe('Expected positive, found zero');
  });

  test.each([
    ['mlr2', 'MLR.2', draftOf({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1' })],
    ['iv2', '2SLS.2', twoStage(['married'])],
  ])('a grouping column %s saved under a bare name: the report and its file say Robustness adds no row for it, and send to %s (5.6)', async (card, name, draft) => {
    const threadId = await ready();
    await store.actions.setCard(threadId, () => ({ card, status: 'reasoned', answers: { groups: 'south' } }));
    await store.actions.lock(threadId, (await store.actions.estimate(threadId, draft)).run.id, []);
    await report(threadId);
    const said = `The grouping column was saved only as the name south, which can’t be matched to a column of this data, so Robustness adds no row for it. Choose it again in ${name} on Check.`;
    expect(await screen.findByText(said)).toBeTruthy();
    await exportAs('report', session(), threadId);
    expect(saved.at(-1)?.content).toContain(said);
  });

  test('a refused row isn’t named once it is in the table with its terms in another order, or is HC3, shown beside every SE under the small-sample rule (5.8, rule 10)', async () => {
    small = true;
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    const base = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' as const } };
    for (const se of ['HC0', 'HC2', 'HC3'] as const) await store.actions.refuseRow(threadId, main, { ...base, se }, 'You stopped it.');
    const { run: reversed } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['exper', 'educ'], estimator: { kind: 'ols' }, se: 'HC2' }));
    await store.actions.promote(threadId, main, reversed.id);
    await report(threadId);
    expect(screen.queryAllByText(/^Couldn’t add/).map((line) => line.textContent)).toEqual(['Couldn’t add SE: HC0: You stopped it.']);
  });

  test('the robustness table holds the reported model’s rows only, each labelled by what differs from it', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ']);
    const b = await run(threadId, ['educ', 'exper'], a);
    const c = await run(threadId, ['educ', 'exper', 'tenure'], b);
    await store.actions.lock(threadId, b, []);
    await store.actions.promote(threadId, b, c);
    await store.actions.lock(threadId, c, [], 'Tenure matters.');
    await store.actions.promote(threadId, c, a);
    await report(threadId);
    const section = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    const labels = section.getAllByRole('row').slice(1).map((r) => r.querySelector('th')?.textContent);
    expect(labels).toEqual(['Main result (locked)', 'Without exper, tenure']);
    expect(section.getByText(/^Holds in/).textContent).toBe('Holds in 1 of 1 alternative:');
    const models = within(screen.getByRole('heading', { name: 'Every model estimated' }).closest('section') as HTMLElement);
    const role = (n: number) => within(models.getAllByRole('table')[0] as HTMLElement).getAllByRole('row')[n]?.querySelector('td:last-child')?.textContent;
    expect(role(1)).toBe('Robustness row');
    expect(role(3)).toBe('Reported model, shown above. Robustness row of lwage on educ, exper · OLS · HC1');
  });

  test('cards left open at lock are named as Check names them', async () => {
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'exper']), ['mlr4', 'influence']);
    await report(threadId);
    const open = screen.getByRole('heading', { name: 'Assumptions open at lock' }).parentElement;
    expect(within(open as HTMLElement).getAllByRole('listitem').map((li) => li.textContent)).toEqual(['MLR.4 Zero conditional mean', 'Influential points']);
  });

  test('the chance line counts the engine’s conclusions on the exploratory estimands’ results', async () => {
    const first = await ready();
    const asked = project().threads[0]?.estimand;
    if (!asked) throw new Error('No estimand.');
    await store.actions.lock(first, await run(first, ['educ']), []);
    for (const se of ['HC0', 'HC2'] as const) {
      await store.actions.newEstimand(`Does schooling raise wages under ${se}?`, hash);
      const threadId = project().threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(threadId, { ...asked, text: `Does schooling raise wages under ${se}?` });
      await store.actions.lock(threadId, await run(threadId, ['educ', 'exper'], undefined, se), []);
    }
    await report(first);
    expect(screen.getByText(/^Exploratory estimands of educ on lwage:/).textContent).toBe(
      'Exploratory estimands of educ on lwage: 1 of 2 significant; about 0.1 expected by chance',
    );
  });

  test('a result the data can’t test is in neither number of the chance line, and doesn’t hold in the robustness table (section 8)', async () => {
    const why = 'The outcome doesn’t vary in the rows that decide it.';
    noSe = { classical: why };
    const first = await ready();
    const asked = project().threads[0]?.estimand;
    if (!asked) throw new Error('No estimand.');
    const main = await run(first, ['educ']);
    await store.actions.lock(first, main, []);
    for (const se of ['classical', 'HC0', 'HC2'] as const) {
      await store.actions.newEstimand(`Does schooling raise wages under ${se}?`, hash);
      const threadId = project().threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(threadId, { ...asked, text: `Does schooling raise wages under ${se}?` });
      await store.actions.lock(threadId, await run(threadId, ['educ', 'exper'], undefined, se), []);
    }
    for (const se of ['HC0', 'classical'] as const) await store.actions.promote(first, main, await run(first, ['educ'], main, se));
    await report(first);
    expect(screen.getByText(/^Exploratory estimands of educ on lwage:/).textContent).toBe(
      'Exploratory estimands of educ on lwage: 1 of 2 significant; about 0.1 expected by chance',
    );
    expect(screen.getByText('Holds in 1 of 2 alternatives:').parentElement?.textContent).toBe('Holds in 1 of 2 alternatives: same sign, significant at 5%; 1 can’t be tested');
    const section = screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement;
    const row = within(section).getByRole('row', { name: /SE: classical/ });
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['classical', '0.111', 'can’t be given', '', '', '', '525', 'Can’t be tested']);
    expect(within(section).getAllByText(new RegExp(why)).map((p) => p.textContent)).toEqual([`SE: classical: ${why}`]);
    // A screen reader hears it with the marked cell.
    expect(within(row).getAllByRole('cell').map((c) => document.getElementById(c.getAttribute('aria-describedby') ?? '')?.textContent ?? '')).toEqual(['', '', `SE: classical: ${why}`, '', '', '', '', '']);
    expect(page()).not.toMatch(/undefined|NaN/);
  });

  test('rule 5: Copy table carries no hidden number of a run not looked at in either clipboard form, and a looked-at run’s', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await store.actions.lock(threadId, b, []);
    await report(threadId);
    const copy = async (heading: RegExp) => {
      const card = screen.getByRole('heading', { name: heading }).closest('[data-copy]') as HTMLElement;
      await userEvent.setup().click(within(card).getByRole('button', { name: 'Copy table' }));
      await waitFor(() => {
        expect(copied).toHaveLength(1);
      });
      return copied.pop() ?? { html: '', text: '' };
    };
    const unlooked = await copy(/^lwage on educ, exper · OLS$/);
    for (const form of [unlooked.html, unlooked.text]) {
      expect(form).toContain('educ');
      for (const secret of shown(2)) expect(form).not.toContain(secret);
      expect(form).not.toContain(String(secretsOf(2).estimate));
    }
    // The reported run is copied from under its result, every digit of what it shows.
    const looked = await copy(/^Result$/);
    for (const form of [looked.html, looked.text]) expect(form).toContain(String(secretsOf(3).estimate));
  });

  test('nothing prints twice: the reported model’s table and tests are under its result only, every other run keeps one table with its tests', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await store.actions.runTest(a, { kind: 'reset' });
    await store.actions.runTest(b, { kind: 'joint', terms: ['exper', 'tenure'] });
    await store.actions.lock(threadId, b, []);
    await report(threadId);
    expect(screen.getAllByRole('heading', { name: / · OLS$/ }).map((h) => h.textContent)).toEqual(['lwage on educ, exper, tenure · OLS', 'lwage on educ, exper · OLS']);
    expect(screen.getAllByText('Do exper and tenure matter together?')).toHaveLength(1);
    expect(screen.getAllByText('Is the functional form right? (RESET)')).toHaveLength(1);
    expect(document.querySelectorAll('.res-table')).toHaveLength(2);
    const models = within(screen.getByRole('heading', { name: 'Every model estimated' }).closest('section') as HTMLElement);
    expect(models.getByText('Reported model, shown above')).toBeTruthy();
  });

  describe('runs that differ only in SE type (5.10)', () => {
    const terms = ['educ', 'exper'];
    const clustered = async (threadId: string, clusterBy: string, parentId?: string) => (await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: terms, estimator: { kind: 'ols' }, se: 'cluster', clusterBy }), { parentId })).run.id;
    const block = () => document.querySelector('.rep-block') as HTMLElement;
    const tables = () => [...block().querySelectorAll('.rep-table > table')].map((table) => [...table.querySelectorAll('tr')].map((row) => [...row.cells].map((cell) => cell.textContent.replace(/\s+/g, ' ').trim())));
    const exported = async (threadId: string) => {
      await exportAs('report', session(), threadId);
      return saved.at(-1)?.content ?? '';
    };
    const copy = async () => {
      await userEvent.setup().click(within(block()).getByRole('button', { name: 'Copy table' }));
      await waitFor(() => { expect(copied).toHaveLength(1); });
      return copied.pop() ?? { html: '', text: '' };
    };

    test('print each estimate, the observations and R² once, then a column and a row per SE type, with the other terms’ t, p and intervals folded', async () => {
      const threadId = await ready();
      const main = await run(threadId, terms);
      const hc0 = await run(threadId, terms, main, 'HC0');
      const byFemale = await clustered(threadId, 'female', main);
      const alone = await run(threadId, ['educ'], main);
      await store.actions.lock(threadId, main, []);
      for (const id of [hc0, byFemale]) await store.actions.promote(threadId, main, id);
      await report(threadId);
      expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['lwage on educ, exper · OLS', 'The reported model’s equation under other SE types', 'lwage on educ · OLS']);
      expect(project().runs.map(({ id }) => id)).toEqual([main, hc0, byFemale, alone]);
      const [coefs, focus] = tables();
      expect(coefs).toEqual([
        ['Term', 'Estimate', 'SE (HC1)', 'SE (HC0)', 'SE (clustered by female)'],
        ['educ', '0.222', '(0.007)', '(0.007)', '(0.012)'],
        ['exper', '0.027', '(0.005)', '(0.005)', '(0.005)'],
        ['constant', '0.027', '(0.005)', '(0.005)', '(0.005)'],
        ['Number of obs', '524', ''],
        ['R-squared', '0.5202', ''],
        ['Adj R-squared', '0.5192', ''],
      ]);
      expect(focus).toEqual([
        ['educ by SE type', 'SE', 't', 'df', 'p', '[95% conf. interval]'],
        ['HC1', '0.007', '22.22', '520', '0.002', '0.212', '0.246'],
        ['HC0', '0.007', '22.22', '520', '0.022', '0.032', '0.042'],
        ['clustered by female', '0.012', '22.22', '59', '0.071', '−0.002', '0.044'],
      ]);
      const fold = block().querySelector('details') as HTMLDetailsElement;
      expect(fold.open).toBe(false);
      expect(fold.querySelector('summary')?.textContent).toBe('t, p and intervals for every term');
      expect([...fold.querySelectorAll('table')].map((table) => table.rows.length)).toEqual([4, 4, 4]);
      const file = await exported(threadId);
      expect(file.match(/<details class="rep-fold"><summary>/g)).toHaveLength(2);
      expect(file).not.toMatch(/<details[^>]* open/);
    });

    test('rule 5: beside a run looked at, one not looked at gives its SE alone, and what prints once comes from the run looked at', async () => {
      const threadId = await ready();
      // The run not looked at is the first of them, and clustering keeps its estimate hidden too.
      const hidden = await clustered(threadId, 'female');
      const looked = await run(threadId, terms, hidden);
      const estimate = await run(threadId, terms, looked, 'HC2');
      await store.actions.runTest(hidden, { kind: 'joint', terms });
      const other = await run(threadId, ['educ', 'exper', 'tenure'], looked);
      await store.actions.lock(threadId, looked, []);
      await store.actions.lock(threadId, other, []);
      await report(threadId);
      const [coefs, focus] = tables();
      expect(coefs?.[0]).toEqual(['Term', 'Estimate', 'SE (clustered by female) not looked at', 'SE (HC1)', 'SE (HC2) not looked at']);
      expect(coefs?.[1]).toEqual(['educ', '0.222', '(0.012)', '(0.007)', '(0.007)']);
      expect(coefs?.slice(4).map(([name, value]) => [name, value])).toEqual([['Number of obs', '524'], ['R-squared', '0.5202'], ['Adj R-squared', '0.5192']]);
      expect(focus?.slice(1)).toEqual([
        ['clustered by female not looked at', '0.012', '', '59', '', '', ''],
        ['HC1', '0.007', '22.22', '520', '0.002', '0.212', '0.246'],
        ['HC2 not looked at', '0.007', '', '520', '', '', ''],
      ]);
      expect(project().runs.find(({ id }) => id === estimate)?.lookedAt).toBeUndefined();
      // The fold leaves out the terms a run's view withholds: educ of both runs not looked at.
      expect([...block().querySelectorAll('details table')].map((table) => (table as HTMLTableElement).rows.length)).toEqual([3, 4, 3]);
      // Only the run looked at has an overall F, and the test on educ of the one that isn't has none.
      expect([...block().querySelectorAll('.res-ftable, .res-fit')].map((fit) => fit.textContent).join()).not.toContain('71.25');
      expect(block().querySelector('.tl-item')).toBeNull();
      const forms = await copy();
      const box = block().outerHTML;
      const file = await exported(threadId);
      const own = [CLUSTERED, SE_ROWS.HC2 as typeof CLUSTERED].flatMap(({ p, ci }) => [p, ...ci]);
      for (const x of own) for (const text of [box, file, forms.html, forms.text]) for (const form of [formatValue(x), String(x)]) expect(text).not.toContain(form);
    });

    const show = (what: 'Standard errors' | 'p values') => userEvent.setup().click(within(block()).getByRole('radio', { name: what }));

    test('the reported heading distinguishes a model fitted after filtering from its parent', async () => {
      const id = await ready();
      const parent = await run(id, terms);
      await store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'educ', op: '>', value: 0 } }]);
      await store.actions.lock(id, await run(id, terms, parent), []);
      await report(id);
      const headings = screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent);
      expect(new Set(headings).size).toBe(2);
    });

    test('a missing SE keeps its explanation while a withheld p cell stays empty', async () => {
      noSe = { HC0: 'no HC0 SE here' };
      const id = await ready();
      const main = await run(id, terms);
      await run(id, terms, main, 'HC0');
      await store.actions.lock(id, main, []);
      await report(id);
      expect(tables()[0]?.[1]?.[3]).toBe('can’t be given');
      await show('p values');
      expect(tables()[0]?.[1]?.[3]).toBe('');
    });

    test('expanded labels follow the displayed statistic', async () => {
      const id = await ready();
      const main = await run(id, terms);
      await store.actions.lock(id, main, []);
      for (const se of ['HC0', 'HC2'] as const) await store.actions.promote(id, main, await run(id, terms, main, se));
      await report(id);
      const user = userEvent.setup();
      await user.click(screen.getByRole('button', { name: 'Expand Report' }));
      const dialog = await screen.findByRole('dialog');
      await user.click(within(dialog).getByRole('radio', { name: 'p values' }));
      await waitFor(() => {
        const row = dialog.querySelector('.rep-block table tbody tr');
        expect([...row?.querySelectorAll('td') ?? []].slice(1).map((cell) => cell.getAttribute('data-label'))).toEqual(['p (HC1)', 'p (HC0)', 'p (HC2)']);
      });
    });

    test('the switch starts on standard errors; on p values the cells, their headings, the note, the copy and every exported report hold p values', async () => {
      const threadId = await ready();
      const main = await run(threadId, terms);
      await store.actions.lock(threadId, main, []);
      await store.actions.promote(threadId, main, await run(threadId, terms, main, 'HC0'));
      await report(threadId);
      const first = () => tables()[0]?.slice(0, 2);
      const errors = [['Term', 'Estimate', 'SE (HC1)', 'SE (HC0)'], ['educ', '0.222', '(0.007)', '(0.007)']];
      const ps = [['Term', 'Estimate', 'p (HC1)', 'p (HC0)'], ['educ', '0.222', '(0.002)', '(0.022)']];
      expect(first()).toEqual(errors);
      expect(within(block()).getByText('Standard errors in parentheses')).toBeTruthy();
      const besides = tables().slice(1);

      await show('p values');
      expect(first()).toEqual(ps);
      expect(within(block()).getByText('p values in parentheses')).toBeTruthy();
      expect(tables().slice(1)).toEqual(besides);
      expect((await copy()).text.split('\n').slice(0, 2)).toEqual(['Term\tEstimate\tp (HC1)\tp (HC0)', `educ\t${String(secretsOf(2).estimate)}\t(${String(secretsOf(2).p)})\t(${String(SE_ROWS.HC0?.p)})`]);
      await exportAs('report', session(), threadId);
      await exportAs('projectReport', session(), threadId);
      await exportAs('package', session(), threadId);
      expect(saved).toHaveLength(2);
      expect(packaged).toHaveLength(1);
      for (const html of [...saved.map((file) => file.content), ...packaged.map((file) => file.report)]) {
        const file = new DOMParser().parseFromString(html, 'text/html');
        const cells = (mode: string) => [...file.querySelectorAll(`main.${mode} .rep-block table tbody tr:first-child td`)].slice(1, 3).map((td) => td.textContent);
        expect(cells('display')).toEqual(['(0.002)', '(0.022)']);
        expect(cells('full')).toEqual(['(0.00222)', '(0.0222)']);
        expect([...file.querySelectorAll('main.display .rep-block table')][0]?.textContent).toContain('p (HC1)');
        expect(file.body.textContent).toContain('p values in parentheses');
        expect(file.body.textContent).not.toContain('Standard errors in parentheses');
        expect(file.querySelector('[role=radiogroup], input:not(#full)')).toBeNull();
      }
      await report(threadId);
      expect(first()).toEqual(ps);
      await show('Standard errors');
      expect(first()).toEqual(errors);
    });

    test('a combined export keeps each report’s choice separate', async () => {
      const first = await ready();
      const asked = project().threads[0]?.estimand;
      if (!asked) throw new Error('No estimand.');
      await store.actions.newEstimand('What about tenure?', hash);
      const second = project().threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(second, { ...asked, text: 'What about tenure?' });
      for (const id of [first, second]) {
        const main = await run(id, terms);
        await run(id, terms, main, 'HC0');
        await store.actions.lock(id, main, []);
      }
      await report(first);
      await show('p values');
      await exportAs('projectReport', session(), first);
      const file = new DOMParser().parseFromString(saved[0]?.content ?? '', 'text/html');
      for (const mode of ['display', 'full']) {
        const blocks = [...file.querySelectorAll(`main.${mode} .rep-block`)];
        expect(blocks).toHaveLength(2);
        expect(blocks[0]?.textContent).toContain('p values in parentheses');
        expect(blocks[1]?.textContent).toContain('Standard errors in parentheses');
      }
    });

    test('rule 5: on p values a run not looked at shows no p of the variable of interest, in the block, its copy or the exported file', async () => {
      const threadId = await ready();
      const hidden = await clustered(threadId, 'female');
      const looked = await run(threadId, terms, hidden);
      await run(threadId, terms, looked, 'HC2');
      await store.actions.lock(threadId, looked, []);
      await store.actions.lock(threadId, await run(threadId, [...terms, 'tenure'], looked), []);
      await report(threadId);
      await show('p values');
      const [coefs] = tables();
      expect(coefs?.slice(0, 2)).toEqual([
        ['Term', 'Estimate', 'p (clustered by female) not looked at', 'p (HC1)', 'p (HC2) not looked at'],
        ['educ', '0.222', '', '(0.002)', ''],
      ]);
      const forms = await copy();
      const box = block().outerHTML;
      const file = await exported(threadId);
      for (const { p } of [CLUSTERED, SE_ROWS.HC2 as typeof CLUSTERED]) for (const text of [box, file, forms.html, forms.text]) for (const form of [formatP(p), String(p)]) expect(text).not.toContain(form);
    });

    test('rule 5: on p values a block with no run looked at shows no p of the variable of interest and no estimate', async () => {
      const threadId = await ready();
      const first = await run(threadId, terms);
      await run(threadId, terms, first, 'HC0');
      await store.actions.lock(threadId, await run(threadId, [...terms, 'tenure'], first), []);
      await report(threadId);
      await show('p values');
      expect(tables()[0]?.[1]).toEqual(['educ', 'shows at the lock', '', '']);
    });

    test('rule 5: a test that only the reported model shows an answer to is neither printed in the block nor called the same as another run’s', async () => {
      bySe = true;
      const threadId = await ready();
      const hidden = await clustered(threadId, 'female');
      const main = await run(threadId, terms, hidden);
      for (const id of [main, hidden]) await store.actions.runTest(id, { kind: 'joint', terms });
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      expect(block().querySelector('.tl-item')).toBeNull();
      expect(within(block()).queryByText(/^The same numbers/)).toBeNull();
      // The reported model's line leads, wherever its run stands.
      expect(tables()[1]?.slice(1).map(([name]) => name)).toEqual(['HC1', 'clustered by female not looked at']);
    });

    test('rule 5: with none of them looked at, the block shows no estimate of the variable of interest, no R² and no F', async () => {
      const threadId = await ready();
      const first = await run(threadId, terms);
      await run(threadId, terms, first, 'HC0');
      await clustered(threadId, 'female', first);
      await store.actions.lock(threadId, await run(threadId, ['educ', 'exper', 'tenure'], first), []);
      await report(threadId);
      const [coefs, focus] = tables();
      expect(coefs?.[1]?.slice(0, 2)).toEqual(['educ', 'shows at the lock']);
      expect(coefs?.slice(4)).toEqual([['Number of obs', '524', '']]);
      expect(focus?.slice(1).map((row) => row.slice(2))).toEqual([['', '520', '', '', ''], ['', '520', '', '', ''], ['', '59', '', '', '']]);
      expect(block().querySelector('.res-ftable')).toBeNull();
      const forms = await copy();
      const drawn = page();
      const file = await exported(threadId);
      for (const secret of [...shown(2), String(secretsOf(2).estimate)]) for (const text of [drawn, file, forms.html, forms.text]) expect(text).not.toContain(secret);
    });

    test('a run whose cluster column’s missing values cost it rows is of another sample, so it prints on its own', async () => {
      lostRows = { south: 7 };
      const threadId = await ready();
      const main = await run(threadId, terms);
      await clustered(threadId, 'south', main);
      await clustered(threadId, 'female', main);
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      expect(screen.getAllByRole('heading', { level: 4 }).map((h) => h.textContent)).toEqual(['lwage on educ, exper · OLS', 'The reported model’s equation under other SE types', 'lwage on educ, exper · OLS · SE: clustered by south']);
    });

    test('a test whose numbers the SE type leaves alone prints once, another with a row per SE type, and one the same as the reported model’s only under the result', async () => {
      bySe = true;
      const threadId = await ready();
      const main = await run(threadId, terms);
      const [hc0, byFemale] = [await run(threadId, terms, main, 'HC0'), await clustered(threadId, 'female', main)];
      for (const id of [main, hc0]) await store.actions.runTest(id, { kind: 'white' });
      for (const id of [main, hc0, byFemale]) await store.actions.runTest(id, { kind: 'joint', terms: ['exper'] });
      const other = await run(threadId, ['educ', 'exper', 'tenure'], main);
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      const tests = () => [...block().querySelectorAll('.tl-item')].map((item) => [...item.querySelectorAll('tbody tr')].map((row) => [...row.querySelectorAll('td')].slice(0, 2).map((cell) => cell.textContent)));
      expect(tests()).toEqual([[['HC1', 'F(2, 520) = 33.33'], ['HC0', 'F(2, 520) = 32.32'], ['clustered by female', 'F(2, 59) = 36.36'], ['classical', 'F(2, 520) = 31.31']]]);
      expect([...block().querySelectorAll('.tl-item > span')].slice(0, 2).map((reading) => reading.textContent)).toEqual(['HC1 and clustered by female: They matter.', 'HC0: They don’t matter.']);
      expect(within(block()).getByText(/^The same numbers as the reported model’s/).textContent).toBe('The same numbers as the reported model’s, printed under the result: White.');
      cleanup();
      await store.actions.lock(threadId, other, []);
      await report(threadId);
      expect(tests()[0]).toEqual([['White (special form)', 'LM(2, 520) = 24.61']]);
      expect(within(block()).queryByText(/^The same numbers/)).toBeNull();
    });

    test('under the small-sample rule HC3 has one row, and a run under HC3 not looked at keeps its own beside it, with its SE alone', async () => {
      small = true;
      const threadId = await ready();
      const main = await run(threadId, terms);
      const hc3 = await run(threadId, terms, main, 'HC3');
      await run(threadId, terms, main, 'classical');
      await store.actions.lock(threadId, main, []);
      const rows = () => tables()[1]?.slice(1).map(([name, , t]) => [name, t]);
      await report(threadId);
      expect(rows()).toEqual([['HC1', '22.22'], ['HC3 not looked at', ''], ['HC3 beside HC1', '3.30'], ['classical not looked at', '']]);
      cleanup();
      await store.actions.promote(threadId, main, hc3);
      await report(threadId);
      expect(rows()).toEqual([['HC1', '22.22'], ['HC3', '22.22'], ['classical not looked at', '']]);
    });

    test('under the small-sample rule the block’s F and tests have HC3’s own numbers once, beside the run looked at', async () => {
      [small, bySe] = [true, true];
      const threadId = await ready();
      const unseen = await run(threadId, terms, undefined, 'HC2');
      const classical = await run(threadId, terms, unseen, 'classical');
      const main = await run(threadId, terms, unseen);
      for (const id of [main, classical]) await store.actions.runTest(id, { kind: 'joint', terms });
      await store.actions.lock(threadId, classical, []);
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      expect(tables()[1]?.slice(1).map(([name, , t]) => [name, t])).toEqual([['HC1', '22.22'], ['HC2 not looked at', ''], ['HC3 beside classical', '3.30'], ['classical', '22.22']]);
      const rows = (selector: string) => [...block().querySelectorAll(`${selector} tr`)].map((row) => [...(row as HTMLTableRowElement).cells].map((cell) => cell.textContent));
      expect(rows('.res-ftable').slice(0, 2)).toEqual([['', 'HC1', 'HC3', 'classical'], ['F(2, 520)', '130.86', '57.57', '130.86']]);
      expect(rows('.tl-stats tbody').map((cells) => cells.slice(0, 2))).toEqual([['HC1', 'F(2, 520) = 33.33'], ['HC3', 'F(2, 520) = 35.35'], ['classical', 'F(2, 520) = 31.31']]);
    });

    test('where the reading is a combination of coefficients, its effect’s rows follow the coefficient’s, headed by its estimate', async () => {
      const threadId = await ready();
      helps = (_, spec) => ({ kind: 'quadratic', form: 'level', at: 12.56, marginal: { estimate: 0.0912, se: spec.se === 'HC0' ? 0.0321 : 0.0123, t: 2, p: 0.0011, ci: [0.07, 0.11], ownSignificant: true, conclusion: { significant: true, borderline: false } }, turningPoint: { unavailable: 'none' } });
      await store.actions.changeTerms(hash, () => [{ id: 'q', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } }]);
      const main = await run(threadId, ['educ', 'educ_sq']);
      // Looked at by a lock of its own, and never a robustness row.
      await store.actions.lock(threadId, await run(threadId, ['educ', 'educ_sq'], main, 'HC0'), []);
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      expect(tables()[1]?.slice(1).map((row) => row.slice(0, 2))).toEqual([['HC1', '0.007'], ['HC0', '0.007'], ['educ’s effect at educ = 12.560 (its mean): 0.091'], ['HC1', '0.012'], ['HC0', '0.032']]);
    });

    test('Copy table copies the block’s two tables, and the folded ones once they are open', async () => {
      const threadId = await ready();
      const main = await run(threadId, terms);
      await run(threadId, terms, main, 'HC0');
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      expect((await copy()).html.match(/<table/g)).toHaveLength(2);
      (block().querySelector('details') as HTMLDetailsElement).open = true;
      const opened = await copy();
      expect(opened.html.match(/<table/g)).toHaveLength(4);
      expect(opened.text.split('\n\n')).toHaveLength(4);
      expect(opened.text).toContain(String(secretsOf(2).estimate));
      expect(opened.text.split('\n')[0]).toBe('Term\tEstimate\tSE (HC1)\tSE (HC0) not looked at');
      // The copy takes each value's digits from here (section 10).
      expect([...block().querySelectorAll('.rep-fit [data-exact]')].map((value) => value.getAttribute('data-exact'))).toEqual(['0.5202', '0.5192']);
    });

    test('SE types whose columns don’t fit put each term’s numbers under its name, each labelled by its heading, and take their columns back when they fit', async () => {
      const width = vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockImplementation(function (this: HTMLElement) { return this.querySelector('.res-table') ? 900 : 0; });
      let resized: () => void = () => undefined;
      vi.stubGlobal('ResizeObserver', class { constructor(fit: () => void) { resized = fit; } observe(place: Element) { if (place.querySelector('.stacked')) first = resized; } disconnect() {} });
      let first: () => void = () => undefined;
      const threadId = await ready();
      const main = await run(threadId, terms);
      await run(threadId, terms, main, 'HC0');
      await store.actions.lock(threadId, main, []);
      await report(threadId);
      const [table, ...others] = [...block().querySelectorAll('.rep-copied table')];
      expect(table?.className).toBe('stacked');
      expect(others.some((other) => other.className === 'stacked')).toBe(false);
      expect([...(table?.querySelectorAll('tbody:first-of-type tr:first-child td') ?? [])].map((cell) => cell.getAttribute('data-label')?.replace(/\s+/g, ' '))).toEqual(['Estimate', 'SE (HC1)', 'SE (HC0) not looked at']);
      expect(table?.querySelector('.rep-fit td')?.getAttribute('data-label')).toBe('');
      await show('p values');
      const labels = () => [...block().querySelectorAll('.rep-copied .stacked tbody:first-of-type tr:first-child td')].map((cell) => cell.getAttribute('data-label')?.replace(/\s+/g, ' '));
      expect(labels()).toEqual(['Estimate', 'p (HC1)', 'p (HC0) not looked at']);
      await show('Standard errors');
      expect(labels()).toEqual(['Estimate', 'SE (HC1)', 'SE (HC0) not looked at']);
      const [redrawn] = [...block().querySelectorAll('.rep-copied table')];
      width.mockRestore();
      first();
      expect(redrawn?.className).toContain('res-table');
    });
  });

  test('a clustered model’s classical F and test print with their own degrees of freedom', async () => {
    const threadId = await ready();
    const { run: clustered } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'female' }));
    await store.actions.runTest(clustered.id, { kind: 'joint', terms: ['exper', 'tenure'] });
    await store.actions.lock(threadId, clustered.id, []);
    await report(threadId);
    const cells = (name: RegExp) => [...screen.getByRole('row', { name }).querySelectorAll('td')].map((c) => c.textContent);
    expect(cells(/^classical F/)[1]).toBe('F(2, 520) = 23.94');
    expect(cells(/^clustered.* F/)[1]).toBe('F(2, 59) = 24.61');
    expect(cells(/^Degrees of freedom/)).toEqual(['3, 59', '3, 520']);
  });

  test('a recorded test the data can’t give prints its reason in its place, for the reported model and every other run, on the page and in the file', async () => {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    refused = { kind: 'no-test', message: 'RESET adds nothing new here.' };
    await store.actions.runTest(a, { kind: 'reset' });
    await store.actions.runTest(b, { kind: 'reset' });
    refused = null;
    await store.actions.runTest(b, { kind: 'joint', terms: ['exper', 'tenure'] });
    await store.actions.lock(threadId, b, []);
    await report(threadId);
    const reasons = screen.getAllByText('RESET adds nothing new here.');
    expect(reasons.map((p) => p.closest('li')?.querySelector('b')?.textContent)).toEqual(['Is the functional form right? (RESET)', 'Is the functional form right? (RESET)']);
    for (const p of reasons) expect(p.closest('li')?.querySelector('table')).toBeNull();
    expect(screen.getByText('tenure and south matter together at the 5 percent level.')).toBeTruthy();
    expect(page()).not.toMatch(/undefined|NaN/);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Export HTML' }));
    await waitFor(() => {
      expect(saved).toHaveLength(1);
    });
    // Both runs' lists, each drawn at display and at full precision.
    expect(saved[0]?.content.match(/RESET adds nothing new here\./g)).toHaveLength(4);
  });

  test('beside a square the found sign, its row and the chance line follow the effect at the mean, not the coefficient at 0 (5.7, 5.10)', async () => {
    const turningPoint = { estimate: 10, se: 1, ci: [8, 12] };
    square = { turningPoint, marginal: { estimate: -0.0456, se: 0.0401, t: -1.137, p: 0.2561, ci: [-0.1244, 0.0332], ownSignificant: false, conclusion: { significant: false, borderline: false } } };
    const first = await ready();
    const asked = project().threads[0]?.estimand;
    if (!asked) throw new Error('No estimand.');
    const main = await run(first, ['educ', 'educsq']);
    await store.actions.lock(first, main, []);
    await store.actions.promote(first, main, await run(first, ['educ', 'educsq'], main, 'HC0'));
    for (const regressors of [['educ', 'educsq'], ['educ', 'exper']]) {
      await store.actions.newEstimand('Does schooling raise wages again?', hash);
      const threadId = project().threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(threadId, { ...asked, text: 'Does schooling raise wages again?' });
      await store.actions.lock(threadId, await run(threadId, regressors, undefined, 'HC0'), []);
    }
    await report(first);
    expect(screen.getByText(/^Expected/).textContent).toBe('Expected positive, found negative');
    const row = within(screen.getByRole('heading', { name: 'Result' }).closest('section') as HTMLElement).getByRole('row', { name: /^educ’s effect at educ = 12\.560 \(its mean\)/ });
    expect(within(row).getAllByRole('cell').map((c) => c.textContent)).toEqual(['−0.046', '0.040', '−1.14', '0.256', '−0.124', '0.033']);
    const robust = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    const line = robust.getByRole('row', { name: /^SE: HC0, at educ = 12\.560 \(its mean\)/ });
    expect(within(line).getAllByRole('cell').map((c) => c.textContent).slice(0, 6)).toEqual(['HC0', '−0.046', '0.040', '0.256', '−0.124', '0.033']);
    expect(robust.getByRole('row', { name: /^Main result \(locked\), at educ = 12\.560 \(its mean\)/ }).textContent).toContain('−0.046');
    expect(robust.getByText('Holds in 1 of 1 alternative:').parentElement?.textContent).toContain('same sign, not significant at 5%');
    // Only the model without the square has a significant reading.
    expect(screen.getByText(/^Exploratory estimands of educ on lwage:/).textContent).toBe('Exploratory estimands of educ on lwage: 1 of 2 significant; about 0.1 expected by chance');
    // The table that copies is still the model's own.
    await userEvent.setup().click(within(screen.getByRole('heading', { name: 'Result' }).closest('[data-copy]') as HTMLElement).getByRole('button', { name: 'Copy table' }));
    expect(JSON.stringify(copied)).toContain('constant');
  });

  const effect = (estimate: number, significant: boolean) => ({ estimate, se: 0.01, t: 2, p: significant ? 0.0011 : 0.0812, ci: [estimate - 0.02, estimate + 0.02], ownSignificant: significant, conclusion: { significant, borderline: false } });
  const robustness = () => within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
  const line = (name: RegExp) => within(robustness().getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent);

  test('read at 0 and at 1, each line of the report’s robustness table has its own effect and verdict (5.8)', async () => {
    helps = (_, spec) => ({ kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, true) }, { at: 1, ...effect(0.0512, spec.se === 'HC0') }] });
    const threadId = await ready();
    await store.actions.changeTerms(hash, () => [{ id: 'f', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} }]);
    const main = await run(threadId, ['educ', 'female', 'educ_female']);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, ['educ', 'female', 'educ_female'], main, 'HC0'));
    await report(threadId);
    expect(line(/^SE: HC0, at female = 0/)).toEqual(expect.arrayContaining(['0.091', 'Holds']));
    expect(line(/^SE: HC0, at female = 1/)).toEqual(expect.arrayContaining(['0.051', 'Doesn’t hold']));
    expect(robustness().getByText('Holds in 0 of 1 alternative:')).toBeTruthy();
  });

  test('with a row the variable of interest isn’t in, no row is counted or marked, so no verdict sits on another row (5.8)', async () => {
    const threadId = await ready();
    const main = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, ['exper']));
    await store.actions.promote(threadId, main, await run(threadId, ['educ', 'exper'], main, 'HC0'));
    await report(threadId);
    expect(line(/^SE: HC0/)[1]).toBe('0.222');
    expect(robustness().getByRole('table').textContent).not.toMatch(/Holds.*Holds|Doesn’t hold/);
    expect(robustness().queryByText(/^Holds in/)).toBeNull();
  });

  /** A reported model of educ and its square with an HC0 and an HC2 row; the engine then fails at what, for the reported model or the HC0 row. */
  async function failing(kind: EngineFailure['kind'], what: 'runView' | 'runTest' | 'runHelper', of: 'main' | 'row') {
    const { EngineError } = await import('@ceteris/engine-bridge');
    helps = () => ({ kind: 'quadratic', form: 'level', at: 12.56, marginal: effect(0.0912, true), turningPoint: { unavailable: 'none' } });
    const threadId = await ready();
    await store.actions.changeTerms(hash, () => [{ id: 'q', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } }]);
    const main = await run(threadId, ['educ', 'educ_sq']);
    await store.actions.lock(threadId, main, []);
    const row = await run(threadId, ['educ', 'educ_sq'], main, 'HC0');
    await store.actions.promote(threadId, main, row);
    await store.actions.promote(threadId, main, await run(threadId, ['educ', 'educ_sq'], main, 'HC2'));
    for (const id of [main, row]) await store.actions.runTest(id, { kind: 'joint', terms: ['educ', 'educ_sq'] });
    const failed = of === 'main' ? main : row;
    const real = store.actions[what].bind(store.actions) as (id: string, ...rest: unknown[]) => Promise<never>;
    const waiting = new Set<(reason: Error) => void>();
    vi.spyOn(store.actions, what).mockImplementation((id: string, ...rest: unknown[]) => new Promise<never>((resolve, reject) => {
      waiting.add(reject);
      setTimeout(() => {
        if (!waiting.delete(reject)) return;
        if (id !== failed) { resolve(real(id, ...rest)); return; }
        // An engine that ends takes every request that waits with it.
        for (const end of kind === 'stopped' ? [reject, ...waiting] : [reject]) end(new EngineError({ kind, message: 'No answer came.' } as EngineFailure));
      }, 0);
    }));
    return threadId;
  }
  /** A row of the block's table for the variable of interest. */
  const bySeType = (name: RegExp) => within(every().getAllByRole('row', { name })[0] as HTMLElement).getAllByRole('cell').map((c) => c.textContent);
  const every = () => within(screen.getByRole('heading', { name: 'Every model estimated' }).closest('section') as HTMLElement);

  test.each([['internal', 'runView'], ['stopped', 'runView'], ['internal', 'runHelper'], ['stopped', 'runHelper']] as const)('a row the engine gives no answer for (%s, %s) has why in place of its numbers, and the rest of the report stands (5.10)', async (kind, what) => {
    const threadId = await failing(kind, what, 'row');
    await report(threadId);
    expect(line(/^Main result/)[1]).toBe('0.091');
    expect(line(/^SE: HC2/)).toEqual(expect.arrayContaining(['0.091', 'Holds']));
    expect(line(/^SE: HC0/)).toEqual(expect.arrayContaining(['can’t be given', 'Can’t be tested']));
    expect(robustness().getByText('SE: HC0: No answer came.')).toBeTruthy();
    expect(robustness().getByText('Holds in 1 of 2 alternatives:').parentElement?.textContent).toContain('; 1 can’t be tested');
    expect(line(/^SE: HC0/)[6]).toBe(what === 'runView' ? '' : '524');
    expect(every().queryAllByText(/^Couldn’t give/).map((p) => p.textContent)).toEqual([what === 'runView' ? 'Couldn’t give this model’s numbers: No answer came.' : 'Couldn’t give a reading of educ under HC0: No answer came.']);
    // The run keeps its row in the block, with the reason in place of its numbers.
    expect(every().getByRole('heading', { name: /^The reported model’s equation under other SE types$/ })).toBeTruthy();
    expect(bySeType(/^HC0/)).toEqual(what === 'runView' ? ['Couldn’t give this model’s numbers: No answer came.'] : ['0.007', '22.22', '520', '0.022', '0.032', '0.042']);
    await exportAs('report', session(), threadId);
    expect(saved[0]?.content).toContain('No answer came.');
  });

  test('a test on a row the engine gives no answer for costs that test alone: the row keeps its numbers (5.10)', async () => {
    await report(await failing('internal', 'runTest', 'row'));
    expect(line(/^SE: HC0/)).toEqual(expect.arrayContaining(['0.091', 'Holds']));
    expect(every().getAllByText(/^Couldn’t give/).map((p) => p.textContent)).toEqual(['Couldn’t give every test under HC0: No answer came.']);
  });

  test('a test that stops the engine leaves the tests before it, which were asked for one at a time (5.10, section 8)', async () => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    const threadId = await ready();
    const id = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, id, []);
    const row = await run(threadId, ['educ', 'exper'], id, 'HC0');
    await store.actions.promote(threadId, id, row);
    for (const kind of ['reset', 'white'] as const) await store.actions.runTest(row, { kind });
    const real = store.actions.runTest.bind(store.actions);
    const asked: string[] = [];
    let stopped = false;
    vi.spyOn(store.actions, 'runTest').mockImplementation(async (of, test) => {
      asked.push(test.kind);
      stopped ||= test.kind === 'white';
      await settle();
      if (stopped) throw new EngineError({ kind: 'stopped', message: 'No answer came.' });
      return real(of, test);
    });
    await report(threadId);
    await waitFor(() => { expect(asked.slice(0, 2)).toEqual(['reset', 'white']); });
    expect(every().getByText('Couldn’t give every test under HC0: No answer came.').closest('.rep-run')?.querySelectorAll('.tl-item')).toHaveLength(1);
  });

  test.each(['stopped', 'internal'] as const)('a test with no answer (%s) leaves the tests after it, the reason after them (5.10, section 8)', async (kind) => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    const threadId = await ready();
    const id = await run(threadId, ['educ', 'exper']);
    await store.actions.lock(threadId, id, []);
    const row = await run(threadId, ['educ', 'exper'], id, 'HC0');
    for (const test of ['reset', 'white', 'breuschPagan', 'jarqueBera'] as const) await store.actions.runTest(row, { kind: test });
    const real = store.actions.runTest.bind(store.actions);
    vi.spyOn(store.actions, 'runTest').mockImplementation((of, test) => {
      const message = { white: 'No answer came.', breuschPagan: 'None came for this either.' }[test.kind as string];
      return message ? Promise.reject(new EngineError({ kind, message })) : real(of, test);
    });
    await report(threadId);
    const box = every().getByText('Couldn’t give every test under HC0: No answer came.').closest('.rep-run');
    expect(box?.querySelectorAll('.tl-item')).toHaveLength(2);
  });

  test('the combined report asks for its estimands’ runs one at a time (section 8)', async () => {
    const threadId = await ready();
    const asked = project().threads[0]?.estimand;
    if (!asked) throw new Error('No estimand.');
    await store.actions.lock(threadId, await run(threadId, ['educ']), []);
    await store.actions.newEstimand('Again?', hash);
    const again = project().threads.at(-1)?.id ?? '';
    await store.actions.editEstimand(again, { ...asked, text: 'Again?' });
    await store.actions.lock(again, await run(again, ['educ', 'exper']), []);
    const open = session();
    const real = store.actions.runView.bind(store.actions);
    let waiting = 0;
    const most: number[] = [];
    vi.spyOn(store.actions, 'runView').mockImplementation(async (id) => {
      most.push(++waiting);
      await new Promise((resolve) => setTimeout(resolve, 0));
      waiting--;
      return real(id);
    });
    await exportAs('projectReport', open, threadId);
    // Each estimand's own run, before the chance line's look at both.
    expect(most.slice(0, 2)).toEqual([1, 1]);
  });

  test('an error that isn’t the engine’s is no run’s reason: it stops the report, and the notice says it (5.10)', async () => {
    const threadId = await ready();
    const main = await run(threadId, ['educ']);
    await store.actions.lock(threadId, main, []);
    const real = store.actions.runView.bind(store.actions);
    vi.spyOn(store.actions, 'runView').mockImplementation((id) => (id === main ? real(id) : Promise.reject(new Error('disk full'))));
    await run(threadId, ['educ', 'exper']);
    const Failure = () => <p role="alert">{store.useFailure()}</p>;
    render(wrap(threadId, <><views.Report threadId={threadId} /><Failure /></>));
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('disk full'); });
    expect(screen.queryByRole('heading', { name: 'Every model estimated' })).toBeNull();
  });

  test.each([
    ['internal', 'runView', 'main'],
    ['internal', 'runTest', 'main'],
    ['cancelled', 'runView', 'row'],
    ['cancelled', 'runHelper', 'row'],
  ] as const)('no report is drawn or exported when the engine gives no answer (%s, %s) for the %s, or the user stopped it: the notice says why (5.10)', async (kind, what, of) => {
    const threadId = await failing(kind, what, of);
    const Failure = () => <p role="alert">{store.useFailure()}</p>;
    render(wrap(threadId, <><views.Report threadId={threadId} /><Failure /></>));
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toBe('No answer came.'); });
    expect(screen.queryByRole('heading', { name: 'Every model estimated' })).toBeNull();
    cleanup();
    await expect(exportAs('report', session(), threadId)).rejects.toThrow('No answer came.');
    expect(saved).toEqual([]);
  });

  test('an extra gap is asked for and read as one, between its two variables’ groups (5.7)', async () => {
    gap = { term: 'both', of: 'female', at: 'married' };
    helps = (helper) => (helper.kind === 'gap' ? { kind: 'gap', of: 'female', at: 'married', effect: effect(0.0312, true) } : { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, true) }, { at: 1, ...effect(0.0512, true) }] });
    const threadId = await ready();
    await store.actions.changeTerms(hash, () => [{ id: 'b', name: 'both', kind: 'interaction', inputs: ['female', 'married'], params: {} }]);
    await store.actions.editEstimand(threadId, { ...(project().threads[0]?.estimand as Thread['estimand']), focus: { term: 'b' } });
    await store.actions.lock(threadId, await run(threadId, ['female', 'married', 'both']), []);
    await report(threadId);
    fireEvent.click(screen.getByText(/^Readings/));
    expect(within(screen.getByRole('row', { name: /^Gap between .*at married = 1/ })).getAllByRole('cell')[0]?.textContent).toBe('0.031');
  });

  test('with only the variable of interest logged, every line is per 1 percent, a row without the square and one under its old name too (5.8)', async () => {
    helps = (helper) =>
      helper.kind === 'quadratic' ? { kind: 'quadratic', form: 'level-log', at: 2.394, marginal: effect(0.0234, true), turningPoint: { unavailable: 'none' } } : { kind: 'logs', form: 'level-log', effect: effect(0.0114, true) };
    const threadId = await ready();
    const logs = (name: string): TermRecipe[] => [
      { id: 'l', name, kind: 'log', inputs: ['educ'], params: { dropNonPositive: false } },
      { id: 'q', name: 'squared', kind: 'power', inputs: [name], params: { power: 2 } },
    ];
    await store.actions.changeTerms(hash, () => logs('leduc'));
    await store.actions.editEstimand(threadId, { ...(project().threads[0]?.estimand as Thread['estimand']), outcome: { column: 'south' }, focus: { term: 'l' } });
    const estimate = async (regressors: string[]) => (await store.actions.estimate(threadId, draftOf({ outcome: 'south', regressors, estimator: { kind: 'ols' }, se: 'HC1' }))).run.id;
    const earlier = await estimate(['leduc']);
    await store.actions.changeTerms(hash, () => logs('log_educ'));
    const main = await estimate(['log_educ', 'squared']);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, earlier);
    await report(threadId);
    expect(line(/^Main result \(locked\), per 1%, at log_educ = 2\.394 \(its mean\)/)[1]).toBe('0.023');
    expect(line(/^(?!Main).*, per 1%, the same at every value/)[1]).toBe('0.011');
    expect(robustness().getByText('Holds in 1 of 1 alternative:')).toBeTruthy();
  });

  test('a row whose reading alone is refused can’t be tested, and a control’s refused reading costs the main result nothing (5.8)', async () => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    helps = (helper, spec) => {
      if (helper.term === 'exper' || spec.se === 'HC0') throw new EngineError({ kind: 'bad-request', message: `No reading of ${helper.term}.` });
      return { kind: 'quadratic', form: 'level', at: 12.56, marginal: effect(0.0912, true), turningPoint: { unavailable: 'none' } };
    };
    const threadId = await ready();
    const squares = ['educ', 'exper'].map((x): TermRecipe => ({ id: x, name: `${x}_sq`, kind: 'power', inputs: [x], params: { power: 2 } }));
    await store.actions.changeTerms(hash, () => squares);
    const terms = ['educ', 'educ_sq', 'exper', 'exper_sq'];
    const main = await run(threadId, terms);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, terms, main, 'HC0'));
    await report(threadId);
    expect(screen.getByText(/^Expected/).textContent).toBe('Expected positive, found positive');
    expect(line(/^Main result/)[1]).toBe('0.091');
    expect(line(/^SE: HC0 HC0/)).toEqual(expect.arrayContaining(['can’t be given', 'Can’t be tested']));
    expect(robustness().getByText(/^SE: HC0: No reading of educ\.$/)).toBeTruthy();
    expect(within(robustness().getByRole('row', { name: /^SE: HC0/ })).getAllByRole('cell')[1]?.getAttribute('aria-describedby')).toBeTruthy();
  });

  test('a square with a coefficient of 0 leaves the report its marginal effect, with why there is no turning point (5.5)', async () => {
    const why = 'There is no turning point, because the coefficient on educsq is 0.';
    square = { turningPoint: { unavailable: why } };
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'educsq']), []);
    await report(threadId);
    expect(screen.getByText(why)).toBeTruthy();
    expect(screen.getByRole('row', { name: /^Effect of one more educ/ }).textContent).toContain('0.091');
  });

  test('a reading the engine refuses costs the report that reading alone: the rest prints, with why in its place', async () => {
    square = { kind: 'bad-request', message: 'The answer holds a number too large, too close to zero or undefined to state.' };
    const threadId = await ready();
    const asked = project().threads[0]?.estimand;
    if (!asked) throw new Error('No estimand.');
    const main = await run(threadId, ['educ', 'educsq']);
    await store.actions.lock(threadId, main, []);
    await store.actions.promote(threadId, main, await run(threadId, ['educ', 'educsq'], main, 'HC0'));
    for (const [text, regressors] of [['Again?', ['educ', 'educsq']], ['And again?', ['educ', 'exper']], ['Once more?', ['educ']]] as const) {
      await store.actions.newEstimand(text, hash);
      const again = project().threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(again, { ...asked, text });
      await store.actions.lock(again, await run(again, [...regressors], undefined, 'HC0'), []);
    }
    await report(threadId);
    expect(screen.getByText('Couldn’t give a reading of educ: The answer holds a number too large, too close to zero or undefined to state.')).toBeTruthy();
    // The coefficient, educ's effect at 0, stands in for it nowhere.
    expect(screen.queryByText(/^Expected/)).toBeNull();
    const robust = within(screen.getByRole('heading', { name: 'Robustness' }).closest('section') as HTMLElement);
    expect(robust.getByText('The main result can’t be tested,')).toBeTruthy();
    expect(within(robust.getByRole('row', { name: /^Main result/ })).getAllByRole('cell')[1]?.textContent).toBe('can’t be given');
    expect(robust.getByText(/^Main result \(locked\).*: The answer holds a number too large/)).toBeTruthy();
    expect(screen.getByText(/^Exploratory estimands of educ on lwage:/).textContent).toBe('Exploratory estimands of educ on lwage: 2 of 2 significant; about 0.1 expected by chance');
    expect(screen.getByRole('button', { name: 'Export HTML' }).getAttribute('aria-disabled')).toBe('false');
  });

  test('a reading that fails in the engine itself still stops the report, and says so', async () => {
    square = { kind: 'internal', message: 'The engine stopped.' };
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'educsq']), []);
    const Failure = () => <p>{store.useFailure()}</p>;
    render(wrap(threadId, [<views.Report key="report" threadId={threadId} />, <Failure key="failure" />]));
    await screen.findByText(/The engine stopped\./);
    expect(screen.queryByRole('heading', { name: 'Every model estimated' })).toBeNull();
    expect(screen.getByText('The engine stopped.')).toBeTruthy();
  });

  test('an estimand created after a look reads exploratory, naming the result seen', async () => {
    const threadId = await ready();
    await store.actions.lock(threadId, await run(threadId, ['educ', 'exper']), []);
    await store.actions.newEstimand('Does experience raise wages?', hash);
    const second = project().threads[1]?.id ?? '';
    await report(second);
    expect(page()).toContain('Exploratory: set after seeing the result of “Does schooling raise wages?”');
    expect(screen.getByText('2 estimands: 1 planned, 1 exploratory')).toBeTruthy();
    cleanup();
    await store.actions.editEstimand(threadId, { ...(project().threads[0]?.estimand as Thread['estimand']), text: '' });
    await report(second);
    expect(page()).toContain('Exploratory: set after seeing the result of “No question yet”');
  });

  test('the report opens with the project context and the estimand’s expected sign and reading', async () => {
    const threadId = await ready();
    await run(threadId, ['educ', 'exper']);
    await report(threadId);
    expect(screen.getByText('1 estimand: 1 planned, 0 exploratory')).toBeTruthy();
    expect(screen.getByText(new RegExp(`SHA-256 ${hash}`))).toBeTruthy();
    expect(screen.getByText(/causal reading · expected sign positive/)).toBeTruthy();
    expect(screen.getByText(/No model is locked yet/)).toBeTruthy();
  });
});

describe('the Export submenu', () => {
  async function twoRuns() {
    const threadId = await ready();
    const a = await run(threadId, ['educ', 'exper']);
    const b = await run(threadId, ['educ', 'exper', 'tenure'], a);
    await store.actions.lock(threadId, b, []);
    return threadId;
  }

  test('the replication package carries the combined report masked as the app shows it, with the engine’s two scripts', async () => {
    const threadId = await twoRuns();
    await store.actions.newEstimand('Does experience raise wages?', hash);
    expect(await exportAs('package', session(), threadId)).toBe('/tmp/package.zip');
    const [sent] = packaged;
    expect(sent?.projectId).toBe(project().id);
    expect(sent?.analysis).toEqual({ python: '# analysis\n', helper: '# helper\n', stata: '* analysis\n' });
    const report = sent?.report ?? '';
    expect(report).toMatch(/^<!DOCTYPE html>/);
    expect(report).toContain('Does schooling raise wages?');
    expect(report).toContain('Does experience raise wages?');
    for (const secret of shown(2)) expect(report).not.toContain(secret);
    for (const secret of shown(3)) expect(report).toContain(secret);
  });

  test('a package asked for while a change is still being made holds it in its report too', async () => {
    const threadId = await twoRuns();
    const adding = store.actions.newEstimand('Does experience raise wages?', hash);
    await exportAs('package', session(), threadId);
    await adding;
    expect(packaged[0]?.report).toContain('Does experience raise wages?');
  });

  test('this estimand’s report, the combined report and both scripts go through main’s save dialog', async () => {
    const threadId = await twoRuns();
    await store.actions.newEstimand('Does experience raise wages?', hash);
    await exportAs('report', session(), threadId);
    await exportAs('projectReport', session(), threadId);
    await exportAs('python', session(), threadId);
    await exportAs('stata', session(), threadId);
    expect(saved.map(({ name, kind }) => [name, kind])).toEqual([
      ['Does schooling raise wages.html', 'html'],
      ['Does schooling raise wages.html', 'html'],
      ['Does schooling raise wages-.py', 'python'],
      ['Does schooling raise wages-.do', 'stata'],
    ]);
    const lockedAt = project().threads.find((t) => t.id === threadId)?.lockLog.at(-1)?.at ?? '';
    expect(saved[0]?.content).toContain(`Locked at ${dateAndTime(lockedAt)}.`);
    expect(saved[0]?.content).not.toContain('Does experience raise wages?');
    expect(saved[1]?.content).toContain('Does experience raise wages?');
    for (const file of saved.slice(0, 2)) for (const secret of shown(2)) expect(file.content).not.toContain(secret);
    expect(saved[2]).toMatchObject({ content: '# analysis\n', helper: '# helper\n' });
    expect(saved[3]?.content).toBe('* analysis\n');
  });

  test('an estimand with no question yet has a heading of its own in the combined report', async () => {
    const threadId = await ready();
    await store.actions.newEstimand('', hash);
    await exportAs('projectReport', session(), threadId);
    const file = new DOMParser().parseFromString(saved[0]?.content ?? '', 'text/html');
    expect([...file.querySelectorAll('main.display h2')].map((h) => h.textContent)).toEqual(['Does schooling raise wages?', 'No question yet']);
    expect([...file.querySelectorAll('p, h2')].filter((p) => p.textContent === '')).toEqual([]);
  });

  test('this estimand’s report needs an open estimand', async () => {
    await twoRuns();
    expect(await exportAs('report', session(), null)).toBeNull();
    expect(saved).toHaveLength(0);
  });
});
