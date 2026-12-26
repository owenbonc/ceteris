import {
  ASK_LIMITS,
  agentSummary,
  askAnswer,
  askJobs,
  askRequest,
  askedFrom,
  datasetMeta,
  suggestion,
  type AgentSummary,
  type AskAnswer,
  type AskEnd,
  type AskJob,
  type AskRequest,
  type CardState,
  type ColumnMeta,
  type Dataset,
  type Estimator,
  type ModelSpec,
  type Project,
  type SuggestionTarget,
  type TermRecipe,
  type VariableRef,
} from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { Story, at, hash } from './fixtures.test-util';
import { buildAsk, confirmCard, dismissSuggestion, readAnswer, recordRun, renameColumn, setCard, suggestionsAt, summaryRequest, threadOf, type AskSubject, type AskedQuestion } from './index';
import wage1File from './wage1.fixture.json';

// A panel of workers whose every number from the data is one nothing else holds, so a search finds it wherever it goes.
const columns: ColumnMeta[] = [
  { name: 'nr', kind: 'numeric', description: 'person identifier' },
  { name: 'year', kind: 'numeric' },
  { name: 'wage', kind: 'numeric', description: 'hourly wage' },
  { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
  { name: 'educ', kind: 'numeric', description: 'years of schooling' },
  { name: 'exper', kind: 'numeric' },
  { name: 'female', kind: 'binary' },
  { name: 'region', kind: 'categorical' },
  { name: 'nearc4', kind: 'binary', description: 'grew up near a four-year college' },
  { name: 'wage100', kind: 'numeric', recipe: { kind: 'rescale', inputs: ['wage'], params: { factor: 60606 } } },
  { name: 'femsouth', kind: 'binary', recipe: { kind: 'dummies', inputs: ['female', 'region'], params: { values: [1, 'south'] } } },
  { name: 'occ', kind: 'text' },
];
const terms: TermRecipe[] = [
  { id: 'r1', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 }, note: 'note 70001' },
  {
    id: 'r2',
    name: 'regions',
    kind: 'dummies',
    inputs: ['region'],
    params: { base: ['north'], dummies: [{ id: 'd1', name: 'south', values: ['south'] }, { id: 'd2', name: 'west', values: ['west'] }] },
  },
  { id: 'r3', name: 'years', kind: 'dummies', inputs: ['year'], params: { base: [80808], dummies: [{ id: 'd1', name: 'y1', values: [80809] }, { id: 'd2', name: 'y2', values: [80810] }] } },
  { id: 'r4', name: 'educ_south', kind: 'interaction', inputs: ['educ', 'south'], params: {} },
  { id: 'r5', name: 'educ10', kind: 'rescale', inputs: ['educ'], params: { factor: 60607 } },
  { id: 'r6', name: 'lexper', kind: 'log', inputs: ['exper'], params: { dropNonPositive: true } },
];
const workers: Dataset = {
  meta: { name: 'secret-file.csv', format: 'csv', rows: 4360, hash: hash('a'), columns, source: 'NLSY, 1980 to 1987' },
  clean: [],
  terms,
  overlap: [],
  recipeHistory: [],
  panel: { unit: 'nr', time: 'year' },
};

type Summaries = Extract<AgentSummary, { level: 'summaries' }>;
const LABELS: Record<string, (string | number)[]> = { female: [0, 1], region: ['north', 'south'], nearc4: [1, 0], femsouth: [0, 1], occ: ['clerk', 'nurse'] };
/** What the engine answers of these columns, written to its contract; west is held by fewer than 10 rows, so it's no label. */
function summarise(project: Project, subject: AskSubject, change: Partial<Summaries> = {}): AgentSummary {
  const { level, columns: asked } = summaryRequest(project, subject);
  const named = asked.map(({ column, kind }) => ({ column, name: column, ...(['categorical', 'text', 'binary'].includes(kind) && { labels: LABELS[column] ?? [] }) }));
  if (level === 'meaning') return agentSummary.parse({ level, columns: named });
  return agentSummary.parse({
    level,
    columns: named.map((column, i) => ({ ...column, missing: 37, distinct: 7100 + i, ...(['numeric', 'log'].includes(asked[i]?.kind ?? '') && { mean: 98700, sd: 45600 }) })),
    codes: [
      { column: 'exper', value: -99, share: 23 },
      { column: 'occ', value: 'None', share: 29 },
    ],
    duplicates: { rows: 8819, identifier: true },
    ...change,
  });
}

const CARDS: CardState[] = [
  {
    card: 'mlr2',
    status: 'reasoned',
    answers: { cut: 'x', missing: 'unsure', groups: 'region' },
    note: 'card note 70002',
  },
  { card: 'mlr4-omitted', status: 'cant-test', answers: { candidates: [{ name: 'ability', effect: '+', moves: '?' }], selected: 'ability' }, note: 'card note 70003' },
  { card: 'mlr4-measurement', status: 'cant-test', answers: { recorded: { educ: 'self-reported' } } },
  { card: 'mlr4-bad', status: 'cant-test', answers: { controls: { exper: { channel: 'maybe' } }, debatable: [{ column: 'exper' }] } },
  { card: 'mlr1', status: 'violated', answers: { reset: 70004 }, note: 'card note 70005' },
  {
    card: 'iv4',
    status: 'reasoned',
    answers: {
      instruments: [
        { instrument: { column: 'nearc4' }, endogenous: { column: 'exper' }, only: 'no', onlyWhy: 'of another regressor', reasoned: true },
        { instrument: { column: 'nearc4' }, endogenous: { column: 'educ' }, only: 'yes', onlyWhy: 'Colleges don’t set wages', reasoned: true },
      ],
    },
  },
];
const ESTIMATORS: Record<Estimator['kind'], Estimator> = {
  ols: { kind: 'ols' },
  fe: { kind: 'fe', unit: 'nr' },
  re: { kind: 're', unit: 'nr' },
  '2sls': { kind: '2sls', endogenous: 'educ', instruments: ['nearc4', 'y1'] },
};
const KINDS = Object.keys(ESTIMATORS) as Estimator['kind'][];
const REGRESSORS = ['educ', 'exper', 'expersq', 'south', 'west', 'y1', 'educ_south'];

const spec = (kind: Estimator['kind']): ModelSpec => ({ outcome: 'lwage', regressors: REGRESSORS, estimator: ESTIMATORS[kind], se: 'cluster', clusterBy: 'region' });
/**
 * An estimated, locked and looked-at project holding all the model can: notes, tests, a lock's reasons, robustness rows,
 * the expected sign, a second estimand and Clean's values, each with a number of its own.
 */
function locked(kind: Estimator['kind'], dataset: Dataset = workers): Story {
  const story = new Story().dataset(dataset).estimand('t1', 2).set('t1', 3, { unit: 'a person in a year', reading: 'causal', expected: { sign: '+', why: 'my prediction 70008', at: at(3) } });
  story.apply(
    recordRun(story.project, {
      run: {
        id: 'run1',
        threadId: 't1',
        createdAt: at(4),
        spec: spec(kind),
        pipelineHash: hash('b'),
        recipeHash: hash('c'),
        tests: [{ kind: 'linear', combination: [{ term: 'educ', weight: 70009 }], value: 70010 }],
        note: 'run note 70011',
        lookedAt: at(6),
      },
      clean: dataset.clean,
      terms: dataset.terms,
      n: 200,
      now: at(4),
    }),
  );
  for (const card of CARDS) story.project = setCard(story.project, { threadId: 't1', card });
  story.lock('t1', 'run1', 6).standardRun('t1', 'run2', ['educ', 'exper'], 7, 'classical', [70006, 70007]).promote('t1', 'run2', 7, true);
  story.project = {
    ...story.project,
    name: 'Secret project 70012',
    threads: story.project.threads.map((t) => ({ ...t, lockLog: t.lockLog.map((l) => ({ ...l, reason: 'reason 70013' })) })),
  };
  return story.blank('t2', 7).set('t2', 7, { text: 'Another estimand, 70014?', outcome: { column: 'exper' }, focus: { column: 'female' } });
}
const HELD = Array.from({ length: 14 }, (_, i) => String(70001 + i));
/** Every number of the fixtures' data, by where it stands. */
const DATA = ['98700', '45600', '8819', '80808', '80809', '80810', '60606', '60607', ...Array.from({ length: 12 }, (_, i) => String(7100 + i))];

const CARD_QUESTIONS: [AskedQuestion, AskedQuestion] = [
  { key: 'cut', question: 'Was the sample cut on anything?' },
  { key: 'missing', question: 'Could rows be missing for a reason?' },
];
const SUBJECTS: { [J in AskJob]: AskSubject & { job: J } } = {
  columns: { job: 'columns', dataset: hash('a') },
  findings: { job: 'findings', dataset: hash('a') },
  estimand: { job: 'estimand', threadId: 't1' },
  questions: { job: 'questions', threadId: 't1' },
  terms: { job: 'terms', threadId: 't1', draft: { outcome: 'lwage', regressors: REGRESSORS, estimator: 'ols', se: { se: 'HC1' }, excludeRows: [70006] } },
  omitted: { job: 'omitted', threadId: 't1', card: 'mlr4-omitted', runId: 'run1' },
  badControls: {
    job: 'badControls',
    threadId: 't1',
    card: 'mlr4-bad',
    runId: 'run1',
    controls: [
      { key: 'exper', terms: ['exper', 'expersq'] },
      { key: 'regions', terms: ['south', 'west'] },
      { key: 'years', terms: ['y1'] },
    ],
  },
  points: { job: 'points', threadId: 't1', card: 'mlr2', runId: 'run1', name: 'MLR.2 Random sampling', questions: CARD_QUESTIONS },
  review: {
    job: 'review',
    threadId: 't1',
    runId: 'run1',
    cards: [
      { card: 'mlr2', name: 'MLR.2 Random sampling', questions: [{ ...CARD_QUESTIONS[0], choices: { x: 'On a regressor' } }, { key: 'missing', question: 'Could rows be missing for a reason?' }, { key: 'groups', question: 'Do observations come in groups?' }] },
      { card: 'mlr4-omitted', name: 'Omitted variables', questions: [{ key: 'effect:ability', question: 'Ability’s effect on lwage', choices: { '+': 'Raises it' } }, { key: 'effect:luck', question: 'Luck’s effect on lwage' }] },
      { card: 'mlr4-measurement', name: 'Measurement error', questions: [{ key: 'recorded:educ', question: 'How was educ recorded?' }] },
      { card: 'mlr4-bad', name: 'Bad controls', questions: [{ key: 'channel:exper', question: 'Is exper a channel of educ?' }, { key: 'caused:exper', question: 'Is exper caused by lwage?' }] },
      { card: 'iv4', name: '2SLS.4 Exogenous instruments', questions: [{ key: 'only:nearc4', question: 'Does nearc4 affect lwage only through educ?' }] },
    ],
  },
};
const JOBS = Object.keys(SUBJECTS) as AskJob[];
const MODELLING: AskJob[] = JOBS.filter((job) => job !== 'columns' && job !== 'findings');

const ask = <J extends AskJob>(project: Project, subject: AskSubject & { job: J }, change?: Partial<Summaries>) =>
  buildAsk(project, { subject, summary: summarise(project, subject, change) }) as Extract<AskRequest, { job: J }>;
