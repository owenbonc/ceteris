import type { CleanBlock, ModelSpec } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, rename, run, spec, Story, wage1 } from './fixtures.test-util';
import { addRun, AppMadeRunError, claimRun, landing, lastLock, lock, lockInForce, lockReplaced, markLooked, promote, refusedRows, refuseRow, reopened, threadOf, unlock } from './index';

/** Run A, locked, unlocked and locked again: line 2 of the lock log is the lock in force, and line 0 one that was. */
const relocked = () => new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).lock('t1', 'A', 4).unlock('t1', 5).lock('t1', 'A', 6);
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
    expect(lockReplaced(project, dataset, threadOf(project, 't1'), { ...spec(['educ']), se: equation ? 'HC3' : 'HC1' }, changes)).toBe(replaced);
  });

  it('is none with nothing locked', () => {
    const { project } = relocked().unlock('t1', 7);
    expect(lockReplaced(project, { ...wage1, clean: [duplicates] }, threadOf(project, 't1'), { ...spec(['educ']), se: 'HC3' }, null)).toBeNull();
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

describe('locking', () => {
  const locked = () => new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3).run('t1', 'B', ['educ', 'exper'], 4);

  it('locks with the open cards and the reason for switching, and reaches Result and Robustness', () => {
    const story = locked();
    story.apply(lock(story.project, { threadId: 't1', runId: 'A', openCards: ['mlr4'], now: at(5), log: story.log }));
    story.unlock('t1', 6);
    story.apply(lock(story.project, { threadId: 't1', runId: 'B', openCards: [], reason: ' tenure affects both ', now: at(7), log: story.log }));
    expect(story.log.slice(-3)).toEqual([
      { type: 'lock', at: at(5), threadId: 't1', runId: 'A', openCards: ['mlr4'] },
      { type: 'unlock', at: at(6), threadId: 't1', runId: 'A' },
      { type: 'lock', at: at(7), threadId: 't1', runId: 'B', openCards: [], reason: 'tenure affects both' },
    ]);
    expect(story.project.threads[0]).toMatchObject({
      lockedRunId: 'B',
      reached: ['estimand', 'result', 'robustness'],
      lockLog: [
        { at: at(5), runId: 'A', openCards: ['mlr4'] },
        { at: at(6), runId: null, openCards: [] },
        { at: at(7), runId: 'B', openCards: [], reason: 'tenure affects both' },
      ],
    });
    const thread = threadOf(story.project, 't1');
    expect([lastLock(thread, 'A')?.openCards, lastLock(thread, 'B')?.at, lastLock(thread, 'C'), lastLock(thread, null)]).toEqual([['mlr4'], at(7), undefined, undefined]);
  });

  it('does nothing when the model is already locked, or already unlocked', () => {
    const story = locked().lock('t1', 'A', 5);
    expect(lock(story.project, { threadId: 't1', runId: 'A', openCards: [], now: at(6), log: story.log }).entries).toEqual([]);
    story.unlock('t1', 6);
    expect(story.unlock('t1', 7).log.filter((e) => e.type === 'unlock')).toHaveLength(1);
    expect(() => lock(story.project, { threadId: 't1', runId: 'X', openCards: [], now: at(8), log: story.log })).toThrow('no run');
  });

  it('refuses to lock a run the app made for a robustness row, with a typed error: one leaving rows out, ever, and a standard row until the user estimates it (rule 3, 5.6)', () => {
    const story = locked().lock('t1', 'A', 5).standardRun('t1', 'S', ['educ'], 6, 'HC0').standardRun('t1', 'P', ['educ'], 6, 'HC1', [3, 9]).unlock('t1', 7);
    const locking = (runId: string) => () => lock(story.project, { threadId: 't1', runId, openCards: [], now: at(8), log: story.log });
    for (const runId of ['S', 'P']) expect(locking(runId)).toThrow(AppMadeRunError);
    story.claim('S', 8).claim('P', 8);
    expect(locking('P')).toThrow(AppMadeRunError);
    expect(locking('S')().project.threads[0]?.lockedRunId).toBe('S');
  });

  it('promotes a run to a robustness row of the locked model, once, naming the locked run', () => {
    const story = locked();
    // A promotion for a model no longer locked (none, or another since) changes nothing.
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(5) })).toEqual({ project: story.project, entries: [] });
    story.lock('t1', 'A', 5);
    expect(promote(story.project, { threadId: 't1', runId: 'A', lockedRunId: 'B', now: at(6) })).toEqual({ project: story.project, entries: [] });
    story.apply(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(6) }));
    expect(story.log.at(-1)).toEqual({ type: 'robustness', at: at(6), threadId: 't1', runId: 'B', lockedRunId: 'A' });
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(7) }).entries).toEqual([]);
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(7), standard: true }).entries).toEqual([]);
    expect(promote(story.project, { threadId: 't1', runId: 'A', lockedRunId: 'A', now: at(7) }).entries).toEqual([]);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'B' }] });
  });

  it('keeps rows by the locked run they were added under (5.8): relocking brings a model’s own rows back', () => {
    const story = locked().run('t1', 'C', ['educ', 'tenure'], 5).lock('t1', 'A', 6).promote('t1', 'C', 7, true);
    story.unlock('t1', 8).lock('t1', 'B', 9).promote('t1', 'A', 10);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'C', standard: true }], B: [{ runId: 'A' }] });
    const entries = story.log.length;
    story.unlock('t1', 11).lock('t1', 'A', 12);
    expect(promote(story.project, { threadId: 't1', runId: 'C', lockedRunId: 'A', now: at(13), standard: true }).entries).toEqual([]);
    expect(story.log.slice(entries).map((e) => e.type)).toEqual(['unlock', 'lock']);
  });

  it('the user promoting a row the app filled in makes it theirs: their choice wins whichever came first', () => {
    const story = locked().lock('t1', 'A', 5).promote('t1', 'B', 6, true).promote('t1', 'B', 7);
    expect(story.log.filter((e) => e.type === 'robustness')).toEqual([
      { type: 'robustness', at: at(6), threadId: 't1', runId: 'B', lockedRunId: 'A', standard: true },
      { type: 'robustness', at: at(7), threadId: 't1', runId: 'B', lockedRunId: 'A' },
    ]);
    expect(story.project.threads[0]?.robustness).toEqual({ A: [{ runId: 'B' }] });
    expect(promote(story.project, { threadId: 't1', runId: 'B', lockedRunId: 'A', now: at(8), standard: true }).entries).toEqual([]);
  });

  it('logs a run the app made for a standard row as such; the user estimating it later claims it under rule 10', () => {
    const story = locked().lock('t1', 'A', 5);
    const made = run('S', ['educ'], { spec: spec(['educ'], { se: 'HC0' }), parentId: 'A', createdAt: at(6) });
    story.apply(addRun(story.project, { run: made, clean: [], terms: [], now: at(6), standard: true }));
    expect(story.log.at(-1)).toMatchObject({ type: 'run', runId: 'S', standard: true });
    story.apply(claimRun(story.project, { runId: 'S', n: 200, panel: null, now: at(7) }));
    expect(story.log.at(-1)).toEqual({ type: 'run', at: at(7), runId: 'S', threadId: 't1', spec: made.spec, pipelineHash: hash('b'), recipeHash: hash('c'), panel: null, parentId: 'A', smallSample: true });
    expect(story.project.runs.filter((r) => r.id === 'S')).toHaveLength(1);
    expect(story.project.threads[0]?.smallSample).toBe(true);
  });

  it('claims a run under the panel by the names the run’s own Clean gives its columns', () => {
    const story = locked();
    const made = run('S', ['educ'], { parentId: 'A', pipelineHash: hash('f'), createdAt: at(6) });
    story.apply(addRun(story.project, { run: made, clean: [rename('r1', 'married', 'wed')], terms: [], now: at(6) }));
    const claimed = claimRun(story.project, { runId: 'S', n: 200, panel: { unit: 'married', time: 'exper' }, now: at(7) });
    expect(claimed.project.threads[0]?.smallSample).toBe(true);
    expect(claimed.project.runs.find((r) => r.id === 'S')).toEqual(claimed.run);
    expect(claimed.run.panel).toEqual({ unit: 'wed', time: 'exper' });
    expect(claimed.entries).toMatchObject([{ type: 'run', panel: { unit: 'wed', time: 'exper' } }]);
  });

  it('records the first look only', () => {
    const project = markLooked(markLooked(locked().project, { runId: 'A', at: at(5) }), { runId: 'A', at: at(9) });
    expect(project.runs.map((r) => r.lookedAt)).toEqual([at(5), undefined]);
  });
});

