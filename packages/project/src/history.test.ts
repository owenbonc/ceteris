import type { Dataset, Estimand } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, hash, Story, wage1 } from './fixtures.test-util';
import {
  askOnAnotherDataset,
  chanceLines,
  changeClean,
  copiedFrom,
  countLine,
  estimandMarking,
  lock,
  locks,
  modelLabel,
  pickDataset,
  promote,
  sampleChanges,
  threadLog,
  threadOf,
  undoLock,
  unlock,
  type EstimandMarking,
} from './index';

const educ = ['educ', 'exper'];
const tenure = ['educ', 'exper', 'tenure'];
const female = ['educ', 'exper', 'tenure', 'female'];

/** One estimand t1 with runs A, B and C, none locked. */
const threeRuns = () => new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).run('t1', 'B', tenure, 4).run('t1', 'C', female, 5);

describe('the model label (5.10)', () => {
  it('is null until the estimand has a locked model, and again once it is unlocked', () => {
    const story = threeRuns();
    expect(modelLabel(story.log, 't1')).toBeNull();
    story.lock('t1', 'A', 6).unlock('t1', 7);
    expect(modelLabel(story.log, 't1')).toBeNull();
  });

  it('calls the first model locked pre-specified', () => {
    expect(modelLabel(threeRuns().lock('t1', 'A', 6).log, 't1')).toEqual({ kind: 'pre-specified' });
  });

  it('calls relocking the first model pre-specified after looking at another (criterion 9)', () => {
    const story = threeRuns().lock('t1', 'A', 6).unlock('t1', 7).lock('t1', 'B', 8).unlock('t1', 9).lock('t1', 'A', 10);
    expect(story.log.filter((e) => e.type === 'look').map((e) => e.runId)).toEqual(['A', 'B']);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'pre-specified' });
  });

  it('counts the runs looked at and created before the reported model was last locked', () => {
    // A looked at, B looked at, then C, created after B's look, is locked: looked at 2 of 3.
    const story = threeRuns().lock('t1', 'A', 6).unlock('t1', 7).lock('t1', 'B', 8).unlock('t1', 9).lock('t1', 'C', 10);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
  });

  it('counts only runs created before that lock, the reported model included', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4).unlock('t1', 5);
    story.run('t1', 'B', tenure, 6).lock('t1', 'B', 7).run('t1', 'C', female, 8);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 1, of: 2 });
  });

  it('switching straight from one locked model to another is the same as unlocking first', () => {
    const story = threeRuns().lock('t1', 'A', 6).lock('t1', 'B', 7);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 1, of: 3 });
  });

  it('reads a lock that was undone as never made, whatever was locked before it (rule 2)', () => {
    const undone = (story: Story, runId: string, minute: number) => {
      story.apply(lock(story.project, { threadId: 't1', runId, openCards: [], now: at(minute), log: story.log }));
      story.log.push({ type: 'lockUndone', at: at(minute), threadId: 't1', runId });
      return story;
    };
    const chosen = () => threeRuns().lock('t1', 'A', 6).unlock('t1', 7).lock('t1', 'B', 8);
    expect(modelLabel(undone(chosen(), 'C', 9).log, 't1')).toEqual(modelLabel(chosen().log, 't1'));
    expect(modelLabel(undone(threeRuns().lock('t1', 'A', 6), 'B', 7).log, 't1')).toEqual({ kind: 'pre-specified' });
    expect(modelLabel(undone(threeRuns().lock('t1', 'A', 6).unlock('t1', 7), 'B', 8).log, 't1')).toBeNull();
    // An undo naming another run than the last lock's takes nothing back.
    const story = chosen();
    story.log.push({ type: 'lockUndone', at: at(9), threadId: 't1', runId: 'A' });
    expect(threadLog(story.log, 't1').filter((e) => e.type === 'lock').map((e) => e.runId)).toEqual(['A', 'B']);
  });

  /** A locked, then the two standard rows the app makes for it. */
  const standardRows = () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    return story.standardRun('t1', 'S0', educ, 5, 'HC0').promote('t1', 'S0', 5, true).standardRun('t1', 'S3', educ, 6, 'HC3').promote('t1', 'S3', 6, true);
  };

  it('leaves out runs the app made for standard robustness rows, from both counts (5.10)', () => {
    const story = standardRows().unlock('t1', 7).run('t1', 'B', tenure, 8).lock('t1', 'B', 9);
    expect(story.log.flatMap((e) => (e.type === 'run' && e.standard ? [e.runId] : []))).toEqual(['S0', 'S3']);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 1, of: 2 });
  });

  it('counts a run the user made that a standard row reuses', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'H0', educ, 3, 526, 'HC0').run('t1', 'A', educ, 4).lock('t1', 'A', 5);
    story.promote('t1', 'H0', 6, true).unlock('t1', 7).run('t1', 'B', tenure, 8).lock('t1', 'B', 9);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
  });

  it('counts a standard row the user then estimated on Model: it is theirs from then', () => {
    const story = standardRows().unlock('t1', 7).claim('S0', 8).run('t1', 'B', tenure, 9).lock('t1', 'B', 10);
    // A and S0 looked at; A, S0 and B made by the user: S3 stays out.
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
  });

  it('counts a standard row the user promoted themselves, whichever promotion came first', () => {
    const first = new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    first.standardRun('t1', 'S0', educ, 5, 'HC0').promote('t1', 'S0', 6).promote('t1', 'S0', 6, true);
    const second = standardRows().promote('t1', 'S0', 7);
    for (const story of [first, second]) {
      story.unlock('t1', 8).run('t1', 'B', tenure, 9).lock('t1', 'B', 10);
      expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
    }
  });

  it('counts the reported model when it began as a standard row: estimated on Model, then locked, it is 2 of 2 (5.10)', () => {
    const story = standardRows().unlock('t1', 7).claim('S0', 8).lock('t1', 'S0', 9);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 2 });
  });

  it('counts a row without influential points, which leaves rows out, only once the user promoted it themselves', () => {
    const app = standardRows().standardRun('t1', 'P', educ, 7, 'HC1', [3]).promote('t1', 'P', 7, true);
    const user = standardRows().standardRun('t1', 'P', educ, 7, 'HC1', [3]).promote('t1', 'P', 7, true).promote('t1', 'P', 8);
    for (const story of [app, user]) story.claim('P', 8).unlock('t1', 9).run('t1', 'B', tenure, 10).lock('t1', 'B', 11);
    // The user can't estimate a run that leaves rows out, so a claim never makes it theirs.
    expect(modelLabel(app.log, 't1')).toEqual({ kind: 'chosen-after', looked: 1, of: 2 });
    expect(modelLabel(user.log, 't1')).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
  });

  it('reads only its own estimand', () => {
    const story = threeRuns().estimand('t2', 6).run('t2', 'D', educ, 7).lock('t2', 'D', 8).unlock('t2', 9);
    story.lock('t1', 'B', 10);
    expect(modelLabel(story.log, 't1')).toEqual({ kind: 'pre-specified' });
  });
});