/** The request, once it fits its job's schema. */
function fitted<J extends AskJob>(job: J, request: AskRequest) {
  expect(askJobs[job].request.safeParse(request).error).toBeUndefined();
  return request as Extract<AskRequest, { job: J }>;
}
/** What a request says, its ids replaced by the names of the columns they stand for. */
const named = (request: AskRequest, value: unknown) =>
  JSON.parse(JSON.stringify(value).replace(/"(c\d+)"/g, (_, id: string) => JSON.stringify(request.columns.find((c) => c.id === id)?.name))) as unknown;
function* numbersIn(value: unknown): Generator<number> {
  if (typeof value === 'number') yield value;
  else if (typeof value === 'object' && value !== null) for (const inner of Object.values(value)) yield* numbersIn(inner);
}

describe.each(KINDS)('the asks about a %s model', (kind) => {
  const { project } = locked(kind);

  it.each(JOBS)('%s fits its schema, from the place its job is asked', (job) => {
    const request = ask(project, SUBJECTS[job]);
    expect(askJobs[job].request.safeParse(request)).toEqual({ success: true, data: request });
    const { threadId, card } = { threadId: undefined, card: undefined, ...SUBJECTS[job] } as { threadId?: string; card?: never };
    expect(askedFrom(request, { automatic: false, threadId, card })).toBe(true);
  });

  it.each(JOBS)('%s holds nothing the project keeps to itself: no note, test, row, prediction, reason or other estimand (rules 1 and 5)', (job) => {
    const sent = JSON.stringify(ask(project, SUBJECTS[job]));
    for (const secret of [...HELD, 'secret-file', 'Secret project', 'prediction', 'Another estimand', 'violated', 'reasoned', 'run1', hash('a')]) expect(sent, secret).not.toContain(secret);
    for (const held of HELD) expect(JSON.stringify(project), held).toContain(held);
  });

  it.each(MODELLING)('%s holds no number from the data but the row count (rule 4)', (job) => {
    const request = ask(project, SUBJECTS[job]);
    expect([...numbersIn(request)]).toEqual([4360]);
    const sent = JSON.stringify(request);
    for (const number of DATA) expect(sent, number).not.toContain(number);
  });

  it('the estimator goes by its kind, 2SLS’s with its endogenous regressor and instruments', () => {
    for (const job of ['omitted', 'badControls', 'points', 'review'] as const) {
      const request = ask(project, SUBJECTS[job]);
      expect(named(request, request.model.estimator)).toEqual(
        kind === '2sls' ? { kind, endogenous: 'educ', instruments: ['nearc4', { kind: 'dummy', where: [{ of: 'year', is: null }] }] } : { kind },
      );
    }
  });
});

describe('a request’s data', () => {
  const { project } = locked('ols');

  it('is asked for at the job’s level, the model’s own columns first', () => {
    for (const job of JOBS) expect(summaryRequest(project, SUBJECTS[job]).level).toBe(MODELLING.includes(job) ? 'meaning' : 'summaries');
    const order = (job: AskJob) => summaryRequest(project, SUBJECTS[job]).columns.map((c) => c.column);
    expect(order('omitted')).toEqual(['lwage', 'educ', 'nr', 'year', 'exper', 'region', 'wage', 'female', 'nearc4', 'wage100', 'femsouth', 'occ']);
    expect(summaryRequest(project, SUBJECTS.columns).columns).toContainEqual({ column: 'lwage', kind: 'log' });
    for (const job of JOBS) expect(new Set(order(job))).toEqual(new Set(columns.map((c) => c.name)));
  });

  it('refuses a summary of another level, which would carry numbers into a modelling job (rule 4)', () => {
    const summary = summarise(project, SUBJECTS.columns);
    expect(() => buildAsk(project, { subject: SUBJECTS.estimand, summary })).toThrow();
    expect(() => buildAsk(project, { subject: SUBJECTS.columns, summary: summarise(project, SUBJECTS.estimand) })).toThrow();
  });

  it('holds every column with its meaning and what it is built from, a rescale without its factor', () => {
    const request = ask(project, SUBJECTS.columns);
    expect(request.dataset).toEqual({ rows: 4360, source: 'NLSY, 1980 to 1987', panel: { unit: 'c1', time: 'c2' } });
    expect(named(request, request.columns.map(({ id: _id, missing: _missing, distinct: _distinct, mean: _mean, sd: _sd, ...column }) => column))).toEqual([
      { name: 'nr', type: 'numeric', description: 'person identifier' },
      { name: 'year', type: 'numeric' },
      { name: 'wage', type: 'numeric', description: 'hourly wage' },
      { name: 'lwage', type: 'log', builtFrom: { kind: 'log', of: ['wage'] } },
      { name: 'educ', type: 'numeric', description: 'years of schooling' },
      { name: 'exper', type: 'numeric' },
      { name: 'female', type: 'binary', labels: ['0', '1'] },
      { name: 'region', type: 'categorical', labels: ['north', 'south'] },
      { name: 'nearc4', type: 'binary', labels: ['1', '0'], description: 'grew up near a four-year college' },
      { name: 'wage100', type: 'numeric', builtFrom: { kind: 'rescale', of: ['wage'] } },
      { name: 'femsouth', type: 'binary', labels: ['0', '1'], builtFrom: { kind: 'dummy', where: [{ of: 'female', is: '1' }, { of: 'region', is: 'south' }] } },
      { name: 'occ', type: 'text', labels: ['clerk', 'nurse'] },
    ]);
  });

  it.each(['columns', 'findings'] as const)('in %s holds the summary’s numbers as given and none of its own (rule 1)', (job) => {
    const summary = summarise(project, SUBJECTS[job]) as Summaries;
    const request = ask(project, SUBJECTS[job]);
    expect(request.columns.map(({ missing, distinct, mean, sd }) => ({ missing, distinct, mean, sd }))).toEqual(summary.columns.map(({ missing, distinct, mean, sd }) => ({ missing, distinct, mean, sd })));
    expect(named(request, request.codes)).toEqual([
      { id: 'f1', column: 'exper', code: '-99', share: 23 },
      { id: 'f2', column: 'occ', code: 'None', share: 29 },
    ]);
    expect(request.duplicates).toEqual({ rows: 8819, identifier: true });
    expect([...numbersIn(request)].filter((n) => n !== 4360 && ![...numbersIn(summary)].includes(n))).toEqual([]);
  });

  it('holds text cut to its length in whole characters, each label and code once', () => {
    const long = (n: number) => '📈'.repeat(n);
    const story = locked('ols', {
      ...workers,
      meta: { ...workers.meta, source: long(301), columns: columns.map((c) => (c.name === 'occ' ? { ...c, description: long(301) } : c)) },
    });
    story.set('t2', 8, { text: long(501), unit: ` ${long(81)}` });
    const twins = [`${long(80)}a`, `${long(80)}b`];
    const summary = summarise(story.project, SUBJECTS.columns, { codes: [...twins, 'x'].map((value) => ({ column: 'occ', value, share: 5 })) });
    summary.columns = summary.columns.map((c) => (c.column === 'occ' ? { ...c, name: long(81), labels: [...twins, 'clerk'] } : c));
    const request = fitted('columns', buildAsk(story.project, { subject: SUBJECTS.columns, summary }));
    expect(request.dataset.source).toBe(long(300));
    expect(request.columns.at(-1)).toMatchObject({ name: long(80), description: long(300), labels: [long(80), 'clerk'] });
    expect(request.codes.map(({ id, code }) => [id, code])).toEqual([['f1', long(80)], ['f2', 'x']]);
    const { estimand } = fitted('estimand', ask(story.project, { job: 'estimand', threadId: 't2' }));
    expect(estimand).toMatchObject({ question: long(500), unit: long(80) });
  });

  it('carries 500 columns at most, the model’s own among them, and names none it left out', () => {
    const extra = Array.from({ length: 600 }, (_, i): ColumnMeta => ({ name: `x${String(i)}`, kind: 'numeric' }));
    const wide = { ...workers, meta: { ...workers.meta, columns: [...extra, ...columns, { name: 'mix', kind: 'numeric', recipe: { kind: 'other', inputs: ['x0', 'x599'], params: {} } } as ColumnMeta, { name: 'gone', kind: 'numeric', recipe: { kind: 'power', inputs: ['x599'], params: { power: 2 } } } as ColumnMeta] } };
    for (const job of JOBS) {
      const { project: project_ } = locked('2sls', wide);
      const asked = () => ask(project_, SUBJECTS[job], { codes: [{ column: 'x599', value: 9, share: 9 }, { column: 'x0', value: 9, share: 9 }] });
      expect(asked, job).not.toThrow();
      const request = asked();
      expect(askJobs[job].request.safeParse(request).error, job).toBeUndefined();
      expect(request.columns).toHaveLength(500);
      expect(request.dataset.panel).toBeDefined();
      if ('codes' in request) expect(named(request, request.codes)).toMatchObject([{ id: 'f1', column: 'x0' }]);
      if ('model' in request) expect(request.columns.map((c) => c.name)).toEqual(expect.arrayContaining(['lwage', 'educ', 'exper', 'region', 'year', 'nr']));
    }
    // What a carried column is built from goes as far as its columns are carried.
    const near = { ...wide, meta: { ...wide.meta, columns: [...wide.meta.columns.slice(-2), ...wide.meta.columns.slice(0, -2)] } };
    const request = ask(locked('ols', near).project, SUBJECTS.columns);
    const about = (name: string) => request.columns.find((c) => c.name === name);
    expect(named(request, about('mix')?.builtFrom)).toEqual({ kind: 'other', of: ['x0'] });
    expect(about('gone')).not.toHaveProperty('builtFrom');
  });

  it('is of the types now, whatever the summary was asked under', () => {
    const summary = summarise(project, SUBJECTS.columns);
    const retyped = { ...project, datasets: project.datasets.map((d) => ({ ...d, meta: { ...d.meta, columns: d.meta.columns.map((c) => (c.name === 'region' ? { name: c.name, kind: 'numeric' as const } : c.name === 'exper' ? { name: c.name, kind: 'text' as const } : c)) } })) };
    const request = fitted('columns', buildAsk(retyped, { subject: SUBJECTS.columns, summary }));
    expect(request.columns.find((c) => c.name === 'region')).not.toHaveProperty('labels');
    expect(request.columns.find((c) => c.name === 'exper')).not.toHaveProperty('mean');
  });
});