describe('a robustness row the app couldn’t add (5.8)', () => {
  const refused = (story: Story, change: Partial<ModelSpec>, reason: string, minute: number, lockedRunId = 'A') =>
    story.apply(refuseRow(story.project, { threadId: 't1', lockedRunId, spec: spec(['educ'], { se: 'HC2', ...change }), reason, now: at(minute), log: story.log }));

  it('is logged under its locked model with its reason, again only when the reason changes, and named with its latest', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', ['educ'], 3);
    const { project } = story;
    refused(story, {}, 'Too few clusters.', 4);
    refused(story, {}, 'Too few clusters.', 5);
    expect(story.log.filter((e) => e.type === 'rowRefused')).toEqual([{ type: 'rowRefused', at: at(4), threadId: 't1', lockedRunId: 'A', spec: spec(['educ'], { se: 'HC2' }), reason: 'Too few clusters.' }]);
    refused(story, { se: 'HC3' }, 'Too few clusters.', 6);
    refused(story, {}, 'You stopped it.', 7);
    refused(story, {}, 'Too few clusters.', 8, 'B');
    expect(refusedRows(story.log, 't1', 'A').map(({ spec: { se }, reason }) => [se, reason])).toEqual([['HC3', 'Too few clusters.'], ['HC2', 'You stopped it.']]);
    refused(story, {}, 'Too few clusters.', 9);
    refused(story, {}, 'Too few clusters.', 10);
    expect(refusedRows(story.log, 't1', 'A').map(({ spec: { se }, reason }) => [se, reason])).toEqual([['HC3', 'Too few clusters.'], ['HC2', 'Too few clusters.']]);
    expect(story.log.filter((e) => e.type === 'rowRefused' && e.lockedRunId === 'A' && e.spec.se === 'HC2')).toHaveLength(3);
    expect(refusedRows(story.log, 't2', 'A')).toEqual([]);
    expect(story.project).toBe(project);
  });
});
