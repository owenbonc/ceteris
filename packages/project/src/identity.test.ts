import type { CleanBlock, Dataset, ModelSpec, Project, Run } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, Story, wage1 } from './fixtures.test-util';
import { sameModel, sameSpec, snapshotsSince } from './identity';

const as = (change: object) => ({ outcome: 'lwage', regressors: ['educ', 'exper'], estimator: { kind: 'ols' }, se: 'HC1', ...change }) as ModelSpec;
const fe = (unit: string) => as({ estimator: { kind: 'fe', unit }, se: 'classical' });
const iv = (endogenous: string, ...instruments: string[]) => as({ estimator: { kind: '2sls', endogenous, instruments } });
const by = (clusterBy: string) => as({ se: 'cluster', clusterBy });

const seen: Run = { id: 'A', threadId: 't1', createdAt: at(3), spec: as({}), pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, columnRecipes: {}, tests: [] };
const next: Run = { ...seen, id: 'B', pipelineHash: hash('d'), recipeHash: hash('e') };
const rename = (from: string, to: string): CleanBlock => ({ id: from, enabled: true, kind: 'rename', params: { from, to } });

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
    expect(answers(after([rename('tenure', 'years')]), seen, next)).toEqual(same);
    expect(answers(after([rename('educ', 'schooling')]), seen, { ...next, spec: as({ regressors: ['schooling', 'exper'] }) })).toEqual({ spec: false, model: false, since: moved });
    expect(answers(after([rename('married', 'wed')]), { ...seen, spec: by('married') }, { ...next, spec: by('wed') })).toEqual({ spec: false, model: false, since: moved });
  });
});
