import { READING } from './reading.test-util';
import { describe, expect, it } from 'vitest';
import { estimateResult, helperResult, requests, responseEnvelope, runResults, testResult } from './engine';
import { channels, cleanBlock, columnMeta, logEntry, modelSpec, project, projectGroup, termRecipe, testRequest } from './index';

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';

// Wooldridge Examples 7.6 and 8.1 on WAGE1, as the app stores them.
const wage1Terms = [
  {
    id: 'r1',
    name: 'marital',
    kind: 'dummies',
    inputs: ['female', 'married'],
    params: {
      dummies: [
        { id: 'mm', name: 'marrmale', values: [0, 1] },
        { id: 'mf', name: 'marrfem', values: [1, 1] },
        { id: 'sf', name: 'singfem', values: [1, 0] },
      ],
      base: [0, 0],
    },
  },
  { id: 'r2', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } },
  { id: 'r3', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } },
  { id: 'r4', name: 'lwage', kind: 'log', inputs: ['wage'], params: { dropNonPositive: false } },
];
const example86 = {
  outcome: 'lwage',
  regressors: ['marrmale', 'marrfem', 'singfem', 'educ', 'exper', 'expersq', 'tenure', 'tenursq'],
  se: 'HC1',
};

const wage1Project = {
  id: 'p1',
  name: 'Returns to education',
  createdAt: at,
  track: 'data-first',
  workflow: 'regression-cross-section',
  datasets: [
    {
      meta: {
        name: 'WAGE1',
        format: 'sample',
        rows: 526,
        hash: hash('a'),
        reading: READING,
        columns: [
          { name: 'wage', kind: 'numeric', description: 'average hourly earnings' },
          { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
          { name: 'expersq', kind: 'numeric', recipe: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
          { name: 'female', kind: 'binary' },
        ],
        source: 'CPS 1976',
      },
      clean: [{ id: 'b1', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } }],
      terms: wage1Terms,
      overlap: [],
      recipeHistory: [{ column: 'lwage', recipe: { kind: 'other', inputs: ['wage'], params: {} } }],
    },
  ],
  pipelines: { [hash('b')]: [] },
  recipes: { [hash('c')]: wage1Terms },
  threads: [
    {
      id: 't1',
      dataset: hash('a'),
      estimand: {
        text: 'What is the effect of education on wages?',
        outcome: { term: 'r4' },
        focus: { column: 'educ' },
        unit: 'person',
        reading: 'causal',
        expected: { sign: '+', why: 'Schooling raises productivity', at },
      },
      smallSample: false,
      lockedRunId: 'run1',
      reached: ['estimand', 'model', 'check', 'result'],
      lockLog: [{ at, runId: 'run1', openCards: ['mlr4'] }],
      cards: [{ card: 'mlr4', status: 'reasoned', answers: { omitted: 'ability' } }],
      robustness: {},
      released: ['nonwhite'],
    },
  ],
  reached: { [hash('a')]: ['data', 'clean', 'summary'] },
  runs: [
    {
      id: 'run1',
      threadId: 't1',
      createdAt: at,
      spec: example86,
      pipelineHash: hash('b'),
      recipeHash: hash('c'),
      tests: [{ kind: 'reset' }, { kind: 'joint', terms: ['exper', 'expersq'] }],
      lookedAt: at,
    },
  ],
};

describe('the project model', () => {
  it('accepts the WAGE1 project of Examples 7.6 and 8.1', () => {
    expect(project.parse(wage1Project)).toEqual(wage1Project);
  });

  it('refuses a thread without its released columns: nothing is filled in for a file that lacks them', () => {
    const saved = wage1Project.threads.map((t) => ({ ...t, released: undefined }));
    expect(project.safeParse({ ...wage1Project, threads: saved }).success).toBe(false);
  });

  it('rejects unknown fields, so a misspelt key fails at the boundary', () => {
    expect(project.safeParse({ ...wage1Project, colour: 'blue' }).success).toBe(false);
  });

  it('keeps results out of the runs the UI holds', () => {
    const withResult = { ...wage1Project, runs: [{ ...wage1Project.runs[0], result: { n: 526 } }] };
    expect(project.safeParse(withResult).success).toBe(false);
  });

  it('names an estimand’s variables by column, term recipe or dummy, never by a name a rename can change', () => {
    const thread = wage1Project.threads[0];
    const withFocus = (focus: unknown) => ({ ...wage1Project, threads: [{ ...thread, estimand: { ...thread?.estimand, focus } }] });
    expect(project.safeParse(withFocus({ term: 'r2' })).success).toBe(true);
    expect(project.safeParse(withFocus({ term: 'r1', dummy: 'mf' })).success).toBe(true);
    expect(project.safeParse(withFocus('educ')).success).toBe(false);
    expect(project.safeParse(withFocus({ column: 'educ', term: 'r2' })).success).toBe(false);
  });

  it('gives a log column its log recipe, and a log recipe to no other column', () => {
    const log = { kind: 'log', inputs: ['wage'], params: {} };
    expect(columnMeta.safeParse({ name: 'lwage', kind: 'log', recipe: log, description: 'log(wage)' }).success).toBe(true);
    expect(columnMeta.safeParse({ name: 'lwage', kind: 'log' }).success).toBe(false);
    expect(columnMeta.safeParse({ name: 'lwage', kind: 'log', recipe: { ...log, inputs: [''] } }).success).toBe(false);
    expect(columnMeta.safeParse({ name: 'lwage', kind: 'numeric', recipe: log }).success).toBe(false);
    expect(columnMeta.safeParse({ name: 'lwage', kind: 'log', recipe: { kind: 'other', inputs: ['wage'], params: {} } }).success).toBe(false);
  });

  it('records what a column is built from, each kind with its own inputs and params', () => {
    const built = (recipe: unknown) => columnMeta.safeParse({ name: 'x', kind: 'numeric', recipe }).success;
    expect(built({ kind: 'power', inputs: ['exper'], params: { power: 2 } })).toBe(true);
    expect(built({ kind: 'power', inputs: ['exper'], params: { power: 4 } })).toBe(false);
    expect(built({ kind: 'interaction', inputs: ['educ', 'female'], params: {} })).toBe(true);
    expect(built({ kind: 'interaction', inputs: ['educ'], params: {} })).toBe(false);
    expect(built({ kind: 'dummies', inputs: ['female', 'married'], params: { values: [0, 1] } })).toBe(true);
    expect(built({ kind: 'dummies', inputs: ['female', 'married'], params: { values: [0] } })).toBe(false);
    expect(built({ kind: 'rescale', inputs: ['exper'], params: { factor: 12 } })).toBe(true);
    expect(built({ kind: 'rescale', inputs: ['exper'], params: { factor: 0 } })).toBe(false);
    expect(built({ kind: 'other', inputs: ['exper', 'educ'], params: {} })).toBe(true);
    expect(built({ kind: 'other', inputs: [], params: {} })).toBe(false);
  });

  it('groups projects by id, outside any project file, each group marked archived or not', () => {
    const group = { id: 'g1', name: 'Dissertation', projects: ['p1'], archived: true };
    expect(projectGroup.parse(group)).toEqual(group);
    expect(projectGroup.safeParse({ ...group, archived: undefined }).success).toBe(false);
    expect(projectGroup.safeParse({ ...group, projects: [''] }).success).toBe(false);
  });

  it('ties cluster-robust SEs to a grouping column', () => {
    expect(modelSpec.safeParse({ ...example86, se: 'cluster', clusterBy: 'numdep' }).success).toBe(true);
    expect(modelSpec.safeParse({ ...example86, se: 'cluster' }).success).toBe(false);
    expect(modelSpec.safeParse({ ...example86, clusterBy: 'numdep' }).success).toBe(false);
  });

  it('rejects a model with no regressor and row positions that are not counts', () => {
    expect(modelSpec.safeParse({ ...example86, regressors: [] }).success).toBe(false);
    expect(modelSpec.safeParse({ ...example86, excludeRows: [-1] }).success).toBe(false);
    expect(modelSpec.safeParse({ ...example86, excludeRows: [2.5] }).success).toBe(false);
  });

  it('refuses term recipes 5.5 does not allow', () => {
    const base = { id: 'r', name: 'x' };
    expect(termRecipe.safeParse({ ...base, kind: 'power', inputs: ['exper'], params: { power: 4 } }).success).toBe(false);
    expect(termRecipe.safeParse({ ...base, kind: 'rescale', inputs: ['wage'], params: { factor: 0 } }).success).toBe(false);
    expect(termRecipe.safeParse({ ...base, kind: 'log', inputs: ['wage'], params: { shift: 1 } }).success).toBe(false);
    expect(termRecipe.safeParse({ ...base, kind: 'interaction', inputs: ['educ'], params: {} }).success).toBe(false);
    const withoutIds = { dummies: [{ name: 'marrfem', values: [1, 1] }], base: [0, 0] };
    expect(termRecipe.safeParse({ ...base, kind: 'dummies', inputs: ['female', 'married'], params: withoutIds }).success).toBe(false);
  });

  it('names every test 5.5 to 5.8 runs, each with its options', () => {
    const tests = [
      { kind: 'white' },
      { kind: 'jarqueBera' },
      { kind: 'breuschPagan' },
      { kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0, direction: '+' },
      { kind: 'linear', combination: [{ term: 'marrfem', weight: 1 }, { term: 'singfem', weight: -1 }], value: 0 },
      {
        kind: 'restrictions',
        restrictions: [
          { combination: [{ term: 'exper', weight: 1 }], value: 0 },
          { combination: [{ term: 'tenure', weight: 1 }], value: 0 },
        ],
      },
      { kind: 'nested', against: { runId: 'run0', spec: example86, pipelineHash: hash('b'), recipeHash: hash('c') } },
    ];
    for (const test of tests) expect(testRequest.parse(test)).toEqual(test);
    expect(testRequest.safeParse({ kind: 'joint', terms: [] }).success).toBe(false);
    expect(testRequest.safeParse({ kind: 'linear', combination: [], value: 0 }).success).toBe(false);
  });
});

describe('engine messages', () => {
  const key = { dataset: hash('a'), pipeline: hash('b'), recipes: hash('c') };

  it('accepts each request the steps send', () => {
    const lwage = { lwage: { kind: 'log', inputs: ['wage'], params: {} } };
    expect(requests.estimate.payload.safeParse({ key, spec: example86, focus: 'educ', smallSample: false, recipes: lwage }).success).toBe(true);
    expect(requests.estimate.payload.safeParse({ key, spec: example86, focus: 'educ', smallSample: false }).success).toBe(false);
    expect(
      requests.helper.payload.safeParse({
        key,
        spec: example86,
        smallSample: true,
        helper: { kind: 'quadratic', term: 'exper', square: 'expersq' },
        recipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} }, expersq: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
      }).success,
    ).toBe(true);
    expect(requests.loadDataset.payload.safeParse({ name: 'wage1.csv', format: 'csv', firstRow: null, bytes: new Uint8Array([97]) }).success).toBe(true);
    expect(requests.loadDataset.payload.safeParse({ name: 'wage1.xls', format: 'xls', firstRow: 3, bytes: new Uint8Array([97]) }).success).toBe(true);
    expect(requests.loadSample.payload.safeParse({ name: 'wage1' }).success).toBe(true);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ', 'educsq'], released: ['size'] }).success).toBe(true);
    expect(requests.builtFromFocus.result.safeParse({ built: ['educ_nonwhite'], releasable: [] }).success).toBe(true);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'] }).success).toBe(false);
    expect(requests.builtFromFocus.result.safeParse({ built: ['educ_nonwhite'] }).success).toBe(false);
  });

  it('refuses a Read as number whose decimal mark is also its thousands separator', () => {
    const style = (decimal: string, thousands: string | null) =>
      cleanBlock.safeParse({ id: 'b', enabled: true, kind: 'readNumber', params: { columns: ['pay'], decimal, thousands, currency: true, percent: false } }).success;
    expect([style(',', '.'), style('.', null), style('.', ' ')]).toEqual([true, true, true]);
    expect([style(',', ','), style('.', '.'), style(' ', null)]).toEqual([false, false, false]);
    expect(cleanBlock.safeParse({ id: 'b', enabled: true, kind: 'readNumber', params: { columns: [], decimal: '.', thousands: null, currency: true, percent: false } }).success).toBe(false);
  });

  it('rejects payloads with the wrong shape', () => {
    expect(requests.loadSample.payload.safeParse({ name: 'wage3' }).success).toBe(false);
    expect(requests.loadDataset.payload.safeParse({ name: 'x', format: 'sav', firstRow: null, bytes: new Uint8Array() }).success).toBe(false);
    expect(requests.loadDataset.payload.safeParse({ name: 'x', format: 'csv', firstRow: 1, bytes: new Uint8Array() }).success).toBe(false);
    expect(requests.compareRows.payload.safeParse({ a: 'not-a-hash', b: hash('a'), firstRows: [2, null] }).success).toBe(false);
    expect(requests.rows.payload.safeParse({ key, offset: 0, limit: 5000 }).success).toBe(false);
  });

  it('asks which columns are built from the focus without the model, so the outcome can’t take part (rule 4)', () => {
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], spec: example86 }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], outcome: 'lwage' }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], unknown: true }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: [''], released: [] }).success).toBe(false);
  });

  it('hands back a sample file’s bytes exactly, from the base64 JSON carries', () => {
    const bytes = new Uint8Array([0, 255, 128, 10, 44]);
    const meta = { name: 'WAGE1', format: 'sample', rows: 526, hash: hash('a'), reading: READING, columns: [] };
    expect(requests.loadSample.result.parse({ meta, bytes: 'AP+ACiw=' })).toEqual({ meta, bytes });
    expect(requests.loadSample.result.safeParse({ meta, bytes: 'not base64!' }).success).toBe(false);
  });

  // Example 8.1's educ row under HC1, from the Phase 0 spike (P0.4).
  const educ = { term: 'educ', estimate: 0.07891, se: 0.00741, classicalSe: 0.00669, t: 10.65, p: 1e-24, ci: [0.0643, 0.0935], ownSignificant: true, conclusion: { significant: true, borderline: false } };
  const result = {
    n: 526,
    df: 517,
    rowsLost: {},
    coefs: [educ],
    binary: [],
    r2: 0.4609,
    adjR2: 0.4525,
    f: { stat: 55.25, p: 1e-60, df: [5, 520], robust: true },
    seType: 'HC1',
    mde: { value: 0.0208, se: 0.0074, unit: 'level' },
  };

  it('accepts a full estimate and rejects one with a missing number', () => {
    expect(estimateResult.parse(result)).toEqual(result);
    expect(estimateResult.safeParse({ ...result, coefs: [{ ...educ, se: Number.NaN }] }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, coefs: [{ ...educ, se: null }] }).success).toBe(false);
  });

  it('takes an overall F, or why the data give none, never both, and the same for the classical and HC3 ones beside it', () => {
    const none = { kind: 'too-little-variation', unavailable: 'The outcome doesn’t vary enough.' };
    const takes = (f: unknown) => estimateResult.safeParse({ ...result, f }).success;
    expect(takes(none)).toBe(true);
    expect(takes({ ...result.f, classical: { statistic: 61.2, df: [2, 522], p: 1e-60 }, hc3: none })).toBe(true);
    expect(takes({ ...result.f, classical: { statistic: 61.2, p: 1e-60 } })).toBe(false);
    expect(takes({ ...result.f, ...none })).toBe(false);
    expect(takes({ ...none, unavailable: '' })).toBe(false);
    expect(takes({ ...none, kind: 'other' })).toBe(false);
    expect(takes({ ...result.f, hc3: { statistic: 61.2, df: [2, 522], p: 1e-60, ...none } })).toBe(false);
  });

  it('takes the minimum detectable effect in one of its four units, with the means it is read at by variable', () => {
    const at = { ...result, mde: { value: 2.1, se: 0.0074, unit: 'percent', at: { exper: 17.02, female: 0.4791 } } };
    expect(estimateResult.parse(at)).toEqual(at);
    expect(estimateResult.safeParse({ ...result, binary: undefined }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, binary: [''] }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, mde: 0.02 }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, mde: { value: 0.02, unit: 'level' } }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, mde: { value: 0.02, unit: 'log' } }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, mde: { value: 2.1, se: 0.0074, unit: 'percent', at: 17.02 } }).success).toBe(false);
  });

  it('rejects a coefficient without the conclusion the engine decides (rule 10)', () => {
    expect(estimateResult.safeParse({ ...result, coefs: [{ ...educ, conclusion: undefined }] }).success).toBe(false);
  });

  it('takes a coefficient whose SEs the data can’t give, column by column: its own p’s verdict exactly with the model’s column, a conclusion only when HC3’s is given too', () => {
    const none = { unavailable: 'The outcome doesn’t vary in the rows that decide it.' };
    const { se, t, p, ci, ownSignificant, conclusion: decided, ...kept } = educ;
    const column = { se, t, p, ci };
    const own = { ...column, ownSignificant };
    const takes = (coef: unknown) => estimateResult.safeParse({ ...result, coefs: [coef] }).success;
    expect(takes({ ...kept, ...none })).toBe(true);
    expect(takes({ ...kept, ...none, classicalSe: none, hc3: none })).toBe(true);
    expect(takes({ ...kept, ...none, hc3: column })).toBe(true);
    expect(takes({ ...kept, ...own, hc3: none })).toBe(true);
    expect(takes({ ...educ, hc3: column })).toBe(true);
    expect(takes({ ...kept, ...column, hc3: none })).toBe(false);
    expect(takes({ ...kept, ...column, conclusion: decided })).toBe(false);
    expect(takes({ ...kept, ...column, conclusion: { ...decided, ownSignificant } })).toBe(false);
    expect(takes({ ...kept, ...none, conclusion: decided })).toBe(false);
    expect(takes({ ...kept, ...own, hc3: none, conclusion: decided })).toBe(false);
    expect(takes({ ...educ, ...none })).toBe(false);
    for (const number of [{ se }, { t }, { p }, { ci }, { ownSignificant }]) expect(takes({ ...kept, ...none, ...number })).toBe(false);
    expect(takes({ ...kept, unavailable: '' })).toBe(false);
    expect(takes({ ...kept })).toBe(false);
  });

  it('takes why there is no minimum detectable effect in its place, never both', () => {
    const none = { unavailable: 'The data can’t give the SE of educ.' };
    expect(estimateResult.safeParse({ ...result, mde: none }).success).toBe(true);
    expect(estimateResult.safeParse({ ...result, mde: { ...result.mde, ...none } }).success).toBe(false);
  });

  it('takes a helper’s reading with its estimate alone when its SE can’t be given', () => {
    const none = { unavailable: 'The data can’t give this SE.' };
    const errors = { se: 0.004, t: 5, p: 0.0001, ci: [0.01, 0.03] };
    const conclusion = { significant: true, borderline: false };
    const takes = (effect: unknown) => helperResult.safeParse({ kind: 'logs', form: 'log-level', effect }).success;
    const own = { ...errors, ownSignificant: true };
    expect(takes({ estimate: 0.02, ...own, conclusion })).toBe(true);
    expect(takes({ estimate: 0.02, ...own, conclusion, hc3: errors })).toBe(true);
    expect(takes({ estimate: 0.02, ...own, hc3: none })).toBe(true);
    // Its own p's verdict comes with that p (5.8).
    expect(takes({ estimate: 0.02, ...errors, conclusion })).toBe(false);
    expect(takes({ estimate: 0.02, ...errors, hc3: none })).toBe(false);
    expect(takes({ estimate: 0.02, ...none, ownSignificant: true })).toBe(false);
    // A combination of coefficients has a conclusion exactly when every SE it rests on is given (rule 10).
    expect(takes({ estimate: 0.02, ...own })).toBe(false);
    expect(takes({ estimate: 0.02, ...own, conclusion, hc3: none })).toBe(false);
    expect(takes({ estimate: 0.02, ...none, conclusion })).toBe(false);
    expect(takes({ estimate: 0.02, se: 0.004, ci: [0.01, 0.03], conclusion })).toBe(false);
    expect(takes({ estimate: 0.02, ...none })).toBe(true);
    expect(takes({ estimate: 0.02, ...none, hc3: none })).toBe(true);
    expect(takes({ estimate: 0.02, ...own, ...none })).toBe(false);
    expect(takes({ estimate: 0.02 })).toBe(false);
    expect(takes({ ...none })).toBe(false);
    const effects = [{ at: 12, estimate: 0.02, ...none, exact: { estimate: 2.1, ...none } }];
    expect(helperResult.safeParse({ kind: 'interaction', form: 'log-level', effects }).success).toBe(true);
  });

  it('takes a quadratic’s turning point with the share of rows past it, or why there is none, and its marginal effect either way', () => {
    const reading = { estimate: 0.02, se: 0.004, ci: [0.01, 0.03] };
    const none = { unavailable: 'The coefficient on expersq is 0.' };
    const marginal = { ...reading, t: 5, p: 0.0001, ownSignificant: true, conclusion: { significant: true, borderline: false } };
    const takes = (rest: object) => helperResult.safeParse({ kind: 'quadratic', form: 'level', at: 17.02, marginal, ...rest }).success;
    expect(takes({ turningPoint: reading, sharePast: 0.4 })).toBe(true);
    expect(takes({ turningPoint: { estimate: 24.4, ...none }, sharePast: 0.4 })).toBe(true);
    expect(takes({ turningPoint: none })).toBe(true);
    expect(takes({ turningPoint: reading })).toBe(false);
    expect(takes({ turningPoint: none, sharePast: 0.4 })).toBe(false);
    expect(takes({ turningPoint: { unavailable: '' } })).toBe(false);
    expect(takes({ sharePast: 0.4 })).toBe(false);
    expect(takes({ turningPoint: none, marginal: undefined })).toBe(false);
  });

  it('rejects a test without the conclusion the engine decides (rule 10)', () => {
    const reset = { test: 'reset', statistic: 1.56, df: [2, 515], p: 0.21, reading: 'RESET doesn’t reject.', conclusion: { significant: false, borderline: false } };
    expect(testResult.parse(reset)).toEqual(reset);
    expect(testResult.safeParse({ ...reset, conclusion: undefined }).success).toBe(false);
  });

  it('takes a test’s numbers, or why the data can’t give it, never both; the engine itself answers only with numbers', () => {
    const numbers = { test: 'reset', statistic: 1.56, p: 0.21, reading: 'RESET doesn’t reject.', conclusion: { significant: false, borderline: false } };
    const none = { test: 'reset', unavailable: 'RESET adds nothing new here.' };
    expect(testResult.parse(none)).toEqual(none);
    expect(testResult.safeParse({ ...numbers, ...none }).success).toBe(false);
    expect(testResult.safeParse({ ...none, p: 0.21 }).success).toBe(false);
    expect(testResult.safeParse({ ...none, unavailable: '' }).success).toBe(false);
    expect(runResults.parse({ result, tests: [{ request: { kind: 'reset' }, result: none }] }).tests[0]?.result).toEqual(none);
    expect(requests.runTest.result.safeParse(numbers).success).toBe(true);
    expect(requests.runTest.result.safeParse(none).success).toBe(false);
  });

  it('carries a typed error with a plain-English message', () => {
    const collinear = { id: '7', ok: false, error: { kind: 'collinear', message: 'educ and educ2 move together exactly.', terms: ['educ', 'educ2'] } };
    expect(responseEnvelope.parse(collinear)).toEqual(collinear);
    expect(responseEnvelope.safeParse({ id: '7', ok: false, error: { kind: 'collinear', message: 'x' } }).success).toBe(false);
    expect(responseEnvelope.safeParse({ id: '7', ok: false, error: { kind: 'oops', message: 'x' } }).success).toBe(false);
  });
});