describe('a request’s design', () => {
  const { project } = locked('ols');

  it('names the estimand and the equation by structure: a whole set of dummies as one, a category only by a label sent', () => {
    const request = ask(project, SUBJECTS.omitted);
    expect(named(request, request.estimand)).toEqual({ question: 'What is the effect of education on wages?', outcome: 'lwage', focus: 'educ', unit: 'a person in a year', reading: 'causal' });
    expect(named(request, request.model.terms)).toEqual([
      'educ',
      'exper',
      { kind: 'square', of: ['exper'] },
      { kind: 'dummies', of: ['region'] },
      { kind: 'dummy', where: [{ of: 'year', is: null }] },
      { kind: 'interaction', of: ['educ', { kind: 'dummy', where: [{ of: 'region', is: 'south' }] }] },
    ]);
  });

  it('leaves the question out while asking for one, and holds what the user has chosen', () => {
    const request = ask(project, SUBJECTS.questions);
    expect(request.estimand).not.toHaveProperty('question');
    expect(named(request, request.estimand)).toEqual({ outcome: 'lwage', focus: 'educ', unit: 'a person in a year', reading: 'causal' });
  });

  it('of a draft is the draft’s, with no estimator until a panel’s user has chosen one', () => {
    const draft = { outcome: 'lwage', regressors: ['educ', 'west', 'educ10', 'lexper'], estimator: null, se: { se: 'HC1' as const } };
    const request = ask(project, { job: 'terms', threadId: 't1', draft });
    expect(request.model.estimator).toBeNull();
    // west's rows are too few for a label, and it is only part of its set.
    expect(named(request, request.model.terms)).toEqual(['educ', { kind: 'dummy', where: [{ of: 'region', is: null }] }, { kind: 'rescale', of: ['educ'] }, { kind: 'log', of: ['exper'] }]);
    const flat = locked('ols', { ...workers, panel: null });
    expect(ask(flat.project, { job: 'terms', threadId: 't1', draft }).model.estimator).toEqual({ kind: 'ols' });
    const iv = ask(project, { job: 'terms', threadId: 't1', draft: { ...draft, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['nearc4'] } } });
    expect(named(iv, iv.model.estimator)).toEqual({ kind: '2sls', endogenous: 'educ', instruments: ['nearc4'] });
  });

  it('sends no term twice: two categories whose names are withheld go as one', () => {
    const request = ask(project, { job: 'terms', threadId: 't1', draft: { outcome: 'lwage', regressors: ['educ', 'y1', 'y2', 'educ'], estimator: 'ols', se: { se: 'HC1' } } });
    expect(named(request, request.model.terms)).toEqual(['educ', { kind: 'dummies', of: ['year'] }]);
    const months: TermRecipe = { id: 'r7', name: 'months', kind: 'dummies', inputs: ['year'], params: { base: [0], dummies: [1, 2, 3].map((n) => ({ id: `d${String(n)}`, name: `m${String(n)}`, values: [n] })) } };
    const story = locked('ols', { ...workers, terms: [...terms, months] });
    const twice = ask(story.project, { job: 'terms', threadId: 't1', draft: { outcome: 'lwage', regressors: ['m1', 'm2'], estimator: 'ols', se: { se: 'HC1' } } });
    expect(named(twice, twice.model.terms)).toEqual([{ kind: 'dummy', where: [{ of: 'year', is: null }] }]);
    expect(askRequest.safeParse(twice).success).toBe(true);
  });

  it('leaves out a term of more than 10 columns, and cuts the equation, the instruments and the controls to their limits', () => {
    const eleven = columns.slice(0, 11).map((c) => c.name) as [string, ...string[]];
    const cells: TermRecipe = { id: 'r7', name: 'cells', kind: 'dummies', inputs: eleven, params: { base: eleven.map(() => 0), dummies: [{ id: 'd1', name: 'cell', values: eleven.map(() => 1) }] } };
    const many = Array.from({ length: 250 }, (_, i): ColumnMeta => ({ name: `x${String(i)}`, kind: 'numeric' }));
    const story = locked('ols', { ...workers, meta: { ...workers.meta, columns: [...columns, ...many] }, terms: [...terms, cells] });
    const names = many.map((c) => c.name);
    const draft = { outcome: 'lwage', regressors: ['cell', ...names], estimator: { kind: '2sls' as const, endogenous: 'x0', instruments: names as [string, ...string[]] }, se: { se: 'HC1' as const } };
    const request = fitted('terms', ask(story.project, { job: 'terms', threadId: 't1', draft }));
    expect(named(request, request.model.terms)).toEqual(names.slice(0, ASK_LIMITS.terms));
    expect(named(request, request.model.estimator)).toEqual({ kind: '2sls', endogenous: 'x0', instruments: names.slice(0, ASK_LIMITS.instruments) });
  });

  it('of a run is the run’s, under the names its columns have now', () => {
    const story = locked('fe');
    story.apply(renameColumn(story.project, { dataset: hash('a'), column: 'exper', to: 'experience', blockId: 'b1', pipelineHash: hash('d'), now: at(9) }));
    const summary = summarise(story.project, SUBJECTS.badControls);
    summary.columns = summary.columns.map((c) => (c.column === 'exper' ? { ...c, name: 'experience' } : c));
    const request = fitted('badControls', buildAsk(story.project, { subject: SUBJECTS.badControls, summary }));
    expect(named(request, request.controls[0])).toEqual({ id: 't1', terms: ['experience', { kind: 'square', of: ['experience'] }] });
  });

  it('of fixed effects names the run’s own unit once another panel is declared', () => {
    const { project: panel } = locked('fe');
    const other = { ...panel, datasets: panel.datasets.map((d) => ({ ...d, panel: { unit: 'region', time: 'year' } })) };
    const unit = (subject: AskSubject) => {
      const request = ask(other, subject);
      return named(request, request.dataset.panel);
    };
    expect(unit(SUBJECTS.omitted)).toEqual({ unit: 'nr', time: null });
    expect(unit(SUBJECTS.estimand)).toEqual({ unit: 'region', time: 'year' });
  });

  it('groups the controls as the card does, and refuses a term that isn’t the run’s', () => {
    const request = ask(project, SUBJECTS.badControls);
    expect(named(request, request.controls)).toEqual([
      { id: 't1', terms: ['exper', { kind: 'square', of: ['exper'] }] },
      { id: 't2', terms: [{ kind: 'dummies', of: ['region'] }] },
      { id: 't3', terms: [{ kind: 'dummy', where: [{ of: 'year', is: null }] }] },
    ]);
    const summary = summarise(project, SUBJECTS.badControls);
    expect(() => buildAsk(project, { subject: { ...SUBJECTS.badControls, controls: [{ key: 'wage', terms: ['wage'] }] }, summary })).toThrow(/wage/);
  });

  it('is refused where the project has no such estimand, run or variable', () => {
    const summary = summarise(project, SUBJECTS.omitted);
    for (const change of [{ threadId: 't9' }, { runId: 'run9' }]) expect(() => buildAsk(project, { subject: { ...SUBJECTS.omitted, ...change }, summary })).toThrow();
    expect(() => summaryRequest(project, { ...SUBJECTS.terms, draft: { outcome: 'lwage', regressors: ['nothing'], estimator: 'ols', se: { se: 'HC1' } } })).toThrow(/nothing/);
  });
});

