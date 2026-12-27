import { READING } from '@ceteris/contracts/reading.test-util';
import { termRecipe, type CleanBlock, type ColumnMeta, type ColumnRecipe, type Dataset, type Estimator, type FrameKey, type LogEntry, type Project, type Run, type RunView, type TermRecipe, type TestRequest, type Thread, type VariableRef } from '@ceteris/contracts';
import type { Coef, EstimateResult, Payload, RequestType, Result, RunResults, TestResult } from '@ceteris/contracts/engine';
import { describe, expect, it, vi } from 'vitest';
import { recipesOf } from '@ceteris/project';
import { Bridge } from './bridge';
import { EngineError, type EngineFailure } from './client';

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';
const logOf = (of: string): { kind: 'log'; inputs: [string]; params: Record<string, never> } => ({ kind: 'log', inputs: [of], params: {} });

// Wooldridge Example 7.6's marital dummies, with married women's dummy under a name a later snapshot can change.
const marital = (marrfem: string): TermRecipe => ({
  id: '8',
  name: 'marital',
  kind: 'dummies',
  inputs: ['female', 'married'],
  params: {
    dummies: [
      { id: 'mm', name: 'marrmale', values: [0, 1] },
      { id: 'mf', name: marrfem, values: [1, 1] },
      { id: 'sf', name: 'singfem', values: [1, 0] },
    ],
    base: [0, 0],
  },
});

// WAGE1-like terms built from the focus educ: a power, a log, a rescale of the power, an interaction, an interaction
// with a built term, and dummies from a built term, listed before the terms they use so the order can't matter.
// exper's square and the marital dummies are not built from educ.
const recipes: TermRecipe[] = [
  { id: '3', name: 'educsq100', kind: 'rescale', inputs: ['educsq'], params: { factor: 0.01 } },
  {
    id: '6',
    name: 'college',
    kind: 'dummies',
    inputs: ['educsq'],
    params: { dummies: [{ id: 'c16', name: 'college16', values: [256] }], base: [144] },
  },
  { id: '5', name: 'leduc_exper', kind: 'interaction', inputs: ['leduc', 'exper'], params: {} },
  { id: '1', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } },
  { id: '2', name: 'leduc', kind: 'log', inputs: ['educ'], params: { dropNonPositive: true } },
  { id: '4', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} },
  { id: '7', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } },
  marital('marrfem'),
];
// The same recipes with educ's square made a cube: a recipe the runs read changed.
const cubed = recipes.map((r): TermRecipe => (r.kind === 'power' && r.id === '1' ? { ...r, params: { power: 3 } } : r));
const builtFromEduc = ['educ', 'educsq', 'leduc', 'educsq100', 'educ_female', 'leduc_exper', 'college16'];
const others = ['female', 'exper', 'expersq', 'marrfem'];
const fromSchooling = (list: TermRecipe[]) =>
  termRecipe.array().parse(list.map((r) => ({ ...r, inputs: r.inputs.map((input) => (input === 'educ' ? 'schooling' : input)) })));
// The same recipes after a Rename block made educ schooling.
const schoolingRecipes = fromSchooling(recipes);
const toSchooling: CleanBlock = { id: 'b1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } };
const dropMissing: CleanBlock = { id: 'b2', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } };

type SpecChange = { outcome?: string; regressors?: string[]; excludeRows?: number[]; estimator?: Estimator } & ({ se?: 'classical' | 'HC1' | 'HC3' } | { se: 'cluster'; clusterBy: string });
const makeRun = (id: string, { spec, ...change }: Partial<Omit<Run, 'spec'>> & { spec?: SpecChange } = {}): Run => ({
  id,
  threadId: 't1',
  createdAt: at,
  spec: { outcome: 'lwage', regressors: [...builtFromEduc, ...others], estimator: { kind: 'ols' }, se: 'HC1', ...spec },
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  panel: null,
  columnRecipes: {},
  tests: [],
  ...change,
});

type ProjectChange = {
  focus?: VariableRef | null;
  smallSample?: boolean;
  pipelines?: Project['pipelines'];
  recipes?: Project['recipes'];
  terms?: TermRecipe[];
  columns?: ColumnMeta[];
  recipeHistory?: Dataset['recipeHistory'];
};
/** A project holding the runs, with two estimands on educ (t1, t2); pipelines b, d (rename), g and recipes c, e (cubed), f. */
function makeProject(runs: Run[], { focus = { column: 'educ' }, smallSample = true, ...change }: ProjectChange = {}): Project {
  const thread = (id: string): Thread => ({
    id,
    dataset: hash('a'),
    estimand: { text: 'What is the effect of education on wages?', outcome: { column: 'lwage' }, focus, unit: 'person', reading: 'causal', expected: null },
    smallSample,
    lockedRunId: null,
    reached: [],
    lockLog: [],
    cards: [],
    robustness: {},
    released: [],
  });
  return {
    id: 'p1',
    name: 'Returns to education',
    createdAt: at,
    track: 'data-first',
    workflow: 'regression',
    datasets: [{ meta: { name: 'WAGE1', format: 'sample', rows: 526, hash: hash('a'), reading: READING, columns: change.columns ?? [] }, clean: [], terms: change.terms ?? recipes, overlap: [], recipeHistory: change.recipeHistory ?? [], panel: null }],
    pipelines: change.pipelines ?? { [hash('b')]: [], [hash('d')]: [toSchooling], [hash('g')]: [dropMissing] },
    recipes: change.recipes ?? { [hash('c')]: recipes, [hash('e')]: cubed, [hash('f')]: schoolingRecipes },
    threads: [thread('t1'), thread('t2')],
    reached: {},
    // Asked for with the recipes the columns have; a test changes the dataset's to name them again since.
    runs: runs.map((run) => ({ ...run, columnRecipes: recipesOf(change.columns ?? []) })),
  };
}

// Numbers rule 5 may hide sit at 1000 and up; standard errors and other terms' numbers stay below, so a walk over a
// view finds any hidden number that got through.
const secretTerms = new Set([...builtFromEduc, 'schooling', 'sales', 'lsales', 'lsales_roe', 'lsalessq', 'revenue', 'lrevenue', 'lrevenue_roe', 'age', 'agesq', 'agebin', 'binsq']);
let serial = 1000;
const secret = () => serial++ + 0.5;
const coefWith = (term: string, i: number, n: () => number): Coef => {
  return {
    term,
    estimate: n(),
    se: 0.01 * (i + 1),
    classicalSe: 0.02 * (i + 1),
    t: n(),
    p: n(),
    ci: [n(), n()],
    hc3: { se: 0.03 * (i + 1), t: n(), p: n(), ci: [n(), n()] },
    ownSignificant: true,
    conclusion: { significant: true, borderline: false },
  };
};
const shownCoef = (term: string, i: number) => coefWith(term, i, () => i + 0.5);
const secretCoef = (term: string, i: number) => coefWith(term, i, secret);
const coef = (term: string, i: number) => (secretTerms.has(term) ? secretCoef : shownCoef)(term, i);
/** A combination of coefficients as the engine answers it: even its SE is hidden before the look, with its own t, p and conclusion. */
const combination = () => ({ estimate: secret(), se: secret(), t: secret(), p: secret(), ci: [secret(), secret()] as [number, number], ownSignificant: true, conclusion: { significant: true, borderline: false } });
const testResult = (test: TestResult['test'], terms?: string[]): Result<'runTest'> => ({
  test,
  statistic: secret(),
  p: secret(),
  reading: `reading ${String(secret())}`,
  ...(terms && { terms }),
  oneSidedP: secret(),
  classical: { statistic: secret(), df: [2, 520], p: secret() },
  hc3: { statistic: secret(), df: [2, 520], p: secret(), oneSidedP: secret() },
  conclusion: { significant: true, borderline: false },
});

/**
 * built: the columns the data show are built from others in a run's frame, each with its inputs, under its names
 * there. The fake answers one step from the focus it is sent, so depth comes from the bridge asking again; it calls
 * every one releasable and leaves out those released.
 */
type NoF = Extract<EstimateResult['f'], { unavailable: string }>;
/** Why the fake refuses a test or a helper, or null when it answers it. */
type Refuse = (payload: Payload<'runTest'> | Payload<'helper'>) => EngineFailure | null;
function fakeEngine(built: Record<string, string[]>, noF?: NoF, refuse: Refuse = () => null) {
  const calls: RequestType[] = [];
  const focuses: string[] = [];
  const hiddenSets: string[][] = [];
  const releases: string[][] = [];
  const hiddenFrames: FrameKey[] = [];
  const helperRecipes: Record<string, ColumnRecipe>[] = [];
  const estimateRecipes: Record<string, ColumnRecipe>[] = [];
  const testRecipes: Record<string, ColumnRecipe>[] = [];
  const recordedRecipes: Payload<'estimate'>['recorded'][] = [];
  const gates = new Map<RequestType, Promise<undefined>>();
  const handlers: { [T in RequestType]?: (payload: Payload<T>) => Result<T> } = {
    builtFromFocus: ({ key, focus, released }) => {
      hiddenFrames.push(key);
      hiddenSets.push(focus);
      releases.push(released);
      const found = Object.entries(built).flatMap(([name, inputs]) => (!focus.includes(name) && inputs.some((input) => focus.includes(input)) ? [name] : []));
      return { built: found.filter((name) => !released.includes(name)), releasable: found };
    },
    estimate: ({ spec, focus, smallSample, recipes, recorded }): EstimateResult => {
      const { estimator } = spec;
      const instruments = estimator.kind === '2sls' ? estimator.instruments : null;
      const onInstruments = instruments && ['const', ...spec.regressors.filter((term) => estimator.kind !== '2sls' || term !== estimator.endogenous), ...instruments];
      focuses.push(focus);
      estimateRecipes.push(recipes);
      recordedRecipes.push(recorded);
      return {
        estimator: spec.estimator.kind,
        n: 200,
        df: 200 - spec.regressors.length - 1,
        rowsLost: { educ: 3, college16: 4 },
        coefs: ['const', ...spec.regressors].map(coef),
        binary: [],
        ...(focus === 'educ_female' && { gap: { term: 'educ_female', of: 'female', at: 'educ' } }),
        ...(!instruments && { r2: secret() }),
        ...(spec.estimator.kind === 'ols' && { adjR2: secret() }),
        f: noF ?? { stat: secret(), p: secret(), df: [2, 520], robust: true, classical: { statistic: secret(), df: [2, 520], p: secret() }, hc3: { statistic: secret(), df: [2, 520], p: secret() } },
        seType: spec.se,
        ...(onInstruments && {
          firstStage: { coefs: onInstruments.map(shownCoef), f: { stat: 55.4, p: 0.001, df: [2, 423], classical: { statistic: 55.4, df: [2, 423], p: 0.001 } }, partialR2: 0.2, weak: false },
          reducedForm: { coefs: onInstruments.map(secretCoef), f: { stat: secret(), p: secret(), df: [2, 423], classical: { statistic: secret(), df: [2, 520], p: secret() } } },
        }),
        ...((spec.estimator.kind === 'fe' || spec.estimator.kind === 're') && {
          panel: {
            units: 25,
            rowsPerUnit: [7, 8, 9],
            belowMost: 12,
            singletons: 1,
            unitShare: secret(),
            ...(spec.estimator.kind === 'fe' ? { absorbed: 24 } : { r2: { within: secret(), between: secret(), overall: secret() } }),
          },
        }),
        // Marks which small-sample setting the result was estimated under.
        mde: { value: smallSample ? 0.0123 : 0.0456, se: 0.0074, unit: 'percent', at: { educ: 12.56 } },
      };
    },
    runTest: (payload) => {
      const { test, smallSample } = payload;
      testRecipes.push(payload.recipes);
      const refusal = refuse(payload);
      if (refusal) throw new EngineError(refusal);
      const { hc3, ...result } = testResult(test.kind, test.kind === 'joint' ? test.terms : undefined);
      if (test.kind === 'hausman') return { ...result, df: [3, 544], textbook: { statistic: secret(), df: 3, p: secret() } };
      return smallSample ? { ...result, hc3 } : result;
    },
    helper: (payload) => {
      helperRecipes.push(payload.recipes);
      const refusal = refuse(payload);
      if (refusal) throw new EngineError(refusal);
      if (payload.helper.kind === 'gap') return { kind: 'gap', of: 'female', at: 'educ', effect: combination() };
      if (payload.helper.kind === 'logs') return { kind: 'logs', form: 'log-level', effect: combination(), percentTooLarge: true };
      if (payload.helper.kind === 'average') return { kind: 'average', form: 'level', at: { exper: 17.02 }, effect: combination() };
      if (payload.helper.kind === 'interaction') {
        const effect = (at: number) => ({ at, ...combination(), exact: { estimate: secret(), se: secret(), ci: [secret(), secret()] as [number, number] } });
        return { kind: 'interaction', form: 'log-level', effects: [effect(0), effect(1)] };
      }
      return {
        kind: 'quadratic',
        form: 'log-level',
        at: 12.56,
        marginal: { ...combination(), exact: { estimate: secret(), se: secret(), ci: [secret(), secret()] } },
        turningPoint: { estimate: secret(), se: 0.6, ci: [secret(), secret()] },
        sharePast: 0.25,
      };
    },
  };
  return {
    calls,
    focuses,
    hiddenSets,
    hiddenFrames,
    releases,
    helperRecipes,
    estimateRecipes,
    testRecipes,
    recordedRecipes,
    /** Holds the next answers of this type until the returned function is called. */
    gate(type: RequestType): () => void {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      gates.set(type, promise);
      return () => {
        gates.delete(type);
        resolve(undefined);
      };
    },
    cancel: () => undefined,
    async request<T extends RequestType>(type: T, payload: Payload<T>): Promise<Result<T>> {
      calls.push(type);
      await gates.get(type);
      const handler = handlers[type];
      if (!handler) throw new Error(`no ${type}`);
      return handler(payload);
    },
  };
}

