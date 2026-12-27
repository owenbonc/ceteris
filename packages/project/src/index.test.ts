import { dataset, type CleanBlock, type ColumnMeta, type ColumnRecipe, type Dataset, type DatasetMeta, type Estimand, type ModelSpec, type Project, type Run, type TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { READING } from '@ceteris/contracts/reading.test-util';
import { at, hash, Story, wage1 } from './fixtures.test-util';
import {
  renameLine,
  addBuiltFrom,
  addDataset,
  addRun,
  addTest,
  AppMadeRunError,
  askOnAnotherDataset,
  changeClean,
  changedSince,
  claimRun,
  confirmCard,
  datasetColumns,
  describeColumn,
  editEstimand,
  changeTerms,
  draftOf,
  findRun,
  findRunNow,
  lastLock,
  lock,
  lostRuns,
  markLooked,
  nests,
  newEstimand,
  noteRun,
  openSteps,
  pageComplete,
  panelNow,
  pickDataset,
  promote,
  refuseRow,
  refusedRows,
  reach,
  readingFixed,
  frameOf,
  recipesOf,
  recordRun,
  renameInputs,
  renameProject,
  renameTerm,
  reopened,
  rereadDataset,
  runName,
  sameModel,
  seStart,
  setCard,
  setColumnRecipe,
  setColumnType,
  setPanel,
  setReleased,
  setSource,
  specNow,
  specToEstimate,
  groupedBy,
  startingModel,
  threadOf,
  type ColumnType,
  type ModelDraft,
} from './index';

const spec = (regressors: string[], change: Partial<ModelSpec> = {}): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1', ...change }) as ModelSpec;
const run = (id: string, regressors: string[], change: Partial<Run> = {}): Run => ({
  id,
  threadId: 't1',
  createdAt: at(3),
  spec: spec(regressors),
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  panel: null,
  columnRecipes: {},
  tests: [],
  ...change,
});
/** As the store records it: asked for under the first dataset's panel now, with its columns' recipes. */
const record = (story: Story, r: Run, n = 526, clean: CleanBlock[] = [], terms: TermRecipe[] = []) => {
  const [data] = story.project.datasets;
  const asked = data ? { ...r, panel: panelNow({ panel: data.panel, clean }), columnRecipes: recipesOf(data.meta.columns) } : r;
  return recordRun(story.project, { run: asked, clean, terms, n, now: r.createdAt });
};

const rename = (id: string, from: string, to: string): CleanBlock => ({ id, enabled: true, kind: 'rename', params: { from, to } });
const block = (id: string, change: Partial<CleanBlock> = {}): CleanBlock =>
  ({ id, enabled: true, kind: 'dropMissing', params: { columns: [id] }, ...change }) as CleanBlock;

describe('the recipes a run’s columns had (5.1, 5.5, 5.10)', () => {
  const log = (of: string): ColumnRecipe => ({ kind: 'log', inputs: [of], params: {} });
  const square = (of: string): ColumnRecipe => ({ kind: 'power', inputs: [of], params: { power: 2 } });
  const name = (story: Story, column: string, recipe: ColumnRecipe | null) => { story.project = setColumnRecipe(story.project, { dataset: hash('a'), column, recipe }); };
  const data = (story: Story) => story.project.datasets[0] as Dataset;
  const regressors = ['educ', 'exper'];
  /** Run A on educ and exper, exper being the square of tenure, and the state it leaves. */
  const asked = () => {
    const story = new Story().dataset().estimand('t1', 2);
    name(story, 'exper', square('tenure'));
    story.apply(record(story, run('A', regressors)));
    return story;
  };
  const since = (story: Story, id = 'A') => {
    const made = story.project.runs.find((r) => r.id === id) as Run;
    const again = findRunNow(story.project, data(story), 't1', made.spec);
    return { data: changedSince(story.project, data(story), made, made.spec).data, reopens: again?.id };
  };

  it('stay the run’s whatever they are named since, a log column a log and any other not', () => {
    const story = asked();
    name(story, 'exper', log('married'));
    name(story, 'educ', log('wage'));
    const kinds = (dataset: Dataset) => dataset.meta.columns.flatMap((c) => (regressors.includes(c.name) ? [[c.name, c.kind, c.recipe]] : []));
    expect(kinds(data(story))).toEqual([['educ', 'log', log('wage')], ['exper', 'log', log('married')]]);
    const then = frameOf(story.project, data(story), story.project.runs[0] as Run);
    expect(kinds(then)).toEqual([['educ', 'numeric', undefined], ['exper', 'numeric', square('tenure')]]);
    name(story, 'exper', null);
    story.apply(record(story, run('B', regressors)));
    name(story, 'educ', null);
    expect(story.project.runs.map((r) => r.id)).toEqual(['A', 'B']);
    expect(kinds(frameOf(story.project, data(story), story.project.runs[1] as Run))).toEqual([['educ', 'log', log('wage')], ['exper', 'numeric', undefined]]);
  });

  it.each<[string, (story: Story) => void]>([
    ['a term’s, changed', (story) => { name(story, 'exper', square('married')); }],
    ['a term’s, cleared', (story) => { name(story, 'exper', null); }],
    ['the outcome’s', (story) => { name(story, 'lwage', log('wage')); }],
    ['one a term’s recipe is built from', (story) => { name(story, 'tenure', square('married')); }],
    ['a term’s, as a product', (story) => { name(story, 'educ', { kind: 'interaction', inputs: ['tenure', 'married'], params: {} }); }],
    ['a term’s, as a multiple', (story) => { name(story, 'educ', { kind: 'rescale', inputs: ['tenure'], params: { factor: 12 } }); }],
    ['one built back from the term', (story) => { name(story, 'tenure', square('exper')); }],
  ])('are a data change since the run when named again: %s; naming it back reopens the run', (_, change) => {
    const story = asked();
    const before = data(story).meta.columns;
    expect(since(story)).toEqual({ data: false, reopens: 'A' });
    change(story);
    expect(since(story)).toEqual({ data: true, reopens: undefined });
    story.project = { ...story.project, datasets: [{ ...data(story), meta: { ...data(story).meta, columns: before } }] };
    expect(since(story)).toEqual({ data: false, reopens: 'A' });
  });

  it('are none when the model doesn’t read the column, or its form changes no reading', () => {
    const story = asked();
    name(story, 'female', square('married'));
    name(story, 'educ', { kind: 'other', inputs: ['married'], params: {} });
    expect(since(story)).toEqual({ data: false, reopens: 'A' });
  });

  it('are read through a built term and a Rename, and through an instrument', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const clean = [rename('r1', 'exper', 'years')];
    const terms: TermRecipe[] = [{ id: 'sq', name: 'years2', kind: 'power', inputs: ['years'], params: { power: 2 } }];
    story.project = { ...story.project, datasets: [{ ...data(story), clean, terms }] };
    const iv = spec(['educ'], { estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] } });
    story.apply(record(story, run('A', ['educ', 'years2']), 526, clean, terms));
    story.apply(record(story, run('B', [], { spec: iv }), 526, clean, terms));
    name(story, 'exper', log('married'));
    expect([since(story, 'A').data, since(story, 'B').data]).toEqual([true, false]);
    name(story, 'tenure', log('married'));
    expect(since(story, 'B').data).toBe(true);
  });

  it('make the next estimate a new run named by the change, and never the same model as the one before (rule 10)', () => {
    const story = asked();
    name(story, 'exper', square('married'));
    name(story, 'lwage', log('wage'));
    story.apply(record(story, run('B', regressors, { parentId: 'A' })));
    const [a, b] = story.project.runs as [Run, Run];
    expect(runName(story.project, b)).toBe('Recipe changed: lwage, exper');
    expect([sameModel(story.project, a, b), sameModel(story.project, a, a)]).toEqual([false, true]);
    expect([findRun(story.project, a)?.id, findRun(story.project, b)?.id]).toEqual(['A', 'B']);
    // Of a column the model doesn't read, it is the same run (5.10).
    expect(findRun(story.project, { ...a, columnRecipes: { ...a.columnRecipes, female: square('married') } })?.id).toBe('A');
  });

  it('are none for a column named as an object’s own method is', () => {
    const story = asked();
    const columns = [...data(story).meta.columns, { name: 'constructor', kind: 'text' as const }];
    const dataset = { ...data(story), meta: { ...data(story).meta, columns } };
    expect(frameOf(story.project, dataset, story.project.runs[0] as Run).meta.columns.at(-1)).toEqual({ name: 'constructor', kind: 'text' });
  });
});

