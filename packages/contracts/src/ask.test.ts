import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { requests as engineRequests } from './engine';
import { ASK_LIMITS, DEFAULT_SETTINGS, ask, askAnswer, askCard, askJob, askJobs, askLine, askRequest, channels, logEntry, project, settings, type AskCard, type AskJob } from './index';

const hash = (c: string) => c.repeat(64);
const at = '2026-12-12T14:31:00.000Z';

/** Every value inside value, itself included, by the dotted path to it. */
function* inside(value: unknown, path: string[] = []): Generator<{ path: string; value: unknown }> {
  yield { path: path.join('.'), value };
  if (typeof value === 'object' && value !== null) for (const [key, inner] of Object.entries(value)) yield* inside(inner, [...path, key]);
}
/** A copy of value with what is at path replaced, or added. */
function put(value: unknown, path: string, to: unknown): unknown {
  if (path === '') return to;
  const [key = '', ...rest] = path.split('.');
  if (Array.isArray(value)) return value.map((inner: unknown, i) => (String(i) === key ? put(inner, rest.join('.'), to) : inner));
  const object = value as Record<string, unknown>;
  return { ...object, [key]: put(object[key], rest.join('.'), to) };
}
const found = (value: unknown, path: string) => [...inside(value)].find((one) => one.path === path)?.value;
/** value once for each object in it, with a key that object's schema doesn't know. */
const withUnknownKeys = (value: unknown) =>
  [...inside(value)].flatMap((one) => (typeof one.value === 'object' && one.value !== null && !Array.isArray(one.value) ? [{ path: one.path, value: put(value, one.path, { ...one.value, estimate: 0.0827 }) }] : []));
/** Asserts a schema takes value and refuses it with an unknown key at any object in it. */
function strictThroughout(schema: z.ZodType, value: unknown) {
  expect(schema.safeParse(value)).toEqual({ success: true, data: value });
  const taken = withUnknownKeys(value).filter((one) => schema.safeParse(one.value).success);
  expect(taken.map((one) => one.path)).toEqual([]);
}
const takes = (schema: z.ZodType, value: unknown) => schema.safeParse(value).success;

// WAGE1 as an ask carries it, with one column of each form; the columns' ids are the request's own.
const columns = [
  { id: 'c1', name: 'wage', type: 'numeric', description: 'average hourly earnings' },
  { id: 'c2', name: 'lwage', type: 'log', builtFrom: { kind: 'log', of: ['c1'] } },
  { id: 'c3', name: 'educ', type: 'numeric' },
  { id: 'c4', name: 'exper', type: 'numeric' },
  { id: 'c5', name: 'region', type: 'categorical', labels: ['south', 'west'] },
  { id: 'c6', name: 'female', type: 'binary', labels: ['0', '1'] },
  { id: 'c7', name: 'educfem', type: 'numeric', builtFrom: { kind: 'interaction', of: ['c3', 'c6'] } },
  { id: 'c8', name: 'femsouth', type: 'binary', labels: ['0', '1'], builtFrom: { kind: 'dummy', where: [{ of: 'c5', is: 'south' }, { of: 'c6', is: '1' }] } },
  { id: 'c9', name: 'schooling', type: 'text', labels: ['college'], builtFrom: { kind: 'other', of: ['c3'] } },
];
const summarised = columns.map((column) => ({ ...column, missing: 'none', distinct: 47, ...(column.type === 'numeric' || column.type === 'log' ? { mean: 5.9, sd: 3.69 } : {}) }));
const dataset = { rows: 526, source: 'CPS 1976', panel: { unit: 'c9', time: 'c4' } };
const meaning = { dataset, columns };
const summaries = {
  dataset,
  columns: summarised,
  codes: [
    { id: 'f1', column: 'c3', code: '-99', share: 4 },
    { id: 'f2', column: 'c5', code: 'None', share: 2 },
  ],
  duplicates: { rows: 12, identifier: false },
};
const expersq = { kind: 'square', of: ['c4'] };
const regions = { kind: 'dummies', of: ['c5'] };
const southern = { kind: 'dummy', where: [{ of: 'c5', is: 'south' }] };
const terms = ['c3', 'c4', expersq, regions, { kind: 'interaction', of: ['c3', southern] }, { kind: 'dummy', where: [{ of: 'c5', is: 'west' }, { of: 'c6', is: '1' }] }, { kind: 'dummy', where: [{ of: 'c4', is: null }] }];
const estimand = { question: 'What is the effect of education on wages?', outcome: { kind: 'log', of: ['c1'] }, focus: 'c3', unit: 'person', reading: 'causal' };
const { question, ...undecided } = estimand;
const design = { ...meaning, estimand, model: { estimator: { kind: 'ols' }, terms } };
const iv = { estimator: { kind: '2sls', endogenous: 'c3', instruments: ['c4', regions] }, terms: ['c3', 'c6'] };
const cardQuestions = [
  { id: 'q1', question: 'Who was left out?' },
  { id: 'q2', question: 'Could rows be missing for a reason?' },
];
const requested: { [J in AskJob]: Record<string, unknown> & { job: J } } = {
  columns: { job: 'columns', ...summaries },
  findings: { job: 'findings', ...summaries },
  estimand: { job: 'estimand', ...meaning, estimand },
  questions: { job: 'questions', ...meaning, estimand: { ...undecided, outcome: null } },
  terms: { job: 'terms', ...design, model: { estimator: null, terms } },
  omitted: { job: 'omitted', ...design },
  badControls: { job: 'badControls', ...design, controls: [{ id: 't1', terms: ['c4', expersq] }, { id: 't2', terms: [regions] }] },
  points: { job: 'points', ...design, model: iv, card: { card: 'mlr2', name: 'Random sampling', questions: cardQuestions } },
  review: {
    job: 'review',
    ...design,
    model: iv,
    se: { type: 'cluster', by: 'c5' },
    cards: [{ card: 'mlr2', name: 'Random sampling', questions: cardQuestions.map((one) => ({ ...one, answer: 'The self-employed', why: 'The survey covers employees' })) }],
  },
};
const why = { reason: 'Labour economics', confidence: 'medium' };
const answers: Record<AskJob, Record<string, unknown>> = {
  columns: {
    descriptions: [{ column: 'c3', description: 'years of schooling', ...why }],
    types: [{ column: 'c5', type: 'categorical', ...why }],
    builtFrom: [{ column: 'c2', form: 'log', of: ['c1'], factor: null, categories: [], ...why }],
  },
  findings: { codes: [{ code: 'f1', verdict: 'notRecorded', ...why }], duplicates: { verdict: 'sameRecord', ...why } },
  estimand: {
    outcome: { column: 'c1', ...why },
    focus: { columns: ['c3', 'c4'], ...why },
    unit: { unit: 'person', ...why },
    reading: { reading: 'causal', ...why },
    builtFromFocus: [{ column: 'c2', ...why }],
  },
  questions: { questions: [{ question, outcome: 'c1', focus: ['c3'], ...why }] },
  terms: { terms: [{ form: 'square', column: 'c4', ...why }] },
  omitted: { candidates: [{ name: 'ability', effectOnOutcome: '+', movesWithFocus: '+', column: null, proxy: 'c4', ...why }] },
  badControls: { controls: [{ control: 't1', verdict: 'fine', ...why }] },
  points: { points: [{ question: 'q1', point: 'The survey may miss casual workers', ...why }] },
  review: { concerns: [{ concern: 'Ability is left out', about: 'mlr4-omitted', ...why }] },
};