describe('the lock the log records (rule 2)', () => {
  /** A deterministic stream of numbers in [0, 1), so a failing sequence replays. */
  const random = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);

  it('undoing a lock takes back that lock alone, never a later relock of the same run', () => {
    const story = threeRuns().lock('t1', 'A', 6).lock('t1', 'B', 7).unlock('t1', 8).lock('t1', 'B', 9);
    story.apply(undoLock(story.project, { threadId: 't1', runId: 'B', lockedAt: at(7), now: at(10) }));
    expect(threadOf(story.project, 't1').lockedRunId).toBe('B');
    expect(story.log.at(-1)?.type).toBe('lock');
    story.apply(undoLock(story.project, { threadId: 't1', runId: 'B', lockedAt: at(9), now: at(11) }));
    expect(threadOf(story.project, 't1')).toMatchObject({ lockedRunId: null, lockLog: [{ runId: 'A' }, { runId: 'B' }, { runId: null }] });
    expect(locks(story.log, 't1')).toEqual(pick(threadOf(story.project, 't1')));
  });

  const pick = ({ lockedRunId, lockLog }: { lockedRunId: string | null; lockLog: unknown[] }) => ({ lockedRunId, lockLog });

  it('folds the log to the project’s lock and lock log under any order of locks, switches, unlocks, rows and late undos', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const next = random(seed);
      const choose = <T>(items: T[]): T | undefined => items[Math.floor(next() * items.length)];
      const story = threeRuns();
      // Locks whose reveal is still pending, any of which may fail and be undone later, in any order.
      const pending: { runId: string; lockedAt: string }[] = [];
      for (let step = 0; step < 30; step++) {
        const now = `2026-12-12T15:00:00.${String(step).padStart(3, '0')}Z`;
        const locked = threadOf(story.project, 't1').lockedRunId;
        const kind = next();
        if (kind < 0.4) {
          const runId = choose(['A', 'B', 'C']) ?? 'A';
          story.apply(lock(story.project, { threadId: 't1', runId, openCards: [], now, log: story.log }));
          if (story.log.at(-1)?.at === now) pending.push({ runId, lockedAt: now });
        } else if (kind < 0.6) story.apply(unlock(story.project, { threadId: 't1', now }));
        else if (kind < 0.7 && locked !== null) {
          const runId = choose(['A', 'B', 'C'].filter((r) => r !== locked)) ?? 'A';
          story.apply(promote(story.project, { threadId: 't1', runId, lockedRunId: locked, now }));
        } else if (pending.length > 0) {
          const [undone] = pending.splice(Math.floor(next() * pending.length), 1);
          if (undone) story.apply(undoLock(story.project, { threadId: 't1', ...undone, now }));
        }
        expect(locks(story.log, 't1'), `seed ${String(seed)}, step ${String(step)}`).toEqual(pick(threadOf(story.project, 't1')));
      }
    }
  });
});

