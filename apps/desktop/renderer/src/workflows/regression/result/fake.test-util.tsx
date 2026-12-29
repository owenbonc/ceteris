// Test support for Result and Robustness: the real store and bridge over a faked engine and main, as Model's tests do.
// Each hidden number is written so its 4-significant-figure form can be searched for in the page.
import { READING } from '@ceteris/contracts/reading.test-util';
import { type Channel, channels, type HelperRequest, type FixedEffectsTerms, type LogEntry, type ModelSpec, type OpenedProject, type Project, type TermRecipe, type TestRequest } from '@ceteris/contracts';
import { render } from '@testing-library/react';
import type { ReactElement } from 'react';
import { vi } from 'vitest';

export const hash = 'a'.repeat(64);
const columns = [
  { name: 'wage', kind: 'numeric' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ3', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 3 } } },
  { name: 'educ', kind: 'numeric' },
  { name: 'exper', kind: 'numeric' },
  { name: 'tenure', kind: 'numeric' },
  { name: 'female', kind: 'binary' },
  { name: 'nr', kind: 'numeric' },
  { name: 'year', kind: 'numeric' },
];

/**
 * What the main model and each alternative estimate for educ: a sign flip without tenure, insignificant without the
 * influential rows. rejects: whether p and HC3's p are under 5 percent, written beside them as the engine decides it.
 */
export function educOf(spec: ModelSpec): { estimate: number; p: number; hc3p: number; rejects: [boolean, boolean] } {
  if (spec.excludeRows) return { estimate: 0.2222, p: 0.4111, hc3p: 0.4222, rejects: [false, false] };
  if (!spec.regressors.includes('tenure')) return { estimate: -0.1234, p: 0.004321, hc3p: 0.002345, rejects: [true, true] };
  if (spec.se === 'HC0') return { estimate: 0.4321, p: 0.01717, hc3p: 0.01818, rejects: [true, true] };
  if (spec.se === 'classical') return { estimate: 0.4321, p: 0.02929, hc3p: state.mainHc3P, rejects: [true, state.mainRejects[1]] };
  if (spec.se === 'HC3') return { estimate: 0.4321, p: state.mainHc3P, hc3p: state.mainHc3P, rejects: [state.mainRejects[1], state.mainRejects[1]] };
  if (spec.se === 'HC2') return { estimate: 0.4321, p: state.hc2P, hc3p: state.mainHc3P, rejects: [state.hc2Rejects, state.mainRejects[1]] };
  return { estimate: 0.4321, p: state.mainP, hc3p: state.mainHc3P, rejects: state.mainRejects };
}

/** The engine's conclusion (rule 10): with the HC3 column it follows HC3, borderline where the two disagree. */
/** educ's SE and interval under each SE type, so each row's own numbers can be told apart. */
const ERRORS: Record<ModelSpec['se'], { se: number; ci: [number, number] }> = {
  classical: { se: 0.0072, ci: [0.3171, 0.5471] },
  HC0: { se: 0.0073, ci: [0.3181, 0.5461] },
  HC1: { se: 0.0074, ci: [0.3123, 0.5123] },
  HC2: { se: 0.0075, ci: [0.3191, 0.5451] },
  HC3: { se: 0.0081, ci: [0.3013, 0.5233] },
  cluster: { se: 0.0091, ci: [0.3001, 0.5641] },
};

const concluded = (small: boolean, [model, hc3]: [boolean, boolean]) =>
  ({ ownSignificant: model, conclusion: small ? { significant: hc3, borderline: model !== hc3 } : { significant: model, borderline: false } });

// The hidden numbers as they show (section 10): estimate, p, interval, R², adjusted R², F and the exact percent change.
export const secrets = ['0.432', '0.032', '0.312', '0.512', '0.6543', '0.6432', '65.43', '54.05'];

/** A 2SLS model's reduced form, which rule 5 hides whole; written so it can be searched for. */
export const REDUCED = { estimate: 0.7171, f: 81.81 };

type NoSes = { own?: string; hc3?: string; classical?: string };
type Column = { se: number; t: number; p: number; ci: number[] };
type Full = Column & { term: string; estimate: number; classicalSe: number; ownSignificant: boolean; conclusion: object; hc3?: Column };
/** A coefficient as the engine sends it when some of its SEs can't be given. */
function without({ se, t, p, ci, ownSignificant, conclusion, classicalSe, hc3, ...kept }: Full, none: NoSes) {
  return {
    ...kept,
    ...(none.own ? { unavailable: none.own } : { se, t, p, ci, ownSignificant }),
    classicalSe: none.classical ? { unavailable: none.classical } : classicalSe,
    ...(hc3 && { hc3: none.hc3 ? { unavailable: none.hc3 } : hc3 }),
    ...(!none.own && !(hc3 && none.hc3) && { conclusion }),
  };
}

export const state = {
  /** The variable of interest, whose numbers are the hidden ones (educOf's). */
  focus: 'educ',
  /** The regressors whose values the engine finds are exactly 0 and 1. */
  zeroOne: ['female'],
  n: 526,
  mainP: 0.03217,
  mainHc3P: 0.03321,
  mainRejects: [true, true] as [boolean, boolean],
  hc2P: 0.03131,
  hc2Rejects: true,
  explanations: 'concise' as 'concise' | 'detailed',
  written: undefined as Project | undefined,
  /** Every entry appended to log.jsonl. */
  log: [] as LogEntry[],
  asked: [] as { type: string; payload: Record<string, unknown> }[],
  /** The engine's influential rows; null: diagnose fails. */
  influential: [7, 9] as number[] | null,
  /** Holds each look's append to the log until it settles, as a slow disk would. */
  looking: Promise.resolve() as Promise<unknown>,
  /** Throws to fail a look's append to the log, as a full disk would. */
  logs: (): void => undefined,
  /** Holds each model's fit until it settles, as a long one would. */
  fitting: (_spec: ModelSpec): Promise<unknown> => Promise.resolve(),
  /** Every file saved. */
  saved: [] as { name: string; content: string }[],
  /** Holds each interpretation helper's answer until it settles, as a busy engine would; a rejection is the engine's. */
  helping: (_helper: HelperRequest): Promise<unknown> => Promise.resolve(),
  /** The engine's answer to a helper, in place of the fake's own. */
  helps: (_helper: HelperRequest, _spec: ModelSpec): object | undefined => undefined,
  /** The variable of interest as the engine finds it to be an extra gap. */
  gap: undefined as { term: string; of: string; at: string } | undefined,
  /** The means the effect at the averages is read at. */
  averages: { educ: 12.56 } as Record<string, number>,
  /** Whether the exact percentage change is beyond what a number holds. */
  percentTooLarge: false,
  /** A model the engine refuses to estimate. */
  refuses: (_spec: ModelSpec) => false,
  /** Why the data can't give educ's SEs under a model, column by column (section 8). */
  noSe: (_spec: ModelSpec): NoSes => ({}),
  /** Why the data can't give any test asked for; null: the engine answers them. */
  noTest: null as string | null,
  /** A 2SLS model's first-stage F of the instruments, its classical one beside it, or why the data can't give it. */
  firstF: 49.53 as number | string,
  /** The units or clusters the engine counts under clustered SEs, and how many identify a test's 0/1 terms. */
  clusters: 545,
  identifyingUnits: null as number | null,
  /** What fixed effects can't hold of an equation on the panel (P2.2); a string: why neither panel estimator can use it, null: no answer. */
  unheld: { neverChange: [], collinear: [] } as FixedEffectsTerms | string | null,
  /** Holds the answer on what fixed effects can't hold until it settles. */
  weighing: Promise.resolve() as Promise<unknown>,
  /** The rows that repeat a unit and period. */
  repeats: 0,
  /** What opening a project file answers. */
  opens: null as OpenedProject | null,
};

const recipeHashOf = (terms: TermRecipe[]) =>
  Array.from(JSON.stringify(terms)).reduce((sum, c) => (sum * 31 + c.charCodeAt(0)) % 2 ** 40, 12).toString(16).padStart(64, 'c');

export function engine(type: string, payload: Record<string, unknown>): unknown {
  state.asked.push({ type, payload });
  switch (type) {
    case 'init':
      return {
        versions: {
          python: '3.14.2',
          pyodide: '314.0.8',
          numpy: '2',
          scipy: '1',
          pandas: '3',
          statsmodels: '0.14.6',
          patsy: '1',
        },
        loadMs: 1,
      };
    case 'loadDataset':
      return { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns };
    case 'applyPipeline':
      return {
        meta: { name: 'wage1.csv', format: 'csv', rows: 526, hash, reading: READING, columns },
        // Each Clean pipeline its own hash, so a run's snapshot and the dataset's current pipeline can differ.
        pipelineHash: (payload.clean as unknown[]).length === 0 ? 'b'.repeat(64) : 'd'.repeat(64),
        // Each set of terms its own hash, as the engine's, so a run keeps the recipes it was estimated with.
        recipeHash: recipeHashOf(payload.terms as TermRecipe[]),
        effects: [],
        warnings: [],
      };
    case 'estimate': {
      const spec = payload.spec as ModelSpec;
      if (state.refuses(spec)) throw new Error('The engine refuses this model.');
      const iv = spec.estimator.kind === '2sls' ? spec.estimator : null;
      const small = payload.smallSample === true && spec.se !== 'cluster' && !iv;
      const educ = educOf(spec);
      const coef = (term: string) =>
        term === state.focus
          ? {
              term,
              estimate: educ.estimate,
              se: ERRORS[spec.se].se,
              classicalSe: 0.0072,
              t: 2.151,
              p: educ.p,
              ci: ERRORS[spec.se].ci,
              ...concluded(small, educ.rejects),
              ...(small && {
                hc3: { se: 0.0081, t: 1.9, p: educ.hc3p, ci: [0.3013, 0.5233] },
              }),
            }
          : {
              term,
              estimate: 0.0268,
              se: 0.0052,
              classicalSe: 0.0051,
              t: 5.154,
              p: 0.0001,
              ci: [0.0166, 0.037],
              ...concluded(small, [true, true]),
              ...(small && {
                hc3: { se: 0.0055, t: 4.9, p: 0.0001, ci: [0.016, 0.038] },
              }),
            };
      const coefs = [...spec.regressors, 'const'].map((term) => without(coef(term), term === state.focus ? state.noSe(spec) : {}));
      const n = state.n - (spec.excludeRows?.length ?? 0);
      if (iv) {
        const stage = (estimate: number) =>
          ['const', ...spec.regressors.filter((term) => term !== iv.endogenous), ...iv.instruments].map((term) => ({ ...without(coef(term), {}), estimate: iv.instruments.includes(term) ? estimate : 0.0444 }));
        const df = [iv.instruments.length, n - coefs.length - iv.instruments.length + 1];
        const F = (stat: number) => ({ stat, p: 0.00001, df, classical: { statistic: 55.41, df, p: 0.00001 } });
        return {
          estimator: '2sls',
          n,
          df: n - coefs.length,
          rowsLost: {},
          coefs,
          binary: [],
          f: { stat: 65.43, p: 0.00001, df: [coefs.length - 1, n - coefs.length], robust: true },
          seType: spec.se,
          ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters: state.clusters }),
          mde: { value: 0.0207, se: 0.0074, unit: 'level' },
          firstStage: {
            coefs: stage(0.2681),
            f: typeof state.firstF === 'number' ? F(state.firstF) : { kind: 'too-few-clusters', unavailable: state.firstF },
            partialR2: 0.2076,
            ...(typeof state.firstF === 'number' && { weak: state.firstF < 10 }),
          },
          reducedForm: { coefs: stage(REDUCED.estimate), f: F(REDUCED.f) },
        };
      }
      const { kind } = spec.estimator;
      return {
        estimator: kind,
        ...(kind !== 'ols' && { panel: { units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0, unitShare: 0.4711 } }),
        n,
        df: n - coefs.length,
        rowsLost: {},
        coefs,
        binary: state.zeroOne.filter((name) => spec.regressors.includes(name) || name in state.averages),
        ...(state.gap && { gap: state.gap }),
        r2: 0.6543,
        ...(kind === 'ols' && { adjR2: 0.6432 }),
        f: {
          stat: 65.43,
          p: 0.00001,
          df: [coefs.length - 1, n - coefs.length],
          robust: true,
        },
        seType: spec.se,
        ...(spec.se === 'cluster' && { clusterBy: spec.clusterBy, clusters: state.clusters }),
        mde: { value: 0.0207, se: 0.0074, unit: 'level' },
      };
    }
    case 'panelShape':
      return { units: 545, rowsPerUnit: [8, 8, 8], noUnit: { count: 0, rows: [] }, periods: { count: 8, balanced: true, repeats: { count: state.repeats, rows: [] }, noTime: { count: 0, rows: [] } } };
    case 'fixedEffectsTerms':
      if (state.unheld === null) throw new Error('The engine stopped.');
      return state.unheld;
    case 'builtFromFocus':
      return { built: [], releasable: [] };
    case 'runTest': {
      const test = payload.test as TestRequest;
      if (test.kind === 'hausman')
        return { test: 'hausman', statistic: 9.96, df: [2, 544], p: 0.00002, reading: 'The fixed and random effects estimates differ.', terms: ['exper', 'tenure'], textbook: { statistic: 28.12, df: 2, p: 0.000003 }, conclusion: { significant: true, borderline: false } };
      return {
        test: test.kind,
        statistic: 3.456,
        p: 0.000548,
        reading: 'The data reject educ = 0.1 at the 5 percent level.',
        terms: ['educ'],
        classical: { statistic: 3.5, df: [522], p: 0.0005 },
        ...((payload.spec as ModelSpec).se === 'cluster' && { identifyingUnits: state.identifyingUnits }),
        conclusion: { significant: true, borderline: false },
      };
    }
    case 'helper': {
      const own = state.helps(payload.helper as HelperRequest, payload.spec as ModelSpec);
      if (own) return own;
      if ((payload.helper as HelperRequest).kind === 'average')
        return {
          kind: 'average',
          form: 'log-level',
          at: state.averages,
          effect: { estimate: -0.2468, se: 0.1963, t: -1.257, p: 0.2109, ci: [-0.6324, 0.1388], ownSignificant: false, conclusion: { significant: false, borderline: false }, exact: { estimate: -21.87, se: 15.34, ci: [-46.87, 14.89] } },
        };
      return {
        kind: 'logs',
        form: 'log-level',
        effect: { estimate: 43.21, se: 0.74, t: 58.4, p: 0.03217, ci: [31.23, 51.23], ownSignificant: true, conclusion: { significant: true, borderline: false } },
        ...(state.percentTooLarge ? { percentTooLarge: true } : { exact: { estimate: 54.05, se: 1.1, ci: [36.6, 66.9] } }),
      };
    }
    case 'diagnose': {
      if (state.influential === null) throw new Error('The engine couldn’t read the influential points.');
      const rows = Array.from({ length: state.n }, (_, i) => i);
      return {
        rows,
        fitted: rows.map(() => 1),
        residuals: rows.map(() => 0),
        leverage: rows.map(() => 0.01),
        cooks: rows.map(() => 0.001),
        studentized: rows.map(() => 0),
        influential: { cutoff: 4 / state.n, rows: state.influential },
        qq: { theoretical: [], sample: [] },
        skewness: 0,
        kurtosis: 3,
        vif: [],
        pairs: [],
      };
    }
    case 'exportPython':
      return { script: '# analysis\n', helper: '# helper\n' };
    default:
      throw new Error(`not implemented: ${type}`);
  }
}