function setup({
  record = () => Promise.resolve(),
  built = {},
  noF,
  refuse,
}: { record?: () => Promise<void>; built?: Record<string, string[]>; noF?: NoF; refuse?: Refuse } = {}) {
  const engine = fakeEngine(built, noF, refuse);
  const records: [string, RunResults][] = [];
  const bridge = new Bridge({
    engine,
    record: async (runId, results) => {
      await record();
      records.push([runId, results]);
    },
    now: () => at,
  });
  return { bridge, engine, records };
}
const logged = () => Promise.resolve();

/** Every number anywhere in a view, however deep. */
function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (typeof value === 'string') return [...value.matchAll(/\d+\.\d+/g)].map((m) => Number(m[0]));
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
  return [];
}
const leaks = (view: unknown) => numbersIn(view).filter((n) => n >= 1000);
const states = (view: { coefs: { term: string; state: string }[] }) => Object.fromEntries(view.coefs.map((c) => [c.term, c.state]));

const joint = (terms: string[]): TestRequest => ({ kind: 'joint', terms });
const nested = (against: Run): TestRequest => ({
  kind: 'nested',
  against: { runId: against.id, spec: against.spec, pipelineHash: against.pipelineHash, recipeHash: against.recipeHash },
});

describe('the bridge before a run is revealed', () => {
  it('shows no hidden number anywhere: estimates, t, p, CI, R², F, tests and helpers on the focus', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    const views = [
      await bridge.estimate(project, 'A'),
      await bridge.test(project, 'A', joint(['educ', 'exper'])),
      await bridge.test(project, 'A', { kind: 'linear', combination: [{ term: 'educsq100', weight: 1 }], value: 0, direction: '+' }),
      await bridge.test(project, 'A', {
        kind: 'restrictions',
        restrictions: [{ combination: [{ term: 'leduc_exper', weight: 1 }], value: 0 }],
      }),
      await bridge.helper(project, 'A', { kind: 'quadratic', term: 'educ', square: 'educsq' }),
      await bridge.helper(project, 'A', { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] }),
      await bridge.helper(project, 'A', { kind: 'average', term: 'educ' }),
    ];
    expect(views.flatMap(leaks)).toEqual([]);
  });

  it('shows the focus and every term built from it only as standard errors, and every other term in full', async () => {
    const { bridge, engine } = setup();
    const view = await bridge.estimate(makeProject([makeRun('A')]), 'A');
    for (const term of builtFromEduc) expect(states(view)[term]).toBe('hidden');
    for (const term of ['const', ...others]) expect(states(view)[term]).toBe('shown');
    expect(view.coefs.find((c) => c.term === 'educ')).toEqual({ state: 'hidden', term: 'educ', se: 0.02, classicalSe: 0.04, hc3: { se: 0.06 } });
    expect(view.fit).toEqual({ state: 'hidden' });
    // A built dummy's rows count under the column its set was built from, before the look and after it (5.2).
    const rowsLost = { educ: 3, educsq: 4 };
    expect((await bridge.reveal('A', () => Promise.resolve())).rowsLost).toEqual(rowsLost);
    expect(view).toMatchObject({ visibility: 'hidden', n: 200, mde: { value: 0.0123, se: 0.0074, unit: 'percent', at: { educ: 12.56 } }, rowsLost });
    expect(engine.focuses).toEqual(['educ']);
  });

  it('shows diagnostics and tests on other terms, and withholds tests that include a term built from the focus', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    expect((await bridge.test(project, 'A', { kind: 'reset' })).state).toBe('shown');
    expect((await bridge.test(project, 'A', joint(['exper', 'expersq']))).state).toBe('shown');
    expect(await bridge.test(project, 'A', joint(['expersq', 'educ_female']))).toEqual({ state: 'withheld', test: 'joint', terms: ['expersq', 'educ_female'] });
    expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'exper', square: 'expersq' })).state).toBe('shown');
    expect((await bridge.helper(project, 'A', { kind: 'logs', term: 'leduc' })).state).toBe('withheld');
  });

  it('withholds a test of several restrictions whichever of them names a hidden term', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    const on = (...terms: string[]): TestRequest => ({ kind: 'restrictions', restrictions: terms.map((term) => ({ combination: [{ term, weight: 1 }], value: 0 })) });
    expect(await bridge.test(project, 'A', on('exper', 'educsq'))).toEqual({ state: 'withheld', test: 'restrictions', terms: ['exper', 'educsq'] });
    expect((await bridge.test(project, 'A', { kind: 'restrictions', restrictions: [{ combination: [{ term: 'exper', weight: 1 }, { term: 'educ', weight: -1 }], value: 0 }] })).state).toBe('withheld');
    expect((await bridge.test(project, 'A', on('exper', 'expersq'))).state).toBe('shown');
  });

  it('withholds a helper whichever of its variables is hidden: an interaction read from the control’s side, a square alone', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    const interaction = (term: string, by: string, product: string) => bridge.helper(project, 'A', { kind: 'interaction', term, by, interaction: product });
    expect(await interaction('female', 'educ', 'educ_female')).toEqual({ state: 'withheld', kind: 'interaction', terms: ['female', 'educ', 'educ_female'] });
    // Each of the three alone keeps it back.
    expect((await interaction('female', 'exper', 'educ_female')).state).toBe('withheld');
    expect((await interaction('female', 'educ', 'marrfem')).state).toBe('withheld');
    expect((await interaction('female', 'exper', 'marrfem')).state).toBe('shown');
    expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'exper', square: 'educsq' })).state).toBe('withheld');
  });

  it('asks what the data show is built from the focus on the run’s own frame, never the file’s or another run’s', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A', { pipelineHash: hash('g') }), makeRun('B', { recipeHash: hash('e') })]);
    await bridge.estimate(project, 'A');
    await bridge.estimate(project, 'B');
    expect(engine.hiddenFrames).toEqual([
      { dataset: hash('a'), pipeline: hash('g'), recipes: hash('c') },
      { dataset: hash('a'), pipeline: hash('b'), recipes: hash('e') },
    ]);
  });

  it('withholds the effect at the averages with its SE, t, p and conclusion, a control’s too where a hidden term is in the model, and gives them at the look', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    for (const term of ['educ', 'exper']) {
      const view = await bridge.helper(project, 'A', { kind: 'average', term });
      expect(view).toEqual({ state: 'withheld', kind: 'average', terms: [...builtFromEduc, ...others].filter((t) => project.runs[0]?.spec.regressors.includes(t)) });
    }
    await bridge.reveal('A', logged);
    const view = await bridge.helper(project, 'A', { kind: 'average', term: 'educ' });
    expect(view).toMatchObject({ state: 'shown', effect: { conclusion: { significant: true } } });
    expect(leaks(view)).toHaveLength(6);
  });

  it('says before the look that the focus reads as an extra gap, and withholds the gap itself (P2.1)', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')], { focus: { term: '4' } });
    expect((await bridge.estimate(project, 'A')).gap).toEqual({ term: 'educ_female', of: 'female', at: 'educ' });
    expect(await bridge.helper(project, 'A', { kind: 'gap', term: 'educ_female' })).toEqual({ state: 'withheld', kind: 'gap', terms: ['educ_female'] });
  });

  it('withholds that a log reading’s percentage is too large, which would say the hidden result is huge (P2.1)', async () => {
    const { bridge } = setup();
    expect(await bridge.helper(makeProject([makeRun('A')]), 'A', { kind: 'logs', term: 'leduc' })).toEqual({ state: 'withheld', kind: 'logs', terms: ['leduc'] });
  });

  it('withholds a nested test whose runs differ by a term built from the focus, whichever run it is asked on', async () => {
    const { bridge } = setup();
    const full = makeRun('A');
    const smaller = makeRun('S', { spec: { regressors: [...builtFromEduc.filter((t) => t !== 'educsq100'), ...others] } });
    const withoutControl = makeRun('W', { spec: { regressors: [...builtFromEduc, 'female', 'exper', 'expersq'] } });
    const project = makeProject([full, smaller, withoutControl]);
    expect((await bridge.test(project, 'A', nested(smaller))).state).toBe('withheld');
    expect((await bridge.test(project, 'S', nested(full))).state).toBe('withheld');
    expect((await bridge.test(project, 'A', nested(withoutControl))).state).toBe('shown');
    expect((await bridge.test(project, 'W', nested(full))).state).toBe('shown');
  });

  it('refuses to hand out a masked request unmasked', async () => {
    const { bridge, engine } = setup();
    // @ts-expect-error estimate is not an open request
    await expect(bridge.request('estimate', {})).rejects.toThrow('mask');
    expect(engine.calls).toEqual([]);
  });
});