describe('datasets', () => {
  it('logs a dataset once, with its overlaps, and reaches its Data step', () => {
    const story = new Story().dataset();
    expect(story.log).toEqual([{ type: 'datasetAdded', at: at(1), dataset: hash('a'), name: 'wage1.csv', firstRow: 2, renamed: [], overlaps: [] }]);
    expect(story.project.reached).toEqual({ [hash('a')]: ['data'] });
    expect(addDataset(story.project, { dataset: wage1, now: at(2) })).toEqual({ project: story.project, entries: [] });
  });

  describe('reading the file again from another first data row', () => {
    const lwage = { name: 'lwage', kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } };
    const other: Dataset = { ...wage1, meta: { ...wage1.meta, hash: hash('b') }, overlap: [{ with: hash('a'), share: 0.9, reverse: 0.8 }, { with: hash('c'), share: 0, reverse: 0 }] };
    const renamed = [{ column: 'Unnamed: 1', was: '' }];
    const meta: DatasetMeta = { ...wage1.meta, rows: 525, reading: { ...READING, firstRow: 3, renamed }, columns: [{ name: 'lwage', kind: 'numeric' }, { name: 'educ', kind: 'numeric' }] };
    const reread = (project: Project) => rereadDataset(project, { meta, overlap: [{ with: hash('b'), share: 0.5, reverse: 0.4 }], now: at(9) });

    it('takes the columns as read now, keeps the source, the descriptions and each recipe a column had, and logs it', () => {
      const first: Dataset = { ...wage1, meta: { ...wage1.meta, source: 'CPS 1976', columns: [lwage, { name: 'educ', kind: 'text', description: 'years' }, { name: 'gone', kind: 'log', recipe: { kind: 'log', inputs: ['educ'], params: {} } }] } };
      const { project, entries } = reread(new Story().dataset(first).dataset(other, 2).project);
      const [read, theirs] = project.datasets;
      expect(read?.meta).toEqual({ ...meta, source: 'CPS 1976', columns: [{ name: 'lwage', kind: 'numeric' }, { name: 'educ', kind: 'numeric', description: 'years' }] });
      // One whose name the new row takes away too: the name comes back with the old row (rule 5).
      const known = [{ column: 'lwage', recipe: lwage.recipe }, { column: 'gone', recipe: { kind: 'log', inputs: ['educ'], params: {} } }];
      expect(read?.recipeHistory).toEqual(known);
      const back = rereadDataset(project, { meta: first.meta, overlap: [], now: at(10) }).project;
      expect(reread(back).project.datasets[0]?.recipeHistory).toEqual(known);
      expect(theirs?.overlap).toEqual([{ with: hash('c'), share: 0, reverse: 0 }]);
      expect(entries).toEqual([{ type: 'datasetReread', at: at(9), dataset: hash('a'), name: 'wage1.csv', firstRow: 3, renamed, overlaps: [{ with: hash('b'), share: 0.5, reverse: 0.4 }] }]);
    });

    it('is refused once anything is built on the data, with what it is', () => {
      const fresh = new Story().dataset().project;
      expect(readingFixed(fresh, hash('a'))).toBeNull();
      const [dataset] = fresh.datasets;
      if (!dataset) throw new Error('No dataset.');
      const having = (part: Partial<Dataset>): Project => ({ ...fresh, datasets: [{ ...dataset, ...part }] });
      const square: TermRecipe = { id: 't', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
      const about = (part: Partial<Estimand>) => {
        const { project } = newEstimand(fresh, { threadId: 't1', text: 'Q', dataset: hash('a'), now: at(2) });
        return { ...project, threads: project.threads.map((t) => ({ ...t, estimand: { ...t.estimand, ...part } })) };
      };
      // A question alone names no column, and what is built on another dataset holds nothing here.
      expect(readingFixed(about({}), hash('a'))).toBeNull();
      expect(readingFixed(new Story().dataset().dataset(other, 2).estimand('t1', 3, hash('b')).run('t1', 'r1', ['educ'], 4).project, hash('a'))).toBeNull();
      for (const [project, reason] of [
        [having({ clean: [block('x', { enabled: false })] }), 'Clean has a step'],
        [having({ terms: [square] }), 'a variable is built from it'],
        [having({ panel: { unit: 'educ', time: null } }), 'a panel is declared on it'],
        [about({ outcome: { column: 'wage' } }), 'an estimand names its variables'],
        [about({ focus: { column: 'educ' } }), 'an estimand names its variables'],
        [new Story().dataset().estimand('t1', 2).run('t1', 'r1', ['educ'], 3).project, 'a model has been estimated on this data'],
      ] as const) {
        expect(readingFixed(project, hash('a'))).toBe(reason);
        expect(() => reread(project)).toThrow(`The first data row can’t change: ${reason}.`);
      }
    });
  });

  it('gives an estimand waiting for data the project’s first dataset', () => {
    const story = new Story().blank('t1', 1, null).dataset(wage1, 2);
    expect(story.project.threads[0]?.dataset).toBe(hash('a'));
    expect(story.log.at(-1)).toEqual({ type: 'datasetPicked', at: at(2), threadId: 't1', dataset: hash('a') });
  });

  it('logs every Clean block that changed as a sample change', () => {
    const story = new Story().dataset();
    const changes = (clean: CleanBlock[]) =>
      story.apply(changeClean(story.project, { dataset: hash('a'), clean, pipelineHash: hash('b'), now: at(5) })).log.splice(1).map((e) => e.type === 'sampleChange' && [e.change, e.block.id]);
    expect(changes([block('x'), block('y'), block('z')])).toEqual([['added', 'x'], ['added', 'y'], ['added', 'z']]);
    // Dragging x to the end moves x; y and z only shift.
    expect(changes([block('y'), block('z'), block('x')])).toEqual([['moved', 'x']]);
    expect(changes([block('y', { enabled: false }), block('z', { params: { columns: ['w'] } }), block('x')])).toEqual([
      ['disabled', 'y'],
      ['edited', 'z'],
    ]);
    expect(changes([block('z', { params: { columns: ['w'] } })])).toEqual([['removed', 'y'], ['removed', 'x']]);
    expect(story.project.datasets[0]?.clean).toEqual([block('z', { params: { columns: ['w'] } })]);
  });

  it('never logs a change that only renames as a sample change: a Rename added, edited, switched, moved or deleted (5.2)', () => {
    const story = new Story().dataset();
    const changes = (clean: CleanBlock[]) => {
      const before = story.log.length;
      story.apply(changeClean(story.project, { dataset: hash('a'), clean, pipelineHash: hash('b'), now: at(5) }));
      return story.log.slice(before).map((e) => e.type === 'sampleChange' && [e.change, e.block.id]);
    };
    const rename = (from: string, to: string): CleanBlock => ({ id: 'r', enabled: true, kind: 'rename', params: { from, to } });
    const filter = (column: string): CleanBlock => ({ id: 'f', enabled: true, kind: 'filter', params: { column, op: '<', value: 40 } });
    expect(changes([filter('exper')])).toEqual([['added', 'f']]);
    expect(changes([filter('exper'), rename('wage', 'pay')])).toEqual([]);
    expect(changes([filter('exper'), rename('wage', 'hourly')])).toEqual([]);
    expect(changes([filter('exper'), { ...rename('wage', 'hourly'), enabled: false }])).toEqual([]);
    expect(changes([{ ...rename('exper', 'years'), enabled: false }, filter('exper')])).toEqual([]);
    // Moved above the filter, the Rename takes the filter's column with it: the same rows, under a new name.
    expect(changes([rename('exper', 'years'), filter('years')])).toEqual([]);
    expect(changes([filter('exper')])).toEqual([]);
  });

  it('logs a Read as number, which changes values, and never a rename of the column it names (5.2)', () => {
    const story = new Story().dataset();
    const read = (column: string, percent = false): CleanBlock => ({ id: 'n', enabled: true, kind: 'readNumber', params: { columns: [column], decimal: '.', thousands: null, currency: false, percent } });
    const logged = (clean: CleanBlock[]) =>
      changeClean(story.project, { dataset: hash('a'), clean, pipelineHash: hash('b'), now: at(5) }).entries.map((e) => e.type === 'sampleChange' && [e.change, e.block.id]);
    expect(logged([read('wage')])).toEqual([['added', 'n']]);
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [read('wage')], pipelineHash: hash('b'), now: at(5) }));
    expect(logged([read('wage', true)])).toEqual([['edited', 'n']]);
    expect(logged([rename('r', 'wage', 'pay'), read('pay')])).toEqual([]);
  });

  it('logs a Rename edit that points a later block at another column, since the rows change', () => {
    const story = new Story().dataset();
    const rename = (from: string): CleanBlock => ({ id: 'r', enabled: true, kind: 'rename', params: { from, to: 'pay' } });
    const filter: CleanBlock = { id: 'f', enabled: true, kind: 'filter', params: { column: 'pay', op: '<', value: 40 } };
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [rename('wage'), filter], pipelineHash: hash('b'), now: at(5) }));
    const edited = changeClean(story.project, { dataset: hash('a'), clean: [rename('educ'), filter], pipelineHash: hash('b'), now: at(6) });
    expect(edited.entries.map((e) => e.type === 'sampleChange' && [e.change, e.block.id])).toEqual([['edited', 'r']]);
  });

  it('gives the report its own line of the old and new name of each Rename block that is on (5.2)', () => {
    const rename = (id: string, from: string, to: string, enabled = true): CleanBlock => ({ id, enabled, kind: 'rename', params: { from, to } });
    const filter: CleanBlock = { id: 'f', enabled: true, kind: 'filter', params: { column: 'pay', op: '<', value: 40 } };
    expect(renameLine([rename('r1', 'wage', 'pay'), filter, rename('r2', 'exper', 'years'), rename('r3', 'educ', 'school', false)])).toBe('Renamed: wage → pay, exper → years');
    expect(renameLine([filter])).toBeNull();
  });

  it('reads a block’s params by value, whatever order their keys come in', () => {
    const filter: CleanBlock = { id: 'f', enabled: true, kind: 'filter', params: { column: 'exper', op: '<', value: 40 } };
    const story = new Story().dataset();
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [filter], pipelineHash: hash('b'), now: at(5) }));
    const reordered: CleanBlock = { ...filter, params: { value: 40, op: '<', column: 'exper' } };
    expect(changeClean(story.project, { dataset: hash('a'), clean: [reordered], pipelineHash: hash('b'), now: at(6) }).entries).toEqual([]);
  });
});

describe('a column’s description', () => {
  it('is set trimmed, removed when emptied, and touches no run', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ'])));
    const described = describeColumn(story.project, { dataset: hash('a'), column: 'educ', description: ' years of education ' });
    expect(described.datasets[0]?.meta.columns.find((c) => c.name === 'educ')).toEqual({ name: 'educ', kind: 'numeric', description: 'years of education' });
    expect(described.runs).toBe(story.project.runs);
    const cleared = describeColumn(described, { dataset: hash('a'), column: 'educ', description: '' });
    expect(cleared.datasets[0]?.meta.columns.find((c) => c.name === 'educ')).toEqual({ name: 'educ', kind: 'numeric' });
    expect(() => describeColumn(cleared, { dataset: hash('a'), column: 'salary', description: 'x' })).toThrow('no column salary');
  });
});

describe('a column’s type', () => {
  it('is set on the dataset’s meta, a log naming what it is the log of, with no log entry and no run touched', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ'])));
    const before = story.project;
    const described = { ...before, datasets: [{ ...wage1, meta: { ...wage1.meta, columns: [{ name: 'lwage', kind: 'numeric' as const, description: 'log(wage)' }] } }] };
    const logged = setColumnType(described, { dataset: hash('a'), column: 'lwage', type: { kind: 'log', of: ' wage ' } });
    expect(logged.datasets[0]?.meta.columns).toEqual([{ name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} }, description: 'log(wage)' }]);
    expect(logged.runs).toBe(before.runs);
    const back = setColumnType(logged, { dataset: hash('a'), column: 'lwage', type: { kind: 'numeric' } });
    expect(back.datasets[0]?.meta.columns).toEqual([{ name: 'lwage', kind: 'numeric', description: 'log(wage)' }]);
    expect(dataset.parse(back.datasets[0])).toEqual(back.datasets[0]);
  });

  it('sets and clears a source line and a column description, changing no data or run', () => {
    const { project } = new Story().dataset();
    const sourced = setSource(project, { dataset: hash('a'), source: ' CPS March 1976 ' });
    expect(sourced.datasets[0]?.meta.source).toBe('CPS March 1976');
    expect(setSource(sourced, { dataset: hash('a'), source: ' ' }).datasets[0]?.meta).not.toHaveProperty('source');
    const column = project.datasets[0]?.meta.columns[0]?.name ?? '';
    const described = describeColumn(project, { dataset: hash('a'), column, description: 'hourly wage' });
    expect(described.datasets[0]?.meta.columns[0]?.description).toBe('hourly wage');
    expect(described.runs).toBe(project.runs);
    expect(describeColumn(described, { dataset: hash('a'), column, description: '' }).datasets[0]?.meta.columns[0]).not.toHaveProperty('description');
    expect(dataset.parse(described.datasets[0])).toEqual(described.datasets[0]);
    expect(() => describeColumn(project, { dataset: hash('a'), column: 'salary', description: 'x' })).toThrow('no column salary');
  });

  it('refuses a log that names nothing and a column the dataset lacks', () => {
    const { project } = new Story().dataset();
    expect(() => setColumnType(project, { dataset: hash('a'), column: 'lwage', type: { kind: 'log', of: '  ' } })).toThrow('names the variable');
    expect(() => setColumnType(project, { dataset: hash('a'), column: 'salary', type: { kind: 'numeric' } })).toThrow('no column salary');
  });

  it('remembers for good every column once typed a log of another, whatever its type says now (rule 5, 5.1)', () => {
    const columns = [
      { name: 'sales', kind: 'numeric' as const },
      { name: 'lsales', kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['sales'] as [string], params: {} } },
      { name: 'roe', kind: 'numeric' as const },
    ];
    const { project } = new Story().dataset({ ...wage1, meta: { ...wage1.meta, columns } });
    const retype = (p: Project, column: string, type: ColumnType) => setColumnType(p, { dataset: hash('a'), column, type });
    const history = (p: Project) => p.datasets[0]?.recipeHistory;
    expect(history(retype(project, 'lsales', { kind: 'log', of: 'sales' }))).toEqual([]);
    expect(history(retype(project, 'roe', { kind: 'binary' }))).toEqual([]);
    const numeric = retype(project, 'lsales', { kind: 'numeric' });
    expect(history(numeric)).toEqual([{ column: 'lsales', recipe: { kind: 'log', inputs: ['sales'], params: {} } }]);
    const again = retype(retype(numeric, 'lsales', { kind: 'log', of: 'sales' }), 'lsales', { kind: 'numeric' });
    expect(history(again)).toEqual([{ column: 'lsales', recipe: { kind: 'log', inputs: ['sales'], params: {} } }]);
    expect(history(retype(project, 'lsales', { kind: 'log', of: 'roe' }))).toEqual([{ column: 'lsales', recipe: { kind: 'log', inputs: ['sales'], params: {} } }]);
  });
});