describe('a card’s own words', () => {
  const { project } = locked('2sls');

  it('are its name and questions in points, with none of what the user said', () => {
    const request = ask(project, SUBJECTS.points);
    expect(request.card).toEqual({ card: 'mlr2', name: 'MLR.2 Random sampling', questions: [{ id: 'q1', question: 'Was the sample cut on anything?' }, { id: 'q2', question: 'Could rows be missing for a reason?' }] });
  });

  it('go with the user’s answers and "Why?" lines in review alone, an open question as null', () => {
    const request = ask(project, SUBJECTS.review);
    expect(request.cards.map(({ card, questions }) => [card, questions.map(({ id, answer, why }) => [id, answer, why])])).toEqual([
      ['mlr2', [['q1', 'On a regressor', undefined], ['q2', 'unsure', undefined], ['q3', 'region', undefined]]],
      ['mlr4-omitted', [['q1', 'Raises it', undefined], ['q2', null, undefined]]],
      ['mlr4-measurement', [['q1', 'self-reported', undefined]]],
      ['mlr4-bad', [['q1', 'maybe', undefined], ['q2', null, undefined]]],
      ['iv4', [['q1', 'yes', 'Colleges don’t set wages']]],
    ]);
    for (const job of JOBS.filter((one) => one !== 'review')) for (const said of ['Colleges', 'self-reported', 'ability', 'unsure', 'maybe']) expect(JSON.stringify(ask(project, SUBJECTS[job]))).not.toContain(said);
  });

  it('go with the SE type in review, and the cluster column where there is one', () => {
    const request = ask(project, SUBJECTS.review);
    expect(named(request, request.se)).toEqual({ type: 'cluster', by: 'region' });
    const story = new Story().dataset(workers).estimand('t1', 2).run('t1', 'run1', ['educ'], 3);
    expect(ask(story.project, SUBJECTS_OLS).se).toEqual({ type: 'HC1' });
  });

  it('never name a dummy of a category held by fewer than 10 rows, nor a term built from one (rule 1)', () => {
    const rare: TermRecipe = { id: 'r7', name: 'educ_west', kind: 'interaction', inputs: ['educ', 'west'], params: {} };
    const story = locked('ols', { ...workers, terms: [...terms, rare] });
    const questions = [{ key: 'caused:regions', question: 'Is south, west caused by lwage?' }, { key: 'caused:educ_west', question: 'Is educ_west, or educ_south, caused by lwage?' }];
    const request = ask(story.project, { job: 'review', threadId: 't1', runId: 'run1', cards: [{ card: 'mlr4-bad', name: 'Bad controls', questions }] });
    expect(request.cards[0]?.questions.map((q) => q.question)).toEqual([
      'Is south, a variable built from region caused by lwage?',
      'Is a variable built from educ and region, or educ_south, caused by lwage?',
    ]);
  });

  it('never name a column by what may be a data value (rule 1)', () => {
    // A file with no header row: its first row became the names, and the engine sends each by its place.
    const row = ['3.1', '11', '2', 'Ines Duarte'];
    const place = (name: string) => `column ${String(row.indexOf(name) + 1)}`;
    const headerless: Dataset = {
      ...workers,
      meta: { ...workers.meta, columns: row.map((name, i) => ({ name, kind: i === 3 ? 'text' : 'numeric' })) },
      panel: null,
      terms: [{ id: 'r1', name: 'log_11', kind: 'log', inputs: ['11'], params: { dropNonPositive: false } }],
    };
    const story = new Story().dataset(headerless).blank('t1', 2).set('t1', 2, { text: 'Does schooling pay?', outcome: { column: '3.1' }, focus: { column: '11' } });
    const model: ModelSpec = { outcome: '3.1', regressors: ['11', 'log_11', '2'], estimator: { kind: 'ols' }, se: 'cluster', clusterBy: 'Ines Duarte' };
    story.apply(recordRun(story.project, { run: { id: 'run1', threadId: 't1', createdAt: at(3), spec: model, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] }, clean: [], terms: headerless.terms, n: 500, now: at(3) }));
    story.project = setCard(story.project, { threadId: 't1', card: { card: 'mlr2', status: 'reasoned', answers: { groups: 'Ines Duarte' } } });
    const subject: AskSubject & { job: 'review' } = {
      job: 'review',
      threadId: 't1',
      runId: 'run1',
      cards: [{ card: 'mlr2', name: 'MLR.2 Random sampling', questions: [{ key: 'groups', question: 'How was 11 recorded beside 3.1, log_11 and 113.12?' }] }],
    };
    const summary: AgentSummary = { level: 'meaning', columns: summaryRequest(story.project, subject).columns.map(({ column }) => ({ column, name: place(column) })) };
    const request = fitted('review', buildAsk(story.project, { subject, summary }));
    expect(request.cards[0]?.questions[0]).toMatchObject({ question: 'How was column 2 recorded beside column 1, a variable built from column 2 and 113.12?', answer: 'column 4' });
    expect(JSON.stringify(request)).not.toMatch(/3\.1\b|Ines|"11"/);
    // The app's words for an answer can be a column's name too.
    const chosen = { ...subject, cards: subject.cards.map((card) => ({ ...card, questions: card.questions.map((q) => ({ ...q, choices: { 'Ines Duarte': 'By Ines Duarte' } })) })) };
    expect(fitted('review', buildAsk(story.project, { subject: chosen, summary })).cards[0]?.questions[0]?.answer).toBe('By column 4');
  });

  it('call a column the request doesn’t carry a column, wherever the card names it (rule 1)', () => {
    // A headerless file's names are its first row's values, and the engine says which only of the 500 columns it was asked of.
    const names = [...Array.from({ length: 600 }, (_, i) => `${String(i)}.5`), 'Ines Duarte', 'Bo Ek'];
    const terms_: TermRecipe[] = [{ id: 'r1', name: 'by_name', kind: 'interaction', inputs: ['0.5', 'Ines Duarte'], params: {} }];
    const clean: Dataset['clean'] = [{ id: 'b1', enabled: true, kind: 'rename', params: { from: 'Bo Ek', to: 'Bo Eklund' } }];
    const story = new Story()
      .dataset({ ...workers, meta: { ...workers.meta, columns: names.map((name) => ({ name, kind: 'numeric' })) }, clean, terms: terms_, panel: null })
      .blank('t1', 2)
      .set('t1', 2, { text: 'Does it pay?', outcome: { column: '0.5' }, focus: { column: '1.5' } });
    const model: ModelSpec = { outcome: '0.5', regressors: ['1.5'], estimator: { kind: 'ols' }, se: 'HC1' };
    story.apply(recordRun(story.project, { run: { id: 'run1', threadId: 't1', createdAt: at(3), spec: model, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] }, clean, terms: terms_, n: 5000, now: at(3) }));
    story.project = setCard(story.project, { threadId: 't1', card: { card: 'mlr2', status: 'reasoned', answers: { groups: 'Ines Duarte', groupsWhy: 'Ines Duarte is the village' } } });
    story.project = setCard(story.project, { threadId: 't1', card: { card: 'mlr4-proxy', status: 'cant-test', answers: { proxy: 'Bo Eklund', only: { by_name: 'yes, with Bo Ek' } } } });
    const questions = [
      { key: 'proxy', question: 'Does 599.5 stand in for Ines Duarte?', choices: { 'Bo Eklund': 'Bo Eklund' } },
      { key: 'only:by_name', question: 'Is by_name one?' },
    ];
    const subject: AskSubject = {
      job: 'review',
      threadId: 't1',
      runId: 'run1',
      cards: [{ card: 'mlr2', name: 'MLR.2 Random sampling', questions: [{ key: 'groups', question: 'Do observations come in groups?' }] }, { card: 'mlr4-proxy', name: 'Proxy variables', questions }],
    };
    const summary: AgentSummary = { level: 'meaning', columns: summaryRequest(story.project, subject).columns.map(({ column }) => ({ column, name: `column ${String(names.indexOf(column) + 1)}` })) };
    const request = fitted('review', buildAsk(story.project, { subject, summary }));
    expect(request.cards.map((card) => card.questions)).toEqual([
      [{ id: 'q1', question: 'Do observations come in groups?', answer: 'a column', why: 'a column is the village' }],
      [
        { id: 'q1', question: 'Does a column stand in for a column?', answer: 'a column' },
        { id: 'q2', question: 'Is a variable built from column 1 and a column one?', answer: 'yes, with a column' },
      ],
    ]);
    expect(JSON.stringify(request)).not.toMatch(/Ines|Duarte|Bo Ek|by_name|\d\.5/);
  });

  it('never name a rescaled variable, whose name holds its factor, nor a term built from one', () => {
    const rescaled: TermRecipe[] = [
      { id: 'r8', name: 'educ_x60608', kind: 'rescale', inputs: ['educ'], params: { factor: 60608 } },
      { id: 'r9', name: 'educ_x60608_female', kind: 'interaction', inputs: ['educ_x60608', 'female'], params: {} },
    ];
    const story = locked('ols', { ...workers, terms: [...terms, ...rescaled] });
    const request = ask(story.project, { ...SUBJECTS.points, questions: [{ key: 'cut', question: 'Was educ_x60608 or educ_x60608_female cut?' }] });
    expect(request.card.questions[0]?.question).toBe('Was a variable built from educ or a variable built from educ and female cut?');
    expect(JSON.stringify(request)).not.toContain('60608');
  });

  it('never name a term of more columns than one may have, which the request can’t say the categories of', () => {
    const eleven = columns.slice(0, 11).map((c) => c.name) as [string, ...string[]];
    const cells: TermRecipe = { id: 'r7', name: 'cell', kind: 'dummies', inputs: eleven, params: { base: eleven.map(() => 0), dummies: [{ id: 'd1', name: 'cell_90909', values: eleven.map(() => 90909) }] } };
    const story = locked('ols', { ...workers, terms: [...terms, cells] });
    const request = ask(story.project, { ...SUBJECTS.points, questions: [{ key: 'cut', question: 'Is cell_90909 one?' }] });
    expect(request.card.questions[0]?.question).toMatch(/^Is a variable built from nr and year and .* one\?$/);
  });

  it('are cut to their lengths in whole characters', () => {
    const long = (n: number) => '📈'.repeat(n);
    const next = setCard(project, { threadId: 't1', card: { card: 'mlr2', status: 'reasoned', answers: { cut: long(501), cutWhy: long(501) } } });
    const questions = [{ key: 'cut', question: long(301) }];
    expect(ask(next, { ...SUBJECTS.points, name: long(81), questions }).card).toMatchObject({ name: long(80), questions: [{ question: long(300) }] });
    const [card] = ask(next, { ...SUBJECTS.review, cards: [{ card: 'mlr2', name: long(81), questions }] }).cards;
    expect(card).toMatchObject({ name: long(80), questions: [{ question: long(300), answer: long(500), why: long(500) }] });
  });
});
const SUBJECTS_OLS = { ...SUBJECTS.review, cards: [] };

const why = { reason: 'By its name', confidence: 'high' } as const;
type Answers = { [J in AskJob]: Omit<Extract<AskAnswer, { job: J }>, 'job'> };
type AnswerOf<J extends AskJob> = Answers[J];
/** The id a request gives a column, by its name. */
const idIn = (request: AskRequest, name: string) => request.columns.find((c) => c.name === name)?.id ?? 'c999';

/**
 * Asks the job on the project and reads the answer that `say` words with the request's ids. before: what the user did
 * while Claude answered.
 */
function answered<J extends AskJob>(project: Project, subject: AskSubject & { job: J }, say: (id: (name: string) => string) => AnswerOf<J>, { before, change, askId = 'ask1', found = [] }: { before?: (project: Project) => Project; change?: Partial<Summaries>; askId?: string; found?: string[] } = {}) {
  const summary = summarise(project, subject, change);
  const request = buildAsk(project, { subject, summary });
  const answer = askAnswer.parse({ job: subject.job, ...say((name) => idIn(request, name)) });
  let made = 0;
  const read = readAnswer(before ? before(project) : project, {
    subject,
    summary,
    request,
    dataset: datasetAsked(project, subject),
    found,
    askId,
    end: { at: at(20), how: 'answered', answer, tokens: { in: 1, out: 1 } },
    newId: () => `${askId}-${String((made += 1))}`,
    now: at(20),
  });
  // What the project stores passes its schema, whatever the answer said.
  for (const one of read.project.suggestions) expect(suggestion.safeParse(one).error).toBeUndefined();
  return { ...read, said: read.project.suggestions.map(({ target, value }) => ({ target, value })) };
}
const datasetAsked = (project: Project, subject: AskSubject) => ('dataset' in subject ? subject.dataset : (threadOf(project, subject.threadId).dataset ?? ''));
const onWorkers = { dataset: hash('a') };

describe('an ask that ended', () => {
  const { project } = locked('ols');
  const describeExper = (id: (name: string) => string) => ({ descriptions: [{ column: id('exper'), description: 'Years of work', ...why }], types: [], builtFrom: [] });

  it('adds what was answered, each with its reason and confidence, and one log entry', () => {
    const { project: next, entries } = answered(project, SUBJECTS.columns, describeExper);
    expect(next.suggestions).toEqual([{ id: 'ask1-1', askId: 'ask1', target: { kind: 'description', ...onWorkers, column: 'exper' }, value: 'Years of work', ...why }]);
    expect(entries).toEqual([{ type: 'ask', at: at(20), askId: 'ask1', job: 'columns', how: 'answered' }]);
    expect({ ...next, suggestions: [] }).toEqual(project);
  });

  it('any other way leaves the project, its waiting suggestions included, and is logged', () => {
    const waiting = answered(project, SUBJECTS.columns, describeExper).project;
    const summary = summarise(waiting, SUBJECTS.columns);
    const request = buildAsk(waiting, { subject: SUBJECTS.columns, summary });
    const tokens = { in: 1, out: 1 };
    const ends: AskEnd[] = [
      { at: at(21), how: 'declined', tokens },
      { at: at(21), how: 'unreadable', reason: 'cutOff', tokens },
      { at: at(21), how: 'failed', reason: 'offline' },
      { at: at(21), how: 'stopped' },
    ];
    for (const end of ends) {
      const read = () => readAnswer(waiting, { subject: SUBJECTS.columns, summary, request, dataset: hash('a'), found: [], askId: 'ask2', end, newId: () => 'x', now: at(21) });
      expect(read, end.how).not.toThrow();
      expect(read()).toEqual({ project: waiting, entries: [{ type: 'ask', at: at(21), askId: 'ask2', job: 'columns', how: end.how }] });
    }
  });

  it('with an answer to another job is a fault', () => {
    const summary = summarise(project, SUBJECTS.columns);
    const request = buildAsk(project, { subject: SUBJECTS.columns, summary });
    const end: AskEnd = { at: at(20), how: 'answered', answer: { job: 'terms', terms: [] }, tokens: { in: 1, out: 1 } };
    expect(() => readAnswer(project, { subject: SUBJECTS.columns, summary, request, dataset: hash('a'), found: [], askId: 'ask1', end, newId: () => 'x', now: at(20) })).toThrow();
    const review = { summary: summarise(project, SUBJECTS.review), request: buildAsk(project, { subject: SUBJECTS.review, summary: summarise(project, SUBJECTS.review) }) };
    const reviewed: AskEnd = { at: at(20), how: 'answered', answer: { job: 'review', concerns: [] }, tokens: { in: 1, out: 1 } };
    expect(() => readAnswer(project, { subject: SUBJECTS.points, ...review, dataset: hash('a'), found: [], askId: 'ask1', end: reviewed, newId: () => 'x', now: at(20) })).toThrow();
  });

  it('suggests nothing once the estimand is on another dataset, whose columns only share their names', () => {
    const other: Dataset = { ...workers, meta: { ...workers.meta, hash: hash('b') } };
    const { project: both } = new Story().dataset(workers).dataset(other).blank('t1', 2).set('t1', 2, { text: 'Does schooling raise wages?' });
    const moved = (now: Project): Project => ({ ...now, threads: now.threads.map((t) => ({ ...t, dataset: hash('b') })) });
    const say = (id: (name: string) => string): AnswerOf<'estimand'> => ({ outcome: { column: id('wage'), ...why }, focus: null, unit: null, reading: null, builtFromFocus: [] });
    const first = answered(both, SUBJECTS.estimand, say, { askId: 'a' });
    expect(first.said).toHaveLength(1);
    const late = answered(first.project, SUBJECTS.estimand, say, { askId: 'b', before: moved });
    expect(late.project).toEqual(moved(first.project));
    expect(late.entries).toEqual([{ type: 'ask', at: at(20), askId: 'b', job: 'estimand', how: 'answered' }]);
  });

  it('never repeats a point the user kept', () => {
    const points = (...texts: string[]) => () => ({ points: texts.map((point) => ({ question: 'q1', point, ...why })) });
    const once_ = answered(project, SUBJECTS.points, points('Kept', 'Waiting'), { askId: 'a' }).project;
    const pinned: Project = { ...once_, suggestions: once_.suggestions.map((s) => (s.target.kind === 'point' && s.value === 'Kept' ? { ...s, kept: true as const } : s)) };
    const again = answered(pinned, SUBJECTS.points, points('Kept', 'Waiting', 'New'), { askId: 'b' }).project;
    expect(again.suggestions.map((s) => [s.askId, s.value])).toEqual([['a', 'Kept'], ['b', 'Waiting'], ['b', 'New']]);
    // On another card it is another point.
    expect(answered(pinned, { ...SUBJECTS.points, card: 'iv2' }, points('Kept'), { askId: 'c' }).said).toHaveLength(3);
  });

  it('replaces what waits from the same job in the same place, and nothing else', () => {
    const points = (text: string) => () => ({ points: [{ question: 'q1', point: text, ...why }] });
    let next = answered(project, SUBJECTS.points, points('old'), { askId: 'a' }).project;
    next = { ...next, suggestions: next.suggestions.flatMap((s) => (s.target.kind === 'point' ? [s, { ...s, id: 'pinned', kept: true as const }] : [s])) };
    next = answered(next, { ...SUBJECTS.points, card: 'iv2' }, points('another card'), { askId: 'b' }).project;
    next = answered(next, SUBJECTS.columns, describeExper, { askId: 'c' }).project;
    next = answered(next, SUBJECTS.points, points('new'), { askId: 'd' }).project;
    expect(next.suggestions.map((s) => [s.id, s.value])).toEqual([['pinned', 'old'], ['b-1', 'another card'], ['c-1', 'Years of work'], ['d-1', 'new']]);
    // Another job of the same dataset leaves the columns' suggestions waiting.
    expect(answered(next, SUBJECTS.findings, () => ({ codes: [], duplicates: null })).project.suggestions).toEqual(next.suggestions);
    // An answer with nothing to suggest replaces them too.
    expect(answered(next, SUBJECTS.points, () => ({ points: [] })).project.suggestions.map((s) => s.id)).toEqual(['pinned', 'b-1', 'c-1']);
  });

  it('keeps text as characters, cut to its length, and drops a suggestion with no words or no reason', () => {
    const long = '📈'.repeat(600);
    const markup = '<img src=x onerror=alert(1)> [link](https://example.com)';
    const { project: next } = answered(project, SUBJECTS.columns, (id) => ({
      descriptions: [
        { column: id('exper'), description: ` ${long}`, reason: long, confidence: 'low' as const },
        { column: id('female'), description: markup, ...why },
        { column: id('region'), description: ' \n', ...why },
        { column: id('occ'), description: 'Occupation', reason: ' ', confidence: 'low' as const },
      ],
      types: [],
      builtFrom: [],
    }));
    expect(next.suggestions.map((s) => s.value)).toEqual(['📈'.repeat(300), markup]);
    expect(next.suggestions[0]?.reason).toBe('📈'.repeat(500));
  });
});

