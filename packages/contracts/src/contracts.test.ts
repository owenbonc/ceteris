import { READING } from './reading.test-util';
import { describe, expect, it } from 'vitest';
import { diagnoseResult, estimateResult, helperResult, requests, responseEnvelope, runResults, testResult } from './engine';
import { ESTIMATORS, channels, cleanBlock, columnMeta, dataset, datasetMeta, logEntry, modelSpec, project, projectGroup, seType, termRecipe, testRequest } from './index';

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
  estimator: { kind: 'ols' },
  se: 'HC1',
};
// Wooldridge Example 14.4's fixed effects model on WAGEPAN.
const example144 = { outcome: 'lwage', regressors: ['expersq', 'married', 'union'], estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' };

const wage1Project = {
  id: 'p1',
  name: 'Returns to education',
  createdAt: at,
  track: 'data-first',
  workflow: 'regression',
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
      panel: null,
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
      panel: { unit: 'person', time: null },
      columnRecipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} }, expersq: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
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

  it('refuses the workflow name Phase 1 saved', () => {
    expect(project.safeParse({ ...wage1Project, workflow: 'regression-cross-section' }).success).toBe(false);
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

  it('takes a model only with its estimator, and a panel estimator only with the unit it is estimated with', () => {
    const estimated = (estimator: unknown) => modelSpec.safeParse({ ...example144, estimator }).success;
    expect(modelSpec.parse(example144)).toEqual(example144);
    expect(estimated({ kind: 're', unit: 'nr' })).toBe(true);
    expect(estimated({ kind: 'ols' })).toBe(true);
    expect(estimated(undefined)).toBe(false);
    expect(estimated({ kind: 'fe' })).toBe(false);
    expect(estimated({ kind: 'ols', unit: 'nr' })).toBe(false);
    expect(estimated({ kind: 'be', unit: 'nr' })).toBe(false);
  });

  it('gives fixed and random effects classical SEs or SEs clustered by a column, and nothing else (rule 10)', () => {
    const unclustered = { outcome: example144.outcome, regressors: example144.regressors };
    for (const kind of ['fe', 're']) {
      const estimator = { kind, unit: 'nr' };
      expect(modelSpec.safeParse({ ...unclustered, estimator, se: 'classical' }).success).toBe(true);
      expect(modelSpec.safeParse({ ...example144, estimator }).success).toBe(true);
      expect(modelSpec.safeParse({ ...example144, estimator, clusterBy: 'region' }).success).toBe(true);
      for (const se of ['HC0', 'HC1', 'HC2', 'HC3']) expect(modelSpec.safeParse({ ...unclustered, estimator, se }).success).toBe(false);
    }
  });

  it('takes a model under exactly the SE types its estimator has in the table, HC3 under OLS alone (rule 10)', () => {
    const estimators = [{ kind: 'ols' }, { kind: 'fe', unit: 'nr' }, { kind: 're', unit: 'nr' }, { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] }] as const;
    for (const estimator of estimators) {
      const taken = seType.options.filter((se) => modelSpec.safeParse({ outcome: 'lwage', regressors: ['educ'], estimator, se, ...(se === 'cluster' && { clusterBy: 'nr' }) }).success);
      expect(taken).toEqual(ESTIMATORS[estimator.kind].se);
      expect(taken.includes('HC3')).toBe(estimator.kind === 'ols');
      expect(ESTIMATORS[estimator.kind].byUnit).toBe('unit' in estimator);
    }
  });

  it('takes a 2SLS model of one regressor in the equation and at least one instrument, under classical, HC1 or clustered SEs (P2.3)', () => {
    const iv = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] } };
    const parses = (spec: object) => modelSpec.safeParse({ ...iv, ...spec }).success;
    for (const se of ['classical', 'HC1']) expect(parses({ se })).toBe(true);
    expect(parses({ se: 'cluster', clusterBy: 'city' })).toBe(true);
    for (const se of ['HC0', 'HC2', 'HC3']) expect(parses({ se })).toBe(false);
    expect(parses({ se: 'HC1', estimator: { ...iv.estimator, instruments: [] } })).toBe(false);
    expect(parses({ se: 'HC1', estimator: { ...iv.estimator, endogenous: 'tenure' } })).toBe(false);
    // Refused by the engine, which says why.
    expect(parses({ se: 'HC1', estimator: { ...iv.estimator, instruments: ['exper'] } })).toBe(true);
  });

  it('declares a dataset one row per unit, or a panel by its unit and, when there is one, its time', () => {
    const declared = (panel: unknown) => dataset.safeParse({ ...wage1Project.datasets[0], panel }).success;
    expect(declared(null)).toBe(true);
    expect(declared({ unit: 'nr', time: 'year' })).toBe(true);
    expect(declared({ unit: 'nr', time: null })).toBe(true);
    expect(declared(undefined)).toBe(false);
    expect(declared({ unit: 'nr' })).toBe(false);
    expect(declared({ unit: 'nr', time: 'nr' })).toBe(false);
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
      { kind: 'nested', against: { runId: 'run0', spec: example86, pipelineHash: hash('b'), recipeHash: hash('c'), renamed: [{ name: 'schooling', was: 'educ' }] } },
      { kind: 'hausman' },
      { kind: 'hausman', time: 'year' },
    ];
    for (const test of tests) expect(testRequest.parse(test)).toEqual(test);
    expect(testRequest.safeParse({ kind: 'joint', terms: [] }).success).toBe(false);
    expect(testRequest.safeParse({ kind: 'nested', against: { runId: 'run0', spec: example86, pipelineHash: hash('b'), recipeHash: hash('c'), renamed: [] } }).success).toBe(false);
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
    expect(requests.loadDataset.payload.safeParse({ name: 'wage1.csv', format: 'csv', firstRow: null, saved: null, bytes: new Uint8Array([97]) }).success).toBe(true);
    expect(requests.loadDataset.payload.safeParse({ name: 'wage1.xls', format: 'xls', firstRow: 3, saved: null, bytes: new Uint8Array([97]) }).success).toBe(true);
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
    expect(requests.loadDataset.payload.safeParse({ name: 'x', format: 'sav', firstRow: null, saved: null, bytes: new Uint8Array() }).success).toBe(false);
    expect(requests.loadDataset.payload.safeParse({ name: 'x', format: 'csv', firstRow: 1, saved: null, bytes: new Uint8Array() }).success).toBe(false);
    expect(requests.compareRows.payload.safeParse({ a: { dataset: 'not-a-hash', firstRow: 2, csv: null }, b: { dataset: hash('a'), firstRow: 2, csv: null } }).success).toBe(false);
    expect(requests.rows.payload.safeParse({ key, offset: 0, limit: 5000 }).success).toBe(false);
  });

  it('asks which columns are built from the focus without the model, so the outcome can’t take part (rule 4)', () => {
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], spec: example86 }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], outcome: 'lwage' }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: ['educ'], released: [], unknown: true }).success).toBe(false);
    expect(requests.builtFromFocus.payload.safeParse({ key, focus: [''], released: [] }).success).toBe(false);
  });

  it('takes a panel by its columns, and suggests one from the dataset alone, never an outcome or a model (rule 4)', () => {
    const { suggestPanel, panelShape, healthCheck, summarize } = requests;
    expect(suggestPanel.payload.safeParse({ dataset: hash('a'), firstRow: 2, csv: READING.csv }).success).toBe(true);
    expect(suggestPanel.payload.safeParse({ dataset: hash('a') }).success).toBe(false);
    expect(suggestPanel.payload.safeParse({ dataset: hash('a'), firstRow: 2, csv: READING.csv, outcome: 'lwage' }).success).toBe(false);
    expect(suggestPanel.result.parse(null)).toBeNull();
    expect(suggestPanel.result.safeParse({ unit: 'nr', time: 'year' }).success).toBe(true);
    expect(suggestPanel.result.safeParse({ unit: 'nr', time: null }).success).toBe(false);
    expect(panelShape.payload.safeParse({ key, panel: { unit: 'nr', time: 'year' } }).success).toBe(true);
    expect(panelShape.payload.safeParse({ key, panel: null }).success).toBe(false);
    expect(healthCheck.payload.safeParse({ key, panel: null }).success).toBe(true);
    expect(healthCheck.payload.safeParse({ key }).success).toBe(false);
    const summary = { key, columns: [{ name: 'educ', kind: 'numeric' }], correlate: [], scatter: [] };
    expect(summarize.payload.safeParse(summary).success).toBe(true);
    expect(summarize.payload.safeParse({ ...summary, unit: 'nr' }).success).toBe(true);
  });

  it('describes a panel by its units, and its periods only with a time column', () => {
    const none = { count: 0, rows: [] };
    const wagepan = { units: 545, rowsPerUnit: [8, 8, 8], noUnit: none, periods: { count: 8, balanced: true, repeats: none, noTime: none } };
    expect(requests.panelShape.result.parse(wagepan)).toEqual(wagepan);
    expect(requests.panelShape.result.safeParse({ ...wagepan, periods: null }).success).toBe(true);
    expect(requests.panelShape.result.safeParse({ ...wagepan, periods: undefined }).success).toBe(false);
  });

  it('hands back a sample file’s bytes exactly, from the base64 JSON carries', () => {
    const bytes = new Uint8Array([0, 255, 128, 10, 44]);
    const meta = { name: 'WAGE1', format: 'sample', rows: 526, hash: hash('a'), reading: READING, columns: [] };
    expect(requests.loadSample.result.parse({ meta, bytes: 'AP+ACiw=' })).toEqual({ meta, bytes });
    expect(requests.loadSample.result.safeParse({ meta, bytes: 'not base64!' }).success).toBe(false);
  });

  it('says how a CSV file was split and decoded, and nothing of the kind for another format', () => {
    const accepts = (format: string, csv: unknown) => datasetMeta.safeParse({ name: 'wage', format, rows: 1, hash: hash('a'), reading: { ...READING, csv }, columns: [] }).success;
    for (const separator of [',', ';', '\t', '|']) expect(accepts('csv', { separator, encoding: 'utf-16' })).toBe(true);
    expect(accepts('csv', { separator: ' ', encoding: 'utf-16' })).toBe(false);
    expect(accepts('csv', { separator: ',', encoding: 'latin1' })).toBe(false);
    for (const format of ['csv', 'sample']) expect(accepts(format, null)).toBe(false);
    for (const format of ['xlsx', 'xls', 'dta']) {
      expect(accepts(format, null)).toBe(true);
      expect(accepts(format, READING.csv)).toBe(false);
    }
  });

  // Example 8.1's educ row under HC1, from the Phase 0 spike (P0.4).
  const educ = { term: 'educ', estimate: 0.07891, se: 0.00741, classicalSe: 0.00669, t: 10.65, p: 1e-24, ci: [0.0643, 0.0935], ownSignificant: true, conclusion: { significant: true, borderline: false } };
  const result = {
    estimator: 'ols',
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

  it('takes a panel model’s counts and fit, with no adjusted R², and only a named estimator', () => {
    const unadjusted = { ...result, adjR2: undefined };
    const counts = { units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0 };
    const fe = { ...unadjusted, estimator: 'fe', panel: { ...counts, absorbed: 545, unitShare: 0.46 } };
    const re = { ...unadjusted, estimator: 're', panel: { ...counts, r2: { within: 0.18, between: 0.18, overall: 0.18 }, unitShare: 0.46 } };
    for (const panel of [fe, re]) expect(estimateResult.parse(panel)).toEqual(panel);
    expect(estimateResult.safeParse({ ...result, estimator: undefined }).success).toBe(false);
    expect(estimateResult.safeParse({ ...fe, panel: { ...counts, units: undefined } }).success).toBe(false);
  });

  it('takes a panel’s counts on every fixed and random effects result and on no OLS one, and R² on every OLS one with adjusted R² on OLS alone', () => {
    const panel = { units: 545, rowsPerUnit: [8, 8, 8], belowMost: 0, singletons: 0 };
    const parses = (changes: object) => estimateResult.safeParse({ ...result, ...changes }).success;
    for (const estimator of ['fe', 're']) {
      expect(parses({ estimator, adjR2: undefined, panel })).toBe(true);
      expect(parses({ estimator, adjR2: undefined })).toBe(false);
      expect(parses({ estimator, panel })).toBe(false);
    }
    expect(parses({ panel })).toBe(false);
    expect(parses({ adjR2: undefined })).toBe(false);
    expect(parses({ r2: undefined })).toBe(false);
  });

  it('takes a first stage and a reduced form on every 2SLS result and on no other, with no R² and weak only beside an F', () => {
    const f = { stat: 55.4, p: 0.001, df: [2, 423], classical: { statistic: 55.4, df: [2, 423], p: 0.001 } };
    const none = { kind: 'too-little-variation', unavailable: 'The outcome varies too little.' };
    const reducedForm = { coefs: result.coefs, f };
    const firstStage = { ...reducedForm, partialR2: 0.2, weak: false };
    const parses = (changes: object) => estimateResult.safeParse({ ...result, estimator: '2sls', r2: undefined, adjR2: undefined, firstStage, reducedForm, ...changes }).success;
    expect(parses({})).toBe(true);
    expect(parses({ r2: 0.1 })).toBe(false);
    expect(parses({ firstStage: undefined })).toBe(false);
    expect(parses({ reducedForm: undefined })).toBe(false);
    expect(parses({ firstStage: { ...firstStage, weak: undefined } })).toBe(false);
    expect(parses({ firstStage: { ...firstStage, f: none } })).toBe(false);
    expect(parses({ firstStage: { ...firstStage, f: none, weak: undefined }, reducedForm: { ...reducedForm, f: none } })).toBe(true);
    expect(estimateResult.safeParse({ ...result, firstStage }).success).toBe(false);
    expect(estimateResult.safeParse({ ...result, reducedForm }).success).toBe(false);
  });

  it('sends every recipe the columns have or had with a 2SLS model, and only with one', () => {
    const { payload } = requests.estimate;
    const asked = { key, focus: 'educ', smallSample: false, recipes: {} };
    const iv = { ...example86, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] } };
    const recorded = [{ name: 'lwage', inputs: ['wage'] }];
    expect(payload.safeParse({ ...asked, spec: iv, recorded }).success).toBe(true);
    expect(payload.safeParse({ ...asked, spec: iv, recorded: null }).success).toBe(true);
    expect(payload.safeParse({ ...asked, spec: iv }).success).toBe(false);
    expect(payload.safeParse({ ...asked, spec: example86, recorded }).success).toBe(false);
  });

  it('takes an overall F, or why the clusters give none, never both', () => {
    const none = { kind: 'too-few-clusters', unavailable: 'Some regressors vary in too few groups.' };
    const parses = (f: unknown) => estimateResult.safeParse({ ...result, f }).success;
    expect(parses(none)).toBe(true);
    expect(parses({ ...none, kind: 'other' })).toBe(false);
    expect(parses({ ...none, ...result.f })).toBe(false);
    expect(parses(undefined)).toBe(false);
  });

  it('asks which terms fixed effects can’t hold of a model and the panel’s time, and names them by why', () => {
    const { payload, result: answer } = requests.fixedEffectsTerms;
    expect(payload.safeParse({ key, spec: example144, time: 'year' }).success).toBe(true);
    expect(payload.safeParse({ key, spec: example144, time: null }).success).toBe(true);
    expect(payload.safeParse({ key, spec: example144 }).success).toBe(false);
    expect(payload.safeParse({ key, spec: example86, time: null }).success).toBe(false);
    const example = { neverChange: ['educ', 'black', 'hisp'], collinear: [{ terms: ['exper', 'd81', 'd82'], leaveOut: ['exper'] }] };
    expect(answer.parse(example)).toEqual(example);
    expect(answer.safeParse({ neverChange: [], collinear: [{ terms: ['exper', 'year'], leaveOut: null }] }).success).toBe(true);
    expect(answer.safeParse({ neverChange: [], collinear: [{ terms: ['exper', 'year'], leaveOut: [] }] }).success).toBe(false);
  });

  it('asks whether a variable just dropped can be an instrument, of a 2SLS model that has it, and is answered null (P2.3)', () => {
    const { payload, result: answer } = requests.judgeInstrument;
    const spec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] }, se: 'HC1' };
    const asked = { key, spec, instrument: 'motheduc', recipes: {}, recorded: [{ name: 'lwage', inputs: ['wage'] }] };
    expect(payload.safeParse(asked).success).toBe(true);
    expect(payload.safeParse({ ...asked, recorded: null }).success).toBe(true);
    for (const wrong of [{ recorded: undefined }, { recipes: undefined }, { instrument: 'fatheduc' }, { spec: example86 }]) expect(payload.safeParse({ ...asked, ...wrong }).success).toBe(false);
    expect(answer.parse(null)).toBeNull();
  });

  it('takes the textbook Hausman test beside the robust one, or why it can’t be computed', () => {
    // WAGEPAN's Example 14.4 (P2-7).
    const hausman = { test: 'hausman', statistic: 9.96, df: [3, 544], p: 2.2e-6, reading: 'The estimates differ.', conclusion: { significant: true, borderline: false } };
    const beside = (textbook: unknown) => testResult.safeParse({ ...hausman, textbook }).success;
    expect(beside({ statistic: 28.12, df: 3, p: 3.4e-6 })).toBe(true);
    expect(beside({ unavailable: 'The variance difference isn’t positive definite.' })).toBe(true);
    expect(beside({ statistic: 28.12 })).toBe(false);
    expect(beside({ statistic: 28.12, df: 3, p: 3.4e-6, unavailable: 'x' })).toBe(false);
    expect(beside(undefined)).toBe(false);
    expect(testResult.safeParse({ ...hausman, test: 'joint', textbook: { unavailable: 'x' } }).success).toBe(false);
  });

  it('takes a panel model’s diagnostics without leverage or Cook’s distance', () => {
    const diagnostics = { rows: [0], fitted: [1], residuals: [0.1], qq: { theoretical: [0], sample: [0.1] }, skewness: 0, kurtosis: 3, vif: [], pairs: [] };
    expect(diagnoseResult.parse(diagnostics)).toEqual(diagnostics);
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

  it('counts the units or clusters under clustered SEs, and only there (P2.2)', () => {
    const parses = (changes: object) => estimateResult.safeParse({ ...result, ...changes }).success;
    const clustered = { seType: 'cluster', clusterBy: 'nr' };
    expect(parses({ ...clustered, clusters: 25 })).toBe(true);
    expect(parses(clustered)).toBe(false);
    expect(parses({ clusters: 25 })).toBe(false);
    for (const clusters of [-1, 4.5, '4']) expect(parses({ ...clustered, clusters })).toBe(false);
  });

  it('counts the units that identify a test’s 0/1 terms, or says there is no such term, under clustered SEs only (P2.2)', () => {
    const joint = { test: 'joint', statistic: 4.2, df: [1, 40], p: 0.04, reading: 'union matters.', conclusion: { significant: true, borderline: false } };
    for (const counted of [joint, { ...joint, identifyingUnits: 4 }, { ...joint, identifyingUnits: null }]) expect(testResult.parse(counted)).toEqual(counted);
    for (const identifyingUnits of [-1, 4.5, '4']) expect(testResult.safeParse({ ...joint, identifyingUnits }).success).toBe(false);
  });

  it('carries a typed error with a plain-English message', () => {
    const collinear = { id: '7', ok: false, error: { kind: 'collinear', message: 'educ and educ2 move together exactly.', terms: ['educ', 'educ2'] } };
    expect(responseEnvelope.parse(collinear)).toEqual(collinear);
    expect(responseEnvelope.safeParse({ id: '7', ok: false, error: { kind: 'collinear', message: 'x' } }).success).toBe(false);
    expect(responseEnvelope.safeParse({ id: '7', ok: false, error: { kind: 'oops', message: 'x' } }).success).toBe(false);
  });
});

