import type { LogEntry, Project } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { at, Story } from './fixtures.test-util';
import { applied, reopened } from './replay';

const story = () => new Story().dataset().estimand('t1', 2).estimand('t2', 2).run('t1', 'A', ['educ'], 3).run('t1', 'B', ['educ', 'exper'], 4).run('t2', 'C', ['educ'], 5);
const { project, log } = story();
const thread = (p: Project, id = 't1') => p.threads.find((t) => t.id === id);
const lock = (runId: string, minute: number): LogEntry => ({ type: 'lock', at: at(minute), threadId: 't1', runId, openCards: [] });
const unlock = (runId: string, minute: number): LogEntry => ({ type: 'unlock', at: at(minute), threadId: 't1', runId });
const row = (runId: string, standard?: true): LogEntry => ({ type: 'robustness', at: at(7), threadId: 't1', runId, lockedRunId: 'A', ...(standard && { standard }) });

describe('what an entry does to the project', () => {
  it('a lock: the model, its line in the lock log with the cards left open and the reason, and Result and Robustness (4.2, rule 2)', () => {
    const next = applied(project, { ...lock('A', 6), openCards: ['mlr4'], reason: 'theory' } as LogEntry);
    expect(thread(next)).toEqual({ ...thread(project), lockedRunId: 'A', lockLog: [{ at: at(6), runId: 'A', openCards: ['mlr4'], reason: 'theory' }], reached: ['estimand', 'result', 'robustness'] });
    expect([thread(next, 't2'), next.runs]).toEqual([thread(project, 't2'), project.runs]);
  });

  it('an unlock: no model, and its line in the lock log; the steps stay reached (rule 2)', () => {
    const locked = applied(project, lock('A', 6));
    expect(thread(applied(locked, unlock('A', 7)))).toEqual({ ...thread(locked), lockedRunId: null, lockLog: [{ at: at(6), runId: 'A', openCards: [] }, { at: at(7), runId: null, openCards: [] }] });
  });

  it('a row: under the model it was added to, once, the user’s or the app’s by its last entry; none for a run the project lost (5.8)', () => {
    const rows = (...entries: LogEntry[]) => thread(entries.reduce(applied, project))?.robustness;
    expect(rows(row('B', true), row('C'))).toEqual({ A: [{ runId: 'B', standard: true }, { runId: 'C' }] });
    expect(rows(row('B', true), row('C'), row('B'))).toEqual({ A: [{ runId: 'B' }, { runId: 'C' }] });
    expect(rows(row('lost'))).toEqual({});
  });

  it('a look: the run’s first one only (rule 6)', () => {
    const look = (minute: number): LogEntry => ({ type: 'look', at: at(minute), threadId: 't1', runId: 'A' });
    expect([look(6), look(9)].reduce(applied, project).runs.map((r) => r.lookedAt)).toEqual([at(6), undefined, undefined]);
  });

  it('a run: the panel it was last asked for under (P2.2), and the small-sample rule its estimate switched on for its estimand (rule 10)', () => {
    const run = log.find((e) => e.type === 'run' && e.runId === 'A') as Extract<LogEntry, { type: 'run' }>;
    const panel = { unit: 'married', time: null };
    const next = applied(project, { ...run, panel, smallSample: true });
    expect(next.runs).toEqual(project.runs.map((r) => (r.id === 'A' ? { ...r, panel } : r)));
    expect(next.threads.map((t) => t.smallSample)).toEqual([true, false]);
    expect(applied(next, run)).toEqual({ ...project, threads: next.threads });
  });

  it('nothing, for an entry that records only what happened', () => {
    for (const entry of log.filter((e) => e.type !== 'run')) expect(applied(project, entry)).toBe(project);
  });
});

describe('a project reopened from its log', () => {
  it('has no lock when the last is on a run the project lost, not the one before it (rule 2)', () => {
    const next = thread(reopened(project, [...log, lock('A', 6), unlock('A', 7), lock('lost', 8)]));
    expect(next).toEqual({ ...thread(project), lockLog: [{ at: at(6), runId: 'A', openCards: [] }, { at: at(7), runId: null, openCards: [] }, { at: at(8), runId: 'lost', openCards: [] }] });
    expect(thread(reopened(project, [...log, lock('A', 6), lock('lost', 8)]))?.lockedRunId).toBeNull();
  });

  it('gains Result and Robustness only under a lock still in force (4.2)', () => {
    const reached = (...entries: LogEntry[]) => thread(reopened(project, [...log, ...entries]))?.reached;
    expect(reached(lock('A', 6))).toEqual(['estimand', 'result', 'robustness']);
    expect(reached(lock('A', 6), unlock('A', 7))).toEqual(['estimand']);
    expect(reached(lock('A', 6), unlock('A', 7), lock('B', 8))).toEqual(['estimand', 'result', 'robustness']);
  });

  it('takes the lock, the lock log and the rows from the log alone, and keeps the small-sample rule the project has (rules 2, 10)', () => {
    const saved = [lock('B', 6), row('B')].reduce(applied, { ...project, threads: project.threads.map((t) => ({ ...t, smallSample: true })) });
    expect(thread(reopened(saved, log))).toEqual({ ...thread(saved), lockedRunId: null, lockLog: [], robustness: {} });
  });
});