describe('an answer about the columns', () => {
  const { project } = locked('ols');

  it('describes only a column without a description that the ask carried, each once', () => {
    const { said } = answered(project, SUBJECTS.columns, (id) => ({
      descriptions: ['c99', 'wage', id('wage'), id('exper'), id('exper')].map((column, i) => ({ column, description: `text ${String(i)}`, ...why })),
      types: [],
      builtFrom: [],
    }));
    expect(said).toEqual([{ target: { kind: 'description', ...onWorkers, column: 'exper' }, value: 'text 3' }]);
  });

  it('types a column only as another type Data offers it', () => {
    const type = (id: string, to: Extract<AskAnswer, { job: 'columns' }>['types'][number]['type']) => ({ column: id, type: to, ...why });
    const { said } = answered(project, SUBJECTS.columns, (id) => ({
      descriptions: [],
      types: [type(id('nr'), 'categorical'), type(id('year'), 'numeric'), type(id('lwage'), 'numeric'), type(id('occ'), 'numeric'), type(id('region'), 'text'), type(id('female'), 'numeric')],
      builtFrom: [],
    }));
    expect(said.map(({ target, value }) => ['column' in target && target.column, value])).toEqual([['nr', 'categorical'], ['region', 'text'], ['female', 'numeric']]);
  });

  it('builds a column as one of 5.1’s recipes, in loaded names and the data’s own values', () => {
    const plain = columns.map((c) => ({ name: c.name, kind: c.kind === 'log' ? ('numeric' as const) : c.kind }));
    const bare = locked('ols', { ...workers, meta: { ...workers.meta, columns: plain } }).project;
    const built = (column: string, form: Extract<AskAnswer, { job: 'columns' }>['builtFrom'][number]['form'], of: string[], more: { factor?: string; categories?: string[] } = {}) => ({ column, form, of, factor: null, categories: [], ...more, ...why });
    const { said } = answered(bare, SUBJECTS.columns, (id) => ({
      descriptions: [],
      types: [],
      builtFrom: [
        built(id('lwage'), 'log', [id('wage')]),
        built(id('wage100'), 'rescale', [id('wage')], { factor: '100' }),
        built(id('femsouth'), 'dummy', [id('female'), id('region')], { categories: ['1', 'south'] }),
        built(id('exper'), 'other', [id('year'), id('educ')]),
        built(id('wage'), 'square', [id('educ')]),
        built(id('nr'), 'interaction', [id('educ'), id('female')]),
      ],
    }));
    expect(said.map(({ target, value }) => ['column' in target && target.column, value])).toEqual([
      ['lwage', { kind: 'log', inputs: ['wage'], params: {} }],
      ['wage100', { kind: 'rescale', inputs: ['wage'], params: { factor: 100 } }],
      ['femsouth', { kind: 'dummies', inputs: ['female', 'region'], params: { values: [1, 'south'] } }],
      ['exper', { kind: 'other', inputs: ['year', 'educ'], params: {} }],
      ['wage', { kind: 'power', inputs: ['educ'], params: { power: 2 } }],
      ['nr', { kind: 'interaction', inputs: ['educ', 'female'], params: {} }],
    ]);
    const none = (...items: [string, Parameters<typeof built>[1], string[], Parameters<typeof built>[3]?][]) =>
      items.map(([column, form, of, more]) => answered(bare, SUBJECTS.columns, (id) => ({ descriptions: [], types: [], builtFrom: [built(id(column), form, of.map(id), more)] })).said);
    expect(
      none(
        ['wage', 'square', ['wage']],
        ['wage', 'square', []],
        ['wage', 'square', ['educ', 'exper']],
        ['wage', 'interaction', ['educ']],
        ['wage', 'interaction', ['educ', 'educ']],
        ['wage', 'other', ['educ', 'unknown']],
        ['wage', 'other', []],
        ['occ', 'log', ['educ']],
        ['wage', 'rescale', ['educ']],
        ['wage', 'rescale', ['educ'], { factor: 'a hundred' }],
        ['wage', 'rescale', ['educ'], { factor: '0' }],
        ['wage', 'rescale', ['educ'], { factor: '1' }],
        ['wage', 'dummy', ['region'], { categories: ['west'] }],
        ['wage', 'dummy', ['region'], { categories: [] }],
        ['wage', 'dummy', ['region'], { categories: ['south', 'north'] }],
      ).flat(),
    ).toEqual([]);
    // Two labels alike once cut don't say which of them is meant.
    const [north, south] = ['a', 'b'].map((end) => `${'n'.repeat(80)}${end}`);
    const summary = summarise(bare, SUBJECTS.columns);
    summary.columns = summary.columns.map((c) => (c.column === 'region' ? { ...c, labels: [north ?? '', south ?? ''] } : c));
    const request = buildAsk(bare, { subject: SUBJECTS.columns, summary });
    const answer: AskAnswer = { job: 'columns', descriptions: [], types: [], builtFrom: [built(idIn(request, 'wage'), 'dummy', [idIn(request, 'region')], { categories: ['n'.repeat(80)] })] };
    const end: AskEnd = { at: at(20), how: 'answered', answer, tokens: { in: 1, out: 1 } };
    expect(readAnswer(bare, { subject: SUBJECTS.columns, summary, request, dataset: hash('a'), found: [], askId: 'ask1', end, newId: () => 'x', now: at(20) }).project.suggestions).toEqual([]);
    // A column whose recipe the user has named keeps it.
    expect(answered(project, SUBJECTS.columns, (id) => ({ descriptions: [], types: [], builtFrom: [built(id('lwage'), 'other', [id('educ')])] })).said).toEqual([]);
  });
});

describe('an answer about the findings', () => {
  const { project } = locked('ols');
  const code = (id: string, verdict: 'notRecorded' | 'realValue') => ({ code: id, verdict, ...why });
  const markMissing = (column: string, value: string | number) => ({ kind: 'markMissing', enabled: true, params: { columns: [column], values: [value] } });

  it('gives each its verdict, and readies a block for a code not recorded and a record entered twice', () => {
    const { said } = answered(project, SUBJECTS.findings, () => ({ codes: [code('f1', 'notRecorded'), code('f2', 'realValue'), code('f9', 'notRecorded'), code('f1', 'realValue'), code('f2', 'notRecorded')], duplicates: { verdict: 'sameRecord' as const, ...why } }));
    expect(said).toEqual([
      { target: { kind: 'finding', ...onWorkers, finding: 'code:exper:-99' }, value: 'notRecorded' },
      { target: { kind: 'block', ...onWorkers, finding: 'code:exper:-99' }, value: { id: expect.any(String) as string, ...markMissing('exper', -99) } },
      { target: { kind: 'finding', ...onWorkers, finding: 'code:occ:None' }, value: 'realValue' },
      { target: { kind: 'finding', ...onWorkers, finding: 'duplicates' }, value: 'sameRecord' },
      { target: { kind: 'block', ...onWorkers, finding: 'duplicates' }, value: { id: expect.any(String) as string, kind: 'dropDuplicates', enabled: true, params: {} } },
    ]);
  });

  it('readies no block for duplicate rows that are different records, and says nothing of ones the ask didn’t carry', () => {
    const different = () => ({ codes: [], duplicates: { verdict: 'differentRecords' as const, ...why } });
    expect(answered(project, SUBJECTS.findings, different).said).toEqual([{ target: { kind: 'finding', ...onWorkers, finding: 'duplicates' }, value: 'differentRecords' }]);
    expect(answered(project, SUBJECTS.findings, different, { change: { duplicates: null } }).said).toEqual([]);
  });

  it('marks the value the data hold, in a renamed column, however long its text', () => {
    const story = locked('ols');
    story.apply(renameColumn(story.project, { dataset: hash('a'), column: 'occ', to: 'job', blockId: 'b1', pipelineHash: hash('d'), now: at(9) }));
    const value = 'not known '.repeat(12);
    const { said } = answered(story.project, SUBJECTS.findings, () => ({ codes: [code('f1', 'notRecorded')], duplicates: null }), { change: { codes: [{ column: 'occ', value, share: 5 }] } });
    expect(said.map((s) => s.target)).toContainEqual({ kind: 'block', ...onWorkers, finding: `code:occ:${value}` });
    expect(said[1]?.value).toMatchObject(markMissing('job', value));
  });

  it('knows a finding as handled only by a block that runs, under the column’s name where it stands', () => {
    const block = { id: 'b2', enabled: true, kind: 'markMissing' as const, params: { columns: ['exper'], values: [-99] } };
    const rename = { id: 'b1', enabled: true, kind: 'rename' as const, params: { from: 'exper', to: 'experience' } };
    const under = (...clean: Dataset['clean']) =>
      answered(project, SUBJECTS.findings, () => ({ codes: [code('f1', 'realValue')], duplicates: null }), { before: (now) => ({ ...now, datasets: now.datasets.map((d) => ({ ...d, clean })) }) }).said;
    expect(under({ ...block, enabled: false })).toHaveLength(1);
    expect(under(block, rename)).toEqual([]);
    expect(under(rename, { ...block, params: { ...block.params, columns: ['experience'] } })).toEqual([]);
    expect(under(rename, block)).toHaveLength(1);
  });

  it('says nothing of a finding the user’s pipeline already handles', () => {
    const clean: Dataset['clean'] = [
      { id: 'b1', enabled: true, kind: 'markMissing', params: { columns: ['exper'], values: [-99] } },
      { id: 'b2', enabled: true, kind: 'dropDuplicates', params: {} },
    ];
    const handled = (project_: Project): Project => ({ ...project_, datasets: project_.datasets.map((d) => ({ ...d, clean })) });
    const { said } = answered(project, SUBJECTS.findings, () => ({ codes: [code('f1', 'notRecorded')], duplicates: { verdict: 'sameRecord' as const, ...why } }), { before: handled });
    expect(said).toEqual([]);
  });
});