function fakeMain() {
  const answer = (channel: Channel): unknown => {
    switch (channel) {
      case 'settings:get':
        return { explanations: state.explanations, tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
      case 'sidebar:get':
        return { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };
      case 'project:recent':
      case 'project:archived':
      case 'groups:list':
      case 'project:recoverable':
        return [];
      case 'project:open':
        return state.opens;
      case 'app:info':
        return { version: '0.1.0', electron: '1', chrome: '1', node: '1' };
      default:
        return undefined;
    }
  };
  return {
    async invoke(channel: Channel, input?: unknown) {
      const parsed = channels[channel].input.parse(input);
      if (channel === 'project:create' || channel === 'project:write') state.written = (parsed as { project: Project }).project;
      if (channel === 'project:create') state.log.push(...channels['project:create'].input.parse(input).entries);
      if (channel === 'project:appendLog') {
        const { entries } = channels['project:appendLog'].input.parse(input);
        if (entries.some((e) => e.type === 'look')) {
          await state.looking;
          state.logs();
        }
        state.log.push(...entries);
      }
      if (channel === 'file:save') {
        state.saved.push(channels['file:save'].input.parse(input));
        return '/saved';
      }
      return channels[channel].output.parse(answer(channel));
    },
    on: () => () => undefined,
  };
}

/** The bridge over the fake engine, for vi.mock('@ceteris/engine-bridge', ...) in each test file. */
export async function fakeBridge(original: () => Promise<typeof import('@ceteris/engine-bridge')>) {
  const bridge = await original();
  return {
    ...bridge,
    createBridge: (options: Parameters<typeof bridge.createBridge>[0]) =>
      new bridge.Bridge({
        ...options,
        engine: {
          // A failed request rejects, as the worker's does.
          request: (type: string, payload: Record<string, unknown>) => new Promise((resolve) => {
              if (type === 'runTest' && state.noTest) throw new bridge.EngineError({ kind: 'no-test', message: state.noTest });
              if (type === 'fixedEffectsTerms' && typeof state.unheld === 'string') throw new bridge.EngineError({ kind: 'bad-request', message: state.unheld });
              const waited =
                type === 'fixedEffectsTerms' ? state.weighing : type === 'helper' ? state.helping(payload.helper as HelperRequest) : type === 'estimate' ? state.fitting(payload.spec as ModelSpec) : null;
              resolve(waited ? waited.then(() => engine(type, payload)) : engine(type, payload));
            }),
          cancel: () => undefined,
        } as never,
      }),
  };
}

export type Kit = {
  store: typeof import('../../../state');
  TipProvider: typeof import('../../../ui/buttons').TipProvider;
  PlaceContext: typeof import('../../../ui/place').PlaceContext;
};

/** Fresh store and globals for each test. */
export async function setUp(): Promise<Kit> {
  Object.assign(state, {
    focus: 'educ',
    zeroOne: ['female'],
    n: 526,
    mainP: 0.03217,
    mainHc3P: 0.03321,
    mainRejects: [true, true],
    hc2P: 0.03131,
    hc2Rejects: true,
    explanations: 'concise',
    written: undefined,
    log: [],
    asked: [],
    influential: [7, 9],
    looking: Promise.resolve(),
    logs: () => undefined,
    fitting: () => Promise.resolve(),
    saved: [],
    helping: () => Promise.resolve(),
    helps: () => undefined,
    gap: undefined,
    averages: { educ: 12.56 },
    percentTooLarge: false,
    refuses: () => false,
    noSe: () => ({}),
    firstF: 49.53,
    clusters: 545,
    identifyingUnits: null,
    noTest: null,
    unheld: { neverChange: [], collinear: [] },
    weighing: Promise.resolve(),
    repeats: 0,
    opens: null,
  });
  vi.stubGlobal('ceteris', fakeMain());
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  // jsdom has no layout to scroll.
  Element.prototype.scrollIntoView = () => undefined;
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  }));
  vi.resetModules();
  return {
    store: await import('../../../state'),
    TipProvider: (await import('../../../ui/buttons')).TipProvider,
    PlaceContext: (await import('../../../ui/place')).PlaceContext,
  };
}

export const MAIN: ModelSpec = {
  outcome: 'lwage',
  regressors: ['educ', 'exper', 'tenure'],
  estimator: { kind: 'ols' },
  se: 'HC1',
};

/** A project on wage1 with its estimand's page done: lwage on educ, expected +. */
export async function ready({ store }: Kit): Promise<string> {
  await store.actions.start({
    question: 'Does schooling raise wages?',
    dataset: {
      file: { name: 'wage1.csv', format: 'csv', bytes: new Uint8Array([1]) },
    },
    groupId: null,
  });
  const threadId = state.written?.threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: 'Does schooling raise wages?',
    outcome: { column: 'lwage' },
    focus: { column: state.focus },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' },
  });
  return threadId;
}

export function show(kit: Kit, step: string, element: ReactElement) {
  return render(
    <kit.TipProvider>
      <kit.PlaceContext value={`project/estimand/${step}`}>{element}</kit.PlaceContext>
    </kit.TipProvider>,
  );
}

/** Everything the page holds: its text, every attribute value and so every accessible name. */
export function page(): string {
  const parts = [document.body.textContent];
  for (const el of document.body.querySelectorAll('*')) for (const attr of el.attributes) parts.push(attr.value);
  return parts.join('\n');
}
