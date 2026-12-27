import type { CleanBlock, ModelSpec } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { Story, at, wage1 } from './fixtures.test-util';
import { landing, lockInForce, lockReplaced, reopened, threadOf, unlock } from './index';

/** Run A, locked, unlocked and locked again: line 2 of the lock log is the lock in force, and line 0 one that was. */
const relocked = () => new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4).unlock('t1', 5).lock('t1', 'A', 6);
const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, se: 'HC1' };
const duplicates: CleanBlock = { id: 'd', enabled: true, kind: 'dropDuplicates', params: {} };

describe('the lock in force (4.3)', () => {
  it('is its line in the lock log, so a lock made again on the same run is another', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3);
    const now = () => lockInForce(threadOf(story.project, 't1'));
    expect(now()).toBeNull();
    story.lock('t1', 'A', 4);
    expect(now()).toBe(0);
    story.unlock('t1', 5);
    expect(now()).toBeNull();
    story.lock('t1', 'A', 6);
    expect(now()).toBe(2);
    expect(lockInForce(threadOf(reopened(story.project, story.log), 't1'))).toBe(2);
  });

  it('is none after a lock on a run the project lost, which keeps its line', () => {
    const { project, log } = relocked();
    const [thread] = reopened({ ...project, runs: [] }, log).threads;
    expect([thread?.lockLog.at(-1)?.runId, thread && lockInForce(thread)]).toEqual(['A', null]);
  });
});

describe('the lock a model takes off (4.3, 5.5)', () => {
  it.each<[data: boolean, equation: boolean, changes: number | null, replaced: number | null]>([
    [false, false, null, null],
    [false, false, 0, null],
    [false, false, 2, null],
    [false, true, null, null],
    [false, true, 0, null],
    [false, true, 2, 2],
    [true, false, null, 2],
    [true, false, 0, 2],
    [true, false, 2, 2],
    [true, true, null, 2],
    [true, true, 0, 2],
    [true, true, 2, 2],
  ])('with its data changed: %s, its equation: %s, setting out to change lock %s, is %s', (data, equation, changes, replaced) => {
    const { project } = relocked();
    const dataset = { ...wage1, clean: data ? [duplicates] : [] };
    expect(lockReplaced(project, dataset, threadOf(project, 't1'), { ...spec, se: equation ? 'HC3' : 'HC1' }, changes)).toBe(replaced);
  });

  it('is none with nothing locked', () => {
    const { project } = relocked().unlock('t1', 7);
    expect(lockReplaced(project, { ...wage1, clean: [duplicates] }, threadOf(project, 't1'), { ...spec, se: 'HC3' }, null)).toBeNull();
  });

  it('goes with an unlock in the change that lands the model (rule 2), and stays once another is in its place', () => {
    const { project, log } = relocked();
    const change = { project, entries: log.slice(-1) };
    const off = landing(change, { threadId: 't1', replaced: 2, now: at(8) });
    expect(off.entries).toEqual([...change.entries, { type: 'unlock', at: at(8), threadId: 't1', runId: 'A' }]);
    expect(off.project).toEqual(unlock(project, { threadId: 't1', now: at(8) }).project);
    for (const replaced of [0, null]) expect(landing(change, { threadId: 't1', replaced, now: at(8) })).toEqual(change);
  });

  it('is left as it is once nothing is locked', () => {
    const { project } = relocked().unlock('t1', 7);
    const change = { project, entries: [] };
    for (const replaced of [2, null]) expect(landing(change, { threadId: 't1', replaced, now: at(8) })).toEqual(change);
  });
});