// What a summary says of a column whose values few rows hold, or none does, and whether P3.2 lets it (rule 1).
const FEW = 'all but fewer than 10 rows';
const MISSING: [numbers: object, allowed: boolean][] = [
  [{ missing: FEW }, true],
  [{ missing: FEW, distinct: 5 }, false],
  [{ missing: FEW, mean: 5.9 }, false],
  [{ missing: FEW, sd: 3.69 }, false],
  [{ missing: 'all', distinct: 0 }, true],
  [{ missing: 'all', distinct: 1 }, false],
  [{ missing: 'all' }, false],
  [{ missing: 'all', distinct: 0, mean: 5.9 }, false],
  [{ missing: 'all', distinct: 47, mean: 5.9 }, false],
  [{ missing: 'all', distinct: 47, sd: 3.69 }, false],
  [{ missing: 'none' }, false],
  [{ missing: 'fewer than 10 rows' }, false],
  [{ missing: 50 }, false],
  [{ missing: 50, distinct: 5 }, true],
  [{ distinct: 5 }, false],
];

// main parses a request inside ask:send with askRequest, and the domain a job's with askJobs: both must refuse.
function refused(request: unknown): boolean {
  const { job } = request as { job: AskJob };
  const byUnion = !takes(askRequest, request);
  expect(!takes(askJobs[job].request, request)).toBe(byUnion);
  return byUnion;
}
/** What a refused request was refused for, unions' branches included. */
const refusal = (request: unknown) => JSON.stringify(askRequest.safeParse(request).error?.issues ?? 'taken');
const change = (job: AskJob, path: string, to: unknown) => put(requested[job], path, to);
const DATA_JOBS = askJob.extract(['columns', 'findings']).options;
const MODELLING_JOBS = askJob.exclude(['columns', 'findings']).options;
const DESIGN_JOBS = askJob.extract(['terms', 'omitted', 'badControls', 'points', 'review']).options;