describe('the refusals the app branches on', () => {
  const parses = (error: object) => responseEnvelope.safeParse({ id: '7', ok: false, error: { message: 'Why, in plain words.', ...error } }).success;

  it('names the regressors that never change within a unit', () => {
    expect(parses({ kind: 'never-changes', terms: ['educ'] })).toBe(true);
    expect(parses({ kind: 'never-changes', terms: [] })).toBe(false);
    expect(parses({ kind: 'never-changes' })).toBe(false);
  });

  it('names the whole set the unit effects make collinear', () => {
    expect(parses({ kind: 'collinear', terms: ['exper', 'd81', 'd82'] })).toBe(true);
    expect(parses({ kind: 'collinear', terms: ['exper'] })).toBe(false);
  });

  it('tells a Hausman test with nothing to compare, and a test the data can’t give, from any other refusal', () => {
    for (const kind of ['nothing-to-compare', 'no-test']) {
      expect(parses({ kind })).toBe(true);
      expect(parses({ kind, terms: ['educ'] })).toBe(false);
    }
    expect(parses({ kind: 'too-few-clusters' })).toBe(false);
  });

  it('names the variables that can’t be instruments, or stay beside one', () => {
    expect(parses({ kind: 'bad-instrument', terms: ['wage'] })).toBe(true);
    expect(parses({ kind: 'bad-instrument' })).toBe(false);
  });

  it('names the column that can’t be a panel’s time', () => {
    expect(parses({ kind: 'not-a-time', column: 'lwage' })).toBe(true);
    expect(parses({ kind: 'not-a-time' })).toBe(false);
  });
});