describe('an answer about the estimand', () => {
  const blank = new Story().dataset(workers).blank('t1', 2).set('t1', 2, { text: 'Does schooling raise wages?' });
  const full = (id: (name: string) => string): AnswerOf<'estimand'> => ({
    outcome: { column: id('wage'), ...why },
    focus: { columns: [id('educ')], ...why },
    unit: { unit: ` ${'p'.repeat(90)}`, ...why },
    reading: { reading: 'causal', ...why },
    builtFromFocus: ['educ', 'wage', 'nr', 'nr', 'year', 'lwage', 'exper', 'female', 'region', 'occ'].map((name) => ({ column: id(name), ...why })),
  });
  const fields = (said: { target: SuggestionTarget; value: unknown }[]) => said.map(({ target, value }) => [target.kind === 'estimandField' && target.field, value]);

  it('fills each empty field, and names five columns at most built from the variable of interest', () => {
    expect(fields(answered(blank.project, SUBJECTS.estimand, full).said)).toEqual([
      ['outcome', { column: 'wage' }],
      ['focus', { column: 'educ' }],
      ['unit', 'p'.repeat(80)],
      ['reading', 'causal'],
      ...['nr', 'year', 'lwage', 'exper', 'female'].map((column) => ['builtFromFocus', { column }]),
    ]);
  });

  it('reads two columns as their interaction, and drops a variable of interest it can’t name', () => {
    const focus = (...names: string[]) => fields(answered(blank.project, SUBJECTS.estimand, (id) => ({ ...full(id), focus: { columns: names.map(id), ...why }, unit: null, reading: null, builtFromFocus: [{ column: id('year'), ...why }] })).said).slice(1);
    expect(focus('educ', 'female')).toEqual([['focus', { interaction: ['educ', 'female'] }], ['builtFromFocus', { column: 'year' }]]);
    for (const names of [[], ['educ', 'nothing'], ['educ', 'educ'], ['educ', 'female', 'exper'], ['wage'], ['educ', 'wage']]) expect(focus(...names), names.join()).toEqual([]);
  });

  it('names only number columns, as the Estimand page offers them', () => {
    const only = (outcome: string, ...focus: string[]) => fields(answered(blank.project, SUBJECTS.estimand, (id) => ({ outcome: { column: id(outcome), ...why }, focus: { columns: focus.map(id), ...why }, unit: null, reading: null, builtFromFocus: [] })).said);
    expect(only('region', 'occ')).toEqual([]);
    expect(only('occ', 'educ', 'region')).toEqual([]);
    expect(only('lwage', 'female')).toEqual([['outcome', { column: 'lwage' }], ['focus', { column: 'female' }]]);
  });

  it('never goes over the user’s own, filled while Claude answered included', () => {
    const filled = (project: Project) => new Story(project).set('t1', 5, { outcome: { column: 'lwage' }, focus: { column: 'exper' }, unit: 'a worker', reading: 'association' }).project;
    expect(fields(answered(blank.project, SUBJECTS.estimand, full, { before: filled }).said)).toEqual(['educ', 'wage', 'nr', 'year', 'female'].map((column) => ['builtFromFocus', { column }]));
  });

  it('names no outcome the user’s own variable of interest is built from', () => {
    const focus = new Story(blank.project).set('t1', 5, { focus: { term: 'r6' } }).project;
    const outcome = (name: string) => fields(answered(focus, SUBJECTS.estimand, (id) => ({ outcome: { column: id(name), ...why }, focus: null, unit: null, reading: null, builtFromFocus: [] })).said);
    expect(outcome('exper')).toEqual([]);
    expect(outcome('wage')).toEqual([['outcome', { column: 'wage' }]]);
  });

  it('names no variable of interest the user’s own outcome is built from, nor such a column as built from it', () => {
    const outcome = new Story(blank.project).set('t1', 5, { outcome: { term: 'r6' } }).project;
    const said = (...focus: string[]) => fields(answered(outcome, SUBJECTS.estimand, (id) => ({ outcome: null, focus: { columns: focus.map(id), ...why }, unit: null, reading: null, builtFromFocus: [{ column: id('exper'), ...why }] })).said);
    expect(said('exper')).toEqual([]);
    expect(said('educ', 'exper')).toEqual([]);
    expect(said('educ')).toEqual([['focus', { column: 'educ' }]]);
  });

  it('names no column the data already show is built from it', () => {
    const chosen = new Story(blank.project).set('t1', 5, { focus: { column: 'educ' } }).project;
    const say = (id: (name: string) => string): AnswerOf<'estimand'> => ({ outcome: null, focus: null, unit: null, reading: null, builtFromFocus: [{ column: id('nr'), ...why }, { column: id('exper'), ...why }] });
    expect(fields(answered(chosen, SUBJECTS.estimand, say, { found: ['nr'] }).said)).toEqual([['builtFromFocus', { column: 'exper' }]]);
  });

  it('names no column already recorded as built from it, nor any once the user pressed No others', () => {
    const recorded = (project: Project): Project => ({ ...project, datasets: project.datasets.map((d) => ({ ...d, recipeHistory: [{ column: 'nr', recipe: { kind: 'other', inputs: ['educ'], params: {} } }] })) });
    const chosen = new Story(blank.project).set('t1', 5, { focus: { column: 'educ' } }).project;
    const built = (project: Project) => fields(answered(project, SUBJECTS.estimand, full).said).flatMap(([field, value]) => (field === 'builtFromFocus' ? [value] : []));
    expect(built(recorded(chosen))).toEqual(['year', 'lwage', 'exper', 'female', 'region'].map((column) => ({ column })));
    const thread = chosen.threads[0];
    if (!thread) throw new Error('no estimand');
    expect(built(setCard(chosen, { threadId: 't1', card: confirmCard(thread) }))).toEqual([]);
  });

  it('suggests nothing the first estimate fixed', () => {
    const story = new Story(blank.project).set('t1', 5, { outcome: { column: 'lwage' }, focus: { column: 'educ' } }).run('t1', 'run1', ['educ'], 6);
    expect(fields(answered(story.project, SUBJECTS.estimand, (id) => ({ ...full(id), builtFromFocus: [] })).said)).toEqual([['unit', 'p'.repeat(80)]]);
    // Even one an older project left empty.
    const empty = new Story(blank.project).run('t1', 'run1', ['educ'], 6);
    expect(fields(answered(empty.project, SUBJECTS.estimand, (id) => ({ ...full(id), builtFromFocus: [] })).said)).toEqual([['unit', 'p'.repeat(80)]]);
  });

  it('as questions holds five, each with an outcome and a variable of interest the ask carried', () => {
    const empty = new Story().dataset(workers).blank('t1', 2);
    const question = (text: string, outcome: string, focus: string[]) => ({ question: text, outcome, focus, ...why });
    const ask_ = (project: Project, before?: (project: Project) => Project) =>
      answered(
        project,
        SUBJECTS.questions,
        (id) => ({
          questions: [
            question('Unknown outcome?', 'c99', [id('educ')]),
            question('No variable?', id('wage'), []),
            question('Text outcome?', id('occ'), [id('educ')]),
            question('Category of interest?', id('wage'), [id('region')]),
            question('Itself?', id('wage'), [id('wage')]),
            question(' ', id('wage'), [id('educ')]),
            question('By sex?', id('wage'), [id('educ'), id('female')]),
            question('By sex?', id('wage'), [id('educ')]),
            ...[1, 2, 3, 4, 5].map((n) => question(`Question ${String(n)}?`, id('lwage'), [id('educ')])),
          ],
        }),
        { ...(before && { before }) },
      ).said;
    const said = ask_(empty.project);
    expect(said[0]).toEqual({ target: { kind: 'question', threadId: 't1' }, value: { text: 'By sex?', outcome: { column: 'wage' }, focus: { interaction: ['educ', 'female'] } } });
    expect(said.map((s) => (s.value as { text: string }).text)).toEqual(['By sex?', 'Question 1?', 'Question 2?', 'Question 3?', 'Question 4?']);
    expect(ask_(empty.project, (project) => new Story(project).set('t1', 5, { text: 'My own?' }).project)).toEqual([]);
    // An estimand can be estimated with no question (5.4); the first estimate fixes what a question would set.
    expect(ask_(empty.project, (project) => new Story(project).run('t1', 'run1', ['educ'], 6).project)).toEqual([]);
  });
});

