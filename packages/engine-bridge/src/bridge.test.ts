import type { LookEntry, Run, TermRecipe, TestRequest } from '@ceteris/contracts';
import type { Coef, EstimateResult, Payload, RequestType, Result, RunResults, TestResult } from '@ceteris/contracts/engine';
import { describe, expect, it } from 'vitest';
import { Bridge, type RunContext } from './bridge';

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';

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
    params: { dummies: [{ name: 'college16', values: [256] }], base: [144] },
  },
  { id: '5', name: 'leduc_exper', kind: 'interaction', inputs: ['leduc', 'exper'], params: {} },
  { id: '1', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } },
  { id: '2', name: 'leduc', kind: 'log', inputs: ['educ'], params: { dropNonPositive: true } },
  { id: '4', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} },
  { id: '7', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } },
  {
    id: '8',
    name: 'marital',
    kind: 'dummies',
    inputs: ['female', 'married'],
    params: { dummies: [{ name: 'marrfem', values: [1, 1] }], base: [0, 0] },
  },
];
const builtFromEduc = ['educ', 'educsq', 'leduc', 'educsq100', 'educ_female', 'leduc_exper', 'college16'];
const others = ['female', 'exper', 'expersq', 'marrfem'];

const makeRun = (id: string, overrides: { regressors?: string[]; excludeRows?: number[] } = {}, se: 'HC1' | 'HC3' = 'HC1'): Run => ({
  id,
  threadId: 't1',
  createdAt: at,
  spec: { outcome: 'lwage', regressors: [...builtFromEduc, ...others], se, ...overrides },
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  tests: [],
});
const context = (run: Run): RunContext => ({ run, dataset: hash('a'), focus: 'educ', recipes, smallSample: true });

// Numbers rule 5 may hide sit at 1000 and up; standard errors and other terms' numbers stay below, so a walk over a
// view finds any hidden number that got through.
let serial = 1000;
const secret = () => serial++ + 0.5;
const coef = (term: string, i: number): Coef => {
  const n = builtFromEduc.includes(term) ? secret : () => i + 0.5;
  return {
    term,
    estimate: n(),
    se: 0.01 * (i + 1),
    classicalSe: 0.02 * (i + 1),
    t: n(),
    p: n(),
    ci: [n(), n()],
    hc3: { se: 0.03 * (i + 1), t: n(), p: n(), ci: [n(), n()] },
  };
};
const testResult = (test: TestResult['test'], terms?: string[]): TestResult => ({
  test,
  statistic: secret(),
  p: secret(),
  reading: `reading ${String(secret())}`,
  ...(terms && { terms }),
  classical: { statistic: secret(), p: secret() },
  hc3: { statistic: secret(), p: secret() },
});

function fakeEngine() {
  const calls: RequestType[] = [];
  const handlers: { [T in RequestType]?: (payload: Payload<T>) => Result<T> } = {
    estimate: ({ spec }): EstimateResult => ({
      n: 200,
      df: 200 - spec.regressors.length - 1,
      rowsLost: { educ: 3 },
      coefs: ['const', ...spec.regressors].map(coef),
      r2: secret(),
      adjR2: secret(),
      f: { stat: secret(), p: secret(), robust: true, classical: { statistic: secret(), p: secret() }, hc3: { statistic: secret(), p: secret() } },
      seType: spec.se,
      mde: 0.0123,
    }),
    runTest: ({ test }) => testResult(test.kind, test.kind === 'joint' ? test.terms : undefined),
    helper: ({ helper }) => ({
      kind: 'quadratic',
      terms: helper.kind === 'quadratic' ? [helper.term, helper.square] : [],
      at: 12.56,
      marginal: { estimate: secret(), se: 0.5, ci: [secret(), secret()] },
      turningPoint: { estimate: secret(), se: 0.6, ci: [secret(), secret()] },
      sharePast: 0.25,
    }),
  };
  const engine = {
    calls,
    cancel: () => undefined,
    request<T extends RequestType>(type: T, payload: Payload<T>): Promise<Result<T>> {
      calls.push(type);
      const handler = handlers[type];
      return handler ? Promise.resolve(handler(payload)) : Promise.reject(new Error(`no ${type}`));
    },
  };
  return engine;
}

function setup(appendLook: (entry: LookEntry) => Promise<void> = () => Promise.resolve()) {
  const engine = fakeEngine();
  const looks: LookEntry[] = [];
  const recorded = new Map<string, RunResults>();
  const bridge = new Bridge({
    engine,
    appendLook: async (entry) => {
      await appendLook(entry);
      looks.push(entry);
    },
    record: (runId, results) => {
      recorded.set(runId, results);
      return Promise.resolve();
    },
    now: () => at,
  });
  return { bridge, engine, looks, recorded };
}