describe('log.jsonl entries', () => {
  it('accepts the entries the 5.10 label is worked out from', () => {
    const entries = [
      { at, type: 'estimandCreated', threadId: 't1', dataset: hash('a') },
      { at, type: 'estimandDefined', threadId: 't1', question: true, outcome: { column: 'lwage' }, focus: { term: 'r1' } },
      { at, type: 'estimandDefined', threadId: 't1', question: false, outcome: null, focus: { term: 'r1' } },
      { at, type: 'run', runId: 'A', threadId: 't1', spec: example86, pipelineHash: hash('b'), recipeHash: hash('c'), panel: { unit: 'person', time: 'year' } },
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
      { at, type: 'panelChange', dataset: hash('a'), panel: { unit: 'nr', time: 'year' } },
      { at, type: 'panelChange', dataset: hash('a'), panel: null },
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
  const replication = { projectId: 'p1', report: '<!DOCTYPE html>', analysis: { python: 'import pandas\n', helper: 'import numpy\n', stata: 'version 17\n' }, versions };

  it('takes what to write and never where: the path comes from main’s save dialog', () => {
    expect(channels['file:save'].input.parse(report)).toEqual(report);
    expect(channels['file:save'].input.safeParse({ ...report, path: '/tmp/report.html' }).success).toBe(false);
    expect(channels['project:exportPackage'].input.parse(replication)).toEqual(replication);
    // The Python script never goes without the file it imports.
    const python = { name: 'analysis.py', kind: 'python', content: 'import numpy\n' };
    expect(channels['file:save'].input.safeParse(python).success).toBe(false);
    expect(channels['file:save'].input.safeParse({ ...python, helper: 'import numpy\n' }).success).toBe(true);
    expect(channels['project:exportPackage'].input.safeParse({ ...replication, path: '/tmp/package.zip' }).success).toBe(false);
  });

  it('refuses a document past the size cap', () => {
    const huge = 'x'.repeat(2 ** 25 + 1);
    expect(channels['file:save'].input.safeParse({ ...report, content: huge }).success).toBe(false);
    expect(channels['project:exportPackage'].input.safeParse({ ...replication, report: huge }).success).toBe(false);
  });
});