const wage2: Dataset = { ...wage1, meta: { ...wage1.meta, name: 'wage2.csv', hash: hash('d') }, overlap: [{ with: hash('a'), share: 0.94, reverse: 0.9 }] };
const fresh: Dataset = { ...wage1, meta: { ...wage1.meta, name: 'cps.csv', hash: hash('e') }, overlap: [{ with: hash('a'), share: 0.02, reverse: 0.01 }] };
const uncomparable: Dataset = { ...wage1, meta: { ...wage1.meta, name: 'nls.csv', hash: hash('f') }, overlap: [{ with: hash('a'), share: null, reverse: null }] };

describe('planned or exploratory (5.4)', () => {
  it('counts every estimand set before the first look as planned, however many there are', () => {
    const story = new Story().dataset().estimand('t1', 2).estimand('t2', 3).estimand('t3', 4).run('t1', 'A', educ, 5).lock('t1', 'A', 6);
    for (const id of ['t1', 't2', 't3']) expect(estimandMarking(story.log, id)).toEqual({ kind: 'planned' });
  });

  it('marks an estimand set after another estimand’s first look exploratory, after that estimand', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4).estimand('t2', 5);
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'exploratory', after: 't1' });
  });

  /** t1 looked at in minute 4, with t2 already on the page by then. */
  const looked = (before: (story: Story) => Story) => before(new Story().dataset().estimand('t1', 2)).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
  const planned: EstimandMarking = { kind: 'planned' };
  const afterT1: EstimandMarking = { kind: 'exploratory', after: 't1' };
  const text = 'Is the return higher for women?';
  const outcome = { column: 'lwage' };
  const focus = { column: 'female' };

  it('P2.1: an estimand created blank before a look and filled in after it is exploratory, from the look on', () => {
    const blank = new Story().dataset().estimand('t1', 2).blank('t2', 2);
    expect(estimandMarking(blank.log, 't2')).toEqual(planned);
    const story = looked((s) => s.blank('t2', 2));
    expect(estimandMarking(story.log, 't2')).toEqual(afterT1);
    expect(estimandMarking(story.set('t2', 5, { text, outcome, focus }).log, 't2')).toEqual(afterT1);
  });

  it('P2.1: all three must be set before the look, whichever comes last', () => {
    for (const last of ['text', 'outcome', 'focus'] as const) {
      const story = looked((s) => s.blank('t2', 2).set('t2', 2, { ...all, [last]: last === 'text' ? '' : null }));
      expect(estimandMarking(story.set('t2', 5, all).log, 't2'), last).toEqual(afterT1);
    }
  });

  it('P2.1: an outcome or variable of interest changed after a look is exploratory; the question’s wording, unit or sign changes nothing', () => {
    const written = () => looked((s) => s.estimand('t2', 2));
    expect(estimandMarking(written().set('t2', 5, { focus }).log, 't2')).toEqual(afterT1);
    expect(estimandMarking(written().set('t2', 5, { outcome: { column: 'wage' } }).log, 't2')).toEqual(afterT1);
    const reworded = written();
    const before = reworded.log.length;
    reworded.set('t2', 5, { text, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(5) } });
    expect(reworded.log).toHaveLength(before);
    expect(estimandMarking(reworded.log, 't2')).toEqual(planned);
    // The question emptied on the way to its new wording is still only its wording.
    expect(estimandMarking(written().set('t2', 5, { text: '' }).set('t2', 6, { text }).log, 't2')).toEqual(planned);
  });

  it('P2.1: a change before the look keeps it planned, and one taken back after the look doesn’t', () => {
    expect(estimandMarking(looked((s) => s.estimand('t2', 2).set('t2', 3, { focus })).log, 't2')).toEqual(planned);
    const back = looked((s) => s.estimand('t2', 2)).set('t2', 5, { focus }).set('t2', 6, { focus: { column: 'educ' } });
    expect(estimandMarking(back.log, 't2')).toEqual(afterT1);
    const emptied = looked((s) => s.estimand('t2', 2)).set('t2', 5, { focus: null });
    expect(estimandMarking(emptied.log, 't2')).toEqual(afterT1);
    // Still empty on the dataset it then picks, it isn't set there before the look.
    const moved = new Story().dataset().dataset(fresh, 1).estimand('t1', 2).estimand('t2', 2, hash('e')).set('t2', 2, { focus: null });
    moved.apply(pickDataset(moved.project, { threadId: 't2', dataset: hash('a'), now: at(2) })).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    expect(estimandMarking(moved.log, 't2')).toEqual(afterT1);
  });

  const all = { text, outcome, focus };
  const other = { focus: { column: 'married' } };
  // t2 blank on t1's dataset in minute 2; before and after: its page's edits either side of t1's look in minute 4.
  it.each<{ steps: string; before: Partial<Estimand>[]; after: Partial<Estimand>[]; marking: EstimandMarking }>([
    { steps: 'all set before', before: [all], after: [], marking: planned },
    { steps: 'filled one by one before, the question last', before: [{ outcome }, { focus }, { text }], after: [], marking: planned },
    { steps: 'filled one by one before, the question first', before: [{ text }, { focus }, { outcome }], after: [], marking: planned },
    { steps: 'changed and changed back before', before: [all, other, { focus }], after: [], marking: planned },
    { steps: 'question emptied, variable changed, question written, all before', before: [all, { text: '' }, other, { text }], after: [], marking: planned },
    { steps: 'question reworded after', before: [all], after: [{ text: 'Do women earn less?' }], marking: planned },
    { steps: 'question emptied and written anew after', before: [all], after: [{ text: '' }, { text }], marking: planned },
    { steps: 'variable changed after', before: [all], after: [other], marking: afterT1 },
    { steps: 'question emptied, variable changed after', before: [all], after: [{ text: '' }, other], marking: afterT1 },
    { steps: 'question emptied, variable changed and changed back, question written, all after', before: [all], after: [{ text: '' }, other, { focus }, { text }], marking: afterT1 },
    { steps: 'question emptied, outcome changed and changed back, question written, all after', before: [all], after: [{ text: '' }, { outcome: { column: 'wage' } }, { outcome }, { text }], marking: afterT1 },
    { steps: 'question emptied before, variable changed after, question written', before: [all, { text: '' }], after: [other, { text }], marking: afterT1 },
    { steps: 'question emptied before and written after', before: [all, { text: '' }], after: [{ text }], marking: afterT1 },
    { steps: 'variable cleared before and set again after', before: [all, { focus: null }], after: [{ focus }], marking: afterT1 },
    { steps: 'variable cleared and set again after', before: [all], after: [{ focus: null }, { focus }], marking: afterT1 },
    { steps: 'no question before, variable changed and changed back, question written after', before: [{ outcome, focus }], after: [other, { focus }, { text }], marking: afterT1 },
    { steps: 'question alone written before', before: [{ text }], after: [{ outcome, focus }], marking: afterT1 },
    { steps: 'question emptied after and left blank', before: [all], after: [{ text: '' }], marking: afterT1 },
    { steps: 'question never written', before: [{ outcome, focus }], after: [], marking: afterT1 },
  ])('P2.1: planned only if all three stood as they do at the first estimate before the first look: $steps', ({ before, after, marking }) => {
    const story = looked((s) => before.reduce((t, change) => t.set('t2', 2, change), s.blank('t2', 2)));
    for (const change of after) story.set('t2', 5, change);
    expect(estimandMarking(story.log, 't2')).toEqual(marking);
    // Its first estimate settles it, whatever is seen or written later.
    story.run('t2', 'B', tenure, 6).lock('t2', 'B', 7).estimand('t3', 8).run('t3', 'C', female, 9).lock('t3', 'C', 10).set('t2', 11, { text: 'Reworded' });
    expect(estimandMarking(story.log, 't2')).toEqual(marking);
  });

  it('P2.1: a question in place at the first look and emptied over a second one is still only reworded', () => {
    const story = looked((s) => s.estimand('t2', 2).estimand('t3', 2)).set('t2', 5, { text: '' }).run('t3', 'C', female, 6).lock('t3', 'C', 7).set('t2', 8, { text });
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('P2.1: moved to another dataset and back after a look, an estimand is exploratory', () => {
    const story = new Story().dataset().dataset(fresh, 1).estimand('t1', 2).estimand('t2', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    for (const dataset of [hash('e'), hash('a')]) story.apply(pickDataset(story.project, { threadId: 't2', dataset, now: at(5) }));
    expect(estimandMarking(story.log, 't2')).toEqual(afterT1);
  });

  it('P2.1: a copy re-aimed with its question empty, after a look on its new dataset, is exploratory', () => {
    const story = new Story().dataset().dataset(fresh, 1).estimand('t1', 2, hash('e')).estimand('t2', 2);
    story.apply(askOnAnotherDataset(story.project, { from: 't2', threadId: 't3', dataset: hash('e'), rename: {}, now: at(3), newId: () => 'copied' }));
    story.run('t1', 'A', educ, 4).lock('t1', 'A', 5);
    expect(estimandMarking(story.log, 't3')).toEqual(planned);
    story.set('t3', 6, { text: '' }).set('t3', 6, { focus }).set('t3', 6, { text });
    expect(estimandMarking(story.log, 't3')).toEqual(afterT1);
  });

  it('P2.1: the first estimand estimated stays planned with no question, whatever is looked at later', () => {
    const story = new Story().dataset().blank('t1', 2).set('t1', 2, { outcome, focus }).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    expect(estimandMarking(story.log, 't1')).toEqual(planned);
    story.estimand('t2', 5).run('t2', 'B', tenure, 6).lock('t2', 'B', 7);
    expect(estimandMarking(story.log, 't1')).toEqual(planned);
    expect(countLine(story.log)).toBe('2 estimands: 1 planned, 1 exploratory');
  });

  /** A project whose writes after the run reached the log all failed, so it reopens without the run (rule 6). */
  const losing = (story: Story, runId: string): Story => {
    const { runs, threads } = story.project;
    story.project = { ...story.project, runs: runs.filter((r) => r.id !== runId), threads: threads.map((t) => (t.lockedRunId === runId ? { ...t, lockedRunId: null } : t)) };
    return story;
  };
  const pick = (story: Story, threadId: string, dataset: string, minute: number) => story.apply(pickDataset(story.project, { threadId, dataset, now: at(minute) }));

  it('P2.1: a look counts on the dataset it was made on, though the estimand looked at has moved since', () => {
    const story = pick(losing(looked((s) => s.dataset(fresh, 1).blank('t2', 2)), 'A'), 't1', hash('e'), 5).set('t2', 6, all);
    expect(estimandMarking(story.log, 't2')).toEqual(afterT1);
    // Nothing has been looked at on the dataset it moved to.
    expect(estimandMarking(story.estimand('t3', 7, hash('e')).log, 't3')).toEqual(planned);
  });

  it('P2.1: changed after a look, an estimand is exploratory though the log holds an earlier run the project lost', () => {
    const lost = () => losing(looked((s) => s.dataset(fresh, 1).estimand('t2', 2).run('t2', 'B', tenure, 2)), 'B');
    expect(estimandMarking(lost().log, 't2')).toEqual(planned);
    expect(estimandMarking(lost().set('t2', 5, { text }).run('t2', 'C', tenure, 6).log, 't2')).toEqual(planned);
    for (const change of [{ focus }, { outcome: { column: 'wage' } }]) {
      expect(estimandMarking(lost().set('t2', 5, change).log, 't2')).toEqual(afterT1);
      expect(estimandMarking(lost().set('t2', 5, change).run('t2', 'C', tenure, 6).log, 't2')).toEqual(afterT1);
    }
    const back = pick(pick(lost(), 't2', hash('e'), 5), 't2', hash('a'), 6);
    expect(estimandMarking(back.log, 't2')).toEqual(afterT1);
  });

  it('P2.1: exploratory at its first estimate, an estimand stays so though the project lost that run and it moves', () => {
    const story = losing(looked((s) => s.dataset(fresh, 1)).estimand('t2', 5).run('t2', 'B', tenure, 6), 'B');
    expect(estimandMarking(pick(story, 't2', hash('e'), 7).run('t2', 'C', tenure, 8).log, 't2')).toEqual(afterT1);
  });

  it('P2.1: another’s look between its first estimate and its own look leaves an estimand planned', () => {
    const story = new Story().dataset().estimand('t1', 2).blank('t2', 2).set('t2', 2, { outcome, focus }).run('t2', 'B', tenure, 3);
    story.run('t1', 'A', educ, 4).lock('t1', 'A', 5).lock('t2', 'B', 6);
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('P2.1: planned at its first estimate, an estimand stays so when it is estimated again after another’s look', () => {
    const story = new Story().dataset().estimand('t1', 2).blank('t2', 2).set('t2', 2, { outcome, focus }).run('t2', 'B', tenure, 3);
    story.run('t1', 'A', educ, 4).lock('t1', 'A', 5).run('t2', 'C', female, 6);
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('P2.1: a look counts on the dataset picked before it, not the one its estimand was created on', () => {
    const story = pick(new Story().dataset().dataset(fresh, 1).estimand('t1', 2, hash('e')).blank('t2', 2), 't1', hash('a'), 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    expect(estimandMarking(story.set('t2', 5, all).log, 't2')).toEqual(afterT1);
  });

  it('P2.1: a question blank at a look on another dataset, and written before the first on its own, leaves an estimand planned', () => {
    const story = new Story().dataset().dataset(fresh, 1).estimand('t1', 2, hash('e')).estimand('t3', 2).blank('t2', 2).set('t2', 2, { outcome, focus });
    story.run('t1', 'A', educ, 3).lock('t1', 'A', 4).set('t2', 5, { text }).run('t3', 'C', female, 6).lock('t3', 'C', 7);
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('P2.1: names the first look on its own dataset, not an earlier one on another', () => {
    const story = new Story().dataset().dataset(fresh, 1).estimand('t1', 2, hash('e')).estimand('t3', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    story.run('t3', 'C', female, 5).lock('t3', 'C', 6).estimand('t2', 7);
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'exploratory', after: 't3' });
  });

  it('P2.1: its own look, on a run the project then lost, never counts as another’s', () => {
    const story = losing(new Story().dataset().estimand('t2', 2).run('t2', 'B', tenure, 3).lock('t2', 'B', 4), 'B').set('t2', 5, { focus });
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('P2.1: names the first estimand looked at on its dataset, whatever is written, changed or looked at later', () => {
    const second = (story: Story) => story.estimand('t3', 5).run('t3', 'C', female, 6).lock('t3', 'C', 7);
    const unwritten = second(looked((s) => s.blank('t2', 2).set('t2', 2, { outcome, focus })));
    expect(estimandMarking(unwritten.log, 't2')).toEqual(afterT1);
    expect(estimandMarking(unwritten.set('t2', 8, { text }).log, 't2')).toEqual(afterT1);
    const changed = second(looked((s) => s.estimand('t2', 2))).set('t2', 8, { focus });
    expect(estimandMarking(changed.log, 't2')).toEqual(afterT1);
    expect(estimandMarking(changed.set('t2', 9, { text: '' }).log, 't2')).toEqual(afterT1);
    expect(estimandMarking(changed.set('t2', 10, { text }).log, 't2')).toEqual(afterT1);
  });

  it('P2.1: its own look, and another’s after it was set, leave an estimand planned', () => {
    const story = looked((s) => s.estimand('t2', 2)).run('t2', 'B', tenure, 5).lock('t2', 'B', 6);
    for (const id of ['t1', 't2']) expect(estimandMarking(story.log, id)).toEqual(planned);
  });

  it('P2.1: moved after a look onto the dataset it was on, an estimand is exploratory though its variables carry over', () => {
    const story = new Story().dataset().dataset(fresh, 1).estimand('t1', 2).estimand('t2', 2, hash('e')).run('t1', 'A', educ, 3).lock('t1', 'A', 4);
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
    story.apply(pickDataset(story.project, { threadId: 't2', dataset: hash('a'), now: at(5) }));
    expect(estimandMarking(story.log, 't2')).toEqual(afterT1);
  });

  it('marks a question-first estimand exploratory once it picks the dataset another was looked at on', () => {
    const story = new Story().dataset().estimand('t1', 2).run('t1', 'A', educ, 3).lock('t1', 'A', 4).blank('t2', 5, null);
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'planned' });
    story.apply(pickDataset(story.project, { threadId: 't2', dataset: hash('a'), now: at(6) }));
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'exploratory', after: 't1' });
  });

  it('ignores looks on other datasets for a new estimand', () => {
    const story = new Story().dataset().dataset(fresh, 2).estimand('t1', 3).run('t1', 'A', educ, 4).lock('t1', 'A', 5);
    story.estimand('t2', 6, hash('e'));
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'planned' });
  });

  const copied = (dataset: Dataset) => {
    const story = new Story().dataset().dataset(dataset, 2).estimand('t1', 3).run('t1', 'A', educ, 4).lock('t1', 'A', 5);
    return story.apply(askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: dataset.meta.hash, rename: {}, now: at(6), newId: () => 'copied' }));
  };

  it('marks a copy onto data sharing over 10 percent of its rows with the source’s exploratory, and says the share', () => {
    expect(estimandMarking(copied(wage2).log, 't2')).toEqual({ kind: 'exploratory', overlap: { from: 't1', share: 0.94 } });
  });

  it('compares a copy with the dataset its source stood on when it was copied, wherever the source has moved since', () => {
    const story = new Story().dataset().dataset(wage2, 1).dataset(fresh, 1).estimand('t1', 2);
    story.apply(askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(3), newId: () => 'copied' }));
    pick(story, 't1', hash('e'), 4);
    expect(copiedFrom(story.log, 't2')).toEqual({ from: 't1', dataset: hash('a') });
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'exploratory', overlap: { from: 't1', share: 0.94 } });
  });

  it('compares a copy with the dataset its source had picked by then, not the one the source was created on', () => {
    const story = pick(new Story().dataset().dataset(wage2, 1).dataset(fresh, 1).estimand('t1', 2, hash('e')), 't1', hash('a'), 3);
    story.apply(askOnAnotherDataset(story.project, { from: 't1', threadId: 't2', dataset: hash('d'), rename: {}, now: at(4), newId: () => 'copied' }));
    expect(estimandMarking(story.log, 't2')).toEqual({ kind: 'exploratory', overlap: { from: 't1', share: 0.94 } });
  });

  it('judges a copy on the dataset it picks before its first estimate, not the one it was copied onto', () => {
    const story = pick(copied(wage2).dataset(fresh, 7), 't2', hash('e'), 8);
    expect(estimandMarking(story.log, 't2')).toEqual(planned);
  });

  it('counts a copy onto really new data as planned, even after the look that prompted it', () => {
    expect(estimandMarking(copied(fresh).log, 't2')).toEqual({ kind: 'planned' });
  });

  it('doesn’t guess when the rows couldn’t be compared, and says so for the report', () => {
    expect(estimandMarking(copied(uncomparable).log, 't2')).toEqual({ kind: 'planned', uncompared: { from: 't1' } });
  });

  it('reads the share of the copy’s own rows found in its source’s dataset, whichever was added first', () => {
    // A subset loaded first, then the full file: every row of the subset is in it, and the subset is a tenth of it.
    const subset: Dataset = { ...fresh, overlap: [] };
    const full: Dataset = { ...wage1, overlap: [{ with: hash('e'), share: 0.1, reverse: 1 }] };
    const story = new Story().dataset(subset, 1).dataset(full, 2).estimand('t1', 3, hash('a')).estimand('t2', 4, hash('e'));
    story.apply(askOnAnotherDataset(story.project, { from: 't1', threadId: 't3', dataset: hash('e'), rename: {}, now: at(5), newId: () => 'copied' }));
    story.apply(askOnAnotherDataset(story.project, { from: 't2', threadId: 't4', dataset: hash('a'), rename: {}, now: at(6), newId: () => 'copied' }));
    expect(estimandMarking(story.log, 't3')).toEqual({ kind: 'exploratory', overlap: { from: 't1', share: 1 } });
    expect(estimandMarking(story.log, 't4')).toEqual({ kind: 'planned' });
  });
});