describe('a fixed or random effects model (P2.2)', () => {
  const byUnit = { se: 'cluster', clusterBy: 'nr' } as const;
  const fe = (id: string) => makeRun(id, { spec: { estimator: { kind: 'fe', unit: 'nr' }, ...byUnit } });
  const re = (id: string) => makeRun(id, { spec: { estimator: { kind: 're', unit: 'nr' }, ...byUnit } });
  const counts = { units: 25, rowsPerUnit: [7, 8, 9], belowMost: 12, singletons: 1 };

  it.each([
    ['fixed', fe, { ...counts, absorbed: 24 }],
    ['random', re, counts],
  ])('shows a hidden %s effects run’s estimator and counts, and no R² or unit share', async (_, run, panel) => {
    const { bridge } = setup();
    const view = await bridge.estimate(makeProject([run('A')]), 'A');
    expect(leaks(view)).toEqual([]);
    expect(view).toMatchObject({ visibility: 'hidden', estimator: run('A').spec.estimator.kind });
    expect(view.fit).toEqual({ state: 'hidden' });
    expect(view.panel).toEqual(panel);
  });

  it.each([
    ['fixed', fe],
    ['random', re],
  ])('shows a %s effects run’s R² and unit share, and still no F, where a looked-at run already gave them', async (_, run) => {
    const { bridge, engine } = setup();
    const project = makeProject([run('A'), run('B')]);
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const { fit, panel } = await bridge.estimate(project, 'B');
    if (fit.state !== 'estimate') throw new Error(`fit is ${fit.state}`);
    expect(fit.r2).toBeGreaterThan(1000);
    expect(fit.panel?.unitShare).toBeGreaterThan(1000);
    expect(numbersIn(fit.panel?.r2)).toHaveLength(run === re ? 3 : 0);
    expect(fit).not.toHaveProperty('f');
    expect(panel).toMatchObject(counts);
    expect(engine.calls).not.toContain('runTest');
  });

  it('starts every estimator’s run hidden, after a look at another’s on the same equation (rule 5, P2-3)', async () => {
    const ols = (id: string) => makeRun(id, { spec: byUnit });
    for (const [seen, next] of [
      [ols('A'), fe('B')],
      [fe('A'), re('B')],
      [re('A'), fe('B')],
      [fe('A'), ols('B')],
    ] as const) {
      const { bridge } = setup();
      const project = makeProject([seen, next]);
      await bridge.estimate(project, 'A');
      await bridge.reveal('A', logged);
      const view = await bridge.estimate(project, 'B');
      expect(view.visibility).toBe('hidden');
      expect(leaks(view)).toEqual([]);
      expect(leaks(await bridge.test(project, 'B', joint(['educ'])))).toEqual([]);
      expect((await bridge.reveal('B', logged)).visibility).toBe('revealed');
    }
  });

  it('hides a fixed effects run beside every other estimator’s looked-at run, reopened from the log', async () => {
    const runs = [makeRun('A', { spec: byUnit }), re('B'), fe('C')];
    const { bridge } = setup();
    const project = makeProject(runs);
    bridge.open(project, ['A', 'B'].map((runId) => ({ type: 'look', at, runId, threadId: 't1' })));
    expect(leaks(await bridge.estimate(project, 'C'))).toEqual([]);
  });

  it('hands over every fit number a panel model reports through reveal, beside its counts', async () => {
    const { bridge, records } = setup();
    const project = makeProject([fe('A'), re('B')]);
    await bridge.estimate(project, 'A');
    await bridge.estimate(project, 'B');
    for (const [i, id] of ['A', 'B'].entries()) {
      const full = records[i]?.[1].result;
      const { fit, panel } = await bridge.reveal(id, logged);
      const { r2, unitShare, ...shown } = full?.panel ?? {};
      expect(fit).toEqual({ state: 'shown', r2: full?.r2, f: full?.f, panel: { ...(r2 && { r2 }), unitShare } });
      expect(panel).toEqual(shown);
    }
  });

  it('shows the Hausman test in full before the look: it has no sign and no coefficient (rule 5)', async () => {
    const { bridge } = setup();
    const project = makeProject([fe('A')]);
    const view = await bridge.test(project, 'A', { kind: 'hausman' });
    expect(view).toMatchObject({ state: 'shown', test: 'hausman', df: [3, 544], textbook: { df: 3 } });
    // The robust F and its p, the textbook statistic and its p.
    if (view.state !== 'shown' || 'unavailable' in view || !view.textbook || !('statistic' in view.textbook)) throw new Error('withheld');
    for (const x of [view.statistic, view.p, view.textbook.statistic, view.textbook.p]) expect(x).toBeGreaterThan(1000);
    expect((await bridge.test(project, 'A', joint(['educ']))).state).toBe('withheld');
  });
});

describe('a 2SLS model (P2.3)', () => {
  const iv = (id: string, change: SpecChange = {}) =>
    makeRun(id, { spec: { regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc', 'fatheduc'] }, ...change } });
  const terms = ['const', 'exper', 'motheduc', 'fatheduc'];

  it('shows the first stage before the look, and that there is a reduced form only through reveal, its F included (rule 5, P2-16)', async () => {
    const { bridge, records } = setup();
    const project = makeProject([iv('A')]);
    const view = await bridge.estimate(project, 'A');
    expect(leaks(view)).toEqual([]);
    expect(view).toMatchObject({ visibility: 'hidden', estimator: '2sls', fit: { state: 'hidden' } });
    expect(states(view)).toEqual({ const: 'shown', educ: 'hidden', exper: 'shown' });
    const full = records[0]?.[1].result;
    expect(view.firstStage).toEqual(full?.firstStage);
    expect(view.firstStage?.coefs.map((c) => c.term)).toEqual(terms);
    expect(view).not.toHaveProperty('reducedForm');

    const shown = await bridge.reveal('A', logged);
    expect(shown.reducedForm).toEqual(full?.reducedForm);
    expect(shown.reducedForm?.coefs.map((c) => c.term)).toEqual(terms);
    expect(shown.fit).toEqual({ state: 'shown', f: full?.f });
  });

  it('keeps the reduced form back where only the estimate shows, after a look under another SE type, and from a run with other instruments', async () => {
    const { bridge } = setup();
    const project = makeProject([iv('A'), iv('B', { se: 'classical' }), iv('C', { estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] } })]);
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const sameModel = await bridge.estimate(project, 'B');
    expect(sameModel.visibility).toBe('estimate');
    expect(sameModel.firstStage).toBeDefined();
    expect(sameModel).not.toHaveProperty('reducedForm');
    const fewer = await bridge.estimate(project, 'C');
    expect(fewer.visibility).toBe('hidden');
    expect(leaks(fewer)).toEqual([]);
    expect(leaks(await bridge.test(project, 'C', joint(['educ'])))).toEqual([]);
  });

  it('shows both tests of the instruments before the look: they have no sign and name no coefficient', async () => {
    const { bridge } = setup();
    const project = makeProject([iv('A')]);
    for (const kind of ['overid', 'endogeneity'] as const) expect(await bridge.test(project, 'A', { kind })).toMatchObject({ state: 'shown', test: kind });
  });

  it('sends the engine every recipe the loaded columns have or had, under the run’s names, with a 2SLS model alone', async () => {
    const { bridge, engine } = setup();
    const toPay: CleanBlock = { id: 'b9', enabled: true, kind: 'rename', params: { from: 'wage', to: 'pay' } };
    const project = makeProject([iv('A', {}), makeRun('B')].map((run) => ({ ...run, pipelineHash: hash('h') })), {
      columns: [{ name: 'lwage', kind: 'log', recipe: logOf('wage') }, { name: 'hours', kind: 'numeric' }],
      recipeHistory: [{ column: 'hours', recipe: { kind: 'other', inputs: ['wage', 'tenure'], params: {} } }],
      pipelines: { [hash('h')]: [toPay] },
    });
    await bridge.estimate(project, 'A');
    await bridge.estimate(project, 'B');
    expect(engine.recordedRecipes).toEqual([[{ name: 'lwage', inputs: ['pay'] }, { name: 'hours', inputs: ['pay', 'tenure'] }], undefined]);
  });

  it('asks for the instruments to be judged, again once a recipe is recorded, until the look and never after it, so one recorded later takes back nothing seen (rule 5)', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([iv('A'), iv('B', { regressors: ['educ'] })]);
    const later = { ...project, datasets: project.datasets.map((d) => ({ ...d, meta: { ...d.meta, columns: [{ name: 'motheduc', kind: 'numeric' as const, recipe: { kind: 'other' as const, inputs: ['educ'], params: {} } }] } })) };
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    await bridge.estimate(project, 'B');
    await bridge.estimate(project, 'B');
    await bridge.estimate(later, 'A');
    await bridge.estimate(later, 'B');
    expect(engine.recordedRecipes).toEqual([[], [], [{ name: 'motheduc', inputs: ['educ'] }]]);
    bridge.open({ ...later, runs: later.runs.map((r) => ({ ...r, lookedAt: at })) }, []);
    await bridge.estimate(later, 'B');
    expect(engine.recordedRecipes.at(-1)).toBeNull();
  });
});

describe('a rename', () => {
  it('keeps the focus masked under its new name, in runs before and after a Rename block', async () => {
    const { bridge, engine } = setup();
    const before = makeRun('A');
    const after = makeRun('B', { pipelineHash: hash('d'), recipeHash: hash('f'), spec: { regressors: ['schooling', ...builtFromEduc.slice(1), ...others] } });
    const project = makeProject([before, after]);
    const beforeView = await bridge.estimate(project, 'A');
    const afterView = await bridge.estimate(project, 'B');
    expect(engine.focuses).toEqual(['educ', 'schooling']);
    expect([beforeView, afterView].flatMap(leaks)).toEqual([]);
    expect(states(afterView)).toMatchObject({ schooling: 'hidden', educsq: 'hidden', college16: 'hidden', exper: 'shown' });
  });

  it('keeps a built focus and the terms built from it masked when the term is renamed', async () => {
    const { bridge } = setup();
    const renamed = recipes.map((r) => (r.id === '4' ? { ...r, name: 'educ_x_female' } : r));
    const squared: TermRecipe = { id: '9', name: 'educ_x_female_sq', kind: 'power', inputs: ['educ_x_female'], params: { power: 2 } };
    const project = makeProject(
      [
        makeRun('A', { spec: { regressors: ['educ', 'educ_female', ...others] } }),
        makeRun('B', { recipeHash: hash('e'), spec: { regressors: ['educ', 'educ_x_female', 'educ_x_female_sq', ...others] } }),
      ],
      { focus: { term: '4' }, recipes: { [hash('c')]: recipes, [hash('e')]: [...renamed, squared] } },
    );
    expect(states(await bridge.estimate(project, 'A'))).toMatchObject({ educ_female: 'hidden', educ: 'shown' });
    expect(states(await bridge.estimate(project, 'B'))).toMatchObject({ educ_x_female: 'hidden', educ_x_female_sq: 'hidden', educ: 'shown' });
  });

  it('keeps a run’s focus hidden under its own name after a Rename of it, or a swap with a control, since the run', async () => {
    const run = makeRun('A', { spec: { regressors: ['educ', 'exper'] } });
    const renames = (...pairs: [string, string][]): CleanBlock[] => pairs.map(([from, to], i) => ({ id: `r${String(i)}`, enabled: true, kind: 'rename', params: { from, to } }));
    const columns = ['lwage', 'educ', 'exper'].map((name): ColumnMeta => ({ name, kind: 'numeric' }));
    for (const clean of [renames(['educ', 'schooling']), renames(['educ', 'tmp'], ['exper', 'educ'], ['tmp', 'exper'])]) {
      const { bridge, engine } = setup();
      const base = makeProject([run], { columns, terms: [] });
      const project = { ...base, datasets: base.datasets.map((d) => ({ ...d, clean })) };
      const view = await bridge.estimate(project, 'A');
      expect(engine.focuses).toEqual(['educ']);
      expect(leaks(view)).toEqual([]);
      expect(states(view)).toEqual({ const: 'shown', educ: 'hidden', exper: 'shown' });
      expect((await bridge.test(project, 'A', joint(['educ']))).state).toBe('withheld');
      expect((await bridge.test(project, 'A', joint(['exper']))).state).toBe('shown');
    }
  });

  it('masks by the run’s own snapshots, whatever the dataset’s current recipes say', async () => {
    const { bridge } = setup();
    const current = fromSchooling(recipes.filter((r) => r.id !== '1'));
    const view = await bridge.estimate(makeProject([makeRun('A')], { terms: current }), 'A');
    for (const term of builtFromEduc) expect(states(view)[term]).toBe('hidden');
  });
});