describe.each(askJob.options)('a request for %s', (job) => {
  it('is taken when it holds what P3.2 lists, and refused with an unknown key at any object in it (rules 1 and 5)', () => {
    strictThroughout(askRequest, requested[job]);
    strictThroughout(askJobs[job].request, requested[job]);
  });

  it('names every column, code, control and question by an id of its shape', () => {
    const ids = [...inside(requested[job])].filter(({ value }) => typeof value === 'string' && /^[cftq]\d$/.test(value));
    expect(ids.length).toBeGreaterThan(columns.length);
    for (const { path, value } of ids) {
      const letter = String(value).charAt(0);
      for (const id of ['educ', `${letter}0`, `${letter}01`, letter.toUpperCase() + '1', '1', `${letter}1234`, `${letter}1 `, `${letter}1\n`, ''])
        expect(refusal(change(job, path, id)), `${path}: ${id}`).toContain(`an id such as ${letter}1`);
    }
  });

  it('numbers every list of ids from 1', () => {
    const lists = [...inside(requested[job])].filter(({ value }) => Array.isArray(value) && typeof (value[0] as { id?: unknown } | undefined)?.id === 'string');
    for (const { path, value } of lists) {
      const [first, second, ...rest] = value as { id: string }[];
      expect(refusal(change(job, path, [{ ...first, id: second?.id }, { ...second, id: first?.id }, ...rest])), path).toContain('count up from 1');
    }
  });

  it('names no column it doesn’t carry', () => {
    const references = [...inside(requested[job])].filter(({ path, value }) => typeof value === 'string' && /^c\d$/.test(value) && !/^columns\.\d\.id$/.test(path));
    expect(references.length).toBeGreaterThan(5);
    for (const { path } of references) expect(refused(change(job, path, 'c999')), path).toBe(true);
  });

  it('names a dummy’s category only by a label its own column carries, or by nothing', () => {
    const categories = [...inside(requested[job])].filter(({ path }) => path.endsWith('.is'));
    expect(categories.length).toBeGreaterThan(0);
    for (const { path } of categories) {
      expect(refused(change(job, path, null)), path).toBe(false);
      for (const is of ['3.1', 'college']) expect(refused(change(job, path, is)), path).toBe(true);
    }
  });

  it('refuses text over its length, counting characters as Python does', () => {
    const label = ASK_LIMITS.name;
    const texts: [path: RegExp, most: number][] = [
      [/^(dataset\.source|columns\.\d\.description|card\.questions\.\d\.question|cards\.\d\.questions\.\d\.question)$/, ASK_LIMITS.description],
      [/^(columns\.\d\.name|estimand\.unit|card\.name|cards\.\d\.name|codes\.\d\.code)$/, label],
      [/^(estimand\.question|cards\.\d\.questions\.\d\.(answer|why))$/, ASK_LIMITS.question],
    ];
    for (const { path, value } of inside(requested[job])) {
      const most = texts.find(([of]) => of.test(path))?.[1];
      if (typeof value !== 'string' || most === undefined) continue;
      expect(refused(change(job, path, '📈'.repeat(most))), path).toBe(false);
      expect(refused(change(job, path, 'x'.repeat(most + 1))), path).toBe(true);
    }
    for (const { path } of [...inside(requested[job])].filter((one) => one.path.endsWith('.is') || /labels\.\d$/.test(one.path)))
      expect(refusal(change(job, path, 'x'.repeat(label + 1))), path).toContain(`at most ${String(label)} characters`);
    for (const path of ['columns.0.name', 'estimand.unit', 'card.name', 'cards.0.name']) if (found(requested[job], path)) expect(refused(change(job, path, '')), path).toBe(true);
  });

  it('refuses a 501st column, and a 51st label', () => {
    const column = { name: 'wage', type: 'text', ...(job === 'columns' || job === 'findings' ? { missing: 'none', distinct: 18 } : {}) };
    const wide = (n: number) => change(job, 'columns', [...(requested[job].columns as object[]), ...Array.from({ length: n - columns.length }, (_, i) => ({ ...column, id: `c${String(i + 1 + columns.length)}` }))]);
    expect(refused(wide(500))).toBe(false);
    expect(refused(wide(501))).toBe(true);
    expect(refused(change(job, 'columns', []))).toBe(true);
    const labels = (n: number) => change(job, 'columns.4.labels', ['south', 'west', ...Array.from({ length: n - 2 }, (_, i) => `region ${String(i)}`)]);
    expect(refused(labels(50))).toBe(false);
    expect(refused(labels(51))).toBe(true);
  });

  it('takes labels on a categorical, text or binary column alone, none of them twice, so no column’s values fit in it', () => {
    // A column nothing reads the labels of.
    for (const [type, allowed] of Object.entries({ categorical: true, text: true, binary: true, numeric: false, log: false, date: false })) {
      const last = { id: 'c10', name: 'extra', type, ...(job === 'columns' || job === 'findings' ? { missing: 'none', distinct: 18 } : {}) };
      const withLabels = (labels: string[]) => change(job, 'columns', [...(requested[job].columns as object[]), { ...last, labels }]);
      expect(refused(withLabels(['a', 'b'])), type).toBe(!allowed);
      expect(refused(withLabels(['a', 'b', 'a'])), type).toBe(true);
    }
  });

  it('takes no more labels than its rows leave 10 rows each', () => {
    const last = { id: 'c1', name: 'region', type: 'text', labels: ['a', 'b'], ...(job === 'columns' || job === 'findings' ? { missing: 'none', distinct: 3 } : {}) };
    const small = (rows: number) => refusal({ ...requested[job], dataset: { rows }, columns: [last] });
    expect(small(19)).toContain('labels of 10 rows');
    expect(small(20)).not.toContain('labels of 10 rows');
  });

  it('bounds what a column is built from', () => {
    const builtFrom = (value: unknown) => change(job, 'columns.8.builtFrom', value);
    const other = (n: number) => builtFrom({ kind: 'other', of: Array<string>(n).fill('c3') });
    const dummy = (n: number) => builtFrom({ kind: 'dummy', where: Array.from({ length: n }, () => ({ of: 'c5', is: null })) });
    expect([other(500), other(501), other(0)].map(refused)).toEqual([false, true, true]);
    expect([dummy(10), dummy(11), dummy(0)].map(refused)).toEqual([false, true, true]);
  });
});

