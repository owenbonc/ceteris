import type { Dataset, Panel, Run } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { Story, at, hash, wage1 } from './fixtures.test-util';
import { landRun, threadOf } from './index';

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