describe('a focus that is one dummy of a set', () => {
  const focus: VariableRef = { term: '8', dummy: 'mf' };
  const interacted = (name: string): TermRecipe => ({ id: '9', name: 'marrfem_exper', kind: 'interaction', inputs: [name, 'exper'], params: {} });
  const regressors = (name: string) => ['marrmale', name, 'singfem', 'marrfem_exper', 'educ', 'exper'];

  it('hides that dummy and the terms built from it, shows the set’s other dummies, and withholds a joint test over the set', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A', { spec: { regressors: regressors('marrfem') } })], {
      focus,
      recipes: { [hash('c')]: [...recipes, interacted('marrfem')] },
    });
    const view = await bridge.estimate(project, 'A');
    expect(engine.focuses).toEqual(['marrfem']);
    expect(states(view)).toMatchObject({ marrfem: 'hidden', marrfem_exper: 'hidden', marrmale: 'shown', singfem: 'shown', educ: 'shown' });
    expect((await bridge.test(project, 'A', joint(['marrmale', 'marrfem', 'singfem']))).state).toBe('withheld');
    expect((await bridge.test(project, 'A', joint(['marrmale', 'singfem']))).state).toBe('shown');
  });

  it('keeps hiding the same dummy after a later recipe snapshot renames it', async () => {
    const { bridge, engine } = setup();
    const renamed = [...recipes.map((r) => (r.id === '8' ? marital('married_female') : r)), interacted('married_female')];
    const project = makeProject(
      [
        makeRun('A', { spec: { regressors: regressors('marrfem') } }),
        makeRun('B', { recipeHash: hash('e'), spec: { regressors: regressors('married_female') } }),
      ],
      { focus, recipes: { [hash('c')]: [...recipes, interacted('marrfem')], [hash('e')]: renamed } },
    );
    await bridge.estimate(project, 'A');
    const view = await bridge.estimate(project, 'B');
    expect(engine.focuses).toEqual(['marrfem', 'married_female']);
    expect(states(view)).toMatchObject({ married_female: 'hidden', marrfem_exper: 'hidden', marrmale: 'shown', singfem: 'shown', educ: 'shown' });
    expect((await bridge.test(project, 'B', joint(['marrmale', 'married_female', 'singfem']))).state).toBe('withheld');
  });
});

describe('a run the project cannot place', () => {
  const project = makeProject([makeRun('A')]);
  it.each([
    ['its Clean pipeline is missing', { ...project, pipelines: {} }],
    ['its term recipes are missing', { ...project, recipes: {} }],
    ['the estimand has no variable of interest', makeProject([makeRun('A')], { focus: null })],
    ['the variable of interest is a term its recipes lack', makeProject([makeRun('A')], { focus: { term: '99' } })],
    ['the variable of interest is a whole set of dummies', makeProject([makeRun('A')], { focus: { term: '8' } })],
    ['it is not in the project', { ...project, runs: [] }],
  ])('is refused before the engine runs when %s', async (_, broken) => {
    const { bridge, engine } = setup();
    await expect(bridge.estimate(broken, 'A')).rejects.toThrow(/run A/i);
    expect(engine.calls).toEqual([]);
  });
});

describe('columns of type log', () => {
  it('reach the logs helper under the run’s frame names, asked once', async () => {
    const toLogPay: CleanBlock = { id: 'b3', enabled: true, kind: 'rename', params: { from: 'lwage', to: 'logpay' } };
    const columns: ColumnMeta[] = [
      { name: 'lwage', kind: 'log', recipe: logOf('wage') },
      { name: 'educ', kind: 'numeric' },
      { name: 'lexper', kind: 'log', recipe: logOf('exper') },
    ];
    const run = makeRun('A', { pipelineHash: hash('h') });
    const project = makeProject([run], { columns, pipelines: { [hash('h')]: [toLogPay] } });
    const { bridge, engine } = setup();
    const logs = { kind: 'logs', term: 'exper' } as const;
    await bridge.helper(project, 'A', logs);
    await bridge.helper(project, 'A', logs);
    expect(engine.helperRecipes).toEqual([{ logpay: logOf('wage'), lexper: logOf('exper') }]);
  });
});

// CEOSAL1: the focus sales, its log lsales in the model, and terms built from lsales.
describe('a column that is the log of the focus', () => {
  const ceoRecipes: TermRecipe[] = [
    { id: 'r1', name: 'lsales_roe', kind: 'interaction', inputs: ['lsales', 'roe'], params: {} },
    { id: 'r2', name: 'lsalessq', kind: 'power', inputs: ['lsales'], params: { power: 2 } },
  ];
  const typed = (lsales: ColumnMeta): ColumnMeta[] => [
    { name: 'salary', kind: 'numeric' },
    { name: 'lsalary', kind: 'log', recipe: logOf('salary') },
    { name: 'sales', kind: 'numeric' },
    lsales,
    { name: 'roe', kind: 'numeric' },
  ];
  const asLog = typed({ name: 'lsales', kind: 'log', recipe: logOf('sales') });
  const asNumber = typed({ name: 'lsales', kind: 'numeric' });
  const ceoRun = (id: string, regressors = ['sales', 'lsales', 'roe', 'lsales_roe', 'lsalessq']) =>
    makeRun(id, { spec: { outcome: 'lsalary', regressors } });
  const ceoProject = (runs: Run[], columns: ColumnMeta[], recipeHistory: Dataset['recipeHistory'] = []) =>
    makeProject(runs, { focus: { column: 'sales' }, columns, recipeHistory, recipes: { [hash('c')]: ceoRecipes } });

  /** Every view before the look that involves lsales or a term built from it. */
  async function viewsOfLsales(bridge: Bridge, columns: ColumnMeta[], recipeHistory: Dataset['recipeHistory'] = []) {
    const [full, smaller] = [ceoRun('A'), ceoRun('S', ['sales', 'roe'])];
    const project = ceoProject([full, smaller], columns, recipeHistory);
    return {
      estimate: await bridge.estimate(project, 'A'),
      withheld: [
        await bridge.test(project, 'A', joint(['lsales', 'roe'])),
        await bridge.test(project, 'A', { kind: 'linear', combination: [{ term: 'lsales_roe', weight: 1 }], value: 0 }),
        await bridge.test(project, 'A', { kind: 'restrictions', restrictions: [{ combination: [{ term: 'lsalessq', weight: 1 }], value: 0 }] }),
        await bridge.test(project, 'A', nested(smaller)),
        await bridge.test(project, 'S', nested(full)),
        await bridge.helper(project, 'A', { kind: 'logs', term: 'lsales' }),
        await bridge.helper(project, 'A', { kind: 'quadratic', term: 'lsales', square: 'lsalessq' }),
        await bridge.helper(project, 'A', { kind: 'interaction', term: 'lsales', by: 'roe', interaction: 'lsales_roe' }),
      ],
      roe: await bridge.test(project, 'A', joint(['roe'])),
    };
  }

  it('hides it, and every recipe built from it, in estimates, tests and helpers before the look, when its type says so', async () => {
    const { estimate, withheld, roe } = await viewsOfLsales(setup().bridge, asLog);
    expect(states(estimate)).toMatchObject({ sales: 'hidden', lsales: 'hidden', lsales_roe: 'hidden', lsalessq: 'hidden', roe: 'shown' });
    expect(leaks(estimate)).toEqual([]);
    expect(withheld.map((view) => view.state)).toEqual(Array(withheld.length).fill('withheld'));
    expect(roe.state).toBe('shown');
  });

  it('hides it when the data show it is that log row by row, though its type was changed to numeric', async () => {
    const { bridge } = setup({ built: { lsales: ['sales'] } });
    const { estimate, withheld } = await viewsOfLsales(bridge, asNumber);
    expect(states(estimate)).toMatchObject({ lsales: 'hidden', lsales_roe: 'hidden', lsalessq: 'hidden', roe: 'shown' });
    expect(withheld.map((view) => view.state)).toEqual(Array(withheld.length).fill('withheld'));
  });

  it('keeps hiding it, and every recipe built from it, once typed a log of the focus, whatever its type says now', async () => {
    const { estimate, withheld, roe } = await viewsOfLsales(setup().bridge, asNumber, [{ column: 'lsales', recipe: logOf('sales') }]);
    expect(states(estimate)).toMatchObject({ sales: 'hidden', lsales: 'hidden', lsales_roe: 'hidden', lsalessq: 'hidden', roe: 'shown' });
    expect(leaks(estimate)).toEqual([]);
    expect(withheld.map((view) => view.state)).toEqual(Array(withheld.length).fill('withheld'));
    expect(roe.state).toBe('shown');
  });

  it('shows a column once typed a log of a control', async () => {
    const { estimate } = await viewsOfLsales(setup().bridge, asNumber, [{ column: 'lsales', recipe: logOf('roe') }]);
    expect(states(estimate)).toMatchObject({ sales: 'hidden', lsales: 'shown', lsales_roe: 'shown', lsalessq: 'shown', roe: 'shown' });
  });

  it('reads a log once typed of a built term through the run’s recipes: a control once the term no longer uses the focus', async () => {
    const run = makeRun('A', { spec: { outcome: 'lsalary', regressors: ['sales', 'roe', 'x', 'lx'] } });
    const columns = [...asNumber, { name: 'lx', kind: 'numeric' as const }];
    const lxWhen = async (x: TermRecipe) => {
      const project = makeProject([run], { focus: { column: 'sales' }, columns, recipeHistory: [{ column: 'lx', recipe: logOf('x') }], recipes: { [hash('c')]: [x] } });
      return states(await setup().bridge.estimate(project, 'A')).lx;
    };
    expect(await lxWhen({ id: 'r1', name: 'x', kind: 'interaction', inputs: ['sales', 'roe'], params: {} })).toBe('hidden');
    expect(await lxWhen({ id: 'r1', name: 'x', kind: 'power', inputs: ['roe'], params: { power: 2 } })).toBe('shown');
  });

  it('hides it under Renames of both the log and the focus, by its type, by the data and once typed a log', async () => {
    const renames: CleanBlock[] = [
      { id: 'b1', enabled: true, kind: 'rename', params: { from: 'sales', to: 'revenue' } },
      { id: 'b2', enabled: true, kind: 'rename', params: { from: 'lsales', to: 'lrevenue' } },
    ];
    const run = makeRun('A', { pipelineHash: hash('d'), spec: { outcome: 'lsalary', regressors: ['revenue', 'lrevenue', 'roe', 'lrevenue_roe'] } });
    const renamed = (columns: ColumnMeta[], recipeHistory: Dataset['recipeHistory'] = []) =>
      makeProject([run], {
        focus: { column: 'sales' },
        columns,
        recipeHistory,
        pipelines: { [hash('d')]: renames },
        recipes: { [hash('c')]: [{ id: 'r1', name: 'lrevenue_roe', kind: 'interaction', inputs: ['lrevenue', 'roe'], params: {} }] },
      });
    const byType = await setup().bridge.estimate(renamed(asLog), 'A');
    const byData = await setup({ built: { lrevenue: ['revenue'] } }).bridge.estimate(renamed(asNumber), 'A');
    const before = await setup().bridge.estimate(renamed(asNumber, [{ column: 'lsales', recipe: logOf('sales') }]), 'A');
    for (const view of [byType, byData, before]) {
      expect(states(view)).toMatchObject({ revenue: 'hidden', lrevenue: 'hidden', lrevenue_roe: 'hidden', roe: 'shown' });
    }
  });

  it('asks the engine once for the logs in a frame that several runs use', async () => {
    const { bridge, engine } = setup();
    const project = ceoProject([ceoRun('A'), ceoRun('S', ['sales', 'roe'])], asLog);
    await bridge.estimate(project, 'A');
    await bridge.estimate(project, 'S');
    expect(engine.calls).toEqual(['estimate', 'builtFromFocus', 'estimate']);
  });

  it('hides it from the next view on once its type is set after the run was estimated', async () => {
    const { bridge } = setup();
    expect(states(await bridge.estimate(ceoProject([ceoRun('A')], asNumber), 'A'))).toMatchObject({ lsales: 'shown', lsalessq: 'shown' });
    const project = ceoProject([ceoRun('A')], asLog);
    expect(states(await bridge.estimate(project, 'A'))).toMatchObject({ lsales: 'hidden', lsalessq: 'hidden' });
    expect((await bridge.test(project, 'A', joint(['lsalessq']))).state).toBe('withheld');
    expect((await bridge.helper(project, 'A', { kind: 'logs', term: 'lsales' })).state).toBe('withheld');
  });
});

