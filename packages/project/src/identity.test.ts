import type { CleanBlock, ColumnRecipe, Dataset, ModelSpec, Project, Run, TermRecipe } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { addRun, changedSince, changeTerms, draftOf, findRun, findRunNow, frameOf, nests, runName, seStart, setColumnRecipe, specNow, specToEstimate, startingModel } from './index';
import { at, hash, record, rename, run, spec, Story, wage1 } from './fixtures.test-util';
import { byEquation, sameModel, sameSpec, snapshotsSince } from './identity';

const as = (change: object) => ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1', ...change }) as ModelSpec;
const fe = (unit: string) => as({ estimator: { kind: 'fe', unit }, se: 'classical' });
const iv = (endogenous: string, ...instruments: string[]) => as({ estimator: { kind: '2sls', endogenous, instruments } });
const by = (clusterBy: string) => as({ se: 'cluster', clusterBy });

const seen: Run = { id: 'A', threadId: 't1', createdAt: at(3), spec: as({}), pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {}, tests: [] };
const next: Run = { ...seen, id: 'B', pipelineHash: hash('d'), recipeHash: hash('e') };

const { project } = new Story().dataset().estimand('t1', 2).estimand('t2', 2);
/** seen was estimated before clean; next and the dataset stand on it. */
const after = (clean: CleanBlock[] = []): Project => ({
  ...project,
  datasets: [{ ...wage1, clean }],
  pipelines: { [seen.pipelineHash]: [], [next.pipelineHash]: clean },
  recipes: { [seen.recipeHash]: [], [next.recipeHash]: [] },
});

function answers(project: Project, a: Run, b: Run) {
  return { spec: sameSpec(a.spec, b.spec), model: sameModel(project, a, b), since: snapshotsSince(project, project.datasets[0] as Dataset, a, b.spec) };
}
const unmoved = { equation: false, data: false };
const same = { spec: true, model: true, since: unmoved };
const other = { spec: false, model: false, since: { equation: true, data: false } };
const otherSe = { ...other, model: true };

/** Every field of a spec, differing alone. */
const FIELDS: Record<keyof Extract<ModelSpec, { se: 'cluster' }>, [string, ModelSpec, ModelSpec, typeof same][]> = {
  outcome: [['another', as({}), as({ outcome: 'wage' }), other]],
  regressors: [
    ['one more', as({}), as({ regressors: ['educ', 'exper', 'tenure'] }), other],
    ['another in its place', as({}), as({ regressors: ['educ', 'tenure'] }), other],
    ['in another order', as({}), as({ regressors: ['exper', 'educ'] }), same],
  ],
  estimator: [
    ['another kind', as({ se: 'classical' }), fe('married'), other],
    ['another kind by one unit', fe('married'), as({ estimator: { kind: 're', unit: 'married' }, se: 'classical' }), other],
    ['another unit', fe('married'), fe('female'), other],
    ['another endogenous regressor', iv('educ', 'tenure'), iv('exper', 'tenure'), other],
    ['one more instrument', iv('educ', 'tenure'), iv('educ', 'tenure', 'female'), other],
    ['its instruments in another order', iv('educ', 'tenure', 'female'), iv('educ', 'female', 'tenure'), same],
  ],
  excludeRows: [
    ['some', as({}), as({ excludeRows: [3] }), other],
    ['others', as({ excludeRows: [3, 12] }), as({ excludeRows: [3, 4] }), other],
    ['in another order', as({ excludeRows: [3, 12] }), as({ excludeRows: [12, 3] }), same],
    ['an empty list for none', as({}), as({ excludeRows: [] }), same],
  ],
  se: [
    ['another type on the same sample', as({}), as({ se: 'classical' }), otherSe],
    ['clustered against not', as({}), by('married'), other],
  ],
  clusterBy: [['another column', by('married'), by('female'), other]],
};