describe('what a column is built from', () => {
  const columns: ColumnMeta[] = [
    { name: 'exper', kind: 'numeric' as const },
    { name: 'expersq', kind: 'numeric' as const, recipe: { kind: 'power' as const, inputs: ['exper'] as [string], params: { power: 2 as const } } },
    { name: 'lexper', kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['exper'] as [string], params: {} } },
    { name: 'bins', kind: 'numeric' as const, description: 'tenure in bands' },
  ];
  const named = (p: Project, column: string, recipe: ColumnRecipe | null) => setColumnRecipe(p, { dataset: hash('a'), column, recipe });
  const story = () => {
    const s = new Story().dataset({ ...wage1, meta: { ...wage1.meta, columns } }).estimand('t1', 2);
    s.apply(record(s, run('A', ['educ'])));
    return s.project;
  };
  const column = (p: Project, name: string) => p.datasets[0]?.meta.columns.find((c) => c.name === name);
  const history = (p: Project) => p.datasets[0]?.recipeHistory;

  it('sets, changes and clears it, touching no run, and keeps every recipe it had for good (rule 5, 5.1)', () => {
    const project = story();
    const other: ColumnRecipe = { kind: 'other', inputs: ['tenure'], params: {} };
    const binned = named(project, 'bins', other);
    expect(column(binned, 'bins')).toEqual({ name: 'bins', kind: 'numeric', recipe: other, description: 'tenure in bands' });
    expect(binned.runs).toBe(project.runs);
    expect(history(binned)).toEqual([]);
    const cleared = named(binned, 'bins', null);
    expect(column(cleared, 'bins')).toEqual({ name: 'bins', kind: 'numeric', description: 'tenure in bands' });
    expect(history(cleared)).toEqual([{ column: 'bins', recipe: other }]);
    const again = named(named(cleared, 'bins', other), 'bins', null);
    expect(history(again)).toEqual([{ column: 'bins', recipe: other }]);
    const cube: ColumnRecipe = { kind: 'power', inputs: ['exper'], params: { power: 3 } };
    expect(history(named(project, 'expersq', cube))).toEqual([{ column: 'expersq', recipe: { kind: 'power', inputs: ['exper'], params: { power: 2 } } }]);
    expect(dataset.parse(again.datasets[0])).toEqual(again.datasets[0]);
  });

  it('types the column Log with a log recipe, and takes a log column back to Numeric with another or none', () => {
    const project = story();
    const log: ColumnRecipe = { kind: 'log', inputs: ['tenure'], params: {} };
    expect(column(named(project, 'bins', log), 'bins')).toMatchObject({ kind: 'log', recipe: log });
    expect(column(named(project, 'lexper', null), 'lexper')).toEqual({ name: 'lexper', kind: 'numeric' });
    const rescaled: ColumnRecipe = { kind: 'rescale', inputs: ['exper'], params: { factor: 2 } };
    expect(column(named(project, 'lexper', rescaled), 'lexper')).toEqual({ name: 'lexper', kind: 'numeric', recipe: rescaled });
  });

  it('keeps a recipe through a change of type, except Log’s own', () => {
    const project = story();
    expect(column(setColumnType(project, { dataset: hash('a'), column: 'expersq', type: { kind: 'categorical' } }), 'expersq')).toMatchObject({ kind: 'categorical', recipe: { kind: 'power' } });
    const logged = setColumnType(project, { dataset: hash('a'), column: 'expersq', type: { kind: 'log', of: 'exper' } });
    expect(history(logged)).toEqual([{ column: 'expersq', recipe: { kind: 'power', inputs: ['exper'], params: { power: 2 } } }]);
  });

  it('Add a term adds built from to what a column has, never changing its type or dropping its form (5.4)', () => {
    const project = story();
    const added = (p: Project, column: string, input = 'educ') => addBuiltFrom(p, { dataset: hash('a'), column, input });
    const logged = added(project, 'lexper');
    expect(column(logged, 'lexper')).toEqual(column(project, 'lexper'));
    expect(history(logged)).toEqual([{ column: 'lexper', recipe: { kind: 'other', inputs: ['educ'], params: {} } }]);
    expect(datasetColumns(logged.datasets[0] ?? wage1, [])).toContainEqual({ name: 'lexper', inputs: ['educ'] });
    expect(history(added(logged, 'lexper'))).toEqual(history(logged));
    expect(column(added(project, 'expersq'), 'expersq')).toEqual(column(project, 'expersq'));
    const bins = added(project, 'bins');
    expect(column(bins, 'bins')).toEqual({ name: 'bins', kind: 'numeric', recipe: { kind: 'other', inputs: ['educ'], params: {} }, description: 'tenure in bands' });
    expect(column(added(bins, 'bins', 'female'), 'bins')).toMatchObject({ recipe: { kind: 'other', inputs: ['educ', 'female'], params: {} } });
    expect(() => added(project, 'exper', 'exper')).toThrow('itself');
    expect(() => added(project, 'salary')).toThrow('no column salary');
  });

  it('refuses a column built from itself, a malformed recipe and a column the dataset lacks', () => {
    const project = story();
    expect(() => named(project, 'bins', { kind: 'other', inputs: ['bins'], params: {} })).toThrow('itself');
    expect(() => named(project, 'bins', { kind: 'dummies', inputs: ['female', 'married'], params: { values: [1] } })).toThrow();
    expect(() => named(project, 'salary', null)).toThrow('no column salary');
  });
});

describe('estimands', () => {
  const page: Estimand = {
    text: 'What is the effect of education on wages?',
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', why: 'Schooling raises productivity.', at: at(2) },
  };

  it('lets the page change freely until the first estimate, then fixes outcome, variable of interest, reading and expected sign', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;
    story.apply(record(story, run('A', ['exper'])));
    const after = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, unit: 'worker', text: 'Returns to experience?' }, now: at(0) }).project;
    expect(after.threads[0]?.estimand.unit).toBe('worker');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, outcome: { column: 'wage' } }, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: { sign: '-', at: at(2) } }, now: at(0) }).project).toThrow('fixed');
    expect(() => editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, reading: 'association' }, now: at(0) }).project).toThrow('fixed');
    const reordered = { at: at(2), why: 'Schooling raises productivity.', sign: '+' as const };
    expect(editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: reordered }, now: at(0) }).project.threads[0]?.estimand.expected).toEqual(page.expected);
  });

  it('completes the page with the outcome, the variable of interest, the reading, the expected sign and No others; the unit and the why are optional', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const thread = (estimand: Estimand) => {
      const filled = editEstimand(story.project, { threadId: 't1', estimand, now: at(0) }).project;
      const confirmed = filled.threads[0] && setCard(filled, { threadId: 't1', card: confirmCard(filled.threads[0]) }).threads[0];
      if (!confirmed) throw new Error('The story has no estimand.');
      return confirmed;
    };
    expect(pageComplete(thread({ ...page, unit: null, expected: { sign: '+', at: at(2) } }))).toBe(true);
    for (const missing of ['reading', 'expected', 'focus', 'outcome'] as const) expect(pageComplete(thread({ ...page, [missing]: null }))).toBe(false);
  });

  it('No others holds for its variable of interest on its dataset, through built terms, a lock and an unlock (5.4)', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    const thread = () => {
      const found = story.project.threads[0];
      if (!found) throw new Error('The story has no estimand.');
      return found;
    };
    const confirm = () => setCard(story.project, { threadId: 't1', card: confirmCard(thread()) });
    story.project = reach(story.project, { threadId: 't1', step: 'model' });
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    expect(openSteps(thread())).toEqual(['estimand', 'model']);

    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('d'), now: at(4) }));
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = confirm();
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' }, expected: null }, now: at(0) }).project;
    expect(openSteps(thread())).toEqual(['estimand']);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(0) }).project;

    const square: TermRecipe = { id: 'r1', name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } };
    story.project = { ...story.project, datasets: story.project.datasets.map((d) => (d.meta.hash === hash('d') ? { ...d, terms: [square] } : d)) };
    story.apply(record(story, run('A', ['exper'])));
    story.lock('t1', 'A', 5).unlock('t1', 6);
    expect(openSteps(thread())).toBe(thread().reached);
    expect(thread().reached).toContain('model');
  });

  it('releases a column and ticks it back, each logged once, leaving No others as it is (5.4)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    story.project = setCard(story.project, { threadId: 't1', card: confirmCard(threadOf(story.project, 't1')) });
    const tick = (column: string, released: boolean, minute: number) => setReleased(story.project, { threadId: 't1', column, released, now: at(minute) });
    story.apply(tick('size', true, 3));
    expect(threadOf(story.project, 't1').released).toEqual(['size']);
    expect(tick('size', true, 4)).toEqual({ project: story.project, entries: [] });
    story.apply(tick('nonwhite', true, 4)).apply(tick('size', false, 5));
    expect(threadOf(story.project, 't1').released).toEqual(['nonwhite']);
    expect(tick('size', false, 6).entries).toEqual([]);
    expect(story.log.slice(-3)).toEqual([
      { type: 'release', at: at(3), threadId: 't1', dataset: hash('a'), column: 'size', released: true },
      { type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: true },
      { type: 'release', at: at(5), threadId: 't1', dataset: hash('a'), column: 'size', released: false },
    ]);
    expect(pageComplete(threadOf(story.project, 't1'))).toBe(true);
  });

  it('keeps its releases while its variable of interest and dataset stay, and drops them when either changes', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: page, now: at(0) }).project;
    const released = (project: Project) => project.threads[0]?.released;
    const withRelease = { ...story.project, threads: story.project.threads.map((t) => ({ ...t, released: ['nonwhite'] })) };
    expect(editEstimand(withRelease, { threadId: 't1', estimand: { ...page, unit: 'worker' }, now: at(4) })).toMatchObject({ entries: [] });
    expect(released(editEstimand(withRelease, { threadId: 't1', estimand: { ...page, unit: 'worker' }, now: at(4) }).project)).toEqual(['nonwhite']);
    const refocused = editEstimand(withRelease, { threadId: 't1', estimand: { ...page, focus: { column: 'exper' } }, now: at(4) });
    expect(released(refocused.project)).toEqual([]);
    expect(refocused.entries).toContainEqual({ type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: false, cleared: 'focus' });
    const moved = pickDataset(withRelease, { threadId: 't1', dataset: hash('d'), now: at(4) });
    expect(released(moved.project)).toEqual([]);
    expect(moved.entries).toContainEqual({ type: 'release', at: at(4), threadId: 't1', dataset: hash('a'), column: 'nonwhite', released: false, cleared: 'dataset' });
    expect(editEstimand(refocused.project, { threadId: 't1', estimand: page, now: at(5) }).entries.filter((e) => e.type === 'release')).toEqual([]);
  });

  it('keeps its dataset once estimated', () => {
    const story = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('d') } }, 2).estimand('t1', 3);
    story.apply(pickDataset(story.project, { threadId: 't1', dataset: hash('d'), now: at(4) }));
    expect(story.log.at(-1)).toEqual({ type: 'datasetPicked', at: at(4), threadId: 't1', dataset: hash('d') });
    story.apply(record(story, run('A', ['educ'])));
    expect(() => pickDataset(story.project, { threadId: 't1', dataset: hash('a'), now: at(5) })).toThrow('keeps its dataset');
  });

  it('copies an estimand onto another dataset by name, leaving out what the new dataset lacks', () => {
    const interaction: TermRecipe = { id: 'r1', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
    const cps: Dataset = {
      ...wage1,
      meta: { ...wage1.meta, name: 'cps.csv', hash: hash('d'), columns: ['lwage', 'schooling', 'female'].map((name) => ({ name, kind: 'numeric' as const })) },
    };
    const story = new Story().dataset().dataset(cps, 2).estimand('t1', 3);
    story.project = editEstimand(story.project, { threadId: 't1', estimand: { ...page, focus: { term: 'r1' } }, now: at(0) }).project;
    story.project = { ...story.project, datasets: story.project.datasets.map((d) => (d.meta.hash === hash('a') ? { ...d, terms: [interaction] } : d)) };

    const byName = askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(4), newId: () => 'r2' });
    // With no variable of interest yet, the copy has still to be set (5.4).
    expect(byName.entries).toEqual([
      { type: 'estimandCreated', at: at(4), threadId: 't2', dataset: hash('d'), from: 't1' },
      { type: 'estimandDefined', at: at(4), threadId: 't2', question: true, outcome: page.outcome, focus: null },
    ]);
    expect(byName.project.threads[1]).toMatchObject({ dataset: hash('d'), estimand: { ...page, focus: null }, reached: ['estimand'] });

    const renamed = askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: { educ: 'schooling' }, now: at(4), newId: () => 'r2' });
    expect(renamed.project.threads[1]?.estimand).toEqual({ ...page, focus: { term: 'r2' } });
    expect(renamed.entries.at(-1)).toEqual({ type: 'estimandDefined', at: at(4), threadId: 't2', question: true, outcome: page.outcome, focus: { term: 'r2' } });
    expect(renamed.project.datasets[1]?.terms).toEqual([{ ...interaction, id: 'r2', inputs: ['schooling', 'female'] }]);
    expect(() => askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('a'), rename: {}, now: at(4), newId: () => 'r2' })).toThrow('other');
  });
});