// 401KSUBS-like: the focus age, its loaded square agesq, a loaded agebin named by hand as built from age, binsq built
// from agebin (listed first, so finding it takes a second pass), and the control inc with its loaded square incsq.
describe('a loaded column built from the focus', () => {
  const power = (input: string): ColumnRecipe => ({ kind: 'power', inputs: [input], params: { power: 2 } });
  const other = (input: string): ColumnRecipe => ({ kind: 'other', inputs: [input], params: {} });
  const column = (name: string, recipe?: ColumnRecipe): ColumnMeta =>
    recipe?.kind === 'log' ? { name, kind: 'log', recipe } : { name, kind: 'numeric', ...(recipe && { recipe }) };
  const recorded = { agesq: power('age'), incsq: power('inc'), agebin: other('age'), binsq: other('agebin') };
  const columnsOf = (recipes: Record<string, ColumnRecipe | undefined>) =>
    ['pira', 'binsq', 'age', 'inc', 'agesq', 'incsq', 'agebin'].map((name) => column(name, recipes[name]));
  const ageRun = (id = 'A') => makeRun(id, { spec: { outcome: 'pira', regressors: ['age', 'agesq', 'inc', 'incsq', 'agebin', 'binsq'] } });
  const ageProject = (columns: ColumnMeta[], recipeHistory: Dataset['recipeHistory'] = [], runs = [ageRun()]) =>
    makeProject(runs, { focus: { column: 'age' }, columns, recipeHistory, terms: [], recipes: { [hash('c')]: [] } });

  /** Every view of the loaded columns before the look: estimates, a test of each kind, and the square's helper. */
  async function views(bridge: Bridge, project: Project) {
    return {
      estimate: await bridge.estimate(project, 'A'),
      withheld: [
        await bridge.test(project, 'A', joint(['agesq'])),
        await bridge.test(project, 'A', joint(['binsq', 'inc'])),
        await bridge.test(project, 'A', { kind: 'linear', combination: [{ term: 'agebin', weight: 1 }], value: 0 }),
        await bridge.helper(project, 'A', { kind: 'quadratic', term: 'age', square: 'agesq' }),
      ],
      controls: [await bridge.test(project, 'A', joint(['incsq'])), await bridge.helper(project, 'A', { kind: 'quadratic', term: 'inc', square: 'incsq' })],
    };
  }
  const hiddenAll = { age: 'hidden', agesq: 'hidden', agebin: 'hidden', binsq: 'hidden', inc: 'shown', incsq: 'shown' };

  it('hides it, its conclusion and every column built from it at any depth before the look, and shows a control’s square', async () => {
    const { bridge } = setup();
    const project = ageProject(columnsOf(recorded));
    const { estimate, withheld, controls } = await views(bridge, project);
    expect(states(estimate)).toEqual({ const: 'shown', ...hiddenAll });
    expect(estimate.coefs.filter((c) => hiddenAll[c.term as keyof typeof hiddenAll] === 'hidden').some((c) => 'conclusion' in c)).toBe(false);
    expect(estimate.fit.state).toBe('hidden');
    expect(leaks(estimate)).toEqual([]);
    expect(withheld.map((view) => view.state)).toEqual(Array(withheld.length).fill('withheld'));
    expect(controls.map((view) => view.state)).toEqual(['shown', 'shown']);
    const revealed = await bridge.reveal('A', logged);
    expect(revealed.coefs.find((c) => c.term === 'agesq')).toMatchObject({ state: 'shown', conclusion: { significant: true } });
    expect(revealed.fit.state).toBe('shown');
    expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'age', square: 'agesq' })).state).toBe('shown');
  });

  it('hides a column the data show is built from the focus row by row, whatever its recorded recipe says', async () => {
    const { bridge } = setup({ built: { agesq: ['age'] } });
    const estimate = await bridge.estimate(ageProject(columnsOf({ agesq: other('inc') })), 'A');
    expect(states(estimate)).toMatchObject({ agesq: 'hidden', inc: 'shown', incsq: 'shown' });
  });

  it('asks the data again with each hidden set until they show nothing new, hiding the Model terms built along the way', async () => {
    // agesq is built from age by the data alone; the term sq_inc from agesq; the loaded binsq from sq_inc by the data.
    const sqInc: TermRecipe = { id: 't1', name: 'sq_inc', kind: 'interaction', inputs: ['agesq', 'inc'], params: {} };
    const run = makeRun('A', { spec: { outcome: 'pira', regressors: ['age', 'agesq', 'inc', 'sq_inc', 'binsq', 'incsq'] } });
    const project = makeProject([run], { focus: { column: 'age' }, columns: columnsOf({}), terms: [], recipes: { [hash('c')]: [sqInc] } });
    const { bridge, engine } = setup({ built: { agesq: ['age'], binsq: ['sq_inc'], incsq: ['inc'] } });
    const estimate = await bridge.estimate(project, 'A');
    expect(states(estimate)).toMatchObject({ age: 'hidden', agesq: 'hidden', sq_inc: 'hidden', binsq: 'hidden', inc: 'shown', incsq: 'shown' });
    expect(leaks(estimate)).toEqual([]);
    expect(engine.hiddenSets).toEqual([['age'], ['age', 'agesq', 'sq_inc'], ['age', 'agesq', 'binsq', 'sq_inc']]);
    expect((await bridge.test(project, 'A', joint(['binsq']))).state).toBe('withheld');
    expect(engine.hiddenSets).toHaveLength(3);
  });

  it('answers a picker the same hidden set its views mask, from the same answers, with no new engine call', async () => {
    const sqInc: TermRecipe = { id: 't1', name: 'sq_inc', kind: 'interaction', inputs: ['agesq', 'inc'], params: {} };
    const run = makeRun('A', { spec: { outcome: 'pira', regressors: ['age', 'agesq', 'inc', 'sq_inc', 'binsq', 'incsq'] } });
    const project = makeProject([run], { focus: { column: 'age' }, columns: columnsOf({}), terms: [], recipes: { [hash('c')]: [sqInc] } });
    const { bridge, engine } = setup({ built: { agesq: ['age'], binsq: ['sq_inc'], incsq: ['inc'] } });
    const estimate = await bridge.estimate(project, 'A');
    const masked = estimate.coefs.flatMap((c) => (c.state === 'hidden' ? [c.term] : []));
    const calls = engine.calls.length;
    expect([...(await bridge.hidden(project, 'A'))].sort()).toEqual(masked.sort());
    expect(engine.calls).toHaveLength(calls);
  });

  it('keeps hiding a column once built from the focus after its recipe is cleared or changed, and so what is built from it', async () => {
    const cleared = ageProject(columnsOf({ incsq: power('inc') }), [
      { column: 'agesq', recipe: power('age') },
      { column: 'agebin', recipe: other('age') },
      { column: 'binsq', recipe: other('agebin') },
    ]);
    const { estimate, withheld } = await views(setup().bridge, cleared);
    expect(states(estimate)).toMatchObject(hiddenAll);
    expect(estimate.coefs.find((c) => c.term === 'agebin')).not.toHaveProperty('conclusion');
    expect(withheld.map((view) => view.state)).toEqual(Array(withheld.length).fill('withheld'));
  });

  it('shows a column built only from controls, by its recipe now and before', async () => {
    const project = ageProject(columnsOf({ incsq: power('inc'), agebin: other('inc') }), [{ column: 'binsq', recipe: other('inc') }]);
    expect(states(await setup().bridge.estimate(project, 'A'))).toMatchObject({ age: 'hidden', agebin: 'shown', binsq: 'shown', incsq: 'shown' });
  });

  it('masks by what stays built after the estimand’s releases, which it sends, never by what the engine calls releasable', async () => {
    const project = ageProject(columnsOf({}));
    const { bridge, engine } = setup({ built: { agebin: ['age'], binsq: ['agebin'] } });
    expect(states(await bridge.estimate(project, 'A'))).toMatchObject({ age: 'hidden', agebin: 'hidden', binsq: 'hidden', inc: 'shown' });
    const released = { ...project, threads: project.threads.map((t) => ({ ...t, released: ['agebin'] })) };
    const after = setup({ built: { agebin: ['age'], binsq: ['agebin'] } });
    expect(states(await after.bridge.estimate(released, 'A'))).toMatchObject({ age: 'hidden', agebin: 'shown', binsq: 'shown', inc: 'shown' });
    expect([engine.releases, after.engine.releases]).toEqual([[[], [], []], [['agebin']]]);
  });

  it('keeps a release on its column through a Rename, and never releases another column renamed onto its old name (5.1)', async () => {
    const rename = (id: string, from: string, to: string): CleanBlock => ({ id, enabled: true, kind: 'rename', params: { from, to } });
    const run = (id: string, pipelineHash: string, regressors: string[]) => makeRun(id, { pipelineHash, spec: { outcome: 'pira', regressors } });
    const pipelines = { [hash('h')]: [rename('r1', 'agebin', 'bins')], [hash('i')]: [rename('r1', 'agebin', 'bins'), rename('r2', 'inc', 'agebin')] };
    const project = makeProject([run('A', hash('h'), ['age', 'inc', 'bins']), run('B', hash('i'), ['age', 'agebin', 'bins'])], {
      focus: { column: 'age' },
      columns: columnsOf({}),
      terms: [],
      pipelines,
      recipes: { [hash('c')]: [] },
    });
    const released = { ...project, threads: project.threads.map((t) => ({ ...t, released: ['agebin'] })) };
    const { bridge, engine } = setup({ built: { bins: ['age'], agebin: ['age'] } });
    expect(states(await bridge.estimate(released, 'A'))).toMatchObject({ age: 'hidden', bins: 'shown', inc: 'shown' });
    expect(states(await bridge.estimate(released, 'B'))).toMatchObject({ age: 'hidden', bins: 'shown', agebin: 'hidden' });
    expect(engine.releases.every((r) => r.length === 1 && r[0] === 'bins')).toBe(true);
  });

  it('sends the engine the loaded columns’ recipes under the run’s frame names', async () => {
    const { bridge, engine } = setup();
    const toYears: CleanBlock = { id: 'b9', enabled: true, kind: 'rename', params: { from: 'age', to: 'years' } };
    const run = makeRun('A', { pipelineHash: hash('h'), spec: { outcome: 'pira', regressors: ['years', 'agesq'] } });
    const project = makeProject([run], { focus: { column: 'age' }, columns: columnsOf({ agesq: power('age') }), terms: [], pipelines: { [hash('h')]: [toYears] }, recipes: { [hash('c')]: [] } });
    expect(states(await bridge.estimate(project, 'A'))).toMatchObject({ years: 'hidden', agesq: 'hidden' });
    await bridge.helper(project, 'A', { kind: 'quadratic', term: 'years', square: 'agesq' });
    await bridge.test(project, 'A', { kind: 'joint', terms: ['agesq'] });
    expect(engine.helperRecipes).toEqual([{ agesq: power('years') }]);
    expect(engine.testRecipes).toEqual([{ agesq: power('years') }]);
    expect(engine.estimateRecipes).toEqual([{ agesq: power('years') }]);
  });

  it('reads a run by the recipes its columns had when it was asked for, whatever they are named since, and hides through every one (5.1, rule 5)', async () => {
    const { bridge, engine } = setup();
    const before = ageProject(columnsOf({ agesq: power('age') }));
    await bridge.estimate(before, 'A');
    const retyped = columnsOf({ agesq: { kind: 'interaction', inputs: ['age', 'agebin'], params: {} }, agebin: other('age') });
    const after = { ...before, datasets: before.datasets.map((d) => ({ ...d, meta: { ...d.meta, columns: retyped } })) };
    expect(states(await bridge.estimate(after, 'A'))).toMatchObject({ agebin: 'hidden' });
    const reopened = setup();
    await reopened.bridge.estimate(after, 'A');
    await reopened.bridge.helper(after, 'A', { kind: 'quadratic', term: 'age', square: 'agesq' });
    await reopened.bridge.test(after, 'A', joint(['agesq']));
    expect([engine.estimateRecipes, reopened.engine.estimateRecipes, reopened.engine.helperRecipes, reopened.engine.testRecipes]).toEqual(Array(4).fill([{ agesq: power('age') }]));
  });
});

