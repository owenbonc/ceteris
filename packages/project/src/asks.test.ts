import {
  ASK_LIMITS,
  agentSummary,
  askJobs,
  askRequest,
  askedFrom,
  datasetMeta,
  type AgentSummary,
  type AskJob,
  type AskRequest,
  type CardState,
  type ColumnMeta,
  type Dataset,
  type Estimator,
  type ModelSpec,
  type Project,
  type TermRecipe,
} from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { Story, at, hash } from './fixtures.test-util';
import { buildAsk, recordRun, renameColumn, setCard, summaryRequest, type AskSubject } from './index';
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

const CARD_QUESTIONS = [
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
      { card: 'mlr2', name: 'MLR.2 Random sampling', questions: [{ ...CARD_QUESTIONS[0], choices: { x: 'On a regressor' } } as never, { key: 'missing', question: 'Could rows be missing for a reason?' }, { key: 'groups', question: 'Do observations come in groups?' }] },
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
    const request = askJobs.columns.request.parse(buildAsk(story.project, { subject: SUBJECTS.columns, summary }));
    expect(request.dataset.source).toBe(long(300));
    expect(request.columns.at(-1)).toMatchObject({ name: long(80), description: long(300), labels: [long(80), 'clerk'] });
    expect(request.codes.map(({ id, code }) => [id, code])).toEqual([['f1', long(80)], ['f2', 'x']]);
    const { estimand } = askJobs.estimand.request.parse(ask(story.project, { job: 'estimand', threadId: 't2' }));
    expect(estimand).toMatchObject({ question: long(500), unit: long(80) });
  });

  it('carries 500 columns at most, the model’s own among them, and names none it left out', () => {
    const extra = Array.from({ length: 600 }, (_, i): ColumnMeta => ({ name: `x${String(i)}`, kind: 'numeric' }));
    const wide = { ...workers, meta: { ...workers.meta, columns: [...extra, ...columns, { name: 'mix', kind: 'numeric', recipe: { kind: 'other', inputs: ['x0', 'x599'], params: {} } } as ColumnMeta, { name: 'gone', kind: 'numeric', recipe: { kind: 'power', inputs: ['x599'], params: { power: 2 } } } as ColumnMeta] } };
    for (const job of JOBS) {
      const { project: project_ } = locked('2sls', wide);
      const request = ask(project_, SUBJECTS[job], { codes: [{ column: 'x599', value: 9, share: 9 }, { column: 'x0', value: 9, share: 9 }] });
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
    const request = askJobs.columns.request.parse(buildAsk(retyped, { subject: SUBJECTS.columns, summary }));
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
    const request = askJobs.terms.request.parse(ask(story.project, { job: 'terms', threadId: 't1', draft }));
    expect(named(request, request.model.terms)).toEqual(names.slice(0, ASK_LIMITS.terms));
    expect(named(request, request.model.estimator)).toEqual({ kind: '2sls', endogenous: 'x0', instruments: names.slice(0, ASK_LIMITS.instruments) });
  });

  it('of a run is the run’s, under the names its columns have now', () => {
    const story = locked('fe');
    story.apply(renameColumn(story.project, { dataset: hash('a'), column: 'exper', to: 'experience', blockId: 'b1', pipelineHash: hash('d'), now: at(9) }));
    const summary = summarise(story.project, SUBJECTS.badControls);
    summary.columns = summary.columns.map((c) => (c.column === 'exper' ? { ...c, name: 'experience' } : c));
    const request = askJobs.badControls.request.parse(buildAsk(story.project, { subject: SUBJECTS.badControls, summary }));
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
    const request = askJobs.review.request.parse(buildAsk(story.project, { subject, summary }));
    expect(request.cards[0]?.questions[0]).toMatchObject({ question: 'How was column 2 recorded beside column 1, a variable built from column 2 and 113.12?', answer: 'column 4' });
    expect(JSON.stringify(request)).not.toMatch(/3\.1\b|Ines|"11"/);
  });
});
const SUBJECTS_OLS = { ...SUBJECTS.review, cards: [] };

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