describe('runs', () => {
  const clean = [block('b1')];
  const terms: TermRecipe[] = [{ id: 'r1', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }];

  it('records a run with its snapshots and logs it', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const change = record(story, run('A', ['educ', 'exper'], { parentId: 'Z' }), 526, clean, terms);
    expect(change.entries).toEqual([
      { type: 'run', at: at(3), runId: 'A', threadId: 't1', spec: spec(['educ', 'exper']), pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, parentId: 'Z' },
    ]);
    expect(change.project.pipelines).toEqual({ [hash('b')]: clean });
    expect(change.project.recipes).toEqual({ [hash('c')]: terms });
    expect(change.project.runs).toEqual([change.run]);
  });

  it('reopens an existing run for the same spec and hashes, terms in any order: no new run, no entry', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ', 'exper'])));
    const again = record(story, run('B', ['exper', 'educ'], { createdAt: at(9) }));
    expect(again).toEqual({ project: story.project, entries: [], run: story.project.runs[0] });
    const key = { threadId: 't1', pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {} };
    expect(findRun(story.project, { ...key, recipeHash: hash('9'), spec: spec(['educ', 'exper']) })).toBeUndefined();
    expect(findRun(story.project, { ...key, spec: spec(['educ', 'exper'], { outcome: 'wage' }) })).toBeUndefined();
    expect(findRun(story.project, { ...key, spec: spec(['educ', 'exper'], { se: 'HC3' }) })).toBeUndefined();
    expect(findRun(story.project, { ...key, pipelineHash: hash('9'), spec: spec(['educ', 'exper']) })).toBeUndefined();
    expect(findRun(story.project, { ...key, threadId: 't2', spec: spec(['educ', 'exper']) })).toBeUndefined();
  });

  it('keeps each run’s own snapshots after the pipeline and recipes change', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ']), 526, clean, terms));
    story.apply(record(story, run('B', ['educ'], { pipelineHash: hash('d'), recipeHash: hash('e') }), 526, [], []));
    expect(story.project.pipelines).toEqual({ [hash('b')]: clean, [hash('d')]: [] });
    expect(story.project.recipes).toEqual({ [hash('c')]: terms, [hash('e')]: [] });
  });

  it('adds a run before its observation count is known, leaving the small-sample rule as it was', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const added = addRun(story.project, { run: run('A', ['educ']), clean, terms, now: at(3) });
    expect(added.project.runs).toEqual([added.run]);
    expect(added.project.threads[0]?.smallSample).toBe(false);
    expect(added.entries).toEqual(record(story, run('A', ['educ']), 250, clean, terms).entries);
  });

  it('turns the estimand small-sample once a run has under 250 observations, and never back (rule 10)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ']), 250));
    expect(story.project.threads[0]?.smallSample).toBe(false);
    story.apply(record(story, run('B', ['educ', 'exper']), 249));
    expect(story.project.threads[0]?.smallSample).toBe(true);
    story.apply(record(story, run('C', ['educ', 'tenure']), 526));
    story.apply(record(story, run('D', ['educ', 'tenure', 'exper']), 249));
    expect(story.project.threads[0]?.smallSample).toBe(true);
    // The log says which run switched it on, so a project whose save failed reopens under it (5.11).
    expect(story.log.flatMap((e) => (e.type === 'run' ? [e.smallSample] : []))).toEqual([undefined, true, undefined, undefined]);
    const unsaved = new Story().dataset().estimand('t1', 2).estimand('t2', 2).project;
    expect(reopened(unsaved, story.log).threads.map((t) => t.smallSample)).toEqual([true, false]);
  });

  it('turns it small-sample for a run the project has already, logging nothing (rule 10)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(addRun(story.project, { run: run('A', ['educ']), clean, terms, now: at(3) }));
    const again = record(story, run('B', ['educ']), 249, clean, terms);
    expect([again.run.id, again.entries, again.project.threads[0]?.smallSample]).toEqual(['A', [], true]);
  });

  it('names a run by what changed from the run it came from', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const recipes = (power: 2 | 3): TermRecipe[] => [{ id: 'r1', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power } }];
    const runs = [
      run('A', ['educ', 'exper', 'expersq']),
      run('B', ['educ', 'exper', 'expersq', 'tenure', 'tenursq'], { parentId: 'A' }),
      run('C', ['educ', 'exper', 'expersq', 'tenure', 'tenursq'], { parentId: 'B', spec: spec(['educ', 'exper', 'expersq', 'tenure', 'tenursq'], { se: 'HC3' }) }),
      run('D', ['educ', 'exper', 'expersq'], { parentId: 'B', spec: spec(['educ', 'exper', 'expersq'], { excludeRows: [3, 17, 40] }) }),
      run('E', ['educ', 'exper', 'expersq'], { parentId: 'A', spec: spec(['educ', 'exper', 'expersq'], { se: 'cluster', clusterBy: 'region' }), pipelineHash: hash('d'), recipeHash: hash('e') }),
    ];
    for (const r of runs) story.apply(record(story, r, 526, r.id === 'E' ? clean : [], recipes(r.id === 'E' ? 3 : 2)));
    expect(runs.map((r) => runName(story.project, r))).toEqual([
      'educ, exper, expersq',
      '+ tenure, tenursq',
      'SE: HC3',
      'Without tenure, tenursq; Without 3 influential points',
      'SE: clustered by region; Clean changed; Recipe changed: expersq',
    ]);
  });

  it('says what changed since a run: its equation or SE type, and the Clean pipeline or the recipes of its terms (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const unused: TermRecipe = { id: 'r2', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } };
    story.apply(record(story, run('A', ['educ', 'expersq']), 526, clean, terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const now = (change: Partial<Dataset>) => ({ ...story.project.datasets[0], clean, terms, ...change }) as Dataset;
    const since = (data: Dataset, model = spec(['expersq', 'educ'])) => changedSince(story.project, data, a, model);
    expect(since(now({}))).toEqual({ equation: false, data: false });
    expect(since(now({}), spec(['educ']))).toEqual({ equation: true, data: false });
    expect(since(now({}), spec(['educ', 'expersq'], { se: 'HC3' }))).toEqual({ equation: true, data: false });
    // Rows left out are part of the equation: a row without influential points is never the model on screen.
    expect(since(now({}), spec(['expersq', 'educ'], { excludeRows: [3] }))).toEqual({ equation: true, data: false });
    expect(since(now({ clean: [block('b1', { enabled: false })] }))).toEqual({ equation: false, data: true });
    expect(since(now({ terms: [{ ...terms[0], params: { power: 3 } } as TermRecipe] }))).toEqual({ equation: false, data: true });
    expect(since(now({ terms: [...terms, unused] }))).toEqual({ equation: false, data: false });
    expect(since(now({ clean: [] }), spec(['educ']))).toEqual({ equation: true, data: true });
  });

  it('counts only a change that can touch a row or a value as a data change (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ', 'expersq']), 526, clean, terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const now = (change: Partial<Dataset>) => ({ ...story.project.datasets[0], clean, terms, ...change }) as Dataset;
    const data = (dataset: Dataset, model = spec(['educ', 'expersq'])) => changedSince(story.project, dataset, a, model).data;
    const off = block('b2', { enabled: false });
    expect(data(now({ clean: [...clean, off] }))).toBe(false);
    expect(data(now({ clean: [off, ...clean] }))).toBe(false);
    expect(data(now({ clean: [{ ...block('b1'), id: 'b9' }] }))).toBe(false);
    expect(data(now({ clean: [block('b1', { enabled: false })] }))).toBe(true);
    expect(data(now({ clean: [...clean, block('b2')] }))).toBe(true);
    expect(data(now({ clean: [block('b2'), ...clean] }))).toBe(true);
  });

  it('counts a Rename of a term the run reads as a data change, not an equation change, its terms read under today’s names (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ', 'expersq']), 526, clean, terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const renamed = [...clean, rename('b2', 'educ', 'schooling')];
    const dataset = { ...story.project.datasets[0], clean: renamed, terms } as Dataset;
    expect(changedSince(story.project, dataset, a, spec(['schooling', 'expersq']))).toEqual({ equation: false, data: true });
    expect(changedSince(story.project, dataset, a, spec(['schooling']))).toEqual({ equation: true, data: true });
    expect(specNow(story.project, dataset, a)).toEqual(spec(['schooling', 'expersq']));
  });

  it('counts a Rename of the run’s outcome or cluster column as a data change too (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const clustered = spec(['educ'], { se: 'cluster', clusterBy: 'female' });
    story.apply(record(story, run('A', ['educ'], { spec: clustered }), 526, clean, terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const dataset = { ...story.project.datasets[0], clean: [...clean, rename('b2', 'lwage', 'logwage'), rename('b3', 'female', 'woman')], terms } as Dataset;
    const today = spec(['educ'], { outcome: 'logwage', se: 'cluster', clusterBy: 'woman' });
    expect(specNow(story.project, dataset, a)).toEqual(today);
    expect(changedSince(story.project, dataset, a, today)).toEqual({ equation: false, data: true });
    expect(changedSince(story.project, dataset, a, clustered).equation).toBe(true);
    const outcomeOnly = { ...dataset, clean: [...clean, rename('b2', 'lwage', 'logwage')] };
    expect(changedSince(story.project, outcomeOnly, a, { ...clustered, outcome: 'logwage' }).data).toBe(true);
  });

  it('names a run after a new name for a built variable its parent reads by that rename, not as a Clean change (5.10)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const square = (name: string): TermRecipe[] => [{ id: 'r1', name, kind: 'power', inputs: ['exper'], params: { power: 2 } }];
    story.apply(record(story, run('A', ['educ', 'expersq']), 526, [], square('expersq')));
    story.apply(record(story, run('B', ['educ', 'exper2'], { parentId: 'A', recipeHash: hash('e'), spec: spec(['educ', 'exper2'], { se: 'HC3' }) }), 526, [], square('exper2')));
    expect(runName(story.project, story.project.runs[1] as Run)).toBe('SE: HC3; Renamed: expersq → exper2');
  });

  it('counts a run whose Clean or recipe snapshot the project lost as on changed data, so it never reopens (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ']), 526, [], terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const dataset = { ...story.project.datasets[0], clean: [], terms } as Dataset;
    expect(changedSince(story.project, dataset, a, spec(['educ'])).data).toBe(false);
    for (const lost of [{ pipelines: {} }, { recipes: {} }]) {
      const project = { ...story.project, ...lost };
      expect(changedSince(project, dataset, a, spec(['educ'])).data).toBe(true);
      expect(findRunNow(project, dataset, 't1', spec(['educ']))).toBeUndefined();
    }
  });

  it('counts two blocks on rows swapped, where their order matters, as a data change (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const filter: CleanBlock = { id: 'f1', enabled: true, kind: 'filter', params: { column: 'tenure', op: '>', value: 0 } };
    const missing: CleanBlock = { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['tenure'], values: [-99] } };
    story.apply(record(story, run('A', ['educ']), 526, [filter, missing], terms));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const now = (order: CleanBlock[]) => changedSince(story.project, { ...story.project.datasets[0], clean: order, terms } as Dataset, a, spec(['educ'])).data;
    expect(now([filter, missing])).toBe(false);
    expect(now([missing, filter])).toBe(true);
  });

  it('names a run under its own names; a Rename of a name it reads is Renamed, of another column none (5.10)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const renamed = [rename('b2', 'educ', 'schooling')];
    story.apply(record(story, run('A', ['educ', 'exper'], { pipelineHash: hash('d') }), 526, [], terms));
    story.apply(record(story, run('B', ['schooling', 'exper', 'tenure'], { parentId: 'A', pipelineHash: hash('e') }), 526, renamed, terms));
    story.apply(record(story, run('C', ['schooling', 'exper'], { parentId: 'B', pipelineHash: hash('f'), spec: spec(['schooling', 'exper'], { se: 'HC3' }) }), 526, [...renamed, block('b3')], terms));
    const quiet = [...renamed, rename('b4', 'married', 'wed')];
    story.apply(record(story, run('D', ['schooling', 'exper', 'tenure'], { parentId: 'B', pipelineHash: hash('9'), spec: spec(['schooling', 'exper', 'tenure'], { se: 'HC3' }) }), 526, quiet, terms));
    story.project = { ...story.project, datasets: [{ ...wage1, clean: [...quiet, rename('b5', 'exper', 'experience')], terms }] };
    expect(story.project.runs.map((r) => runName(story.project, r))).toEqual(['educ, exper', '+ tenure; Renamed: educ → schooling', 'Without tenure; SE: HC3; Clean changed', 'SE: HC3']);
  });

  it('counts a Rename of a column the run doesn’t read, a recipe’s note or the new name of a variable it doesn’t read as no data change, and anything touching rows or values, or a name it reads, as one (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const filter = (column: string): CleanBlock => ({ id: 'f1', enabled: true, kind: 'filter', params: { column, op: '>', value: 0 } });
    const cross: TermRecipe = { id: 'r2', name: 'educ_x_expersq', kind: 'interaction', inputs: ['educ', 'expersq'], params: {} };
    story.apply(record(story, run('A', ['educ', 'educ_x_expersq']), 526, [filter('educ')], [...terms, cross]));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const now = (change: Partial<Dataset>) => changedSince(story.project, { ...story.project.datasets[0], clean: [filter('educ')], terms: [...terms, cross], ...change } as Dataset, a, spec(['educ', 'educ_x_expersq']));
    // An unused column renamed is quiet; a used one renamed, even before the filter that reads it under its new name, is not.
    expect(now({ clean: [filter('educ'), rename('b2', 'tenure', 'tenure_years')] })).toEqual({ equation: false, data: false });
    expect(
      changedSince(story.project, { ...story.project.datasets[0], clean: [rename('b2', 'educ', 'schooling'), filter('schooling')], terms: renameInputs([...terms, cross], 'educ', 'schooling') } as Dataset, a, spec(['schooling', 'educ_x_expersq'])),
    ).toEqual({ equation: false, data: true });
    expect(now({ terms: [{ ...terms[0], note: 'experience squared' } as TermRecipe, cross] })).toEqual({ equation: false, data: false });
    // A built variable the run reads only through another renamed is quiet; one the run reads renamed is not.
    const renamedTerm = renameTerm([...terms, cross], { term: 'r1' }, 'exper2');
    expect(changedSince(story.project, { ...story.project.datasets[0], clean: [filter('educ')], terms: renamedTerm } as Dataset, a, spec(['educ', 'educ_x_expersq'])).data).toBe(false);
    const renamedCross = renameTerm([...terms, cross], { term: 'r2' }, 'educ_by_expersq');
    expect(changedSince(story.project, { ...story.project.datasets[0], clean: [filter('educ')], terms: renamedCross } as Dataset, a, spec(['educ', 'educ_by_expersq'])).data).toBe(true);
    // A recode, a filter or a dropped row on a column the model doesn't use; a recipe built on, or used by, a term changing form.
    expect(now({ clean: [filter('educ'), { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['tenure'], values: [-99] } }] }).data).toBe(true);
    expect(now({ clean: [filter('educ'), { ...filter('tenure'), id: 'f2' }] }).data).toBe(true);
    expect(now({ clean: [filter('tenure')] }).data).toBe(true);
    expect(now({ terms: [{ ...terms[0], params: { power: 3 } } as TermRecipe, cross] }).data).toBe(true);
    expect(now({ terms: [...terms, { ...cross, inputs: ['exper', 'expersq'] }] }).data).toBe(true);
  });

  it('finds the run this model would make on the data as it stands: a Rename of a column it doesn’t read keeps it the same run (5.10)', () => {
    const story = new Story().dataset().estimand('t1', 2).estimand('t2', 2);
    story.apply(record(story, run('A', ['educ', 'expersq']), 526, clean, terms));
    const [a] = story.project.runs;
    const today = (change: Partial<Dataset>) => ({ ...story.project.datasets[0], clean, terms, ...change }) as Dataset;
    const renamed = today({ clean: [...clean, rename('b2', 'educ', 'schooling')] });
    expect(findRunNow(story.project, renamed, 't1', spec(['expersq', 'schooling']))).toBeUndefined();
    expect(findRunNow(story.project, today({ clean: [...clean, rename('b2', 'tenure', 'years')] }), 't1', spec(['educ', 'expersq']))).toBe(a);
    const quiet = today({ clean: [...clean, rename('b2', 'tenure', 'years')] });
    expect(findRunNow(story.project, quiet, 't1', spec(['educ', 'expersq'], { se: 'HC3' }))).toBeUndefined();
    expect(findRunNow(story.project, quiet, 't1', spec(['educ', 'expersq'], { excludeRows: [3] }))).toBeUndefined();
    expect(findRunNow(story.project, quiet, 't1', spec(['educ']))).toBeUndefined();
    expect(findRunNow(story.project, quiet, 't2', spec(['educ', 'expersq']))).toBeUndefined();
    expect(findRunNow(story.project, today({ clean: [...clean, block('b2')] }), 't1', spec(['educ', 'expersq']))).toBeUndefined();
  });

  it('reports a change to the recipe of the run’s outcome as a data change (5.5)', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const outcome: TermRecipe = { id: 'r3', name: 'wagesq', kind: 'power', inputs: ['wage'], params: { power: 2 } };
    story.apply(record(story, run('A', ['educ'], { spec: spec(['educ'], { outcome: 'wagesq' }) }), 526, clean, [outcome]));
    const [a] = story.project.runs;
    if (!a) throw new Error('no run');
    const now = (recipe: TermRecipe) => ({ ...story.project.datasets[0], clean, terms: [recipe] }) as Dataset;
    const model = spec(['educ'], { outcome: 'wagesq' });
    expect(changedSince(story.project, now(outcome), a, model).data).toBe(false);
    expect(changedSince(story.project, now({ ...outcome, params: { power: 3 } }), a, model).data).toBe(true);
  });

  it('keeps notes and tests on a run, each test once', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', ['educ'])));
    let project = noteRun(story.project, { runId: 'A', note: ' first try ' });
    expect(project.runs[0]?.note).toBe('first try');
    project = noteRun(project, { runId: 'A', note: '' });
    expect(project.runs[0]).not.toHaveProperty('note');
    project = addTest(addTest(project, { runId: 'A', test: { kind: 'reset' } }), { runId: 'A', test: { kind: 'reset' } });
    project = addTest(project, { runId: 'A', test: { kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0 } });
    project = addTest(project, { runId: 'A', test: { value: 0, combination: [{ weight: 1, term: 'educ' }], kind: 'linear' } });
    expect(project.runs[0]?.tests).toEqual([{ kind: 'reset' }, { kind: 'linear', combination: [{ term: 'educ', weight: 1 }], value: 0 }]);
  });

  it('nests a model whose terms are a strict subset, on the same outcome and sample', () => {
    expect(nests(spec(['educ']), spec(['educ', 'exper']))).toBe(true);
    expect(nests(spec(['educ', 'exper']), spec(['exper', 'educ']))).toBe(false);
    expect(nests(spec(['educ', 'tenure']), spec(['educ', 'exper']))).toBe(false);
    expect(nests(spec(['educ']), spec(['educ', 'exper'], { outcome: 'wage' }))).toBe(false);
    expect(nests(spec(['educ']), spec(['educ', 'exper'], { excludeRows: [4] }))).toBe(false);
    expect(nests(spec(['educ']), spec(['educ', 'exper'], { se: 'HC3' }))).toBe(true);
  });
});

