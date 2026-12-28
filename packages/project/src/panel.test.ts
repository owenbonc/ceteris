import { dataset, modelSpec, type Dataset, type Estimator, type ModelSpec, type Panel, type Run, type SeType, type TestRequest } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { addRun, addTest, changeClean, changedSince, draftOf, findRunNow, groupedBy, panelNow, runName, sameModel, seStart, setPanel, specNow, specToEstimate, startingModel, withPrintedTests, type ModelDraft, type SeChoice } from './index';
import { at, hash, record, rename, run, spec, Story, wage1 } from './fixtures.test-util';

describe('the tests the report prints under each run (P2.2)', () => {
  const run = (story: Story, id: string, estimator: Estimator, panel: Panel | null = null) =>
    story.apply(addRun(story.project, { run: { id, threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ'], estimator, se: 'classical' }, pipelineHash: hash('b'), recipeHash: hash('c'), panel, columnRecipes: {}, tests: [] }, clean: [], terms: [], now: at(4) }));
  const test = (story: Story, runId: string, asked: TestRequest) => {
    story.project = addTest(story.project, { runId, test: asked });
  };
  const joint: TestRequest = { kind: 'joint', terms: ['educ'] };

  it('read the run under its own names and panel, whatever its columns are called and declared now', () => {
    const story = new Story().dataset().estimand('t1', 2);
    run(story, 'fe', { kind: 'fe', unit: 'female' }, { unit: 'female', time: 'exper' });
    story.apply(setPanel(story.project, { dataset: hash('a'), panel: { unit: 'female', time: 'tenure' }, now: at(4) }));
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'years' } }], pipelineHash: hash('d'), now: at(5) }));
    expect(withPrintedTests(story.project).runs[0]?.tests).toEqual([{ kind: 'hausman', time: 'exper' }]);
  });

  it('are its own, then under fixed or random effects a Hausman test none was run of, over the panel the run records', () => {
    const story = new Story().dataset().estimand('t1', 2);
    const panel = { unit: 'female', time: 'exper' };
    run(story, 'pooled', { kind: 'ols' }, panel);
    run(story, 'fe', { kind: 'fe', unit: 'female' }, panel);
    run(story, 're', { kind: 're', unit: 'female' }, panel);
    run(story, 'no time', { kind: 'fe', unit: 'married' }, { unit: 'married', time: null });
    test(story, 'pooled', joint);
    test(story, 'fe', joint);
    test(story, 're', { kind: 'hausman', time: 'exper' });
    test(story, 're', joint);
    const printed = withPrintedTests(story.project);
    expect(printed.runs.map((r) => r.tests)).toEqual([
      [joint],
      [joint, { kind: 'hausman', time: 'exper' }],
      [{ kind: 'hausman', time: 'exper' }, joint],
      [{ kind: 'hausman' }],
    ]);
    expect({ ...printed, runs: story.project.runs }).toEqual(story.project);
  });
});

describe('the SE types a draft’s estimator takes (rule 10)', () => {
  const SES: SeType[] = ['classical', 'HC0', 'HC1', 'HC2', 'HC3', 'cluster'];
  const seOf = (se: SeType): SeChoice => (se === 'cluster' ? { se, clusterBy: 'region' } : { se });
  const iv: ModelDraft['estimator'] = { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] };
  const made = (estimator: ModelDraft['estimator'], panel: Panel | null, repeats = 0) =>
    SES.map((se) => {
      const answer = specToEstimate({ panel, clean: [] }, { outcome: 'lwage', regressors: ['educ'], estimator, se: seOf(se) }, repeats);
      return 'refused' in answer ? answer.refused : answer.spec.se;
    });
  const nr = { unit: 'nr', time: 'year' };

  it('make a model, and any other is refused by the estimator’s own reason', () => {
    for (const panel of [null, nr]) {
      expect(made({ kind: 'ols' }, panel)).toEqual(SES);
      expect(made(iv, panel)).toEqual(['classical', 'iv-se-type', 'HC1', 'iv-se-type', 'iv-se-type', 'cluster']);
    }
    for (const kind of ['fe', 're'] as const) expect(made({ kind }, nr)).toEqual(['classical', 'se-type', 'se-type', 'se-type', 'se-type', 'cluster']);
  });

  it('come after a panel to estimate on and before the rows that repeat a period', () => {
    expect(made({ kind: 'fe' }, null)).toEqual(SES.map(() => 'no-panel'));
    expect(made({ kind: 're' }, nr, 3)).toEqual(['repeated-periods', 'se-type', 'se-type', 'se-type', 'se-type', 'repeated-periods']);
  });
});

