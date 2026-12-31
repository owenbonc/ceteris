import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, Dataset, LogEntry, Project, TermRecipe, Thread } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { describe, expect, it } from 'vitest';
import { article, afterLook, blockWords, filtersOutcome, findingKey, findings, frameKinds, leadingPair, move, overlapLines, parseCell, typeOptions } from './logic';

const hash = (c: string) => c.repeat(64);
const dataset = (h: string, name: string, columns: string[], overlap: Dataset['overlap'] = []): Dataset => ({
  meta: { name, format: 'csv', rows: 10, hash: h, reading: READING, columns: columns.map((n) => ({ name: n, kind: 'numeric' })) },
  clean: [],
  terms: [],
  overlap,
  recipeHistory: [],
  panel: null,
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
  robustness: {},
  released: [],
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
  it('offers the number kinds only for a column that holds numbers, as loaded or after Clean', () => {
    expect(typeOptions('binary')).toEqual(['numeric', 'log', 'binary', 'categorical', 'text', 'date']);
    expect(typeOptions('text')).toEqual(['categorical', 'text', 'date']);
    expect(typeOptions('text', 'numeric')).toEqual(typeOptions('numeric'));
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
  it.each([
    ['==', '='],
    ['!=', '≠'],
    ['<', '<'],
    ['<=', '≤'],
    ['>', '>'],
    ['>=', '≥'],
  ] as const)('a filter’s line writes %s as the editor does, %s', (op, sign) => {
    expect(blockWords({ id: 'f', enabled: true, kind: 'filter', params: { column: 'educ', op, value: 12 } })).toEqual([{ name: 'educ' }, ` ${sign} 12`]);
  });

  const rows = (count: number, handled = false) => ({ count, rows: [0, 1], handled });
  const report = {
    missing: [{ column: 'hours', ...rows(61) }],
    codes: [{ column: 'status', value: 'None', nearest: null, ...rows(40, true) }],
    duplicates: rows(14),
    constant: ['country'],
    created: [{ column: 'income', ...rows(6) }],
    repeats: rows(0),
  };

  it('gives each finding its one-click block under the column’s name at the end of the pipeline, and the constant column a note', () => {
    const found = findings(report, { clean: [rename('hours', 'weekly_hours'), rename('income', 'pay')], panel: null }, newId);
    expect(found.map((f) => f.kind)).toEqual(['missing', 'created', 'code', 'duplicates', 'constant']);
    expect(found[0]).toMatchObject({ count: 61, rows: [0, 1], handled: false, block: { kind: 'dropMissing', params: { columns: ['weekly_hours'] } } });
    expect(found[1]).toMatchObject({ column: 'income', block: { kind: 'dropMissing', params: { columns: ['pay'] } } });
    expect(found[2]).toMatchObject({ handled: true, block: { kind: 'markMissing', params: { columns: ['status'], values: ['None'] } } });
    expect(found[3]).toMatchObject({ count: 14, block: { kind: 'dropDuplicates' } });
    expect(found[4]).toEqual({ kind: 'constant', column: 'country' });
    expect(found.map(findingKey)).toEqual(['missing:hours', 'created:income', 'code:status:None', 'duplicates', 'constant:country']);
  });

  it('lists no duplicates finding when no row repeats', () => {
    expect(findings({ ...report, duplicates: rows(0) }, { clean: [], panel: null }, newId).map((f) => f.kind)).not.toContain('duplicates');
  });

  it('lists the rows that repeat a unit and period of the declared panel, with no block to add', () => {
    const repeated = { ...report, repeats: rows(12) };
    const [found] = findings(repeated, { clean: [], panel: { unit: 'nr', time: 'year' } }, newId).filter((f) => f.kind === 'repeats');
    expect(found).toEqual({ kind: 'repeats', unit: 'nr', time: 'year', ...rows(12) });
    expect(findings(report, { clean: [], panel: { unit: 'nr', time: 'year' } }, newId).map((f) => f.kind)).not.toContain('repeats');
  });

  it.each([['nr', 'an'], ['year', 'a'], ['id', 'an'], ['firm', 'a'], ['city', 'a'], ['bcd', 'a'], ['unit', 'a'], ['user', 'a'], ['us_state', 'a'], ['union', 'a'], ['uncle', 'an'], ['usher', 'an'], ['uninsured', 'an'], ['unimportant', 'an'], ['hours', 'an'], ['uid', 'a'], ['uk_firm', 'a']])('writes %s after "%s"', (name, word) => {
    expect(article(name)).toBe(word);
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

  const filter = (column: string): CleanBlock => ({ id: 'f', enabled: true, kind: 'filter', params: { column, op: '<', value: 20 } });

  it('warns of selection on a filter on the outcome, by its name where the filter sits', () => {
    const p = project([{ ...dataset(hash('a'), 'A', ['wage', 'educ']), clean: [rename('wage', 'pay')] }], [thread('t1', hash('a'), 'wage', 'educ')]);
    expect(filtersOutcome(p, hash('a'), filter('wage'), 0)).toBe(true);
    expect(filtersOutcome(p, hash('a'), filter('pay'), 1)).toBe(true);
    expect(filtersOutcome(p, hash('a'), filter('educ'), 1)).toBe(false);
    expect(filtersOutcome(p, hash('a'), filter('pay'), 0)).toBe(false);
  });

  it('warns of selection on a filter on a column the outcome is built from: a log built in Model or a column typed log', () => {
    const logWage: TermRecipe = { id: 'lw', name: 'log_wage', kind: 'log', inputs: ['pay'], params: { dropNonPositive: false } };
    const data: Dataset = { ...dataset(hash('a'), 'A', ['wage', 'lwage', 'educ']), clean: [rename('wage', 'pay')], terms: [logWage] };
    const built = project([data], [{ ...thread('t1', hash('a'), null, 'educ'), estimand: { ...thread('t1', hash('a'), null, 'educ').estimand, outcome: { term: 'lw' } } }]);
    expect(filtersOutcome(built, hash('a'), filter('wage'), 0)).toBe(true);
    expect(filtersOutcome(built, hash('a'), filter('educ'), 1)).toBe(false);
    const typed = { ...data, terms: [], meta: { ...data.meta, columns: [{ name: 'wage', kind: 'numeric' as const }, { name: 'lwage', kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } }, { name: 'educ', kind: 'numeric' as const }] } };
    expect(filtersOutcome(project([typed], [thread('t1', hash('a'), 'lwage', 'educ')]), hash('a'), filter('pay'), 1)).toBe(true);
  });

  it('warns of selection on a filter on a column built from the outcome: a loaded log of the outcome', () => {
    const columns: Dataset['meta']['columns'] = [{ name: 'wage', kind: 'numeric' }, { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } }, { name: 'educ', kind: 'numeric' }];
    const data: Dataset = { ...dataset(hash('a'), 'A', []), meta: { ...dataset(hash('a'), 'A', []).meta, columns } };
    const p = project([data], [thread('t1', hash('a'), 'wage', 'educ')]);
    expect(filtersOutcome(p, hash('a'), filter('lwage'), 0)).toBe(true);
    expect(filtersOutcome(p, hash('a'), filter('educ'), 0)).toBe(false);
  });

  it('reads a value as a number only for a column of numbers', () => {
    expect(parseCell('20', true)).toBe(20);
    expect(parseCell('-99', true)).toBe(-99);
    expect(parseCell('−99', true)).toBe(-99);
    expect(parseCell('−1.5', true)).toBe(-1.5);
    expect(parseCell('−99', false)).toBe('−99');
    expect(parseCell('01', false)).toBe('01');
    expect(parseCell('None', true)).toBe('None');
    expect(parseCell('', true)).toBe('');
    expect(parseCell('9007199254740991', true)).toBe(9007199254740991);
    expect(parseCell('9007199254740993', true)).toBe('9007199254740993');
    expect(parseCell('−9007199254740993', true)).toBe('-9007199254740993');
    expect(parseCell('1e300', true)).toBe(1e300);
  });
});

describe('Summary', () => {
  it('leads with the first estimand that names both its outcome and variable of interest, under their frame names', () => {
    const data = { ...dataset(hash('a'), 'A', ['lwage', 'educ']), clean: [rename('educ', 'school')] };
    const p = project([data], [thread('t0', hash('a'), 'lwage', null), thread('t1', hash('a'), 'lwage', 'educ')]);
    expect(leadingPair(p, hash('a'))).toEqual({ y: 'lwage', x: 'school' });
    expect(leadingPair(project([data]), hash('a'))).toBeNull();
    const categorical = { ...data, meta: { ...data.meta, columns: data.meta.columns.map((c) => (c.name === 'lwage' ? { name: c.name, kind: 'categorical' as const } : c)) } };
    expect(leadingPair(project([categorical], [thread('t1', hash('a'), 'lwage', 'educ')]), hash('a'))).toBeNull();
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
