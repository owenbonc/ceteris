import { dataset, type CleanBlock, type ColumnMeta, type ColumnRecipe, type Dataset, type DatasetMeta, type Estimand, type Project, type TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { READING } from '@ceteris/contracts/reading.test-util';
import { at, block, hash, record, rename, run, Story, wage1 } from './fixtures.test-util';
import { addBuiltFrom, addDataset, changeClean, datasetColumns, describeColumn, newEstimand, readingFixed, renameLine, rereadDataset, setColumnRecipe, setColumnType, setSource, type ColumnType } from './index';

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