describe('locking', () => {
  const locked = () => new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).run('t1', 'B', ['educ', 'exper'], 4);

  it('locks with the open cards and the reason for switching, and reaches Result and Robustness', () => {
    const story = locked();
    story.apply(lock(story.project, { threadId: 't1', runId: 'A', openCards: ['mlr4'], now: at(5), log: story.log }));
    story.unlock('t1', 6);
    story.apply(lock(story.project, { threadId: 't1', runId: 'B', openCards: [], reason: ' tenure affects both ', now: at(7), log: story.log }));
    expect(story.log.slice(-3)).toEqual([
      { type: 'lock', at: at(5), threadId: 't1', runId: 'A', openCards: ['mlr4'] },
      { type: 'unlock', at: at(6), threadId: 't1', runId: 'A' },
      { type: 'lock', at: at(7), threadId: 't1', runId: 'B', openCards: [], reason: 'tenure affects both' },
    ]);
    expect(story.project.threads[0]).toMatchObject({
      lockedRunId: 'B',
      reached: ['estimand', 'result', 'robustness'],
      lockLog: [
        { at: at(5), runId: 'A', openCards: ['mlr4'] },
        { at: at(6), runId: null, openCards: [] },
        { at: at(7), runId: 'B', openCards: [], reason: 'tenure affects both' },
      ],
    });
    const thread = threadOf(story.project, 't1');
    expect([lastLock(thread, 'A')?.openCards, lastLock(thread, 'B')?.at, lastLock(thread, 'C'), lastLock(thread, null)]).toEqual([['mlr4'], at(7), undefined, undefined]);
  });

  it('does nothing when the model is already locked, or already unlocked', () => {
    const story = locked().lock('t1', 'A', 5);
    expect(lock(story.project, { threadId: 't1', runId: 'A', openCards: [], now: at(6), log: story.log }).entries).toEqual([]);
    story.unlock('t1', 6);
    expect(story.unlock('t1', 7).log.filter((e) => e.type === 'unlock')).toHaveLength(1);
    expect(() => lock(story.project, { threadId: 't1', runId: 'X', openCards: [], now: at(8), log: story.log })).toThrow('no run');
  });

  it('refuses to lock a run the app made for a robustness row, with a typed error: one leaving rows out, ever, and a standard row until the user estimates it (rule 3, 5.6)', () => {
    const story = locked().lock('t1', 'A', 5).standardRun('t1', 'S', ['educ'], 6, 'HC0').standardRun('t1', 'P', ['educ'], 6, 'HC1', [3, 9]).unlock('t1', 7);
    const locking = (runId: string) => () => lock(story.project, { threadId: 't1', runId, openCards: [], now: at(8), log: story.log });
    for (const runId of ['S', 'P']) expect(locking(runId)).toThrow(AppMadeRunError);
    story.claim('S', 8).claim('P', 8);
    expect(locking('P')).toThrow(AppMadeRunError);
    expect(locking('S')().project.threads[0]?.lockedRunId).toBe('S');
  });

  it('promotes a run to a robustness row of the locked model, once, naming the locked run', () => {
    const story = locked();
    // A promotion for a model no longer locked (none, or another since) changes nothing.
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(5) })).toEqual({ project: story.project, entries: [] });
    story.lock('t1', 'A', 5);
    expect(promote(story.project, { threadId: 't1', runId: 'A', lockedRunId: 'B', now: at(6) })).toEqual({ project: story.project, entries: [] });
    story.apply(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(6) }));
    expect(story.log.at(-1)).toEqual({ type: 'robustness', at: at(6), threadId: 't1', runId: 'B', lockedRunId: 'A' });
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(7) }).entries).toEqual([]);
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(7), standard: true }).entries).toEqual([]);
    expect(promote(story.project, { threadId: 't1', runId: 'A', lockedRunId: 'A', now: at(7) }).entries).toEqual([]);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'B' }] });
  });

  it('keeps rows by the locked run they were added under (5.8): relocking brings a model’s own rows back', () => {
    const story = locked().run('t1', 'C', ['educ', 'tenure'], 5).lock('t1', 'A', 6).promote('t1', 'C', 7, true);
    story.unlock('t1', 8).lock('t1', 'B', 9).promote('t1', 'A', 10);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'C', standard: true }], B: [{ runId: 'A' }] });
    const entries = story.log.length;
    story.unlock('t1', 11).lock('t1', 'A', 12);
    expect(promote(story.project, { threadId: 't1', runId: 'C', lockedRunId: 'A', now: at(13), standard: true }).entries).toEqual([]);
    expect(story.log.slice(entries).map((e) => e.type)).toEqual(['unlock', 'lock']);
  });

  it('the user promoting a row the app filled in makes it theirs: their choice wins whichever came first', () => {
    const story = locked().lock('t1', 'A', 5).promote('t1', 'B', 6, true).promote('t1', 'B', 7);
    expect(story.log.filter((e) => e.type === 'robustness')).toEqual([
      { type: 'robustness', at: at(6), threadId: 't1', runId: 'B', lockedRunId: 'A', standard: true },
      { type: 'robustness', at: at(7), threadId: 't1', runId: 'B', lockedRunId: 'A' },
    ]);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'B' }] });
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(8), standard: true }).entries).toEqual([]);
  });

  it('logs a run the app made for a standard row as such; the user estimating it later claims it under rule 10', () => {
    const story = locked().lock('t1', 'A', 5);
    const made = run('S', ['educ'], { spec: spec(['educ'], { se: 'HC0' }), parentId: 'A', createdAt: at(6) });
    story.apply(addRun(story.project, { run: made, clean: [], terms: [], now: at(6), standard: true }));
    expect(story.log.at(-1)).toMatchObject({ type: 'run', runId: 'S', standard: true });
    story.apply(claimRun(story.project, { runId: 'S', n: 200, panel: null, now: at(7) }));
    expect(story.log.at(-1)).toEqual({ type: 'run', at: at(7), runId: 'S', threadId: 't1', spec: made.spec, pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, parentId: 'A', smallSample: true });
    expect(story.project.runs.filter((r) => r.id === 'S')).toHaveLength(1);
    expect(story.project.threads[0]?.smallSample).toBe(true);
  });

  it('claims a run under the panel by the names the run’s own Clean gives its columns', () => {
    const story = locked();
    const made = run('S', ['educ'], { parentId: 'A', pipelineHash: hash('f'), createdAt: at(6) });
    story.apply(addRun(story.project, { run: made, clean: [rename('r1', 'married', 'wed')], terms: [], now: at(6) }));
    const claimed = claimRun(story.project, { runId: 'S', n: 200, panel: { unit: 'married', time: 'exper' }, now: at(7) });
    expect(claimed.project.threads[0]?.smallSample).toBe(true);
    expect(claimed.project.runs.find((r) => r.id === 'S')).toEqual(claimed.run);
    expect(claimed.run.panel).toEqual({ unit: 'wed', time: 'exper' });
    expect(claimed.entries).toMatchObject([{ type: 'run', panel: { unit: 'wed', time: 'exper' } }]);
  });

  it('records the first look only', () => {
    const project = markLooked(markLooked(locked().project, { runId: 'A', at: at(5) }), { runId: 'A', at: at(9) });
    expect(project.runs.map((r) => r.lookedAt)).toEqual([at(5), undefined]);
  });
});