describe('the bounds of a design', () => {
  // As many different terms as asked for, none a category's.
  const different = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ kind: 'interaction', of: [`c${String((i % 9) + 1)}`, { kind: ['log', 'square', 'cube', 'rescale'][Math.floor(i / 9) % 4], of: [`c${String((Math.floor(i / 36) % 9) + 1)}`] }] }));
  /** Whether a list at path is taken at none, at its limit and one past it. */
  const bounded = (job: AskJob, path: string, most: number, list: (n: number) => unknown[]) => [0, most, most + 1].map((n) => !refused(change(job, path, list(n))));

  it.each(DESIGN_JOBS)('hold for the terms of %s, none of them twice, so no list of categories spells out rows', (job) => {
    expect(bounded(job, 'model.terms', ASK_LIMITS.terms, different)).toEqual([true, true, false]);
    const wage1Row = [['c1', '3.1'], ['c3', '11'], ['c4', '2']].map(([of, is]) => ({ kind: 'dummy', where: [{ of, is }] }));
    expect(refused(change(job, 'model.terms', wage1Row))).toBe(true);
    const row = (region: string, female: string) => ({ kind: 'dummy', where: [{ of: 'c5', is: region }, { of: 'c6', is: female }] });
    expect(refused(change(job, 'model.terms', [row('south', '1'), row('west', '0')]))).toBe(false);
    expect(refused(change(job, 'model.terms', [row('south', '1'), row('west', '0'), row('south', '1')]))).toBe(true);
  });

  it.each(DESIGN_JOBS)('hold for the columns one term of %s names, through every recipe inside it', (job) => {
    const term = (value: unknown) => change(job, 'model.terms', [value]);
    const where = (n: number) => term({ kind: 'dummy', where: Array.from({ length: n }, () => ({ of: 'c5', is: 'south' })) });
    const set = (n: number) => term({ kind: 'dummies', of: Array<string>(n).fill('c5') });
    const product = (n: number): unknown => (n === 1 ? southern : { kind: 'interaction', of: [southern, product(n - 1)] });
    for (const list of [where, set]) expect([0, 10, 11].map((n) => !refused(list(n)))).toEqual([false, true, false]);
    expect([10, 11].map((n) => !refused(term(product(n))))).toEqual([true, false]);
  });

  it('hold for instruments, controls, cards and a card’s questions', () => {
    const numbered = (letter: string, item: object) => (n: number) => Array.from({ length: n }, (_, i) => ({ id: `${letter}${String(i + 1)}`, ...item }));
    for (const job of ['points', 'review'] as const) expect(bounded(job, 'model.estimator.instruments', ASK_LIMITS.instruments, different)).toEqual([false, true, false]);
    expect(bounded('badControls', 'controls', ASK_LIMITS.terms, numbered('t', { terms: ['c4'] }))).toEqual([false, true, false]);
    expect(bounded('badControls', 'controls.0.terms', ASK_LIMITS.terms, different)).toEqual([false, true, false]);
    expect(bounded('points', 'card.questions', ASK_LIMITS.questions, numbered('q', { question: 'Who?' }))).toEqual([false, true, false]);
    expect(bounded('review', 'cards.0.questions', ASK_LIMITS.questions, numbered('q', { question: 'Who?', answer: null }))).toEqual([true, true, false]);
    const [card] = requested.review.cards as object[];
    expect(bounded('review', 'cards', ASK_LIMITS.cards, (n) => Array<unknown>(n).fill(card))).toEqual([true, true, false]);
  });

  it('refuse instruments and a control’s terms given twice', () => {
    expect(refused(change('review', 'model.estimator.instruments', ['c4', 'c4']))).toBe(true);
    expect(refused(change('badControls', 'controls.0.terms', ['c4', 'c4']))).toBe(true);
  });

  it('take SEs clustered only with their column, and every other type without one', () => {
    for (const type of ['classical', 'HC0', 'HC1', 'HC2', 'HC3']) {
      strictThroughout(askRequest, change('review', 'se', { type }));
      expect(refused(change('review', 'se', { type, by: 'c5' }))).toBe(true);
    }
    expect(refused(change('review', 'se', { type: 'cluster' }))).toBe(true);
    for (const job of MODELLING_JOBS) if (job !== 'review') expect(refused({ ...requested[job], se: { type: 'HC1' } })).toBe(true);
  });
});

