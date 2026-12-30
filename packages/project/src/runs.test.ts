import type { CleanBlock, Dataset, Panel, Run, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, block, hash, record, rename, run, spec, Story, wage1 } from './fixtures.test-util';
import { addRun, addTest, changedSince, findRun, findRunNow, landRun, lostRuns, nests, noteRun, recordRun, renameInputs, renameTerm, reopened, runName, specNow, threadOf } from './index';

const PANEL: Panel = { unit: 'exper', time: null };

/** Run A on educ, asked for under no panel, locked with two rows beside it: S standard, D without a debatable control. */
const story = () =>
  new Story()
    .dataset()
    .estimand('t1', 2)
    .run('t1', 'A', ['educ', 'exper'], 3)
    .lock('t1', 'A', 4)
    .rowRun('t1', 'S', ['educ', 'exper'], 5, 'HC0', { standard: true })
    .rowRun('t1', 'D', ['educ'], 6, 'HC1', { debatable: true });
const asked = (regressors: string[], se: 'HC0' | 'HC1' | 'HC3' = 'HC1', panel: Panel | null = null): Run => ({
  id: 'N',
  threadId: 't1',
  createdAt: at(7),
  spec: { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se },
  pipelineHash: hash('b'),
  recipeHash: hash('c'),
  panel,
  columnRecipes: {},
  tests: [],
});
const land = (run: Run, n = 526, dataset: Dataset = wage1) => {
  const { project, log } = story();
  return landRun(project, { asked: run, dataset, n, now: at(8), log });
};

describe('a model that lands (5.10)', () => {
  it('is recorded as asked, when it was asked, and switches the small-sample rule on in its own entry (rule 10)', () => {
    const run = asked(['educ', 'tenure']);
    const landed = land(run, 249);
    expect(landed).toMatchObject({ run, reopened: false, entries: [{ type: 'run', at: at(7), runId: 'N', smallSample: true }] });
    expect(landed.project.runs.at(-1)).toEqual(run);
    expect(threadOf(landed.project, 't1').smallSample).toBe(true);
    expect(threadOf(land(run, 250).project, 't1').smallSample).toBe(false);
  });

  it('is the user’s run of it as it was, with nothing logged', () => {
    const { project } = story();
    expect(land(asked(['exper', 'educ']))).toEqual({ project, entries: [], run: project.runs[0], reopened: true });
  });

  it.each([
    ['S', asked(['educ', 'exper'], 'HC0'), false],
    ['D', asked(['educ']), true],
  ])('claims the app’s row %s, counted as a new run, and logs it as the user’s', (id, run, reopened) => {
    const landed = land(run, 249);
    expect(landed).toMatchObject({ run: { id }, reopened, entries: [{ type: 'run', at: at(8), runId: id, smallSample: true }] });
    expect(landed.entries[0]).not.toHaveProperty('standard');
    expect(landed.entries[0]).not.toHaveProperty('debatable');
    expect(threadOf(landed.project, 't1').smallSample).toBe(true);
  });

  it('claims a run made before the panel once, as pooled OLS chosen on it (P2.2)', () => {
    const own = { ...wage1, panel: PANEL };
    const landed = land(asked(['educ', 'exper'], 'HC1', PANEL), 526, own);
    expect(landed).toMatchObject({ run: { id: 'A', panel: PANEL }, reopened: true, entries: [{ type: 'run', runId: 'A', panel: PANEL }] });
    expect(landed.project.runs.find((r) => r.id === 'A')?.panel).toEqual(PANEL);
    const again = landRun(landed.project, { asked: asked(['educ', 'exper'], 'HC1', PANEL), dataset: own, n: 526, now: at(9), log: [...story().log, ...landed.entries] });
    expect(again).toMatchObject({ run: { id: 'A' }, reopened: true, entries: [] });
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