describe('log.jsonl entries', () => {
  it('accepts the entries the 5.10 label is worked out from', () => {
    const entries = [
      { at, type: 'estimandCreated', threadId: 't1', dataset: hash('a') },
      { at, type: 'estimandDefined', threadId: 't1', question: true, outcome: { column: 'lwage' }, focus: { term: 'r1' } },
      { at, type: 'estimandDefined', threadId: 't1', question: false, outcome: null, focus: { term: 'r1' } },
      { at, type: 'run', runId: 'A', threadId: 't1', spec: example86, pipelineHash: hash('b'), recipeHash: hash('c') },
      { at, type: 'lock', threadId: 't1', runId: 'A', openCards: [] },
      { at, type: 'look', threadId: 't1', runId: 'A' },
      { at, type: 'unlock', threadId: 't1', runId: 'A' },
      { at, type: 'lock', threadId: 't1', runId: 'B', openCards: ['mlr4'], reason: 'tenure affects both education and pay' },
      {
        at,
        type: 'sampleChange',
        dataset: hash('a'),
        pipelineHash: hash('d'),
        change: 'added',
        block: { id: 'b2', enabled: true, kind: 'filter', params: { column: 'age', op: '>=', value: 18 } },
      },
      { at, type: 'release', threadId: 't1', dataset: hash('a'), column: 'size', released: true },
      { at, type: 'release', threadId: 't1', dataset: hash('a'), column: 'size', released: false },
    ];
    for (const entry of entries) expect(logEntry.parse(entry)).toEqual(entry);
  });

  it('rejects an entry without its time or of an unknown type', () => {
    expect(logEntry.safeParse({ type: 'look', threadId: 't1', runId: 'A' }).success).toBe(false);
    expect(logEntry.safeParse({ at, type: 'peek', threadId: 't1', runId: 'A' }).success).toBe(false);
    expect(logEntry.safeParse({ at: 'yesterday', type: 'look', threadId: 't1', runId: 'A' }).success).toBe(false);
  });
});

describe('files main writes', () => {
  const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2', scipy: '1', pandas: '3', statsmodels: '0.14.6', patsy: '1' };
  const report = { name: 'report.html', kind: 'html', content: '<!DOCTYPE html>' };
  const replication = { projectId: 'p1', report: '<!DOCTYPE html>', analysis: 'import pandas\n', versions };

  it('takes what to write and never where: the path comes from main’s save dialog', () => {
    expect(channels['file:save'].input.parse(report)).toEqual(report);
    expect(channels['file:save'].input.safeParse({ ...report, path: '/tmp/report.html' }).success).toBe(false);
    expect(channels['project:exportPackage'].input.parse(replication)).toEqual(replication);
    expect(channels['project:exportPackage'].input.safeParse({ ...replication, path: '/tmp/package.zip' }).success).toBe(false);
  });

  it('refuses a document past the size cap', () => {
    const huge = 'x'.repeat(2 ** 25 + 1);
    expect(channels['file:save'].input.safeParse({ ...report, content: huge }).success).toBe(false);
    expect(channels['project:exportPackage'].input.safeParse({ ...replication, report: huge }).success).toBe(false);
  });
});