describe('a model’s estimator is part of the model (P2.2, P2.5)', () => {
  const kinds = ['ols', 'fe', 're'] as const;
  const under = (kind: (typeof kinds)[number], unit = 'married'): ModelSpec =>
    ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: kind === 'ols' ? { kind } : { kind, unit }, se: 'cluster', clusterBy: unit });
  const classical = (kind: 'fe' | 're'): ModelSpec => ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind, unit: 'married' }, se: 'classical' });
  const key = { threadId: 't1', pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {} };
  /** A, B, C: pooled OLS, fixed and random effects on one equation, all clustered by the same unit. */
  const three = () => {
    const story = new Story().dataset({ ...wage1, panel: { unit: 'married', time: null } }).estimand('t1', 2);
    for (const [i, kind] of kinds.entries()) story.apply(record(story, run('ABC'.charAt(i), [], { spec: under(kind) })));
    return story;
  };

  it('makes a run of its own for each estimator, and reopens the one with the same estimator and unit', () => {
    const { project } = three();
    const data = project.datasets[0] as Dataset;
    expect(project.runs.map((r) => r.id)).toEqual(['A', 'B', 'C']);
    for (const [i, kind] of kinds.entries()) {
      expect(findRun(project, { ...key, spec: under(kind) })).toBe(project.runs[i]);
      expect(findRunNow(project, data, 't1', under(kind))).toBe(project.runs[i]);
    }
    expect(findRun(project, { ...key, spec: under('fe', 'female') })).toBeUndefined();
    expect(findRunNow(project, data, 't1', under('fe', 'female'))).toBeUndefined();
  });

  it('never takes two estimators for the same model, whichever was looked at', () => {
    const { project } = three();
    for (const seen of project.runs) for (const other of project.runs) expect(sameModel(project, seen, other)).toBe(seen === other);
    // One unit's fixed effects aren't another's, even under classical SEs, which name no column.
    const byFemale = run('D', [], { spec: { ...classical('fe'), estimator: { kind: 'fe', unit: 'female' } } });
    expect(sameModel(project, run('E', [], { spec: classical('fe') }), byFemale)).toBe(false);
  });

  it('is the same model after a change among SE types that keep the sample, and after a Rename nothing reads', () => {
    const { project } = three();
    const ols = (se: 'HC1' | 'classical') => run(se, [], { spec: spec(['educ', 'exper'], { se }) });
    expect(sameModel(project, ols('HC1'), ols('classical'))).toBe(true);
    // Into a cluster column is another model for every estimator, as it is for OLS (rule 10).
    expect(sameModel(project, run('F', [], { spec: classical('fe') }), run('B', [], { spec: under('fe') }))).toBe(false);
  });

  it('takes no run for one looked at when either lost its Clean pipeline or term recipes: nothing says what data it read (rule 5)', () => {
    const { project } = three();
    const [seen] = project.runs as [Run];
    const lost = (key: 'pipelineHash' | 'recipeHash') => ({ ...seen, id: 'L', [key]: hash('9') });
    expect(sameModel(project, seen, { ...seen, id: 'L' })).toBe(true);
    for (const key of ['pipelineHash', 'recipeHash'] as const) expect([sameModel(project, seen, lost(key)), sameModel(project, lost(key), seen)]).toEqual([false, false]);
  });

  it('says the equation changed when only the estimator did, and nests no model in another estimator’s', () => {
    const { project } = three();
    const data = project.datasets[0] as Dataset;
    const [, fe] = project.runs as [Run, Run, Run];
    expect(changedSince(project, data, fe, under('re'))).toEqual({ equation: true, data: false });
    expect(changedSince(project, data, fe, under('fe'))).toEqual({ equation: false, data: false });
    expect(nests({ ...under('fe'), regressors: ['educ'] }, under('fe'))).toBe(true);
    expect(nests({ ...under('fe'), regressors: ['educ'] }, under('re'))).toBe(false);
  });

  it('reads the unit under today’s name, and counts a Rename of it as a data change (5.5)', () => {
    const { project } = three();
    const data = { ...project.datasets[0], clean: [rename('r1', 'married', 'wed')] } as Dataset;
    const fe = project.runs[1] as Run;
    expect(specNow(project, data, fe)).toEqual(under('fe', 'wed'));
    expect(changedSince(project, data, fe, under('fe', 'wed'))).toEqual({ equation: false, data: true });
    // Classical SEs read the unit too.
    const plain = run('F', [], { spec: classical('fe') });
    expect(changedSince(project, data, plain, specNow(project, data, plain))).toEqual({ equation: false, data: true });
  });
});

describe('a model’s instruments are part of the model (P2.3, P2.5)', () => {
  const iv = (instruments: string[], change: Partial<ModelSpec> = {}): ModelSpec =>
    ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments }, se: 'HC1', ...change }) as ModelSpec;
  const two = () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(record(story, run('A', [], { spec: spec(['educ', 'exper']) })));
    return story.apply(record(story, run('B', [], { spec: iv(['tenure', 'female']), parentId: 'A' })));
  };
  const key = { threadId: 't1', pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {} };

  it('makes a run of its own for each set of instruments, whatever their order', () => {
    const { project } = two();
    const data = project.datasets[0] as Dataset;
    const [ols, b] = project.runs as [Run, Run];
    expect(findRun(project, { ...key, spec: iv(['female', 'tenure']) })).toBe(b);
    expect(findRunNow(project, data, 't1', iv(['female', 'tenure']))).toBe(b);
    expect(findRunNow(project, data, 't1', iv(['female']))).toBeUndefined();
    expect(sameModel(project, b, run('C', [], { spec: iv(['female', 'tenure'], { se: 'classical' }) }))).toBe(true);
    expect(sameModel(project, b, run('C', [], { spec: iv(['tenure']) }))).toBe(false);
    expect(sameModel(project, ols, b)).toBe(false);
    expect(changedSince(project, data, b, iv(['tenure']))).toEqual({ equation: true, data: false });
    expect(nests(iv(['female', 'tenure'], { regressors: ['educ'] }), iv(['tenure', 'female']))).toBe(true);
    expect(nests(iv(['tenure'], { regressors: ['educ'] }), iv(['tenure', 'female']))).toBe(false);
  });

  it('names a 2SLS run that came from no other by its terms and its instruments', () => {
    const { project } = two();
    expect(runName(project, run('C', [], { spec: iv(['tenure', 'female']) }))).toBe('educ, exper · instruments: tenure, female');
  });

  it('names a run by the instruments it adds and leaves out', () => {
    const { project } = two();
    const named = (spec: ModelSpec, parentId = 'B') => runName(project, run('C', [], { spec, parentId }));
    expect(runName(project, project.runs[1] as Run)).toBe('Estimator: 2SLS; + instruments: tenure, female');
    expect(named(iv(['tenure', 'female', 'married']))).toBe('+ instrument: married');
    expect(named(iv(['married', 'female']))).toBe('+ instrument: married; Without instrument: tenure');
    expect(named(spec(['educ', 'exper']))).toBe('Estimator: OLS');
    expect(named(iv(['tenure', 'female'], { estimator: { kind: '2sls', endogenous: 'exper', instruments: ['tenure', 'female'] } }))).toBe('Instruments for exper');
  });

  it('names a run by an instrument whose recipe changed', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const squared = (power: 2 | 3): TermRecipe[] => [{ id: 'r1', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power } }];
    story.apply(record(story, run('A', [], { spec: iv(['tenursq']) }), 526, [], squared(2)));
    const cubed = run('B', [], { spec: iv(['tenursq']), parentId: 'A', recipeHash: hash('e') });
    story.apply(record(story, cubed, 526, [], squared(3)));
    expect(runName(story.project, cubed)).toBe('Recipe changed: tenursq');
  });

  it('reads the instruments and the endogenous regressor under today’s names, and counts a Rename of either as a data change', () => {
    const { project } = two();
    const data = { ...project.datasets[0], clean: [rename('r1', 'tenure', 'years'), rename('r2', 'educ', 'school')] } as Dataset;
    const now = iv(['years', 'female'], { regressors: ['school', 'exper'], estimator: { kind: '2sls', endogenous: 'school', instruments: ['years', 'female'] } });
    const b = project.runs[1] as Run;
    expect(specNow(project, data, b)).toEqual(now);
    expect(changedSince(project, data, b, now)).toEqual({ equation: false, data: true });
  });

  it('counts a changed recipe of an instrument as a data change, and keeps the recipe while a run uses it', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const square: TermRecipe = { id: 'sq', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } };
    story.project = changeTerms(story.project, { dataset: hash('a'), terms: [square] });
    story.apply(addRun(story.project, { run: run('A', [], { spec: iv(['tenursq']) }), clean: [], terms: [square], now: at(4) }));
    const data = story.project.datasets[0] as Dataset;
    const cubed = { ...data, terms: [{ ...square, params: { power: 3 } } as TermRecipe] };
    expect(changedSince(story.project, cubed, story.project.runs[0] as Run, iv(['tenursq']))).toEqual({ equation: false, data: true });
    expect(() => changeTerms(story.project, { dataset: hash('a'), terms: [] })).toThrow(/uses it/);
  });

  it('starts the next model with the same instruments, and takes classical, HC1 or clustered SEs', () => {
    const { project } = two();
    const data = project.datasets[0] as Dataset;
    const b = project.runs[1] as Run;
    const { estimator } = b.spec;
    expect(startingModel(project, data, b)).toEqual({ estimator, se: { se: 'HC1' } });
    expect(specToEstimate(data, draftOf(b.spec), 0)).toEqual({ spec: b.spec });
    expect(specToEstimate(data, { ...draftOf(b.spec), se: { se: 'HC3' } }, 0)).toEqual({ refused: 'iv-se-type' });
    const panel = { ...data, panel: { unit: 'married', time: null } };
    expect(startingModel({ ...project, datasets: [panel] }, panel, b).estimator).toBeNull();
    // Rows that repeat a period stop only the panel estimators.
    expect(specToEstimate(panel, { ...draftOf(b.spec), se: seStart(panel) }, 9)).toEqual({ spec: { ...b.spec, se: 'cluster', clusterBy: 'married' } });
  });
});