describe('the same model (5.5, 5.10, rule 5)', () => {
  for (const [field, cases] of Object.entries(FIELDS)) {
    it.each(cases)(`${field}: %s`, (_what, a, b, expected) => {
      expect(answers(after(), { ...seen, spec: a }, { ...next, spec: b })).toEqual(expected);
      expect(answers(after(), { ...seen, spec: b }, { ...next, spec: a })).toEqual(expected);
    });
  }

  it('is another’s in another estimand', () => {
    expect(sameModel(after(), seen, { ...next, threadId: 't2' })).toBe(false);
  });

  it('is none’s when a snapshot is missing, or the estimand has no dataset', () => {
    const { pipelines, recipes, threads } = after();
    const without = <T>(record: Record<string, T>, key: string) => Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));
    const seenLost = { ...same, model: false, since: { equation: false, data: true } };
    expect(answers({ ...after(), pipelines: without(pipelines, seen.pipelineHash) }, seen, next)).toEqual(seenLost);
    expect(answers({ ...after(), recipes: without(recipes, seen.recipeHash) }, seen, next)).toEqual(seenLost);
    expect(answers({ ...after(), pipelines: without(pipelines, next.pipelineHash) }, seen, next)).toEqual({ ...same, model: false });
    expect(answers({ ...after(), recipes: without(recipes, next.recipeHash) }, seen, next)).toEqual({ ...same, model: false });
    expect(answers({ ...after(), threads: threads.map((t) => ({ ...t, dataset: null })) }, seen, next)).toEqual({ ...same, model: false });
  });

  it('is none’s, and never throws, when the project lost the estimand or its dataset', () => {
    for (const lost of ['threads', 'datasets'] as const)
      for (const spec of [seen.spec, as({ excludeRows: [3] })]) {
        const answer = () => sameModel({ ...after(), [lost]: [] }, seen, { ...next, spec });
        expect(answer, lost).not.toThrow();
        expect(answer(), lost).toBe(false);
      }
  });

  it('ends when the data change, but not at a Rename of a column it doesn’t read', () => {
    const moved = { equation: false, data: true };
    expect(answers(after([{ id: 'd', enabled: true, kind: 'dropMissing', params: { columns: ['tenure'] } }]), seen, next)).toEqual({ ...same, model: false, since: moved });
    expect(answers(after([rename('tenure', 'tenure', 'years')]), seen, next)).toEqual(same);
    expect(answers(after([rename('educ', 'educ', 'schooling')]), seen, { ...next, spec: as({ regressors: ['schooling', 'exper'] }) })).toEqual({ spec: false, model: false, since: moved });
    expect(answers(after([rename('married', 'married', 'wed')]), { ...seen, spec: by('married') }, { ...next, spec: by('wed') })).toEqual({ spec: false, model: false, since: moved });
  });
});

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

describe('byEquation (5.10)', () => {
  const run = (id: string, spec: object, more: Partial<Run> = {}): Run => ({ ...seen, id, spec: as(spec), ...more });
  const groups = (project: Project, runs: Run[]) => byEquation(project, runs.map((r) => ({ run: r }))).map((group) => group.map((item) => item.run.id));

  it('puts runs that differ only in SE type together, whatever column each clusters by, where the first of them stands', () => {
    const runs = [run('1', {}), run('2', { regressors: ['educ'] }), run('3', { se: 'HC3' }), run('4', { se: 'cluster', clusterBy: 'married' }), run('5', { regressors: ['exper', 'educ'], se: 'cluster', clusterBy: 'female' }), run('6', { regressors: ['educ'], se: 'classical' })];
    expect(groups(after(), runs)).toEqual([['1', '3', '4', '5'], ['2', '6']]);
  });

  it.each([
    ['outcome', { outcome: 'wage' }],
    ['terms', { regressors: ['educ', 'tenure'] }],
    ['estimator', { estimator: { kind: 'fe', unit: 'married' } }],
    ['rows left out', { excludeRows: [3] }],
  ])('keeps another %s apart', (_what, change) => {
    expect(groups(after(), [run('1', {}), run('2', { ...change, se: 'HC3' })])).toEqual([['1'], ['2']]);
  });

  it('puts a run clustered by a column renamed since with the runs after the rename, in either order', () => {
    const renamed = after([rename('r', 'female', 'sex')]);
    const [before, now] = [run('1', { se: 'cluster', clusterBy: 'female' }), run('2', {}, { pipelineHash: next.pipelineHash, recipeHash: next.recipeHash })];
    expect(groups(renamed, [before, now])).toEqual([['1', '2']]);
    expect(groups(renamed, [now, before])).toEqual([['2', '1']]);
  });

  it('keeps another estimand’s runs, and runs on other data, apart', () => {
    expect(groups(after(), [run('1', {}), run('2', { se: 'HC3' }, { threadId: 't2' })])).toEqual([['1'], ['2']]);
    const filtered = after([{ id: 'f', kind: 'filter', enabled: true, params: { column: 'wage', op: '>', value: 5 } }]);
    expect(groups(filtered, [run('1', {}), run('2', { se: 'HC3' }, { pipelineHash: next.pipelineHash, recipeHash: next.recipeHash })])).toEqual([['1'], ['2']]);
  });
});
