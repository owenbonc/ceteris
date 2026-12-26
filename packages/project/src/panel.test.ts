import type { Estimator, Panel, TestRequest } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { addRun, addTest, changeClean, setPanel, withPrintedTests } from './index';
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