describe('a dataset’s panel (P2.2)', () => {
  const nr = { unit: 'married', time: 'exper' };
  const declare = (story: Story, panel: Dataset['panel'], minute = 3) => story.apply(setPanel(story.project, { dataset: hash('a'), panel, now: at(minute) }));

  it('is declared, changed and removed, each logged once', () => {
    const story = new Story().dataset();
    declare(story, nr, 3);
    declare(story, { ...nr, time: null }, 4);
    // The same declaration again changes nothing.
    declare(story, { ...nr, time: null }, 5);
    declare(story, null, 6);
    declare(story, null, 7);
    expect(story.log.slice(1)).toEqual([
      { type: 'panelChange', at: at(3), dataset: hash('a'), panel: nr },
      { type: 'panelChange', at: at(4), dataset: hash('a'), panel: { ...nr, time: null } },
      { type: 'panelChange', at: at(6), dataset: hash('a'), panel: null },
    ]);
    expect(story.project.datasets[0]?.panel).toBeNull();
  });

  it('needs two different columns the dataset has', () => {
    const { project } = new Story().dataset();
    const set = (panel: Dataset['panel']) => () => setPanel(project, { dataset: hash('a'), panel, now: at(3) });
    expect(set({ unit: 'exper', time: 'exper' })).toThrow('two different columns');
    expect(set({ unit: 'nr', time: null })).toThrow('no column nr');
    expect(set({ unit: 'married', time: 'year' })).toThrow('no column year');
  });

  it('keeps the loaded file’s names through a Rename, and reads under today’s', () => {
    const story = new Story().dataset();
    declare(story, nr);
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [rename('r1', 'married', 'person')], pipelineHash: hash('b'), now: at(4) }));
    const [data] = story.project.datasets as [Dataset];
    expect(data.panel).toEqual(nr);
    expect(dataset.parse(data)).toEqual(data);
    expect(panelNow(data)).toEqual({ unit: 'person', time: 'exper' });
    expect(panelNow({ ...data, panel: null })).toBeNull();
  });

  it('never changes a run already made, its lock or what it is the same model as', () => {
    const story = new Story().dataset();
    declare(story, nr);
    story.estimand('t1', 4);
    const fe = (se: 'classical' | 'cluster') => ({ outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'fe', unit: 'married' }, se, ...(se === 'cluster' && { clusterBy: 'married' }) }) as ModelSpec;
    story.apply(record(story, run('A', [], { spec: fe('cluster') })));
    story.lock('t1', 'A', 5);
    const { runs, threads } = story.project;
    for (const panel of [{ unit: 'female', time: null }, null]) {
      declare(story, panel, 6);
      expect(story.project.runs).toBe(runs);
      expect(story.project.threads).toBe(threads);
      expect(sameModel(story.project, runs[0] as Run, { ...(runs[0] as Run), id: 'B' })).toBe(true);
    }
  });

  it('says the data changed since a run whose unit column isn’t the one declared now (5.5)', () => {
    const story = new Story().dataset();
    declare(story, nr);
    story.estimand('t1', 4);
    const model = (kind: 'fe' | 're'): ModelSpec => ({ outcome: 'lwage', regressors: ['educ'], estimator: { kind, unit: 'married' }, se: 'classical' });
    for (const kind of ['fe', 're'] as const) story.apply(record(story, run(kind, [], { spec: model(kind) })));
    story.apply(record(story, run('ols', ['educ'])));
    const data = (id: string) => changedSince(story.project, story.project.datasets[0] as Dataset, story.project.runs.find((r) => r.id === id) as Run, spec(['educ'])).data;
    const all = () => ['fe', 're', 'ols'].map(data);
    expect(all()).toEqual([false, false, false]);
    // The time column is no part of a run.
    declare(story, { ...nr, time: 'tenure' }, 5);
    expect(all()).toEqual([false, false, false]);
    declare(story, { unit: 'female', time: 'exper' }, 6);
    expect(all()).toEqual([true, true, false]);
    declare(story, null, 7);
    expect(all()).toEqual([true, true, false]);
    declare(story, nr, 8);
    expect(all()).toEqual([false, false, false]);
  });

  it('says only the data changed when the next model just follows the new declaration, under either SE type (P2.2)', () => {
    const story = new Story().dataset();
    declare(story, nr);
    story.estimand('t1', 4);
    const model = (kind: 'fe' | 're', se: Partial<ModelSpec>) => ({ outcome: 'lwage', regressors: ['educ'], estimator: { kind, unit: 'married' }, ...se }) as ModelSpec;
    const byUnit = { se: 'cluster', clusterBy: 'married' } as const;
    for (const kind of ['fe', 're'] as const) {
      story.apply(record(story, run(kind, [], { spec: model(kind, byUnit) })));
      story.apply(record(story, run(`${kind}-classical`, [], { spec: model(kind, { se: 'classical' }) })));
      // Clustered above the unit, by a column that stays above the next one or becomes the unit itself.
      for (const clusterBy of ['tenure', 'female']) story.apply(record(story, run(`${kind}-${clusterBy}`, [], { spec: model(kind, { se: 'cluster', clusterBy }) })));
    }
    declare(story, { unit: 'female', time: 'exper' }, 6);
    const [data] = story.project.datasets as [Dataset];
    for (const made of story.project.runs) {
      const since = (change: Partial<ModelDraft> = {}) => {
        const draft = specToEstimate(data, { outcome: 'lwage', regressors: ['educ'], ...startingModel(story.project, data, made), ...change }, 0);
        if (!('spec' in draft)) throw new Error(draft.refused);
        expect(findRunNow(story.project, data, 't1', draft.spec)).toBeUndefined();
        return changedSince(story.project, data, made, draft.spec);
      };
      expect(since()).toEqual({ equation: false, data: true });
      // What the user changes beside it still counts: a term, the estimator, the SE type.
      expect(since({ regressors: ['educ', 'tenure'] })).toEqual({ equation: true, data: true });
      expect(since({ estimator: made.spec.estimator.kind === 'fe' ? 're' : 'fe' })).toEqual({ equation: true, data: true });
      expect(since({ se: made.spec.se === 'cluster' ? { se: 'classical' } : seStart(data) })).toEqual({ equation: true, data: true });
    }
  });

  describe('the next model’s estimator and SE type', () => {
    const byUnit = { se: 'cluster', clusterBy: 'married' } as const;
    const draft = { outcome: 'lwage', regressors: ['educ', 'exper'], se: byUnit };
    const data = (story: Story) => story.project.datasets[0] as Dataset;
    const start = (story: Story, id?: string) => startingModel(story.project, data(story), story.project.runs.find((r) => r.id === id) ?? null);
    const made = (kind: 'ols' | 'fe' | 're', change: Partial<ModelSpec> = byUnit) => ({ outcome: 'lwage', regressors: ['educ'], estimator: kind === 'ols' ? { kind } : { kind, unit: 'married' }, ...change }) as ModelSpec;

    it('is OLS with HC1 on a cross-section, then the SE type of the run it grows from', () => {
      const story = new Story().dataset().estimand('t1', 2);
      expect(start(story)).toEqual({ estimator: 'ols', se: { se: 'HC1' } });
      story.apply(record(story, run('A', ['educ'], { spec: spec(['educ'], { se: 'cluster', clusterBy: 'female' }) })));
      expect(start(story, 'A')).toEqual({ estimator: 'ols', se: { se: 'cluster', clusterBy: 'female' } });
      expect(specToEstimate(data(story), { ...draft, estimator: 'ols', se: { se: 'HC1' } }, 0)).toEqual({ spec: spec(['educ', 'exper']) });
    });

    it('waits for the user’s choice on a declared panel: no estimator, so no model to estimate, and why', () => {
      const story = new Story().dataset();
      declare(story, nr);
      story.estimand('t1', 4);
      expect(start(story)).toEqual({ estimator: null, se: byUnit });
      expect(specToEstimate(data(story), { ...draft, estimator: null }, 0)).toEqual({ refused: 'no-estimator' });
      expect(specToEstimate(data(story), { ...draft, estimator: 'ols' }, 0)).toEqual({ spec: { ...draft, se: 'cluster', clusterBy: 'married', estimator: { kind: 'ols' } } });
      expect(specToEstimate(data(story), { ...draft, estimator: 'fe' }, 0)).toEqual({ spec: { ...draft, se: 'cluster', clusterBy: 'married', estimator: { kind: 'fe', unit: 'married' } } });
    });

    it('starts from the estimator last chosen, by the unit declared now', () => {
      const story = new Story().dataset();
      declare(story, nr);
      story.estimand('t1', 4);
      for (const kind of ['ols', 'fe', 're'] as const) {
        story.apply(record(story, run(kind, [], { spec: made(kind) })));
        expect(start(story, kind)).toEqual({ estimator: kind, se: byUnit });
      }
      story.apply(record(story, run('plain', [], { spec: made('fe', { se: 'classical' }) })));
      expect(start(story, 'plain')).toEqual({ estimator: 'fe', se: { se: 'classical' } });
      story.apply(record(story, run('own', [], { spec: made('ols', { se: 'cluster', clusterBy: 'tenure' }) })));
      story.apply(record(story, run('above', [], { spec: made('fe', { se: 'cluster', clusterBy: 'tenure' }) })));
      story.apply(record(story, run('iv', [], { spec: made('ols', { se: 'cluster', clusterBy: 'married', estimator: { kind: '2sls', endogenous: 'educ', instruments: ['exper'] } }) })));
      const words = () => Object.fromEntries(story.project.runs.map((r) => [r.id, groupedBy(r)]));
      expect(words()).toEqual({ ols: 'units', fe: 'units', re: 'units', plain: 'clusters', own: 'clusters', above: 'clusters', iv: 'units' });
      declare(story, { unit: 'female', time: null }, 6);
      // Each run's groups are named by the panel it was asked for under.
      expect(words()).toMatchObject({ ols: 'units', fe: 'units', iv: 'units', own: 'clusters' });
      // SEs by the unit follow the new declaration; those the user clustered by another column stay theirs.
      expect(start(story, 'ols')).toEqual({ estimator: 'ols', se: { se: 'cluster', clusterBy: 'female' } });
      expect(start(story, 'own')).toEqual({ estimator: 'ols', se: { se: 'cluster', clusterBy: 'tenure' } });
      expect(start(story, 'fe')).toEqual({ estimator: 'fe', se: { se: 'cluster', clusterBy: 'female' } });
      expect(start(story, 'above')).toEqual({ estimator: 'fe', se: { se: 'cluster', clusterBy: 'tenure' } });
      // So a pooled run by the unit says its data changed, as a fixed effects run does, and one by another column doesn't.
      const moved = (id: string) => {
        const r = story.project.runs.find((r) => r.id === id) as Run;
        return changedSince(story.project, data(story), r, specNow(story.project, data(story), r)).data;
      };
      expect((['ols', 'iv', 'own', 'fe', 'plain'] as const).map(moved)).toEqual([true, true, false, true, true]);
      // With the panel removed every model is OLS again, and a panel model's SEs don't carry over.
      declare(story, null, 7);
      expect(start(story, 'fe')).toEqual({ estimator: 'ols', se: { se: 'HC1' } });
    });

    it('takes no choice from an OLS run made before the panel was declared, until the user estimates one on it', () => {
      const story = new Story().dataset().estimand('t1', 2);
      story.apply(record(story, run('A', ['educ'])));
      declare(story, nr, 4);
      expect(start(story, 'A')).toEqual({ estimator: null, se: byUnit });
      story.apply(record(story, run('B', [], { spec: made('ols') })));
      expect(start(story, 'B')).toEqual({ estimator: 'ols', se: byUnit });
      // Another dataset's panel says nothing about this one's runs.
      const other = new Story().dataset().dataset({ ...wage1, meta: { ...wage1.meta, hash: hash('f') } }).estimand('t1', 2);
      other.apply(setPanel(other.project, { dataset: hash('f'), panel: nr, now: at(3) }));
      other.apply(record(other, run('A', ['educ'])));
      declare(other, nr, 4);
      expect(start(other, 'A').estimator).toBeNull();
    });

    it('names the unit as the cleaned data does', () => {
      const story = new Story().dataset();
      declare(story, nr);
      const renamed = { ...data(story), clean: [rename('r1', 'married', 'person')] };
      expect(seStart(renamed)).toEqual({ se: 'cluster', clusterBy: 'person' });
      expect(specToEstimate(renamed, { ...draft, se: seStart(renamed), estimator: 're' }, 0)).toMatchObject({ spec: { estimator: { kind: 're', unit: 'person' }, clusterBy: 'person' } });
    });

    it('gives fixed and random effects classical SEs or clustered ones, by any column until the engine judges it, and pooled OLS every type', () => {
      const story = new Story().dataset();
      declare(story, nr);
      for (const estimator of ['fe', 're'] as const) {
        for (const se of ['HC0', 'HC1', 'HC2', 'HC3'] as const) expect(specToEstimate(data(story), { ...draft, estimator, se: { se } }, 0)).toEqual({ refused: 'se-type' });
        expect(specToEstimate(data(story), { ...draft, estimator, se: { se: 'cluster', clusterBy: 'female' } }, 0)).toMatchObject({ spec: { estimator: { kind: estimator, unit: 'married' }, clusterBy: 'female' } });
        expect(specToEstimate(data(story), { ...draft, estimator, se: { se: 'classical' } }, 0)).toHaveProperty('spec');
      }
      expect(specToEstimate(data(story), { ...draft, estimator: 'ols', se: { se: 'HC3' } }, 0)).toHaveProperty('spec');
    });

    it('refuses fixed and random effects with no declared panel, never making them OLS', () => {
      const story = new Story().dataset();
      for (const estimator of ['fe', 're'] as const) expect(specToEstimate(data(story), { ...draft, estimator }, 0)).toEqual({ refused: 'no-panel' });
      expect(specToEstimate(data(story), { ...draft, estimator: 'ols' }, 0)).toHaveProperty('spec');
    });

    it('refuses fixed and random effects while rows repeat a unit and period, with their count; pooled OLS doesn’t mind', () => {
      const story = new Story().dataset();
      declare(story, nr);
      for (const estimator of ['fe', 're'] as const) expect(specToEstimate(data(story), { ...draft, estimator }, 6)).toEqual({ refused: 'repeated-periods', rows: 6 });
      expect(specToEstimate(data(story), { ...draft, estimator: 'ols' }, 6)).toHaveProperty('spec');
    });
  });

  it('names a run by its new estimator or unit beside Phase 1’s labels (5.10)', () => {
    const story = new Story().dataset();
    declare(story, nr);
    story.estimand('t1', 4);
    const model = (regressors: string[], estimator: ModelSpec['estimator'], se: Partial<ModelSpec> = { se: 'classical' }) => ({ outcome: 'lwage', regressors, estimator, ...se }) as ModelSpec;
    const fe = { kind: 'fe', unit: 'married' } as const;
    const re = { kind: 're', unit: 'married' } as const;
    const byUnit = { se: 'cluster', clusterBy: 'married' } as const;
    const runs = [
      run('A', [], { spec: model(['educ', 'exper'], { kind: 'ols' }, byUnit) }),
      run('B', [], { parentId: 'A', spec: model(['educ', 'exper'], fe, byUnit) }),
      run('C', [], { parentId: 'B', spec: model(['educ', 'exper', 'tenure'], re) }),
      run('D', [], { parentId: 'B', spec: model(['exper'], { kind: 'ols' }, byUnit) }),
      run('E', [], { parentId: 'B', spec: model(['educ', 'exper'], { kind: 'fe', unit: 'female' }, { se: 'cluster', clusterBy: 'female' }) }),
    ];
    for (const r of runs) story.apply(record(story, r));
    // The unit is read twice, by the estimator and the SEs, and its Rename is named once.
    const renamed = run('F', [], { parentId: 'B', pipelineHash: hash('d'), spec: model(['educ', 'exper'], { kind: 'fe', unit: 'person' }, { se: 'cluster', clusterBy: 'person' }) });
    story.apply(record(story, renamed, 526, [rename('r1', 'married', 'person')]));
    expect(story.project.runs.map((r) => runName(story.project, r))).toEqual([
      'educ, exper',
      'Estimator: fixed effects',
      'Estimator: random effects; + tenure; SE: classical',
      'Estimator: pooled OLS; Without educ',
      'Unit: female; SE: clustered by female',
      'Renamed: married → person',
    ]);
  });
});