describe('the report’s lines (5.10)', () => {
  it('counts the estimands, planned and exploratory', () => {
    const story = new Story().dataset().dataset(wage2, 2).estimand('t1', 3).estimand('t2', 4).run('t1', 'A', educ, 5).lock('t1', 'A', 6);
    story.estimand('t3', 7).estimand('t4', 8);
    story.apply(askOnAnotherDataset(story.project, { from: 't1', threadId: 't5', dataset: hash('d'), rename: {}, now: at(9), newId: () => 'copied' }));
    expect(countLine(story.log)).toBe('5 estimands: 2 planned, 3 exploratory');
    expect(countLine(new Story().dataset().estimand('t1', 2).log)).toBe('1 estimand: 1 planned, 0 exploratory');
  });

  it('sets the significant exploratory estimands of one question beside what chance alone gives', () => {
    const story = new Story().dataset().estimand('t0', 2).run('t0', 'A', educ, 3).lock('t0', 'A', 4);
    const subgroups = Array.from({ length: 12 }, (_, i) => `s${String(i)}`);
    subgroups.forEach((id, i) => story.estimand(id, 5 + i));
    const results = [
      { threadId: 't0', outcome: 'lwage', focus: 'educ', significant: true },
      ...subgroups.map((threadId, i) => ({ threadId, outcome: 'lwage', focus: 'educ', significant: i === 0 })),
      { threadId: 's0', outcome: 'wage', focus: 'tenure', significant: true },
    ];
    expect(chanceLines(story.log, results)).toEqual([
      { outcome: 'lwage', focus: 'educ', line: '1 of 12 significant; about 0.6 expected by chance' },
    ]);
  });

  it('leaves a result whose significance the data can’t give out of both numbers, and says nothing with fewer than two left', () => {
    const story = new Story().dataset().estimand('t0', 2).run('t0', 'A', educ, 3).lock('t0', 'A', 4);
    const ids = ['s0', 's1', 's2'];
    ids.forEach((id, i) => story.estimand(id, 5 + i));
    const lines = (verdicts: (boolean | null)[]) =>
      chanceLines(story.log, verdicts.map((significant, i) => ({ threadId: ids[i] ?? '', outcome: 'lwage', focus: 'educ', significant }))).map((c) => c.line);
    expect(lines([true, false, null])).toEqual(['1 of 2 significant; about 0.1 expected by chance']);
    expect(lines([true, null, null])).toEqual([]);
  });

  it('lists the Clean changes on the estimand’s dataset made after its first look', () => {
    const dropMissing = { id: 'b1', enabled: true, kind: 'dropMissing' as const, params: { columns: ['educ'] } };
    const filter = { id: 'b2', enabled: true, kind: 'filter' as const, params: { column: 'exper', op: '<' as const, value: 40 } };
    const story = new Story().dataset().estimand('t1', 2);
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [dropMissing], pipelineHash: hash('b'), now: at(3) }));
    story.run('t1', 'A', educ, 4).lock('t1', 'A', 5);
    story.apply(changeClean(story.project, { dataset: hash('a'), clean: [dropMissing, filter], pipelineHash: hash('9'), now: at(6) }));
    expect(sampleChanges(story.log, 't1')).toEqual([
      { type: 'sampleChange', at: at(6), dataset: hash('a'), pipelineHash: hash('9'), change: 'added', block: filter },
    ]);
    expect(sampleChanges(new Story().dataset().estimand('t1', 2).log, 't1')).toEqual([]);
  });
});
