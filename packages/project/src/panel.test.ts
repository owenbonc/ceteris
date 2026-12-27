import { modelSpec, type Estimator, type Panel, type SeType, type TestRequest } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { addRun, addTest, changeClean, draftOf, setPanel, specToEstimate, withPrintedTests, type ModelDraft, type SeChoice } from './index';
import { Story, at, hash } from './fixtures.test-util';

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