describe('an answer about the model', () => {
  type Form = Extract<AskAnswer, { job: 'terms' }>['terms'][number]['form'];
  const more: ColumnMeta[] = [
    { name: 'educsq', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } },
    { name: 'expersq2', kind: 'numeric', recipe: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
    { name: 'state', kind: 'categorical' },
    { name: 'union', kind: 'binary' },
    { name: 'hired', kind: 'date' },
    ...['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7', 'a8', 'a9'].map((name): ColumnMeta => ({ name, kind: 'numeric' })),
  ];
  const wide: Dataset = { ...workers, meta: { ...workers.meta, columns: [...columns, ...more] } };
  const { project } = locked('2sls', wide);
  const iv = { ...SUBJECTS.terms, draft: { ...SUBJECTS.terms.draft, estimator: ESTIMATORS['2sls'] } } as typeof SUBJECTS.terms;
  const suggest = (subject: typeof SUBJECTS.terms, ...terms_: [Form, string][]) =>
    answered(project, subject, (id) => ({ terms: terms_.map(([form, name]) => ({ form, column: id(name), ...why })) })).said.map(({ value }) => value);

  it('suggests controls of the four forms, eight at most, each once', () => {
    expect(suggest(iv, ['column', 'a1'], ['log', 'a1'], ['square', 'a1'], ['dummies', 'state'], ['column', 'a1'], ['column', 'nothing'], ...['a2', 'a3', 'a4', 'a5', 'a6'].map((name): [Form, string] => ['column', name]))).toEqual([
      { form: 'column', column: 'a1' },
      { form: 'log', column: 'a1' },
      { form: 'square', column: 'a1' },
      { form: 'dummies', column: 'state' },
      ...['a2', 'a3', 'a4', 'a5'].map((column) => ({ form: 'column', column })),
    ]);
  });

  it('only a form its column takes', () => {
    const all = (column: string) => suggest(SUBJECTS.terms, ['column', column], ['log', column], ['square', column], ['dummies', column]).map((value) => (value as { form: Form }).form);
    expect(all('a1')).toEqual(['column', 'log', 'square']);
    expect(all('state')).toEqual(['dummies']);
    expect(all('union')).toEqual(['column']);
    expect(all('occ')).toEqual([]);
    expect(all('hired')).toEqual([]);
    // A panel's time column makes period dummies.
    expect(all('year')).toEqual(['column', 'log', 'square', 'dummies']);
  });

  it('never the outcome, the variable of interest, a term built from it or an instrument, in any form', () => {
    expect(suggest(iv, ['column', 'lwage'], ['column', 'wage'], ['log', 'wage'], ['column', 'wage100'], ['column', 'educ'], ['square', 'educ'], ['dummies', 'educ'], ['column', 'educsq'], ['column', 'nearc4'], ['dummies', 'nearc4'], ['dummies', 'year'])).toEqual([]);
    // nearc4 is an ordinary column of a model without instruments.
    expect(suggest(SUBJECTS.terms, ['column', 'nearc4'])).toEqual([{ form: 'column', column: 'nearc4' }]);
  });

  it('never the set of dummies the variable of interest is one of', () => {
    const story = new Story().dataset(workers).estimand('t1', 2).set('t1', 3, { focus: { term: 'r2', dummy: 'd1' } });
    const subject = { ...SUBJECTS.terms, draft: { outcome: 'lwage', regressors: ['south'], estimator: 'ols' as const, se: { se: 'HC1' as const } } };
    expect(answered(story.project, subject, (id) => ({ terms: [{ form: 'dummies' as const, column: id('region'), ...why }] })).said).toEqual([]);
  });

  it('nothing the model holds already, as built in Model or as loaded', () => {
    expect(suggest(SUBJECTS.terms, ['column', 'exper'], ['square', 'exper'], ['column', 'expersq2'], ['dummies', 'region'], ['log', 'exper'], ['dummies', 'year'])).toEqual([{ form: 'log', column: 'exper' }, { form: 'dummies', column: 'year' }]);
  });

  it('survives a rename made while Claude answered', () => {
    const before = (now: Project) => renameColumn(now, { dataset: hash('a'), column: 'exper', to: 'experience', blockId: 'b1', pipelineHash: hash('d'), now: at(9) }).project;
    for (const job of ['terms', 'omitted'] as const) {
      const read = job === 'terms' ? answered(project, SUBJECTS.terms, (id) => ({ terms: [{ form: 'column' as const, column: id('a1'), ...why }] }), { before }) : answered(project, SUBJECTS.omitted, (id) => ({ candidates: [{ name: 'a', effectOnOutcome: '+' as const, movesWithFocus: '+' as const, column: id('a1'), proxy: null, ...why }] }), { before });
      expect(read.said, job).toHaveLength(1);
    }
  });
});

describe('an answer judged against the whole model', () => {
  const plain = (...names: string[]) => names.map((name): ColumnMeta => ({ name, kind: 'numeric' }));
  const loaded = (name: string, recipe: ColumnMeta['recipe'], kind: 'numeric' | 'binary' = 'numeric') => ({ name, kind, recipe }) as ColumnMeta;
  const base = [...plain('lwage', 'educ', 'exper', 'tenure', 'z', 'iq'), { name: 'female', kind: 'binary' } as ColumnMeta, { name: 'region', kind: 'categorical' } as ColumnMeta];
  const on = (more: ColumnMeta[], terms_: TermRecipe[] = [], estimand: Parameters<Story['set']>[2] = {}) =>
    new Story().dataset({ ...workers, meta: { ...workers.meta, columns: [...base, ...more] }, terms: terms_, panel: null }).estimand('t1', 2).set('t1', 2, estimand).project;
  type Draft = (typeof SUBJECTS.terms & { job: 'terms'; draft: unknown })['draft'];
  type Form = Extract<AskAnswer, { job: 'terms' }>['terms'][number]['form'];
  const iv = (endogenous: string, ...instruments: [string, ...string[]]): Draft['estimator'] => ({ kind: '2sls', endogenous, instruments });
  const suggest = (project: Project, regressors: string[], estimator: Draft['estimator'], suggested: [Form, string][], more: Parameters<typeof answered>[3] = {}) =>
    answered(project, { ...SUBJECTS.terms, draft: { outcome: 'lwage', regressors, estimator, se: { se: 'HC1' } } }, (id) => ({ terms: suggested.map(([form, name]) => ({ form, column: id(name), ...why })) }), more).said.map(({ value }) => {
      const { form, column } = value as { form: Form; column: string };
      return `${form} ${column}`;
    });
  const omitted = (project: Project, column: string, more: Parameters<typeof answered>[3] = {}) =>
    answered(project, SUBJECTS.omitted, (id) => ({ candidates: [{ name: 'Talent', effectOnOutcome: '+' as const, movesWithFocus: '+' as const, column: id(column), proxy: null, ...why }] }), more).said.map(({ value }) => (value as { column: string | null }).column);

  it('bars what the data show is built from the variable of interest, and what is built from that', () => {
    const project = on([...plain('college'), loaded('college2', { kind: 'power', inputs: ['college'], params: { power: 2 } })]);
    const all: [Form, string][] = [['column', 'college'], ['log', 'college'], ['column', 'college2'], ['column', 'iq']];
    expect(suggest(project, ['educ'], 'ols', all)).toEqual(['column college', 'log college', 'column college2', 'column iq']);
    expect(suggest(project, ['educ'], 'ols', all, { found: ['college'] })).toEqual(['column iq']);
    const renamed = (now: Project) => renameColumn(now, { dataset: hash('a'), column: 'college', to: 'degree', blockId: 'b1', pipelineHash: hash('d'), now: at(9) }).project;
    expect(suggest(project, ['educ'], 'ols', all, { found: ['degree'], before: renamed })).toEqual(['column iq']);
    const run = new Story(project).run('t1', 'run1', ['educ'], 3).project;
    expect(omitted(run, 'college')).toEqual(['college']);
    expect(omitted(run, 'college', { found: ['college'] })).toEqual([null]);
  });

  it('bars the endogenous regressor, what it is built from and what is built from either, whatever the variable of interest', () => {
    const more = [loaded('educ2', { kind: 'power', inputs: ['educ'], params: { power: 2 } }), loaded('leduc', { kind: 'log', inputs: ['educ'], params: {} }), ...plain('months'), loaded('years', { kind: 'rescale', inputs: ['months'], params: { factor: 12 } })];
    const focus = { focus: { column: 'exper' } };
    const all: [Form, string][] = [['square', 'educ'], ['log', 'educ'], ['column', 'educ2'], ['column', 'leduc'], ['column', 'iq']];
    expect(suggest(on(more, [], focus), ['educ', 'exper'], iv('educ', 'z'), all)).toEqual(['column iq']);
    expect(suggest(on(more, [], focus), ['leduc', 'exper'], iv('leduc', 'z'), [['column', 'educ'], ...all])).toEqual(['column iq']);
    // Without instruments they are ordinary controls.
    expect(suggest(on(more, [], focus), ['educ', 'exper'], 'ols', all)).toEqual(['square educ', 'log educ', 'column educ2', 'column leduc', 'column iq']);
    const product: TermRecipe = { id: 'r1', name: 'educ_years', kind: 'interaction', inputs: ['educ', 'years'], params: {} };
    expect(suggest(on(more, [product], focus), ['educ_years', 'exper'], iv('educ_years', 'z'), [['column', 'educ'], ['column', 'years'], ['square', 'months'], ['column', 'iq']])).toEqual(['column iq']);
  });

  it('knows the instruments and terms past what an ask carries', () => {
    const many = (letter: string, count: number) => Array.from({ length: count }, (_, i) => `${letter}${String(i)}`);
    const [zs, ws] = [many('z', 60), many('w', 210)];
    const project = on(plain(...zs, ...ws));
    expect(suggest(project, ['educ'], iv('educ', ...(zs as [string, ...string[]])), [['column', 'z49'], ['column', 'z55'], ['log', 'z55']])).toEqual([]);
    expect(suggest(project, ['educ', ...ws], 'ols', [['column', 'w5'], ['column', 'w205'], ['column', 'iq']])).toEqual(['column iq']);
    const regions: TermRecipe = { id: 'r1', name: 'regions', kind: 'dummies', inputs: ['region'], params: { base: ['north'], dummies: [{ id: 'd1', name: 'south', values: ['south'] }, { id: 'd2', name: 'west', values: ['west'] }] } };
    const last = (...dummies: string[]) => suggest(on(plain(...ws), [regions]), ['educ', ...ws, ...dummies], 'ols', [['dummies', 'region']]);
    expect(last('south', 'west')).toEqual([]);
    expect(last('south')).toEqual(['dummies region']);
  });

  it('bars the variable of interest and what is built from it, in the model or not', () => {
    const project = on([loaded('educ2', { kind: 'power', inputs: ['educ'], params: { power: 2 } })]);
    expect(suggest(project, ['exper'], 'ols', [['column', 'educ'], ['log', 'educ'], ['column', 'educ2'], ['column', 'iq']])).toEqual(['column iq']);
  });

  it('knows a term under every form it comes in, built or loaded', () => {
    const built: TermRecipe[] = [
      { id: 'r1', name: 'educ_x12', kind: 'rescale', inputs: ['educ'], params: { factor: 12 } },
      { id: 'r2', name: 'ef', kind: 'interaction', inputs: ['educ', 'female'], params: {} },
      { id: 'r3', name: 'tenure_cu', kind: 'power', inputs: ['tenure'], params: { power: 3 } },
      { id: 'r4', name: 'regions', kind: 'dummies', inputs: ['region'], params: { base: ['north'], dummies: [{ id: 'd1', name: 'south', values: ['south'] }, { id: 'd2', name: 'west', values: ['west'] }] } },
      { id: 'r5', name: 'log_exper_x12', kind: 'log', inputs: ['exper_x12'], params: { dropNonPositive: false } },
      { id: 'r8', name: 'cells', kind: 'dummies', inputs: ['region', 'female'], params: { base: ['north', 0], dummies: [{ id: 'd1', name: 'south_woman', values: ['south', 1] }] } },
      { id: 'r7', name: 'women', kind: 'dummies', inputs: ['female'], params: { base: [0], dummies: [{ id: 'd1', name: 'woman', values: [1] }] } },
      { id: 'r6', name: 'exper_x12', kind: 'rescale', inputs: ['exper'], params: { factor: 12 } },
    ];
    const more = [
      loaded('fe', { kind: 'interaction', inputs: ['female', 'educ'], params: {} }),
      loaded('tenure3', { kind: 'power', inputs: ['tenure'], params: { power: 3 } }),
      loaded('in_south', { kind: 'dummies', inputs: ['region'], params: { values: ['south'] } }, 'binary'),
      loaded('in_west', { kind: 'dummies', inputs: ['region'], params: { values: ['west'] } }, 'binary'),
      loaded('woman_south', { kind: 'dummies', inputs: ['female', 'region'], params: { values: [1, 'south'] } }, 'binary'),
      loaded('iq100', { kind: 'rescale', inputs: ['iq'], params: { factor: 100 } }),
    ];
    const beside = (focus: string, ref: VariableRef, regressors: string[], ...suggested: [Form, string][]) => suggest(on(more, built, { focus: ref }), [focus, ...regressors], 'ols', suggested);
    expect(beside('educ_x12', { term: 'r1' }, [], ['column', 'educ'], ['column', 'iq'])).toEqual(['column iq']);
    expect(beside('ef', { term: 'r2' }, ['educ', 'female'], ['column', 'fe'], ['column', 'iq'])).toEqual(['column iq']);
    const controls = (...regressors: string[]) => (...suggested: [Form, string][]) => beside('educ', { column: 'educ' }, regressors, ...suggested);
    expect(controls('tenure_cu', 'south')(['column', 'tenure3'], ['column', 'in_south'], ['column', 'in_west'], ['column', 'tenure'])).toEqual(['column in_west', 'column tenure']);
    expect(controls('south_woman')(['column', 'woman_south'], ['column', 'iq'])).toEqual(['column iq']);
    expect(controls('woman')(['column', 'female'], ['column', 'iq'])).toEqual(['column iq']);
    expect(controls('log_exper_x12')(['log', 'exper'], ['column', 'exper'])).toEqual(['column exper']);
    expect(controls('iq100')(['column', 'iq'], ['square', 'iq'])).toEqual(['square iq']);
    expect(controls('iq')(['column', 'iq100'], ['log', 'iq100'])).toEqual(['log iq100']);
  });

  it('survives two columns recorded as built from each other', () => {
    const loop = [loaded('a', { kind: 'power', inputs: ['b'], params: { power: 2 } }), loaded('b', { kind: 'power', inputs: ['a'], params: { power: 3 } })];
    const held = () => suggest(on(loop), ['educ', 'a'], 'ols', [['column', 'a'], ['column', 'iq']]);
    expect(held).not.toThrow();
    expect(held()).toEqual(['column iq']);
    expect(suggest(on(loop), ['a', 'educ'], iv('a', 'z'), [['column', 'b'], ['column', 'iq']])).toEqual(['column iq']);
  });

  it('knows a term or an instrument renamed while Claude answered', () => {
    const built: TermRecipe[] = [{ id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } }, { id: 'r2', name: 'log_z', kind: 'log', inputs: ['z'], params: { dropNonPositive: false } }];
    const before = (now: Project): Project => ({ ...now, datasets: now.datasets.map((d) => ({ ...d, terms: d.terms.map((r) => ({ ...r, name: `${r.name}_new` })) })) });
    expect(suggest(on([], built), ['educ', 'exper_sq'], iv('educ', 'log_z'), [['square', 'exper'], ['column', 'z'], ['column', 'iq']], { before })).toEqual(['column iq']);
  });
});

