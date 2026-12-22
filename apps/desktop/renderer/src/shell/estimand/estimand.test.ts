import type { Dataset, Estimand, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, askOnAnotherDataset, createProject, editEstimand, newEstimand, pickDataset, type Change } from '@ceteris/project';
import { describe, expect, it } from 'vitest';
import { markingNote, parents } from './estimand';

const at = (minute: number) => `2026-12-13T14:${String(minute).padStart(2, '0')}:00.000Z`;
const dataset = (name: string, c: string, overlap: Dataset['overlap'] = [], columns = ['lwage', 'educ']): Dataset => ({
  meta: { name, format: 'csv', rows: 100, hash: c.repeat(64), columns: columns.map((n) => ({ name: n, kind: 'numeric' as const })) },
  clean: [],
  terms: [],
  overlap,
  recipeHistory: [],
});
const estimand: Estimand = { text: 'What is the effect of education on wages?', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(0) } };

/** Asked on a second dataset whose rows overlap the first's by share. */
function copied(share: number | null, columns?: string[]): { project: Project; log: LogEntry[] } {
  let project = createProject({ id: 'p', name: 'p', track: 'data-first', now: at(0) });
  const log: LogEntry[] = [];
  const apply = (change: Change) => {
    project = change.project;
    log.push(...change.entries);
  };
  apply(addDataset(project, { dataset: dataset('first.csv', 'a'), now: at(1) }));
  apply(addDataset(project, { dataset: dataset('second.csv', 'b', [{ with: 'a'.repeat(64), share, reverse: share }], columns), now: at(2) }));
  apply(newEstimand(project, { threadId: 't1', text: estimand.text, dataset: 'a'.repeat(64), now: at(3) }));
  apply(editEstimand(project, { threadId: 't1', estimand, now: at(3) }));
  apply(askOnAnotherDataset(project, { from: 't1', threadId: 't2', dataset: 'b'.repeat(64), rename: {}, now: at(4), newId: () => 'copied' }));
  return { project, log };
}
const note = ({ project, log }: { project: Project; log: LogEntry[] }, threadId = 't2') => {
  const thread = project.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error('missing');
  return markingNote(project, log, thread);
};

describe('the planned-or-exploratory note', () => {
  it('P2.1: says an estimand set before any look on its dataset counts as planned, and what a blank one needs to', () => {
    const { project, log } = copied(0);
    expect(note({ project, log }, 't1')).toEqual({
      exploratory: false,
      icon: 'check',
      text: 'This estimand counts as planned: its question, outcome and variable of interest were set before the result of any other estimand on first.csv was seen.',
    });
    const blank = newEstimand(project, { threadId: 't3', text: estimand.text, dataset: 'a'.repeat(64), now: at(5) });
    expect(note({ project: blank.project, log: [...log, ...blank.entries] }, 't3')).toEqual({
      exploratory: false,
      icon: 'check',
      text: 'This estimand counts as planned if you set its question, outcome and variable of interest before you see the result of another estimand on first.csv.',
    });
    const waiting = newEstimand(project, { threadId: 't4', text: estimand.text, dataset: null, now: at(5) });
    expect(note({ project: waiting.project, log: [...log, ...waiting.entries] }, 't4')).toBeNull();
  });

  it('says a copy onto new data counts as planned, and what matched by name', () => {
    expect(note(copied(0))).toEqual({
      exploratory: false,
      icon: 'copy',
      text: 'Copied from “What is the effect of education on wages?” on first.csv. second.csv shares 0.00% of its rows with first.csv, so this estimand counts as planned. lwage and educ matched by name.',
    });
  });

  it('says a copy onto data sharing more than 10 percent of its rows is exploratory, and why', () => {
    expect(note(copied(0.94))).toMatchObject({ exploratory: true, text: expect.stringContaining('shares 94.00% of its rows with first.csv, more than 10 percent') as unknown });
  });

  it('names the dataset the copy came from, wherever its source has moved since', () => {
    const { project, log } = copied(0.94);
    const added = addDataset(project, { dataset: dataset('third.csv', 'c'), now: at(5) });
    const moved = pickDataset(added.project, { threadId: 't1', dataset: 'c'.repeat(64), now: at(6) });
    expect(note({ project: moved.project, log: [...log, ...added.entries, ...moved.entries] })?.text).toContain('of its rows with first.csv');
  });

  it('says rows that couldn’t be compared leave the copy planned', () => {
    expect(note(copied(null))?.text).toContain("Their rows couldn't be compared, so this estimand counts as planned");
  });

  it('asks for a variable the new dataset lacks', () => {
    expect(note(copied(0, ['lwage']))?.text).toContain('lwage matched by name. second.csv has no educ: pick it below.');
  });
});

describe('which releasable columns a release of their own shows (5.4)', () => {
  it('ticks a column its release shows, names the parent of one hidden with it, and pairs a nested rename pair', async () => {
    // status nests in female, singmale is status's dummy; a and b are nested renames of each other.
    const after: Record<string, string[]> = { status: ['a', 'b'], singmale: ['singmale', 'status', 'a', 'b'], a: ['a', 'b', 'status', 'singmale'], b: ['a', 'b', 'status', 'singmale'] };
    const found = await parents(['status', 'singmale', 'a', 'b'], (column) => Promise.resolve(new Set(after[column])));
    expect([...found]).toEqual([
      ['status', null],
      ['singmale', 'status'],
      ['a', 'b'],
      ['b', 'a'],
    ]);
  });
});