/** Every number anywhere in a view, however deep. */
function numbersIn(value: unknown): number[] {
  if (typeof value === 'number') return [value];
  if (typeof value === 'string') return [...value.matchAll(/\d+\.\d+/g)].map((m) => Number(m[0]));
  if (value && typeof value === 'object') return Object.values(value).flatMap(numbersIn);
  return [];
}
const leaks = (view: unknown) => numbersIn(view).filter((n) => n >= 1000);

const joint = (terms: string[]): TestRequest => ({ kind: 'joint', terms });

describe('the bridge before a run is revealed', () => {
  it('shows no hidden number anywhere: estimates, t, p, CI, R², F, tests and helpers on the focus', async () => {
    const { bridge } = setup();
    const ctx = context(makeRun('A'));
    const views = [
      await bridge.estimate(ctx),
      await bridge.test(ctx, joint(['educ', 'exper'])),
      await bridge.test(ctx, { kind: 'linear', combination: [{ term: 'educsq100', weight: 1 }], value: 0, direction: '+' }),
      await bridge.test(ctx, {
        kind: 'restrictions',
        restrictions: [{ combination: [{ term: 'leduc_exper', weight: 1 }], value: 0 }],
      }),
      await bridge.helper(ctx, { kind: 'quadratic', term: 'educ', square: 'educsq' }),
    ];
    expect(views.flatMap(leaks)).toEqual([]);
  });

  it('shows the focus and every term built from it only as standard errors, and every other term in full', async () => {
    const { bridge } = setup();
    const view = await bridge.estimate(context(makeRun('A')));
    const states = Object.fromEntries(view.coefs.map((c) => [c.term, c.state]));
    for (const term of builtFromEduc) expect(states[term]).toBe('hidden');
    for (const term of ['const', ...others]) expect(states[term]).toBe('shown');
    expect(view.coefs.find((c) => c.term === 'educ')).toEqual({ state: 'hidden', term: 'educ', se: 0.02, classicalSe: 0.04, hc3: { se: 0.06 } });
    expect(view.fit).toEqual({ state: 'hidden' });
    expect(view).toMatchObject({ visibility: 'hidden', n: 200, mde: 0.0123, rowsLost: { educ: 3 } });
  });

  it('shows diagnostics and tests on other terms, and withholds tests that include a term built from the focus', async () => {
    const { bridge } = setup();
    const ctx = context(makeRun('A'));
    expect((await bridge.test(ctx, { kind: 'reset' })).state).toBe('shown');
    expect((await bridge.test(ctx, joint(['exper', 'expersq']))).state).toBe('shown');
    expect(await bridge.test(ctx, joint(['expersq', 'educ_female']))).toEqual({ state: 'withheld', test: 'joint', terms: ['expersq', 'educ_female'] });
    const nested = await bridge.test(ctx, {
      kind: 'nested',
      against: { runId: 'A0', spec: { ...ctx.run.spec, regressors: [...builtFromEduc, 'female', 'exper', 'expersq'] }, pipelineHash: hash('b'), recipeHash: hash('c') },
    });
    expect(nested.state).toBe('shown');
    const nestedOnFocus = await bridge.test(ctx, {
      kind: 'nested',
      against: { runId: 'A0', spec: { ...ctx.run.spec, regressors: ['educ', ...others] }, pipelineHash: hash('b'), recipeHash: hash('c') },
    });
    expect(nestedOnFocus.state).toBe('withheld');
    expect((await bridge.helper(ctx, { kind: 'quadratic', term: 'exper', square: 'expersq' })).state).toBe('shown');
    expect((await bridge.helper(ctx, { kind: 'logs', term: 'leduc' })).state).toBe('withheld');
  });

  it('refuses to hand out a masked request unmasked', async () => {
    const { bridge, engine } = setup();
    // @ts-expect-error estimate is not an open request
    await expect(bridge.request('estimate', {})).rejects.toThrow('mask');
    expect(engine.calls).toEqual([]);
  });
});