describe('a robustness row the app couldn’t add (5.8)', () => {
  const refused = (story: Story, change: Partial<ModelSpec>, reason: string, minute: number, lockedRunId = 'A') =>
    story.apply(refuseRow(story.project, { threadId: 't1', lockedRunId, spec: spec(['educ'], { se: 'HC2', ...change }), reason, now: at(minute), log: story.log }));

  it('is logged under its locked model with its reason, again only when the reason changes, and named with its latest', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3);
    const { project } = story;
    refused(story, {}, 'Too few clusters.', 4);
    refused(story, {}, 'Too few clusters.', 5);
    expect(story.log.filter((e) => e.type === 'rowRefused')).toEqual([{ type: 'rowRefused', at: at(4), threadId: 't1', lockedRunId: 'A', spec: spec(['educ'], { se: 'HC2' }), reason: 'Too few clusters.' }]);
    refused(story, { se: 'HC3' }, 'Too few clusters.', 6);
    refused(story, {}, 'You stopped it.', 7);
    refused(story, {}, 'Too few clusters.', 8, 'B');
    expect(refusedRows(story.log, 't1', 'A').map(({ spec: { se }, reason }) => [se, reason])).toEqual([['HC3', 'Too few clusters.'], ['HC2', 'You stopped it.']]);
    refused(story, {}, 'Too few clusters.', 9);
    refused(story, {}, 'Too few clusters.', 10);
    expect(refusedRows(story.log, 't1', 'A').map(({ spec: { se }, reason }) => [se, reason])).toEqual([['HC3', 'Too few clusters.'], ['HC2', 'Too few clusters.']]);
    expect(story.log.filter((e) => e.type === 'rowRefused' && e.lockedRunId === 'A' && e.spec.se === 'HC2')).toHaveLength(3);
    expect(refusedRows(story.log, 't2', 'A')).toEqual([]);
    expect(story.project).toBe(project);
  });
});

describe('a run whose project writes all failed (5.11)', () => {
  /** Run B is in the log, and the project is as it was before it. */
  const lostB = () => {
    const story = new Story().dataset().estimand('t1', 2).estimand('t2', 2).run('t1', 'A', ['educ'], 3);
    const { project } = story;
    story.run('t1', 'B', ['educ', 'exper'], 4);
    story.project = project;
    return story;
  };
  const lost = (story: Story) => [...lostRuns(story.project, story.log)];

  it('is lost until its model is estimated again, whatever order its terms are in', () => {
    const story = lostB();
    expect(lost(story)).toEqual(['B']);
    expect(lost(story.run('t1', 'C', ['educ', 'tenure'], 5))).toEqual(['B']);
    expect(lost(story.run('t1', 'D', ['exper', 'educ'], 6, 526, 'HC3'))).toEqual(['B']);
    expect(lost(story.run('t2', 'E', ['exper', 'educ'], 7))).toEqual(['B']);
    // Estimated again on the data as it is now, which a later Clean change left other than it was.
    story.apply(recordRun(story.project, { run: { id: 'F', threadId: 't1', createdAt: at(8), spec: { outcome: 'lwage', regressors: ['exper', 'educ'], estimator: { kind: 'ols' }, se: 'HC1' }, pipelineHash: hash('9'), recipeHash: hash('c'), panel: null, columnRecipes: {}, tests: [] }, clean: [], terms: [], n: 526, now: at(8) }));
    expect(lost(story)).toEqual([]);
  });

  it('stays lost when the same equation was only estimated before it, or was lost again', () => {
    const story = lostB();
    const { project } = story;
    const earlier = new Story().dataset().estimand('t1', 2).run('t1', 'Z', ['educ', 'exper'], 3);
    expect([...lostRuns(earlier.project, [...earlier.log, ...story.log.filter((e) => e.type === 'run' && e.runId === 'B')])]).toEqual(['B']);
    story.run('t1', 'C', ['educ', 'exper'], 5);
    story.project = project;
    expect(lost(story)).toEqual(['B', 'C']);
  });

  it('that is a row the app filled in counts while it is a row of the model now locked, and no longer (5.8)', () => {
    /** Row R of A, or a user's own model when standard is false, in the log only; then locks another model or none. */
    const after = (then: 'A' | 'B' | null, { standard, rows }: { standard: boolean; rows?: number[] }) => {
      const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).run('t1', 'B', ['educ', 'exper'], 4).lock('t1', 'A', 5);
      const { project } = story;
      const made = run('R', ['educ'], { spec: spec(['educ'], { se: 'HC0', ...(rows && { excludeRows: rows }) }), parentId: 'A', createdAt: at(6) });
      story.apply(addRun(story.project, { run: made, clean: [], terms: [], now: at(6), ...(standard && { standard }) })).promote('t1', 'R', 6, standard || undefined);
      story.project = project;
      if (then !== 'A') story.unlock('t1', 7);
      if (then === 'B') story.lock('t1', 'B', 8);
      return lost(story);
    };
    expect(after('A', { standard: true })).toEqual(['R']);
    expect(after('A', { standard: true, rows: [3] })).toEqual(['R']);
    expect(after(null, { standard: true, rows: [3] })).toEqual([]);
    expect(after(null, { standard: true })).toEqual([]);
    expect(after('B', { standard: true })).toEqual([]);
    expect(after(null, { standard: false })).toEqual(['R']);

    // One lost before it became a row was never one, whatever other rows the model has.
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4);
    const { project } = story;
    for (const [id, se] of [['Q', 'HC0'], ['R', 'HC2']] as const) story.apply(addRun(story.project, { run: run(id, ['educ'], { spec: spec(['educ'], { se }), parentId: 'A', createdAt: at(5) }), clean: [], terms: [], now: at(5), standard: true }));
    story.promote('t1', 'Q', 6, true);
    story.project = project;
    expect(lost(story)).toEqual(['Q']);
  });

  it('whose estimand was lost with it is found under the one started in its place', () => {
    const story = new Story().dataset();
    const { project } = story;
    story.estimand('t1', 2).run('t1', 'B', ['educ'], 3);
    story.project = project;
    expect(lost(story.estimand('t2', 4))).toEqual(['B']);
    expect(lost(story.run('t2', 'C', ['educ'], 5))).toEqual([]);
  });
});

describe('the rest of the project', () => {
  it('renames, reaches steps once and keeps one state per card', () => {
    const story = new Story().dataset().estimand('t1', 2);
    expect(renameProject(story.project, ' Wages ').name).toBe('Wages');
    expect(() => renameProject(story.project, '  ')).toThrow('name');
    let project = reach(reach(story.project, { dataset: hash('a'), step: 'clean' }), { dataset: hash('a'), step: 'clean' });
    project = reach(project, { threadId: 't1', step: 'model' });
    expect(project.reached).toEqual({ [hash('a')]: ['data', 'clean'] });
    expect(project.threads[0]?.reached).toEqual(['estimand', 'model']);
    project = setCard(project, { threadId: 't1', card: { card: 'ovb', status: 'not-checked', answers: {} } });
    project = setCard(project, { threadId: 't1', card: { card: 'ovb', status: 'reasoned', answers: { x2: 'ability' } } });
    expect(project.threads[0]?.cards).toEqual([{ card: 'ovb', status: 'reasoned', answers: { x2: 'ability' } }]);
  });
});