describe('reveal', () => {
  it('returns the full result only once the look is logged', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const log = vi.fn(() => promise);
    const revealing = bridge.reveal('A', log);
    await vi.waitFor(() => { expect(log.mock.calls).toEqual([[{ type: 'look', at, runId: 'A', threadId: 't1' }]]); });
    expect(leaks(await bridge.estimate(project, 'A'))).toEqual([]);
    resolve(undefined);
    const view = await revealing;
    expect(view.visibility).toBe('revealed');
    expect(view.coefs.every((c) => c.state === 'shown')).toBe(true);
    expect(view.fit.state).toBe('shown');
  });

  it('asks the engine for all the view needs before the look (rule 5)', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A')]);
    const release = engine.gate('builtFromFocus');
    const estimating = bridge.estimate(project, 'A');
    await vi.waitFor(() => { expect(engine.calls).toContain('builtFromFocus'); });
    const log = vi.fn(logged);
    const revealing = bridge.reveal('A', log);
    await new Promise((resolve) => setTimeout(resolve));
    expect(log).not.toHaveBeenCalled();
    release();
    await Promise.all([estimating, revealing]);
    expect(log).toHaveBeenCalledOnce();
  });

  it('releases nothing when the log append fails, and works once it succeeds', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    await expect(bridge.reveal('A', () => Promise.reject(new Error('disk full')))).rejects.toThrow('disk full');
    expect(leaks(await bridge.estimate(project, 'A'))).toEqual([]);
    expect(leaks(await bridge.test(project, 'A', joint(['educ'])))).toEqual([]);
    expect((await bridge.reveal('A', logged)).visibility).toBe('revealed');
  });

  it('refuses a run it has not estimated', async () => {
    const { bridge } = setup();
    const log = vi.fn(logged);
    await expect(bridge.reveal('nope', log)).rejects.toThrow('estimated');
    expect(log).not.toHaveBeenCalled();
  });

  it('releases the run’s tests and helpers on the focus too', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    expect((await bridge.test(project, 'A', joint(['educ']))).state).toBe('withheld');
    await bridge.reveal('A', logged);
    expect((await bridge.test(project, 'A', joint(['educ']))).state).toBe('shown');
    expect((await bridge.helper(project, 'A', { kind: 'quadratic', term: 'educ', square: 'educsq' })).state).toBe('shown');
  });

  it('keeps a revealed run revealed, in this session and after the project reopens', async () => {
    const { bridge } = setup();
    const run = makeRun('A');
    await bridge.estimate(makeProject([run]), 'A');
    await bridge.reveal('A', logged);
    expect((await bridge.estimate(makeProject([run]), 'A')).visibility).toBe('revealed');

    const reopened = makeProject([{ ...run, lookedAt: at }, makeRun('B', { spec: { regressors: ['educ'] } })]);
    bridge.open(reopened, []);
    expect((await bridge.estimate(reopened, 'A')).visibility).toBe('revealed');
    expect((await bridge.estimate(reopened, 'B')).visibility).toBe('hidden');
  });

  it('counts a look the log holds as looked at, even when the project file missed it', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A'), makeRun('B', { spec: { se: 'HC3' } })]);
    const log: LogEntry[] = [{ type: 'look', at, runId: 'A', threadId: 't1' }];
    bridge.open(project, log);
    expect((await bridge.estimate(project, 'A')).visibility).toBe('revealed');
    expect((await bridge.estimate(project, 'B')).visibility).toBe('estimate');
  });
});

describe('another project opening', () => {
  it('drops an estimate that started before it: nothing is held or recorded', async () => {
    const { bridge, engine, records } = setup();
    const project = makeProject([makeRun('A')]);
    const release = engine.gate('estimate');
    const stale = bridge.estimate(project, 'A');
    bridge.open(project, []);
    release();
    await expect(stale).rejects.toThrow('The project was closed before this finished');
    expect(records).toEqual([]);
    await expect(bridge.reveal('A', logged)).rejects.toThrow('estimated');
  });

  it('drops a reveal that started before it: the run stays hidden in the new session', async () => {
    const appended = Promise.withResolvers<undefined>();
    const { bridge } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    const stale = bridge.reveal('A', () => appended.promise);
    bridge.open(project, []);
    appended.resolve(undefined);
    await expect(stale).rejects.toThrow('The project was closed before this finished');
    expect((await bridge.estimate(project, 'A')).visibility).toBe('hidden');
  });

  it('refuses the old project’s view when it opens while the hidden set is asked for', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A')]);
    const release = engine.gate('builtFromFocus');
    const stale = bridge.estimate(project, 'A');
    await vi.waitFor(() => {
      expect(engine.calls).toContain('builtFromFocus');
    });
    bridge.open(project, []);
    release();
    await expect(stale).rejects.toThrow('The project was closed before this finished');
  });

  it('forgets what the engine built for the project before, whose frames’ keys don’t say how a file was split (5.1)', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    bridge.open(project, []);
    await bridge.estimate(project, 'A');
    expect(engine.calls).toEqual(['estimate', 'builtFromFocus', 'forgetFrames', 'estimate', 'builtFromFocus']);
  });

  it('drops a test that started before it, without recording it', async () => {
    const { bridge, engine, records } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    const release = engine.gate('runTest');
    const stale = bridge.test(project, 'A', joint(['exper']));
    await Promise.resolve();
    bridge.open(project, []);
    release();
    await expect(stale).rejects.toThrow('The project was closed before this finished');
    expect(records.map(([, results]) => results.tests)).toEqual([[]]);
  });
});

describe('a model after a look', () => {
  it.each<[string, Parameters<typeof makeRun>[1]]>([
    ['a regressor', { spec: { regressors: [...builtFromEduc, ...others, 'tenure'] } }],
    ['the sample', { spec: { excludeRows: [4] } }],
    ['the Clean pipeline', { pipelineHash: hash('g') }],
    ['the term recipes', { recipeHash: hash('e') }],
    ['the outcome', { spec: { outcome: 'wage' } }],
    ['the estimand', { threadId: 't2' }],
  ])('starts hidden when %s changed, under the same SE type', async (_, change) => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A'), makeRun('C', change)]);
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const changed = await bridge.estimate(project, 'C');
    expect(changed.visibility).toBe('hidden');
    expect(leaks(changed)).toEqual([]);
  });

  it('keeps the estimate and R² visible when only the SE type changed, and withholds t, p, CI and F (rule 10)', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A'), makeRun('E', { spec: { se: 'HC3' } })]);
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const view = await bridge.estimate(project, 'E');
    expect(view.visibility).toBe('estimate');
    const educ = view.coefs.find((c) => c.term === 'educ');
    expect(educ?.state).toBe('estimate');
    expect(educ && Object.keys(educ).sort()).toEqual(['classicalSe', 'estimate', 'hc3', 'se', 'state', 'term']);
    expect(view.fit.state).toBe('estimate');
    expect(Object.keys(view.fit).sort()).toEqual(['adjR2', 'r2', 'state']);
    expect((await bridge.test(project, 'E', joint(['educ']))).state).toBe('withheld');
  });

  it.each<NoF['kind']>(['too-few-clusters', 'too-little-variation'])('withholds an F missing for %s as it does the F it replaces, its reason too, until the look (rule 5)', async (kind) => {
    const noF: NoF = { kind, unavailable: 'There is no overall F.' };
    const { bridge } = setup({ noF });
    const project = makeProject([makeRun('A'), makeRun('E', { spec: { se: 'HC3' } })]);
    const before = await bridge.estimate(project, 'A');
    expect(before.fit).toEqual({ state: 'hidden' });
    expect(await bridge.reveal('A', logged)).toMatchObject({ fit: { state: 'shown', f: noF } });
    const after = await bridge.estimate(project, 'E');
    expect(after.visibility).toBe('estimate');
    expect(after.fit).not.toHaveProperty('f');
    for (const view of [before, after]) for (const words of [kind, noF.unavailable]) expect(JSON.stringify(view)).not.toContain(words);
  });

  // The run's data as 5.5 compares it, not its snapshots' hashes, decides whether only the SE type differs (5.10).
  const loaded = ['lwage', 'educ', 'female', 'exper', 'smsa', 'wage'].map((name): ColumnMeta => ({ name, kind: 'numeric' }));
  const off: CleanBlock = { id: 'f1', enabled: false, kind: 'filter', params: { column: 'wage', op: '>', value: 2 } };
  const block = (kind: string, extra: Partial<CleanBlock>): CleanBlock[] => [{ ...off, id: kind, ...extra } as CleanBlock];
  const extraRecipe: TermRecipe = { id: '9', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } };
  it.each<[string, CleanBlock[], TermRecipe[], 'estimate' | 'hidden']>([
    ['a Rename of a column the run doesn’t read', [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'smsa', to: 'metro' } }], recipes, 'estimate'],
    ['a disabled filter', [off], recipes, 'estimate'],
    ['a recipe the run doesn’t read', [], [...recipes, extraRecipe], 'estimate'],
    ['a Rename of a column it reads', [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'female', to: 'fem' } }], recipes, 'hidden'],
    ['an enabled filter on a column it doesn’t read', block('on', { enabled: true }), recipes, 'hidden'],
    ['a recipe it reads changed', [], cubed, 'hidden'],
  ])('after %s, an SE-only change shows the estimate only on the same data', async (_, clean, terms, state) => {
    const { bridge } = setup();
    const renamed = (name: string) => (name === 'female' ? 'fem' : name);
    const regressors = clean.some((b) => b.kind === 'rename' && b.params.from === 'female') ? [...builtFromEduc, ...others].map(renamed) : undefined;
    const project = makeProject([makeRun('A'), makeRun('E', { pipelineHash: hash('h'), recipeHash: hash('i'), spec: { se: 'HC3', ...(regressors && { regressors }) } })], {
      columns: loaded,
      pipelines: { [hash('b')]: [], [hash('h')]: clean },
      recipes: { [hash('c')]: recipes, [hash('i')]: terms },
    });
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const view = await bridge.estimate(project, 'E');
    expect(view.visibility).toBe(state);
    expect(states(view).educ).toBe(state);
    if (state === 'hidden') expect(leaks(view)).toEqual([]);
  });

  // Clustering fits only the rows that have the cluster column, so only the same cluster column keeps the sample (rule 10).
  const bySmsa = { se: 'cluster', clusterBy: 'smsa' } as const;
  const toMetro: CleanBlock[] = [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'smsa', to: 'metro' } }];
  const quietRename: CleanBlock[] = [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'wage', to: 'pay' } }];
  it.each<[string, SpecChange, SpecChange, CleanBlock[], 'estimate' | 'hidden']>([
    ['HC1, then clustered', {}, bySmsa, [], 'hidden'],
    ['clustered, then HC3', bySmsa, { se: 'HC3' }, [], 'hidden'],
    ['clustered by one column, then another', bySmsa, { se: 'cluster', clusterBy: 'wage' }, [], 'hidden'],
    ['clustered, then by the same column after a Rename of a column it doesn’t read', bySmsa, bySmsa, quietRename, 'estimate'],
    ['clustered, then by the same column renamed', bySmsa, { se: 'cluster', clusterBy: 'metro' }, toMetro, 'hidden'],
  ])('%s: the estimate shows only on the same cluster column', async (_, seen, then, clean, state) => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A', { spec: seen }), makeRun('E', { pipelineHash: hash('h'), spec: then })], {
      columns: loaded,
      pipelines: { [hash('b')]: [], [hash('h')]: clean },
    });
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    const view = await bridge.estimate(project, 'E');
    expect(view.visibility).toBe(state);
    if (state === 'hidden') expect(leaks(view)).toEqual([]);
  });
});