describe('reveal', () => {
  it('logs the look before returning the full result, once', async () => {
    const { bridge, looks } = setup();
    const ctx = context(makeRun('A'));
    await bridge.estimate(ctx);
    const view = await bridge.reveal('A');
    expect(looks).toEqual([{ type: 'look', at, runId: 'A', threadId: 't1' }]);
    expect(view.visibility).toBe('revealed');
    expect(view.coefs.every((c) => c.state === 'shown')).toBe(true);
    expect(view.fit.state).toBe('shown');
    await bridge.reveal('A');
    expect(looks).toHaveLength(1);
  });

  it('logs one look when two reveals of a run race', async () => {
    const { bridge, looks } = setup();
    await bridge.estimate(context(makeRun('A')));
    await Promise.all([bridge.reveal('A'), bridge.reveal('A')]);
    expect(looks).toHaveLength(1);
  });

  it('releases nothing when the log append fails, and works once it succeeds', async () => {
    let fail = true;
    const { bridge, looks } = setup(() => (fail ? Promise.reject(new Error('disk full')) : Promise.resolve()));
    const ctx = context(makeRun('A'));
    await bridge.estimate(ctx);
    await expect(bridge.reveal('A')).rejects.toThrow('disk full');
    expect(leaks(await bridge.estimate(ctx))).toEqual([]);
    expect(leaks(await bridge.test(ctx, joint(['educ'])))).toEqual([]);
    fail = false;
    expect((await bridge.reveal('A')).visibility).toBe('revealed');
    expect(looks).toHaveLength(1);
  });

  it('refuses a run it has not estimated', async () => {
    const { bridge, looks } = setup();
    await expect(bridge.reveal('nope')).rejects.toThrow('estimated');
    expect(looks).toEqual([]);
  });

  it('releases the run’s tests and helpers on the focus too', async () => {
    const { bridge } = setup();
    const ctx = context(makeRun('A'));
    expect((await bridge.test(ctx, joint(['educ']))).state).toBe('withheld');
    await bridge.reveal('A');
    expect((await bridge.test(ctx, joint(['educ']))).state).toBe('shown');
    expect((await bridge.helper(ctx, { kind: 'quadratic', term: 'educ', square: 'educsq' })).state).toBe('shown');
  });

  it('keeps a revealed run revealed, in this session and after the project reopens', async () => {
    const { bridge } = setup();
    const run = makeRun('A');
    await bridge.estimate(context(run));
    await bridge.reveal('A');
    expect((await bridge.estimate(context(run))).visibility).toBe('revealed');

    bridge.open([{ ...run, lookedAt: at }, makeRun('B', { regressors: ['educ'] })]);
    expect((await bridge.estimate(context({ ...run, lookedAt: at }))).visibility).toBe('revealed');
    expect((await bridge.estimate(context(makeRun('B', { regressors: ['educ'] })))).visibility).toBe('hidden');
  });
});

describe('a model after a look', () => {
  it('starts hidden when anything but the SE type changed', async () => {
    const { bridge } = setup();
    await bridge.estimate(context(makeRun('A')));
    await bridge.reveal('A');
    const changed = await bridge.estimate(context(makeRun('C', { regressors: [...builtFromEduc, ...others, 'tenure'] })));
    expect(changed.visibility).toBe('hidden');
    expect(leaks(changed)).toEqual([]);
    const otherSample = await bridge.estimate(context(makeRun('D', { excludeRows: [4] })));
    expect(otherSample.visibility).toBe('hidden');
  });

  it('keeps the estimate and R² visible when only the SE type changed, and withholds t, p, CI and F (rule 10)', async () => {
    const { bridge } = setup();
    await bridge.estimate(context(makeRun('A')));
    await bridge.reveal('A');
    const ctx = context(makeRun('E', {}, 'HC3'));
    const view = await bridge.estimate(ctx);
    expect(view.visibility).toBe('estimate');
    const educ = view.coefs.find((c) => c.term === 'educ');
    expect(educ?.state).toBe('estimate');
    expect(educ && Object.keys(educ).sort()).toEqual(['classicalSe', 'estimate', 'hc3', 'se', 'state', 'term']);
    expect(view.fit.state).toBe('estimate');
    expect(Object.keys(view.fit).sort()).toEqual(['adjR2', 'r2', 'state']);
    expect((await bridge.test(ctx, joint(['educ']))).state).toBe('withheld');
  });
});

describe('the project file', () => {
  it('receives every full result and the tests run on it', async () => {
    const { bridge, recorded } = setup();
    const ctx = context(makeRun('A'));
    await bridge.estimate(ctx);
    await bridge.test(ctx, joint(['educ']));
    const results = recorded.get('A');
    expect(results?.result.coefs.find((c) => c.term === 'educ')?.estimate).toBeGreaterThan(1000);
    expect(results?.tests.map((t) => t.test)).toEqual(['joint']);
  });

  it('re-estimates once the estimand turns small-sample, and not otherwise', async () => {
    const { bridge, engine } = setup();
    const run = makeRun('A');
    await bridge.estimate({ ...context(run), smallSample: false });
    await bridge.estimate({ ...context(run), smallSample: false });
    await bridge.estimate(context(run));
    expect(engine.calls).toEqual(['estimate', 'estimate']);
  });
});