describe('the numbers from the data', () => {
  it.each(MODELLING_JOBS)('are none in %s but the row count (rule 4)', (job) => {
    for (const number of [{ missing: 'none' }, { distinct: 47 }, { mean: 5.9 }, { sd: 3.69 }]) expect(refused(change(job, 'columns.0', { ...columns[0], ...number }))).toBe(true);
    expect(refused({ ...requested[job], codes: summaries.codes })).toBe(true);
    expect(refused({ ...requested[job], duplicates: summaries.duplicates })).toBe(true);
  });

  describe.each(DATA_JOBS)('in %s', (job) => {
    const inFirst = (numbers: object) => change(job, 'columns.0', { ...summarised[0], ...numbers });
    const wage = { id: 'c1', name: 'wage', type: 'numeric' };
    const withRows = (rows: number, first: object, rest: object = { codes: [], duplicates: null }) => ({ job, dataset: { rows }, columns: [{ ...wage, distinct: 47, ...first }], ...rest });

    it('are no extremes, a missing share in whole percent and 3 significant figures', () => {
      for (const numbers of [{ min: 0.53 }, { max: 24.98 }, { median: 4.65 }, { missing: 3 / 526 }, { missing: 101 }, { missing: -1 }, { missing: '3 rows' }, { mean: 5.8961 }, { sd: 3.6931 }, { distinct: 4.5 }, { distinct: -1 }])
        expect(refused(inFirst(numbers)), JSON.stringify(numbers)).toBe(true);
      for (const missing of ['none', 'fewer than 10 rows', 50]) expect(refused(inFirst({ missing }))).toBe(false);
    });

    it('are a mean and a standard deviation only of a number column with 3 values and 10 rows that aren’t missing', () => {
      for (const number of [{ mean: 0.479 }, { sd: 0.5 }]) {
        for (const [type, allowed] of Object.entries({ numeric: true, binary: false, categorical: false, text: false, date: false }))
          expect(refused(withRows(526, { type, missing: 'none', ...number })), type).toBe(!allowed);
        expect(refused(withRows(526, { type: 'log', missing: 'none', ...number }))).toBe(false);
        for (const [distinct, allowed] of [[2, false], [3, true]] as const) expect(refused(withRows(526, { distinct, missing: 'none', ...number }))).toBe(!allowed);
        for (const [rows, missing, allowed] of [[9, 'none', false], [10, 'none', true], [100, 90, true]] as const)
          expect(refused(withRows(rows, { missing, ...number })), `${String(missing)} of ${String(rows)}`).toBe(!allowed);
      }
    });

    it('are a share only where it can stand for 10 rows', () => {
      const code = (share: number) => ({ codes: [{ id: 'f1', column: 'c1', code: '-99', share }], duplicates: null });
      for (const [rows, share, allowed] of [[100, 1, false], [100, 9, false], [100, 10, true], [1999, 0, false], [2000, 0, true], [100_000, 0, true], [9, 100, false]] as const) {
        expect(refused(withRows(rows, { missing: 'none' }, code(share))), `${String(share)}% of ${String(rows)}`).toBe(!allowed);
        expect(refused(withRows(rows, { missing: share })), `${String(share)}% of ${String(rows)}`).toBe(!allowed);
      }
      // A missing share stands for the rows that hold a value too.
      for (const [rows, missing, allowed] of [[300, 98, false], [100, 91, false], [100, 90, true], [1999, 100, false], [2000, 100, true]] as const)
        expect(refused(withRows(rows, { missing })), `${String(missing)}% of ${String(rows)}`).toBe(!allowed);
      expect(refused(withRows(100, { missing: 'none' }, code(100)))).toBe(false);
      for (const share of [-1, 100.5, 101]) expect(refused(withRows(100_000, { missing: 'none' }, code(share)))).toBe(true);
    });

    it('say nothing of the few rows that hold a value, or of none', () => {
      for (const [numbers, allowed] of MISSING) expect(refused({ job, dataset: { rows: 300 }, columns: [{ ...wage, ...numbers }], codes: [], duplicates: null }), JSON.stringify(numbers)).toBe(!allowed);
    });

    it('are duplicate rows only when there are 10, or none', () => {
      for (const [rows, allowed] of [[0, false], [2, false], [9, false], [10, true], [10.5, false]] as const) expect(refused(change(job, 'duplicates', { rows, identifier: true }))).toBe(!allowed);
      expect(refused(change(job, 'duplicates', null))).toBe(false);
    });

    it('are of 500 codes at most, none of a column twice', () => {
      const codes = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `f${String(i + 1)}`, column: 'c3', code: String(-i), share: 4 }));
      expect(refused(change(job, 'codes', codes(500)))).toBe(false);
      expect(refused(change(job, 'codes', codes(501)))).toBe(true);
      expect(refused(change(job, 'codes.1', { id: 'f2', column: 'c3', code: '-99', share: 4 }))).toBe(true);
      expect(refused(change(job, 'codes.1', { id: 'f2', column: 'c4', code: '-99', share: 4 }))).toBe(false);
    });
  });
});