describe('a coefficient’s conclusion, which gives its significance away', () => {
  const concluded = (view: RunView) => view.coefs.flatMap((c) => ('conclusion' in c ? [c.term] : [])).sort();
  const shownOnly = ['const', ...others].sort();

  it('is withheld with t and p: before the look, and where only the estimate shows after an SE change; shown once revealed', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A'), makeRun('E', { spec: { se: 'HC3' } })]);
    const hidden = await bridge.estimate(project, 'A');
    expect(concluded(hidden)).toEqual(shownOnly);
    await bridge.reveal('A', logged);
    const estimateOnly = await bridge.estimate(project, 'E');
    expect(estimateOnly.visibility).toBe('estimate');
    expect(concluded(estimateOnly)).toEqual(shownOnly);
    expect(concluded(await bridge.estimate(project, 'A'))).toEqual(['const', ...builtFromEduc, ...others].sort());
  });
});

describe('a test’s conclusion, which gives its verdict away', () => {
  it('rides only on a test whose statistic and p are shown: never on a withheld test, before or after an SE change', async () => {
    const { bridge } = setup();
    const project = makeProject([makeRun('A'), makeRun('E', { spec: { se: 'HC3' } })]);
    const withheld = await bridge.test(project, 'A', joint(['educ']));
    expect(withheld).toEqual({ state: 'withheld', test: 'joint', terms: ['educ'] });
    expect(await bridge.test(project, 'A', joint(['exper']))).toMatchObject({ state: 'shown', conclusion: { significant: true, borderline: false } });
    await bridge.reveal('A', logged);
    expect(await bridge.test(project, 'E', joint(['educ']))).not.toHaveProperty('conclusion');
    expect(await bridge.test(project, 'A', joint(['educ']))).toMatchObject({ state: 'shown', conclusion: { significant: true, borderline: false } });
  });
});