describe('a model a project file holds', () => {
  const panel = { unit: 'nr', time: 'year' };
  it.each([
    ['{"outcome":"lwage","regressors":["educ","exper"],"estimator":{"kind":"ols"},"se":"HC1"}', null],
    ['{"outcome":"lwage","regressors":["educ"],"estimator":{"kind":"ols"},"se":"HC3"}', panel],
    ['{"outcome":"lwage","regressors":["union"],"estimator":{"kind":"fe","unit":"nr"},"se":"cluster","clusterBy":"nr"}', panel],
    ['{"outcome":"lwage","regressors":["union"],"estimator":{"kind":"re","unit":"nr"},"se":"classical"}', panel],
    ['{"outcome":"lwage","regressors":["educ"],"estimator":{"kind":"2sls","endogenous":"educ","instruments":["motheduc","fatheduc"]},"se":"HC1"}', null],
  ])('is written back byte for byte, as read and as its own draft makes it: %s', (saved, declared) => {
    const spec = modelSpec.parse(JSON.parse(saved));
    expect(JSON.stringify(spec)).toBe(saved);
    expect(JSON.stringify(specToEstimate({ panel: declared, clean: [] }, draftOf(spec), 0))).toBe(`{"spec":${saved}}`);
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
      expect(since({ estimator: { kind: made.spec.estimator.kind === 'fe' ? 're' : 'fe' } })).toEqual({ equation: true, data: true });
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
      expect(start(story)).toEqual({ estimator: { kind: 'ols' }, se: { se: 'HC1' } });
      story.apply(record(story, run('A', ['educ'], { spec: spec(['educ'], { se: 'cluster', clusterBy: 'female' }) })));
      expect(start(story, 'A')).toEqual({ estimator: { kind: 'ols' }, se: { se: 'cluster', clusterBy: 'female' } });
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'ols' }, se: { se: 'HC1' } }, 0)).toEqual({ spec: spec(['educ', 'exper']) });
    });

    it('waits for the user’s choice on a declared panel: no estimator, so no model to estimate, and why', () => {
      const story = new Story().dataset();
      declare(story, nr);
      story.estimand('t1', 4);
      expect(start(story)).toEqual({ estimator: null, se: byUnit });
      expect(specToEstimate(data(story), { ...draft, estimator: null }, 0)).toEqual({ refused: 'no-estimator' });
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'ols' } }, 0)).toEqual({ spec: { ...draft, se: 'cluster', clusterBy: 'married', estimator: { kind: 'ols' } } });
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'fe' } }, 0)).toEqual({ spec: { ...draft, se: 'cluster', clusterBy: 'married', estimator: { kind: 'fe', unit: 'married' } } });
    });

    it('starts from the estimator last chosen, by the unit declared now', () => {
      const story = new Story().dataset();
      declare(story, nr);
      story.estimand('t1', 4);
      for (const kind of ['ols', 'fe', 're'] as const) {
        story.apply(record(story, run(kind, [], { spec: made(kind) })));
        expect(start(story, kind)).toEqual({ estimator: { kind }, se: byUnit });
      }
      story.apply(record(story, run('plain', [], { spec: made('fe', { se: 'classical' }) })));
      expect(start(story, 'plain')).toEqual({ estimator: { kind: 'fe' }, se: { se: 'classical' } });
      story.apply(record(story, run('own', [], { spec: made('ols', { se: 'cluster', clusterBy: 'tenure' }) })));
      story.apply(record(story, run('above', [], { spec: made('fe', { se: 'cluster', clusterBy: 'tenure' }) })));
      story.apply(record(story, run('iv', [], { spec: made('ols', { se: 'cluster', clusterBy: 'married', estimator: { kind: '2sls', endogenous: 'educ', instruments: ['exper'] } }) })));
      const words = () => Object.fromEntries(story.project.runs.map((r) => [r.id, groupedBy(r)]));
      expect(words()).toEqual({ ols: 'units', fe: 'units', re: 'units', plain: 'clusters', own: 'clusters', above: 'clusters', iv: 'units' });
      declare(story, { unit: 'female', time: null }, 6);
      // Each run's groups are named by the panel it was asked for under.
      expect(words()).toMatchObject({ ols: 'units', fe: 'units', iv: 'units', own: 'clusters' });
      // SEs by the unit follow the new declaration; those the user clustered by another column stay theirs.
      expect(start(story, 'ols')).toEqual({ estimator: { kind: 'ols' }, se: { se: 'cluster', clusterBy: 'female' } });
      expect(start(story, 'own')).toEqual({ estimator: { kind: 'ols' }, se: { se: 'cluster', clusterBy: 'tenure' } });
      expect(start(story, 'fe')).toEqual({ estimator: { kind: 'fe' }, se: { se: 'cluster', clusterBy: 'female' } });
      expect(start(story, 'above')).toEqual({ estimator: { kind: 'fe' }, se: { se: 'cluster', clusterBy: 'tenure' } });
      // So a pooled run by the unit says its data changed, as a fixed effects run does, and one by another column doesn't.
      const moved = (id: string) => {
        const r = story.project.runs.find((r) => r.id === id) as Run;
        return changedSince(story.project, data(story), r, specNow(story.project, data(story), r)).data;
      };
      expect((['ols', 'iv', 'own', 'fe', 'plain'] as const).map(moved)).toEqual([true, true, false, true, true]);
      // With the panel removed every model is OLS again, and a panel model's SEs don't carry over.
      declare(story, null, 7);
      expect(start(story, 'fe')).toEqual({ estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    });

    it('takes no choice from an OLS run made before the panel was declared, until the user estimates one on it', () => {
      const story = new Story().dataset().estimand('t1', 2);
      story.apply(record(story, run('A', ['educ'])));
      declare(story, nr, 4);
      expect(start(story, 'A')).toEqual({ estimator: null, se: byUnit });
      story.apply(record(story, run('B', [], { spec: made('ols') })));
      expect(start(story, 'B')).toEqual({ estimator: { kind: 'ols' }, se: byUnit });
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
      expect(specToEstimate(renamed, { ...draft, se: seStart(renamed), estimator: { kind: 're' } }, 0)).toMatchObject({ spec: { estimator: { kind: 're', unit: 'person' }, clusterBy: 'person' } });
    });

    it('gives fixed and random effects classical SEs or clustered ones, by any column until the engine judges it, and pooled OLS every type', () => {
      const story = new Story().dataset();
      declare(story, nr);
      for (const estimator of ['fe', 're'] as const) {
        for (const se of ['HC0', 'HC1', 'HC2', 'HC3'] as const) expect(specToEstimate(data(story), { ...draft, estimator: { kind: estimator }, se: { se } }, 0)).toEqual({ refused: 'se-type' });
        expect(specToEstimate(data(story), { ...draft, estimator: { kind: estimator }, se: { se: 'cluster', clusterBy: 'female' } }, 0)).toMatchObject({ spec: { estimator: { kind: estimator, unit: 'married' }, clusterBy: 'female' } });
        expect(specToEstimate(data(story), { ...draft, estimator: { kind: estimator }, se: { se: 'classical' } }, 0)).toHaveProperty('spec');
      }
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'ols' }, se: { se: 'HC3' } }, 0)).toHaveProperty('spec');
    });

    it('refuses fixed and random effects with no declared panel, never making them OLS', () => {
      const story = new Story().dataset();
      for (const estimator of ['fe', 're'] as const) expect(specToEstimate(data(story), { ...draft, estimator: { kind: estimator } }, 0)).toEqual({ refused: 'no-panel' });
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'ols' } }, 0)).toHaveProperty('spec');
    });

    it('refuses fixed and random effects while rows repeat a unit and period, with their count; pooled OLS doesn’t mind', () => {
      const story = new Story().dataset();
      declare(story, nr);
      for (const estimator of ['fe', 're'] as const) expect(specToEstimate(data(story), { ...draft, estimator: { kind: estimator } }, 6)).toEqual({ refused: 'repeated-periods', rows: 6 });
      expect(specToEstimate(data(story), { ...draft, estimator: { kind: 'ols' } }, 6)).toHaveProperty('spec');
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