describe.each(askJob.options)('an answer to %s', (job) => {
  it('is taken when it fits, and refused with an unknown key at any object in it', () => {
    strictThroughout(askJobs[job].answer, answers[job]);
    strictThroughout(askAnswer, { job, ...answers[job] });
  });

  it('is asked for in JSON Schema that structured outputs take', () => {
    const allowed = new Set(['$schema', 'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'anyOf']);
    const check = (schema: Record<string, unknown>) => {
      expect(Object.keys(schema).filter((key) => !allowed.has(key))).toEqual([]);
      expect(['object', 'array', 'string', 'null', 'string,null', 'undefined']).toContain(String(schema.type));
      if (schema.type === 'object') {
        const properties = schema.properties as Record<string, Record<string, unknown>>;
        expect(schema.additionalProperties).toBe(false);
        expect(schema.required).toEqual(Object.keys(properties));
        Object.values(properties).forEach(check);
      }
      if (schema.items) check(schema.items as Record<string, unknown>);
      (schema.anyOf as Record<string, unknown>[] | undefined)?.forEach(check);
    };
    check(z.toJSONSchema(askJobs[job].answer));
  });

  it('holds each choice to its own words', () => {
    const choices = [...inside(answers[job])].filter(({ path }) => /\.(confidence|type|form|verdict|reading|about|effectOnOutcome|movesWithFocus)$/.test(path));
    expect(choices.length).toBeGreaterThan(0);
    for (const { path } of choices) expect(takes(askJobs[job].answer, put(answers[job], path, 'certain')), path).toBe(false);
  });
});

// The cards of P3.0's table: the reasoning cards, never a testable one.
const CARDS_OF: Partial<Record<AskJob, AskCard[]>> = {
  omitted: ['mlr4-omitted', 'fe4-omitted'],
  badControls: ['mlr4-bad', 'fe4-bad'],
  points: ['mlr2', 'mlr4-measurement', 'mlr4-proxy', 'fe2', 'fe4-measurement', 'fe4-feedback', 'fe4-lagged', 're4-unit', 'iv2', 'iv4'],
};
const REASONING: AskCard[] = ['mlr2', 'mlr4-omitted', 'mlr4-measurement', 'mlr4-proxy', 'mlr4-bad', 'fe1', 'fe2', 'fe4-omitted', 'fe4-measurement', 'fe4-bad', 'fe4-feedback', 'fe4-lagged', 're4-unit', 'iv1', 'iv2', 'iv4'];
const TESTABLE = ['mlr1', 'mlr3', 'mlr4', 'mlr5', 'mlr6', 'fe3', 'fe4', 'fe5', 'fe6', 'fe7', 're3', 're4', 're5', 'hausman', 'iv3', 'iv5', 'endogeneity', 'influence'];

describe('the cards', () => {
  it('of a review are every reasoning card and no testable one, with a concern about any of them or a step', () => {
    expect([...askCard.options].sort()).toEqual([...REASONING].sort());
    for (const card of [...REASONING, ...TESTABLE]) expect(refused(change('review', 'cards.0.card', card)), card).toBe(!(REASONING as string[]).includes(card));
    for (const about of [...REASONING, 'model', 'estimand', 'clean', ...TESTABLE, 'result']) expect(takes(askJobs.review.answer, put(answers.review, 'concerns.0.about', about)), about).toBe(!TESTABLE.includes(about) && about !== 'result');
  });

  it('of points are the ones P3.0 lists', () => {
    for (const card of [...REASONING, ...TESTABLE]) expect(refused(change('points', 'card.card', card)), card).toBe(!(CARDS_OF.points as string[]).includes(card));
  });

  it('carry the answers and the "Why?" lines only in a review, and never a note', () => {
    expect(refused(change('points', 'card.questions.0.answer', 'x'))).toBe(true);
    expect(refused(change('review', 'cards.0.questions.0.answer', null))).toBe(false);
    expect(refused(change('review', 'cards.0.note', 'x'))).toBe(true);
  });
});

const tokens = { in: 1200, out: 300 };
const endings = [
  { at, how: 'declined', tokens },
  { at, how: 'unreadable', reason: 'cutOff', tokens },
  { at, how: 'unreadable', reason: 'schema', tokens },
  ...['key', 'model', 'billing', 'busy', 'offline', 'timeout', 'fault'].map((reason) => ({ at, how: 'failed', reason })),
  { at, how: 'stopped' },
];
const answered = (job: AskJob) => ({ at, how: 'answered', answer: { job, ...answers[job] }, tokens });
const { input: send, output: outcome } = channels['ask:send'];

describe.each(askJob.options)('an ask for %s', (job) => {
  const inThread = !(DATA_JOBS as AskJob[]).includes(job);
  const card = CARDS_OF[job]?.[0];
  const place = { dataset: hash('a'), ...(inThread && { threadId: 't1' }), ...(card && { card }) };
  /** The ask as main is sent it, as its line records it and as both lines together tell it. */
  const taken = (where: object, changes: { automatic?: boolean } = {}) => {
    const asked = { id: 'a1', automatic: false, ...where, ...changes };
    const record = { ...asked, at, job, model: 'claude-sonnet-5-6', sent: requested[job] };
    return [takes(send, { ...asked, projectId: 'p1', request: requested[job] }), takes(askLine, { ...record, type: 'sent' }), takes(ask, record)];
  };

  it('comes from where its job is asked, and from nowhere else', () => {
    expect(taken(place)).toEqual([true, true, true]);
    const { dataset: hashed } = place;
    const allowed = CARDS_OF[job] ?? [];
    for (const threadId of [undefined, 't1'])
      for (const from of [undefined, ...REASONING]) {
        const fits = (threadId !== undefined) === inThread && (allowed.length === 0 ? from === undefined : from !== undefined && allowed.includes(from) && (job !== 'points' || from === 'mlr2'));
        expect(taken({ dataset: hashed, ...(threadId && { threadId }), ...(from && { card: from }) }), `${String(threadId)} ${String(from)}`).toEqual([fits, fits, fits]);
      }
  });

  it('goes by itself only where P3.0 says it does', () => {
    const itself = ['columns', 'findings', 'estimand'].includes(job);
    expect(taken(place, { automatic: true })).toEqual([itself, itself, itself]);
  });

  it('is recorded under its own job, with an answer to it', () => {
    const record = { id: 'a1', at, job, automatic: false, model: 'claude-sonnet-5-6', ...place, sent: requested[job] };
    for (const ended of [...endings, answered(job)]) expect(ask.safeParse({ ...record, ended })).toEqual({ success: true, data: { ...record, ended } });
    for (const other of askJob.options.filter((one) => one !== job)) {
      expect(takes(ask, { ...record, ended: answered(other) }), other).toBe(false);
      expect(takes(ask, { ...record, job: other }), other).toBe(false);
      expect(takes(askLine, { ...record, type: 'sent', job: other }), other).toBe(false);
    }
  });
});

describe('the record of an ask', () => {
  const sent = { type: 'sent', id: 'a1', at, job: 'estimand', automatic: true, model: 'claude-sonnet-5-6', dataset: hash('a'), threadId: 't1', sent: requested.estimand };

  it('is a line before it goes and a line of how it ended, and nothing more', () => {
    strictThroughout(askLine, sent);
    for (const ended of [...endings, answered('estimand')]) {
      strictThroughout(askLine, { type: 'ended', id: 'a1', ended });
      strictThroughout(outcome, ended);
    }
    for (const notSent of ['off', 'noKey', 'dailyLimit', 'stopped']) strictThroughout(outcome, { how: 'notSent', why: notSent });
    expect(takes(askLine, { type: 'ended', id: 'a1', ended: { at, how: 'answered', tokens } })).toBe(false);
    expect(takes(askLine, { type: 'ended', id: 'a1', ended: { at, how: 'failed', reason: 'HTTP 500: …' } })).toBe(false);
  });

  it('leaves the model to main', () => {
    const request = { projectId: 'p1', id: 'a1', automatic: true, dataset: hash('a'), threadId: 't1', request: requested.estimand };
    strictThroughout(send, request);
    expect(takes(send, { ...request, model: 'claude-opus-5-6' })).toBe(false);
  });

  it('is noted in the log however it ended', () => {
    for (const { how } of [...endings, answered('estimand')]) expect(takes(logEntry, { at, type: 'ask', askId: 'a1', job: 'estimand', how }), how).toBe(true);
    expect(takes(logEntry, { at, type: 'ask', askId: 'a1', job: 'estimand', how: 'notSent' })).toBe(false);
  });
});

describe('the key (rule 9)', () => {
  const key = 'sk-ant-test-0123456789-abcd';
  const { 'key:save': save, 'key:status': status } = channels;

  it('is taken trimmed, and refused when a header couldn’t hold it or it is too short to be one', () => {
    expect(save.input.safeParse({ key: ` ${key}\n` })).toEqual({ success: true, data: { key } });
    for (const [given, allowed] of [['k'.repeat(19), false], ['k'.repeat(20), true], ['k'.repeat(300), true], ['k'.repeat(301), false], ['  ', false]] as const) expect(takes(save.input, { key: given })).toBe(allowed);
    for (const inner of ['\n', '\r\n', ' ', '\t', '\0', '\u00a0', '“', 'é', '\u007f']) expect(takes(save.input, { key: `sk-ant-test-${inner}0123456789-abcd` }), JSON.stringify(inner)).toBe(false);
    expect(takes(save.input, { key, note: 'x' })).toBe(false);
  });

  it('is never quoted by its refusal', () => {
    expect(save.input.safeParse({ key: `${key}\n${key}` }).error?.message).not.toContain('sk-ant');
  });

  it('lets out no more than its last four characters', () => {
    strictThroughout(save.output, { result: 'saved', lastFour: 'abcd' });
    for (const result of ['notRecognised', 'unreachable', 'noKeychain']) strictThroughout(save.output, { result });
    strictThroughout(status.output, { lastFour: 'ab_-' });
    strictThroughout(status.output, { lastFour: null });
    for (const lastFour of ['abc', 'abcde', 'abcd\n', key]) {
      expect(takes(status.output, { lastFour })).toBe(false);
      expect(takes(save.output, { result: 'saved', lastFour })).toBe(false);
    }
    expect(settings.parse(DEFAULT_SETTINGS)).toEqual(DEFAULT_SETTINGS);
    expect(takes(settings, { ...DEFAULT_SETTINGS, key })).toBe(false);
    expect(takes(settings, { ...DEFAULT_SETTINGS, model: key })).toBe(false);
  });
});

describe('a suggestion', () => {
  const { suggestions } = project.shape;
  const suggested = { id: 's1', askId: 'a1', ...why };
  const onDataset = { dataset: hash('a') };
  const inThread = { threadId: 't1' };
  const field = (name: string, value: unknown) => ({ ...suggested, target: { kind: 'estimandField', ...inThread, field: name }, value });
  const candidate = { name: 'ability', effectOnOutcome: '+', movesWithFocus: '?', column: null, proxy: 'IQ' };
  const variants = {
    description: { ...suggested, target: { kind: 'description', ...onDataset, column: 'educ' }, value: 'years of schooling' },
    type: { ...suggested, target: { kind: 'type', ...onDataset, column: 'region' }, value: 'categorical' },
    builtFrom: { ...suggested, target: { kind: 'builtFrom', ...onDataset, column: 'expersq' }, value: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
    code: { ...suggested, target: { kind: 'finding', ...onDataset, finding: 'code:status:None' }, value: 'realValue' },
    duplicates: { ...suggested, target: { kind: 'finding', ...onDataset, finding: 'duplicates' }, value: 'sameRecord' },
    markMissing: { ...suggested, target: { kind: 'block', ...onDataset, finding: 'code:educ:-99' }, value: { id: 'b1', enabled: true, kind: 'markMissing', params: { columns: ['educ'], values: [-99] } } },
    dropDuplicates: { ...suggested, target: { kind: 'block', ...onDataset, finding: 'duplicates' }, value: { id: 'b1', enabled: true, kind: 'dropDuplicates', params: {} } },
    outcome: field('outcome', { column: 'wage' }),
    focus: field('focus', { interaction: ['educ', 'exper'] }),
    unit: field('unit', 'person'),
    reading: field('reading', 'causal'),
    builtFromFocus: field('builtFromFocus', { column: 'educfem' }),
    question: { ...suggested, target: { kind: 'question', ...inThread }, value: { text: question, outcome: { column: 'wage' }, focus: { column: 'educ' } } },
    term: { ...suggested, target: { kind: 'term', ...inThread }, value: { form: 'square', column: 'exper' } },
    candidate: { ...suggested, target: { kind: 'candidate', ...inThread, card: 'mlr4-omitted' }, value: candidate },
    control: { ...suggested, target: { kind: 'point', ...inThread, card: 'mlr4-bad', control: 'exper' }, value: 'channel', kept: true },
    point: { ...suggested, target: { kind: 'point', ...inThread, card: 'mlr2', question: 'missing' }, value: 'The survey may miss casual workers', kept: true },
    cardConcern: { ...suggested, target: { kind: 'concern', ...inThread, about: { card: 'iv1' } }, value: 'The effect may bend', kept: true },
    stepConcern: { ...suggested, target: { kind: 'concern', ...inThread, about: { step: 'model' } }, value: 'Ability is left out', kept: true },
  };
  type Variant = keyof typeof variants;
  const names = Object.keys(variants) as Variant[];

  it.each(names)('of %s holds its target, its value and nothing else, and is noted in the log by its kind', (name) => {
    const one = variants[name];
    strictThroughout(suggestions, [one]);
    expect(takes(suggestions, [{ ...one, kept: true }])).toBe(['control', 'point', 'cardConcern', 'stepConcern'].includes(name));
    expect(takes(suggestions, [{ ...one, confidence: 'certain' }])).toBe(false);
    expect(takes(logEntry, { at, type: 'suggestion', suggestionId: 's1', askId: 'a1', kind: one.target.kind, became: 'accepted' })).toBe(true);
  });

  it.each<[Variant, string, unknown]>([
    ['description', 'value', 1],
    // A log column's type comes with its recipe (5.1).
    ['type', 'value', 'log'],
    ['builtFrom', 'value.kind', 'bins'],
    // A verdict fits its finding.
    ['code', 'value', 'sameRecord'],
    ['duplicates', 'value', 'realValue'],
    ['code', 'target.finding', 'missing:hours'],
    ['code', 'target.finding', 'code:status'],
    // No answer can ready a block that drops chosen rows (rule 3).
    ['markMissing', 'value', { id: 'b1', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } }],
    ['markMissing', 'value', { id: 'b1', enabled: true, kind: 'filter', params: { column: 'educ', op: '>', value: 3 } }],
    ['outcome', 'value', { interaction: ['educ', 'exper'] }],
    ['focus', 'value', 'causal'],
    ['unit', 'target.field', 'expected'],
    ['reading', 'value', 'descriptive'],
    ['builtFromFocus', 'value', 'educfem'],
    ['question', 'value.outcome', 'wage'],
    ['term', 'value.form', 'cube'],
    ['candidate', 'value.effectOnOutcome', '0'],
    ['candidate', 'value.movesWithFocus', 'up'],
    ['control', 'value', 'A sentence'],
    ['point', 'target.card', 'fe1'],
    ['cardConcern', 'target.about.card', 'mlr3'],
    ['stepConcern', 'target.about.step', 'result'],
  ])('of %s refuses %s as %j', (name, path, value) => {
    expect(takes(suggestions, [put(variants[name], path, value)])).toBe(false);
  });

  it.each([
    ['candidate', CARDS_OF.omitted],
    ['control', CARDS_OF.badControls],
    ['point', CARDS_OF.points],
  ] as [Variant, AskCard[]][])('of %s is on its job’s cards and no other', (name, cards) => {
    for (const card of [...REASONING, ...TESTABLE]) expect(takes(suggestions, [put(variants[name], 'target.card', card)]), card).toBe((cards as string[]).includes(card));
  });
});

describe('the engine’s agentSummary', () => {
  const { payload, result } = engineRequests.agentSummary;
  const asked = { key: { dataset: hash('a'), pipeline: hash('b'), recipes: hash('c') }, columns: [{ column: 'educ', kind: 'numeric' }], level: 'summaries' };
  const column = { column: '3.1', name: 'column 1', labels: [0, 'south'] };
  const summarisedColumn = { ...column, missing: 'fewer than 10 rows', distinct: 18, mean: 12.6, sd: 2.77 };
  const full = { level: 'summaries', columns: [summarisedColumn], codes: [{ column: 'educ', value: -99, share: 4 }], duplicates: { rows: 10, identifier: false } };
  const inResult = (path: string, to: unknown) => takes(result, put(full, path, to));

  it('is asked of the columns and their types alone, never an outcome or a model (rule 4)', () => {
    strictThroughout(payload, asked);
    expect(takes(payload, { ...asked, columns: [] })).toBe(false);
  });

  it('lets out what an ask may carry and nothing else', () => {
    strictThroughout(result, full);
    strictThroughout(result, { level: 'meaning', columns: [column] });
    for (const number of [{ missing: 'none' }, { distinct: 18 }, { mean: 12.6 }, { sd: 2.77 }]) expect(takes(result, { level: 'meaning', columns: [{ ...column, ...number }] })).toBe(false);
  });

  it('holds its numbers to P3.2', () => {
    for (const level of [full, { level: 'meaning', columns: [column] }]) {
      const labels = (n: number) => put(level, 'columns.0.labels', Array.from({ length: n }, (_, i) => i));
      expect([50, 51].map((n) => takes(result, labels(n)))).toEqual([true, false]);
    }
    for (const [numbers, allowed] of MISSING) expect(inResult('columns.0', { ...column, ...numbers }), JSON.stringify(numbers)).toBe(allowed);
    for (const share of [-1, 4.5, 101]) for (const path of ['codes.0.share', 'columns.0.missing']) expect(inResult(path, share), path).toBe(false);
    expect([0, 9, 10].map((rows) => inResult('duplicates.rows', rows))).toEqual([false, false, true]);
    expect(inResult('duplicates', null)).toBe(true);
    expect(inResult('columns.0.mean', 12.5628)).toBe(false);
    for (const number of [{ mean: 0.479 }, { sd: 0.5 }]) for (const [distinct, allowed] of [[2, false], [3, true]] as const) expect(inResult('columns.0', { ...column, missing: 'none', distinct, ...number })).toBe(allowed);
  });
});