describe('the project file', () => {
  it('receives every full result and the tests run on it', async () => {
    const { bridge, records } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    await bridge.test(project, 'A', joint(['educ']));
    const [runId, results] = records.at(-1) ?? [];
    expect(runId).toBe('A');
    expect(results?.result.coefs.find((c) => c.term === 'educ')?.estimate).toBeGreaterThan(1000);
    expect(results?.tests).toEqual([{ request: joint(['educ']), result: expect.objectContaining({ test: 'joint' }) as unknown }]);
  });

  it('re-estimates once the estimand turns small-sample, and not otherwise', async () => {
    const { bridge, engine } = setup();
    const runs = [makeRun('A')];
    await bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    await bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    await bridge.estimate(makeProject(runs), 'A');
    await bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    expect(engine.calls).toEqual(['estimate', 'builtFromFocus', 'estimate']);
  });

  it('runs a run’s recorded tests again under the small-sample rule, and records them with its result (rule 10)', async () => {
    const { bridge, engine, records } = setup();
    const educ = joint(['educ']);
    await bridge.estimate(makeProject([makeRun('A')], { smallSample: false }), 'A');
    await bridge.test(makeProject([makeRun('A')], { smallSample: false }), 'A', educ);
    const tested = [makeRun('A', { tests: [educ] })];
    const underRule = {
      result: expect.objectContaining({ mde: { value: 0.0123, se: 0.0074, unit: 'percent', at: { educ: 12.56 } } }) as unknown,
      tests: [{ request: educ, result: expect.objectContaining({ test: 'joint', hc3: expect.any(Object) as unknown }) as unknown }],
      smallSample: true,
    };
    await bridge.estimate(makeProject(tested), 'A');
    expect(records.at(-1)).toEqual(['A', underRule]);
    await bridge.test(makeProject(tested), 'A', educ);
    expect(engine.calls).toEqual(['estimate', 'builtFromFocus', 'runTest', 'estimate', 'runTest']);

    bridge.open(makeProject(tested), []);
    await bridge.estimate(makeProject(tested), 'A');
    expect(records.at(-1)).toEqual(['A', underRule]);
  });

  it('runs again a test the replaced fit ran that the project hasn’t recorded yet', async () => {
    const { bridge, records } = setup();
    const runs = [makeRun('A')];
    await bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    await bridge.test(makeProject(runs, { smallSample: false }), 'A', joint(['educ']));
    await bridge.estimate(makeProject(runs), 'A');
    expect(records.at(-1)?.[1].tests).toEqual([{ request: joint(['educ']), result: expect.objectContaining({ hc3: expect.any(Object) as unknown }) as unknown }]);
  });

  it('marks a test asked for under the rule as computed under it (rule 10)', async () => {
    const { bridge, records } = setup();
    await bridge.test(makeProject([makeRun('A')]), 'A', joint(['educ']));
    expect(records.map(([, { tests, smallSample }]) => [tests.length, smallSample])).toEqual([[0, true], [1, true]]);
  });

  it.each(['before', 'after'] as const)('runs a test again under the rule when it switches on while the test runs, answered %s the refit (rule 10)', async (answered) => {
    const { bridge, engine, records } = setup();
    const runs = [makeRun('A')];
    await bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    const test = engine.gate('runTest');
    const refit = engine.gate('estimate');
    const asked = bridge.test(makeProject(runs, { smallSample: false }), 'A', joint(['exper']));
    const refitted = bridge.estimate(makeProject(runs), 'A');
    const [first, second] = answered === 'before' ? [test, refit] : [refit, test];
    first();
    await new Promise((settle) => setTimeout(settle));
    second();
    await refitted;
    expect(await asked).toMatchObject({ state: 'shown', hc3: expect.any(Object) as unknown });
    expect(records.at(-1)?.[1]).toMatchObject({ smallSample: true, result: { mde: { value: 0.0123 } }, tests: [{ request: joint(['exper']), result: { hc3: expect.any(Object) as unknown } }] });
  });

  it('never records a test of a fit that a refit replaced while it ran: every record under the rule stands (rule 10)', async () => {
    const { bridge, engine, records } = setup();
    const runs = [makeRun('A')];
    const large = makeProject(runs, { smallSample: false });
    await bridge.estimate(large, 'A');
    const release = engine.gate('runTest');
    const asked = bridge.test(large, 'A', joint(['exper']));
    await new Promise((settle) => setTimeout(settle));
    await bridge.estimate(makeProject(runs), 'A');
    release();
    await asked;
    expect(records.map(([, { smallSample, tests }]) => [smallSample ?? false, tests.length])).toEqual([[false, 0], [true, 0], [true, 1]]);
  });

  it('fits a run once when its first estimate and a test race, and records the test with that fit', async () => {
    const { bridge, engine, records } = setup();
    const project = makeProject([makeRun('A')]);
    const release = engine.gate('estimate');
    const view = bridge.estimate(project, 'A');
    const tested = bridge.test(project, 'A', joint(['exper']));
    release();
    await Promise.all([view, tested]);
    expect(engine.calls.filter((type) => type === 'estimate')).toHaveLength(1);
    expect(records.at(-1)?.[1].tests).toEqual([{ request: joint(['exper']), result: expect.objectContaining({ test: 'joint' }) as unknown }]);
  });

  it('fits again under the small-sample rule for a caller that waited on a fit made before it turned on (rule 10)', async () => {
    const { bridge, engine } = setup();
    const runs = [makeRun('A')];
    const release = engine.gate('estimate');
    const large = bridge.estimate(makeProject(runs, { smallSample: false }), 'A');
    const small = bridge.estimate(makeProject(runs), 'A');
    release();
    await expect(large).resolves.toMatchObject({ mde: { value: 0.0456 } });
    await expect(small).resolves.toMatchObject({ mde: { value: 0.0123 } });
    expect(engine.calls.filter((type) => type === 'estimate')).toHaveLength(2);
  });

  it('fits again for a caller that waited on a fit whose record failed', async () => {
    let failures = 1;
    const { bridge, engine, records } = setup({ record: () => (failures-- > 0 ? Promise.reject(new Error('disk full')) : Promise.resolve()) });
    const project = makeProject([makeRun('A')]);
    const release = engine.gate('estimate');
    const first = bridge.estimate(project, 'A');
    const waiter = bridge.estimate(project, 'A');
    release();
    await expect(first).rejects.toThrow('disk full');
    await expect(waiter).resolves.toMatchObject({ n: 200 });
    expect(records.map(([runId]) => runId)).toEqual(['A']);
  });

  it('passes the user’s Stop on to the engine', () => {
    const { bridge, engine } = setup();
    const cancel = vi.spyOn(engine, 'cancel');
    bridge.cancel();
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('starts nothing again for a caller that waited on a fit the user stopped, and fits when asked again', async () => {
    const stopped: EngineFailure = { kind: 'cancelled', message: 'You stopped this.' };
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A')]);
    const answer = engine.request.bind(engine);
    const { promise, reject } = Promise.withResolvers<never>();
    const asked = vi.spyOn(engine, 'request').mockImplementationOnce(() => promise);
    const waiting = [bridge.estimate(project, 'A'), bridge.estimate(project, 'A'), bridge.test(project, 'A', joint(['exper']))];
    const settled = Promise.allSettled(waiting);
    reject(new EngineError(stopped));
    expect((await settled).map((s) => s.status === 'rejected' && (s.reason as EngineError).failure)).toEqual([stopped, stopped, stopped]);
    expect(asked).toHaveBeenCalledTimes(1);
    asked.mockImplementation(answer);
    expect(await bridge.estimate(project, 'A')).toMatchObject({ visibility: 'hidden' });
  });

  it('keeps a held run hidden and its hidden test unrecorded when the engine stops or is stopped, and answers it withheld when asked again', async () => {
    let failure: EngineFailure | null = null;
    const { bridge, engine, records } = setup({ refuse: () => failure });
    const project = makeProject([makeRun('A')]);
    const before = await bridge.estimate(project, 'A');
    for (const kind of ['cancelled', 'stopped', 'internal'] as const) {
      failure = { kind, message: 'No answer.' };
      await expect(bridge.test(project, 'A', joint(['educ', 'exper']))).rejects.toMatchObject({ failure });
    }
    expect(await bridge.estimate(project, 'A')).toEqual(before);
    expect(engine.calls.filter((type) => type === 'estimate')).toHaveLength(1);
    expect(records).toHaveLength(1);
    failure = null;
    expect(await bridge.test(project, 'A', joint(['educ', 'exper']))).toEqual({ state: 'withheld', test: 'joint', terms: ['educ', 'exper'] });
  });

  it('retries a run whose record failed, and holds it only once recorded', async () => {
    let fail = true;
    const { bridge, engine, records } = setup({ record: () => (fail ? Promise.reject(new Error('disk full')) : Promise.resolve()) });
    const project = makeProject([makeRun('A')]);
    await expect(bridge.estimate(project, 'A')).rejects.toThrow('disk full');
    await expect(bridge.reveal('A', logged)).rejects.toThrow('estimated');
    fail = false;
    await bridge.estimate(project, 'A');
    expect(engine.calls).toEqual(['estimate', 'estimate', 'builtFromFocus']);
    expect(records.map(([runId]) => runId)).toEqual(['A']);
  });
});

describe('a test the engine refuses', () => {
  const why = 'These terms vary too little to test them together.';
  const noTest: EngineFailure = { kind: 'no-test', message: why };
  const badRequest: EngineFailure = { kind: 'bad-request', message: why };
  const nothing: EngineFailure = { kind: 'nothing-to-compare', message: why };
  const controls = joint(['exper', 'female']);

  it('is held and recorded with its reason when the data can’t give it, and asked once', async () => {
    const { bridge, engine, records } = setup({ refuse: () => noTest });
    const project = makeProject([makeRun('A')]);
    const view = { state: 'shown', test: 'joint', unavailable: why, terms: ['exper', 'female'] };
    await expect(bridge.test(project, 'A', controls)).resolves.toEqual(view);
    expect(records.at(-1)?.[1].tests).toEqual([{ request: controls, result: { test: 'joint', unavailable: why } }]);
    expect(await bridge.test(project, 'A', controls)).toEqual(view);
    expect(engine.calls.filter((type) => type === 'runTest')).toHaveLength(1);
  });

  it('names a nested test’s extra terms beside its reason, which the engine’s refusal doesn’t carry', async () => {
    const { bridge } = setup({ refuse: () => noTest });
    const smaller = makeRun('S', { spec: { regressors: [...builtFromEduc, 'female', 'exper', 'expersq'] } });
    const larger = makeRun('A');
    const extra = others.filter((term) => !['female', 'exper', 'expersq'].includes(term));
    expect(await bridge.test(makeProject([larger, smaller]), 'A', nested(smaller))).toEqual({ state: 'shown', test: 'nested', unavailable: why, terms: extra });
  });

  // No-test: RESET on a model of one category's dummies. Bad-request: a joint test whose HC3 numbers no message can carry.
  it.each([
    { refusal: noTest, test: { kind: 'reset' } as const },
    { refusal: badRequest, test: controls },
    { refusal: nothing, test: { kind: 'hausman' } as const },
  ])('never stops its run from opening: a recorded $test.kind test refused ($refusal.kind) once the small-sample rule is on takes its reason (rule 10)', async ({ refusal, test }) => {
    const { bridge, records } = setup({ refuse: ({ smallSample }) => (smallSample ? refusal : null) });
    const large = makeProject([makeRun('A')], { smallSample: false });
    expect(await bridge.test(large, 'A', test)).toMatchObject({ state: 'shown', p: expect.any(Number) as unknown });
    const small = makeProject([makeRun('A', { tests: [test] })]);
    const held = [{ request: test, result: { test: test.kind, unavailable: why } }];
    await expect(bridge.estimate(small, 'A')).resolves.toMatchObject({ runId: 'A', n: 200 });
    expect(records.at(-1)?.[1].tests).toEqual(held);

    bridge.open(small, []);
    await expect(bridge.estimate(small, 'A')).resolves.toMatchObject({ runId: 'A', n: 200 });
    expect(records.at(-1)?.[1].tests).toEqual(held);
    expect(await bridge.test(small, 'A', test)).toMatchObject({ state: 'shown', unavailable: why });
  });

  it('is read with its reason when the run lists it, so a report never fails on it, in an estimand without the small-sample rule', async () => {
    const { bridge } = setup({ refuse: () => badRequest });
    const project = makeProject([makeRun('A', { tests: [controls] })], { smallSample: false });
    expect(await bridge.test(project, 'A', controls)).toMatchObject({ state: 'shown', unavailable: why });
  });

  it('still stops the run when the engine itself failed', async () => {
    const { bridge } = setup({ refuse: () => ({ kind: 'internal', message: 'The engine stopped.' }) });
    await expect(bridge.estimate(makeProject([makeRun('A', { tests: [controls] })]), 'A')).rejects.toThrow('The engine stopped.');
  });

  it('says nothing of why while rule 5 hides it: both refusals read as the test withheld, and the reason shows after the look', async () => {
    const smaller = makeRun('S', { spec: { regressors: [...builtFromEduc.filter((t) => t !== 'educsq100'), ...others] } });
    const project = makeProject([makeRun('A'), smaller]);
    const test = nested(smaller);
    const answered = await setup().bridge.test(project, 'A', test);
    expect(answered).toEqual({ state: 'withheld', test: 'nested', terms: ['educsq100'] });

    const cannot = setup({ refuse: () => noTest });
    const cannotView = cannot.bridge.test(project, 'A', test);
    await expect(cannotView).resolves.toStrictEqual(answered);
    expect(cannot.records.at(-1)?.[1].tests).toEqual([{ request: test, result: { test: 'nested', unavailable: why } }]);
    await cannot.bridge.reveal('A', logged);
    expect(await cannot.bridge.test(project, 'A', test)).toEqual({ state: 'shown', test: 'nested', unavailable: why, terms: ['educsq100'] });

    const refused = setup({ refuse: () => badRequest });
    const refusedView = refused.bridge.test(project, 'A', test);
    await expect(refusedView).resolves.toStrictEqual(answered);
    // Not recorded, and only the store, which lists a run's tests, can ask whether it was refused.
    expect(refused.records.flatMap(([, { tests }]) => tests)).toEqual([]);
    expect([refused.bridge.refused(await refusedView), cannot.bridge.refused(await cannotView)]).toEqual([true, false]);
    await refused.bridge.reveal('A', logged);
    await expect(refused.bridge.test(project, 'A', test)).rejects.toThrow(why);
  });

  it('holds a Hausman test the data can’t give, and lets the card tell apart one with nothing to compare by its kind', async () => {
    const project = makeProject([makeRun('A', { spec: { estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' } })]);
    const cannot = setup({ refuse: () => noTest });
    await expect(cannot.bridge.test(project, 'A', { kind: 'hausman' })).resolves.toEqual({ state: 'shown', test: 'hausman', unavailable: why, terms: [] });
    await expect(setup({ refuse: () => nothing }).bridge.test(project, 'A', { kind: 'hausman' })).rejects.toMatchObject({ failure: nothing });
  });

  it('says nothing of why while hidden whatever kind of refusal it is, and lists no such test as run', async () => {
    const { bridge } = setup({ refuse: () => ({ kind: 'collinear', message: why, terms: ['educ', 'educsq'] }) });
    const view = await bridge.test(makeProject([makeRun('A')]), 'A', joint(['educ', 'educsq']));
    expect(view).toStrictEqual({ state: 'withheld', test: 'joint', terms: ['educ', 'educsq'] });
    expect(bridge.refused(view)).toBe(true);
  });

  it('tells the user at once why a test on shown terms was refused', async () => {
    const { bridge, records } = setup({ refuse: () => badRequest });
    await expect(bridge.test(makeProject([makeRun('A')]), 'A', controls)).rejects.toThrow(why);
    expect(records.flatMap(([, { tests }]) => tests)).toEqual([]);
  });
});

describe('a helper the engine refuses', () => {
  const why = 'There is no turning point, because the coefficient on educsq is 0.';
  const square = { kind: 'quadratic', term: 'educ', square: 'educsq' } as const;
  const withheld = { state: 'withheld', kind: 'quadratic', terms: ['educ', 'educsq'] };

  it.each(['bad-request', 'no-test'] as const)('reads as withheld while rule 5 hides its terms, with no look and nothing recorded (%s); the reason shows after the look', async (kind) => {
    const { bridge, records } = setup({ refuse: () => ({ kind, message: why }) });
    const project = makeProject([makeRun('A')]);
    await expect(bridge.helper(project, 'A', square)).resolves.toStrictEqual(withheld);
    expect(await setup().bridge.helper(project, 'A', square)).toStrictEqual(withheld);
    expect(JSON.stringify(records)).not.toContain(why);
    await bridge.reveal('A', logged);
    await expect(bridge.helper(project, 'A', square)).rejects.toThrow(why);
  });

  it('reads as withheld on a model whose estimate alone shows, after a change of SE type (rule 10)', async () => {
    const { bridge } = setup({ refuse: () => ({ kind: 'bad-request', message: why }) });
    const project = makeProject([makeRun('A'), makeRun('B', { spec: { se: 'HC3' } })]);
    await bridge.estimate(project, 'A');
    await bridge.reveal('A', logged);
    await expect(bridge.helper(project, 'B', square)).resolves.toStrictEqual(withheld);
  });

  it('answered once another project is open gives nothing', async () => {
    const { bridge, engine } = setup();
    const project = makeProject([makeRun('A')]);
    await bridge.estimate(project, 'A');
    const release = engine.gate('helper');
    const asked = bridge.helper(project, 'A', square);
    await vi.waitFor(() => { expect(engine.calls).toContain('helper'); });
    bridge.open(project, []);
    release();
    await expect(asked).rejects.toThrow('The project was closed before this finished');
  });

  it('asked for twice at once goes to the engine once, and one that failed is asked for again', async () => {
    let failing = true;
    const { bridge, engine } = setup({ refuse: () => (failing ? { kind: 'internal', message: 'The engine failed.' } : null) });
    const project = makeProject([makeRun('A')]);
    const twice = () => Promise.allSettled([bridge.helper(project, 'A', square), bridge.helper(project, 'A', square)]);
    const asked = () => engine.calls.filter((type) => type === 'helper').length;
    expect((await twice()).map(({ status }) => status)).toEqual(['rejected', 'rejected']);
    expect(asked()).toBe(1);
    failing = false;
    expect((await twice()).map(({ status }) => status)).toEqual(['fulfilled', 'fulfilled']);
    expect(asked()).toBe(2);
  });

  it('says why at once when its terms show', async () => {
    const { bridge } = setup({ refuse: () => ({ kind: 'bad-request', message: why }) });
    await expect(bridge.helper(makeProject([makeRun('A')]), 'A', { kind: 'quadratic', term: 'exper', square: 'expersq' })).rejects.toThrow(why);
  });

  it.each([
    { kind: 'internal', message: 'The engine stopped.' },
    { kind: 'stopped', message: 'The engine stopped.' },
    { kind: 'cancelled', message: 'The engine stopped.' },
    { kind: 'missing-dataset', message: 'The engine stopped.' },
    { kind: 'missing-pipeline', message: 'The engine stopped.' },
    { kind: 'unreadable-file', message: 'The engine stopped.' },
  ] as const)('rule 5 hides no failure of the engine itself ($kind): a hidden helper and a hidden test still fail', async (failure) => {
    const { bridge } = setup({ refuse: () => failure });
    const smaller = makeRun('S', { spec: { regressors: [...builtFromEduc.filter((t) => t !== 'educsq100'), ...others] } });
    const project = makeProject([makeRun('A'), smaller]);
    await expect(bridge.helper(project, 'A', square)).rejects.toThrow('The engine stopped.');
    await expect(bridge.test(project, 'A', nested(smaller))).rejects.toThrow('The engine stopped.');
  });
});
