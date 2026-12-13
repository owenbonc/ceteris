import type { CleanBlock, Dataset, LogEntry, Project, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { describe, expect, it } from 'vitest';
import { afterLook, filtersOutcome, findings, frameKinds, leadingPair, move, overlapLines, parseCell, rowsKept, typeOptions } from './logic';

const hash = (c: string) => c.repeat(64);
const dataset = (h: string, name: string, columns: string[], overlap: Dataset['overlap'] = []): Dataset => ({
  meta: { name, format: 'csv', rows: 10, hash: h, columns: columns.map((n) => ({ name: n, kind: 'numeric' })) },
  clean: [],
  terms: [],
  overlap,
  logHistory: [],
});
const thread = (id: string, data: string, outcome: string | null, focus: string | null): Thread => ({
  id,
  dataset: data,
  estimand: { text: 'q', outcome: outcome ? { column: outcome } : null, focus: focus ? { column: focus } : null, unit: null, reading: null, expected: null },
  smallSample: false,
  lockedRunId: null,
  reached: ['estimand'],
  lockLog: [],
  cards: [],
  robustness: [],
});
const project = (datasets: Dataset[], threads: Thread[] = []): Project => ({
  ...createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T00:00:00.000Z' }),
  datasets,
  threads,
});
const rename = (from: string, to: string): CleanBlock => ({ id: `r-${from}`, enabled: true, kind: 'rename', params: { from, to } });
let n = 0;
const newId = () => `b${String(++n)}`;

describe('Data', () => {
  it('offers the number kinds only for a column loaded as numbers', () => {
    expect(typeOptions('binary')).toEqual(['numeric', 'log', 'binary', 'categorical', 'text', 'date']);
    expect(typeOptions('text')).toEqual(['categorical', 'text', 'date']);
  });

  it('reports overlap both ways, and that rows could not be compared', () => {
    const wage1 = dataset(hash('a'), 'WAGE1', ['wage', 'educ', 'exper']);
    const wage2 = dataset(hash('b'), 'WAGE2', ['wage', 'educ', 'IQ'], [{ with: hash('a'), share: 0.94, reverse: null }]);
    const p = project([wage1, wage2]);
    expect(overlapLines(p, hash('b'))).toEqual([{ name: 'WAGE1', share: 0.94, shared: 2 }]);
    expect(overlapLines(p, hash('a'))).toEqual([{ name: 'WAGE2', share: null, shared: 2 }]);
  });
});

describe('Clean', () => {
  const report = {
    missing: [{ column: 'hours', count: 61 }],
    codes: [{ column: 'status', value: 'None', count: 40 }],
    duplicates: 14,
    constant: ['country'],
  };

  it('gives each finding its one-click block, and the constant column a note', () => {
    const found = findings(report, [], newId);
    expect(found.map((f) => f.kind)).toEqual(['missing', 'code', 'duplicates', 'constant']);
    expect(found[0]).toMatchObject({ handled: false, block: { kind: 'dropMissing', params: { columns: ['hours'] } } });
    expect(found[1]).toMatchObject({ block: { kind: 'markMissing', params: { columns: ['status'], values: ['None'] } } });
    expect(found[2]).toMatchObject({ block: { kind: 'dropDuplicates' } });
    expect(found[3]).toEqual({ kind: 'constant', column: 'country' });
  });

  it('names a renamed column by its new name, and ticks a finding its block handles', () => {
    const clean = [rename('hours', 'weekly_hours')];
    const [missing] = findings(report, clean, newId);
    expect(missing).toMatchObject({ handled: false, block: { params: { columns: ['weekly_hours'] } } });
    const handled = findings(report, [...clean, ...(missing && 'block' in missing && missing.block ? [missing.block] : [])], newId);
    expect(handled[0]).toMatchObject({ handled: true });
  });

  it('counts the rows left after each enabled block', () => {
    const blocks: CleanBlock[] = [
      { id: 'a', enabled: true, kind: 'dropDuplicates', params: {} },
      { id: 'b', enabled: false, kind: 'dropDuplicates', params: {} },
      { id: 'c', enabled: true, kind: 'dropMissing', params: { columns: ['x'] } },
    ];
    expect(rowsKept(100, blocks, [{ block: 'a', dropped: 14, changed: 0 }, { block: 'c', dropped: 6, changed: 0 }])).toEqual([86, null, 80]);
  });

  it('moves a block, and leaves the list when the move goes past an end', () => {
    expect(move(['a', 'b', 'c'], 2, 0)).toEqual(['c', 'a', 'b']);
    expect(move(['a', 'b', 'c'], 0, -1)).toEqual(['a', 'b', 'c']);
    expect(move(['a', 'b', 'c'], 2, 3)).toEqual(['a', 'b', 'c']);
  });

  it('knows a change comes after a look on this dataset only', () => {
    const p = project([dataset(hash('a'), 'A', ['y']), dataset(hash('b'), 'B', ['y'])], [thread('t1', hash('a'), 'y', 'x')]);
    const look: LogEntry = { type: 'look', at: '2026-12-13T00:00:00.000Z', runId: 'r', threadId: 't1' };
    expect(afterLook(p, [look], hash('a'))).toBe(true);
    expect(afterLook(p, [look], hash('b'))).toBe(false);
    expect(afterLook(p, [], hash('a'))).toBe(false);
  });

  it('warns of selection on a filter on the outcome, by its name at the filter', () => {
    const p = project([dataset(hash('a'), 'A', ['wage', 'educ'])], [thread('t1', hash('a'), 'wage', 'educ')]);
    const filter = (column: string): CleanBlock => ({ id: 'f', enabled: true, kind: 'filter', params: { column, op: '<', value: 20 } });
    expect(filtersOutcome(p, hash('a'), [filter('wage')], 0)).toBe(true);
    expect(filtersOutcome(p, hash('a'), [filter('educ')], 0)).toBe(false);
    expect(filtersOutcome(p, hash('a'), [rename('wage', 'pay'), filter('pay')], 1)).toBe(true);
  });

  it('reads a filter value as a number when it is one', () => {
    expect(parseCell('20')).toBe(20);
    expect(parseCell('-99')).toBe(-99);
    expect(parseCell('None')).toBe('None');
    expect(parseCell('')).toBe('');
  });
});

describe('Summary', () => {
  it('leads with the first estimand that names both its outcome and variable of interest, under their frame names', () => {
    const data = { ...dataset(hash('a'), 'A', ['lwage', 'educ']), clean: [rename('educ', 'school')] };
    const p = project([data], [thread('t0', hash('a'), 'lwage', null), thread('t1', hash('a'), 'lwage', 'educ')]);
    expect(leadingPair(p, hash('a'))).toEqual({ y: 'lwage', x: 'school' });
    expect(leadingPair(project([data]), hash('a'))).toBeNull();
  });

  it('keeps the type set on Data under a renamed name, and an inferred kind for a built term', () => {
    const kinds = frameKinds(
      [{ name: 'female', kind: 'categorical' }],
      [
        { name: 'woman', kind: 'binary' },
        { name: 'educ_sq', kind: 'numeric' },
      ],
      [rename('female', 'woman')],
    );
    expect(kinds).toEqual([
      { name: 'woman', kind: 'categorical' },
      { name: 'educ_sq', kind: 'numeric' },
    ]);
  });
});