describe('an answer on a card', () => {
  const { project } = locked('2sls');
  const place = { threadId: 't1' };

  const candidate = (name: string, column: string | null = null, proxy: string | null = null) => ({ name, effectOnOutcome: '+' as const, movesWithFocus: '-' as const, column, proxy, ...why });

  it('names six candidates at most, none the card has already', () => {
    const { said } = answered(project, SUBJECTS.omitted, () => ({
      candidates: [candidate(' Ability '), candidate('Unknown', 'c99'), candidate('Unknown proxy', null, 'c99'), candidate(' '), candidate('Family'), candidate('family'), ...['n'.repeat(90), 'Health', 'Luck', 'Thrift', 'Networks', 'Seventh'].map((name) => candidate(name))],
    }));
    expect(said).toEqual(
      ['Family', 'n'.repeat(80), 'Health', 'Luck', 'Thrift', 'Networks'].map((name) => ({
        target: { kind: 'candidate', ...place, card: 'mlr4-omitted' },
        value: { name, effectOnOutcome: '+', movesWithFocus: '-', column: null, proxy: null },
      })),
    );
  });

  it('drops a candidate the model holds, and keeps one without a column or a stand-in that can’t join the equation', () => {
    const more: ColumnMeta[] = [
      { name: 'educsq', kind: 'numeric', recipe: { kind: 'power', inputs: ['educ'], params: { power: 2 } } },
      { name: 'iq', kind: 'numeric' },
      { name: 'state', kind: 'categorical' },
    ];
    const story = locked('2sls', { ...workers, meta: { ...workers.meta, columns: [...columns, ...more] } });
    const named_ = (name: string) => {
      const [column, proxy] = (['column', 'proxy'] as const).map((as) =>
        answered(story.project, SUBJECTS.omitted, (id) => ({ candidates: [as === 'column' ? candidate('Talent', id(name)) : candidate('Talent', null, id(name))] })).said.map(({ value }) => (value as { column: string | null; proxy: string | null })[as]),
      );
      return { column, proxy };
    };
    // The outcome, the variable of interest, an instrument and two controls are nothing the model leaves out.
    for (const name of ['lwage', 'educ', 'nearc4', 'exper', 'region']) expect(named_(name), name).toEqual({ column: [], proxy: [null] });
    // What the outcome is the log of, the variable of interest's square and a text column.
    for (const name of ['wage', 'educsq', 'occ']) expect(named_(name), name).toEqual({ column: [null], proxy: [null] });
    for (const name of ['iq', 'state']) expect(named_(name), name).toEqual({ column: [name], proxy: [name] });
  });

  it('gives each control its verdict under the card’s own key, once', () => {
    const verdict = (control: string, said: 'fine' | 'channel' | 'causedByOutcome') => ({ control, verdict: said, ...why });
    const { said } = answered(project, SUBJECTS.badControls, () => ({ controls: [verdict('t2', 'channel'), verdict('t1', 'fine'), verdict('t2', 'fine'), verdict('t4', 'fine')] }));
    expect(said).toEqual([
      { target: { kind: 'point', ...place, card: 'mlr4-bad', control: 'regions' }, value: 'channel' },
      { target: { kind: 'point', ...place, card: 'mlr4-bad', control: 'exper' }, value: 'fine' },
    ]);
  });

  it('puts five points at most under the questions they bear on', () => {
    const point = (question: string, text: string) => ({ question, point: text, ...why });
    const { said } = answered(project, SUBJECTS.points, () => ({ points: [point('q3', 'Nowhere'), point('q2', 'One'), point('q2', 'One'), ...['Two', 'Three', 'Four', 'Five', 'Six'].map((text) => point('q1', text))] }));
    expect(said.map(({ target, value }) => ['question' in target && target.question, value])).toEqual([['missing', 'One'], ...['Two', 'Three', 'Four', 'Five'].map((text) => ['cut', text])]);
  });

  it('points eight concerns at most at a card that was reviewed or a step', () => {
    const concern = (text: string, about: Extract<AskAnswer, { job: 'review' }>['concerns'][number]['about']) => ({ concern: text, about, ...why });
    const { said } = answered(project, SUBJECTS.review, () => ({ concerns: [concern('Not reviewed', 'fe1'), concern('A channel', 'mlr4-bad'), concern('A channel', 'mlr4-bad'), ...Array.from({ length: 9 }, (_, i) => concern(`Concern ${String(i)}`, 'model'))] }));
    expect(said).toHaveLength(8);
    expect(said[0]).toEqual({ target: { kind: 'concern', ...place, about: { card: 'mlr4-bad' } }, value: 'A channel' });
    expect(said[1]?.target).toEqual({ kind: 'concern', ...place, about: { step: 'model' } });
  });

  it('changes no answer, note or status of the card (rule 7)', () => {
    const { project: next } = answered(project, SUBJECTS.points, () => ({ points: [{ question: 'q1', point: 'One', ...why }] }));
    expect(next.threads).toEqual(project.threads);
  });
});

describe('a waiting suggestion', () => {
  const { project } = locked('ols');
  const both = answered(project, SUBJECTS.columns, (id) => ({
    descriptions: [{ column: id('exper'), description: 'Years of work', ...why }, { column: id('occ'), description: 'Occupation', ...why }],
    types: [{ column: id('exper'), type: 'text' as const, ...why }],
    builtFrom: [],
  })).project;

  it('is found by its place, as much of it as is given', () => {
    const at_ = (place: Partial<SuggestionTarget>) => suggestionsAt(both, place).map((s) => s.value);
    expect(at_({ kind: 'description', dataset: hash('a'), column: 'exper' })).toEqual(['Years of work']);
    expect(at_({ dataset: hash('a'), column: 'exper' })).toEqual(['Years of work', 'text']);
    expect(at_({ dataset: hash('b') })).toEqual([]);
  });

  it('goes when dismissed, with its log entry, and once', () => {
    const dismissed = dismissSuggestion(both, { suggestionId: 'ask1-1', now: at(21) });
    expect(dismissed.project).toEqual({ ...both, suggestions: both.suggestions.slice(1) });
    expect(dismissed.entries).toEqual([{ type: 'suggestion', at: at(21), suggestionId: 'ask1-1', askId: 'ask1', kind: 'description', became: 'dismissed' }]);
    expect(dismissSuggestion(dismissed.project, { suggestionId: 'ask1-1', now: at(22) })).toEqual({ project: dismissed.project, entries: [] });
  });
});

describe('on the bundled WAGE1 sample, as the engine reads and summarises it', () => {
  const meta = datasetMeta.parse(wage1File.meta);
  const summaries = agentSummary.parse(wage1File.summary) as Summaries;
  const built: TermRecipe[] = [{ id: 'r1', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} }];
  const story = new Story().dataset({ meta, clean: [], terms: built, overlap: [], recipeHistory: [], panel: null }).estimand('t1', 2, meta.hash);
  const model: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq', 'female', 'educ_female'], estimator: { kind: 'ols' }, se: 'HC1' };
  story.apply(recordRun(story.project, { run: { id: 'run1', threadId: 't1', createdAt: at(3), spec: model, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] }, clean: [], terms: built, n: 526, now: at(3) }));
  const subjects: AskSubject[] = JOBS.map((job): AskSubject => {
    const subject = SUBJECTS[job];
    if ('dataset' in subject) return { ...subject, dataset: meta.hash };
    if (subject.job === 'terms') return { ...subject, draft: { outcome: 'lwage', regressors: ['educ', 'exper'], estimator: null, se: { se: 'HC1' } } };
    return subject.job === 'badControls' ? { ...subject, controls: [{ key: 'exper', terms: ['exper', 'expersq'] }] } : subject;
  });

  it.each(subjects.map((subject) => [subject.job, subject] as const))('%s fits its schema', (job, subject) => {
    const asked = summaryRequest(story.project, subject);
    // The engine answers in the order asked, a meaning summary without the numbers.
    const answered = asked.columns.flatMap(({ column }) => summaries.columns.filter((c) => c.column === column));
    const summary = agentSummary.parse(asked.level === 'summaries' ? { ...summaries, columns: answered } : { level: 'meaning', columns: answered.map(({ column, name, labels }) => ({ column, name, ...(labels && { labels }) })) });
    const request = buildAsk(story.project, { subject, summary });
    expect(askJobs[job].request.safeParse(request)).toEqual({ success: true, data: request });
    expect(request.columns).toHaveLength(24);
  });
});
