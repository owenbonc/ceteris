import type { Estimator, TestRequest } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { addRun, addTest, setPanel, withPrintedTests } from './index';
import { Story, at, hash } from './fixtures.test-util';

describe('the tests the report prints under each run (P2.2)', () => {
  const run = (story: Story, id: string, estimator: Estimator) =>
    story.apply(addRun(story.project, { run: { id, threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ'], estimator, se: 'classical' }, pipelineHash: hash('b'), recipeHash: hash('c'), tests: [] }, clean: [], terms: [], now: at(4) }));
  const test = (story: Story, runId: string, asked: TestRequest) => {
    story.project = addTest(story.project, { runId, test: asked });
  };
  const joint: TestRequest = { kind: 'joint', terms: ['educ'] };

  it('are its own, then under fixed or random effects a Hausman test none was run of, over the panel the model stands on', () => {
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(setPanel(story.project, { dataset: hash('a'), panel: { unit: 'female', time: 'exper' }, now: at(3) }));
    run(story, 'pooled', { kind: 'ols' });
    run(story, 'fe', { kind: 'fe', unit: 'female' });
    run(story, 're', { kind: 're', unit: 'female' });
    run(story, 'other unit', { kind: 'fe', unit: 'married' });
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
