// The Datasets steps' rules over the project, kept out of the components so they are tested on their own: which block
// a health finding offers, what each block did, which change rule 3 lists, and which pair Summary leads with.
import type { Cell, CleanBlock, ColumnKind, ColumnMeta, Dataset, DatasetMeta, HealthReport, LogEntry, PanelShape, PipelineResult, Project } from '@ceteris/contracts';
import { builtFrom, columnName, datasetColumns, variableName } from '@ceteris/project';
import { formatCount } from '../../ui/format';
import type { Words } from '../../ui/name';
import { datasetLabel } from '../tree';

const NUMBER_KINDS: ColumnKind[] = ['numeric', 'log', 'binary'];

/** The types Data offers a column: the number kinds only for one that holds numbers, as loaded or after Clean (5.1). */
export function typeOptions(...held: ColumnKind[]): ColumnKind[] {
  const other: ColumnKind[] = ['categorical', 'text', 'date'];
  return held.some(isNumberKind) ? [...NUMBER_KINDS, ...other] : other;
}

export const isNumberKind = (kind: ColumnKind) => NUMBER_KINDS.includes(kind);

/** Larger than the target size (5.1: about 100,000 rows by 50 columns), so each step may be slow. */
export const pastTarget = (meta: Pick<DatasetMeta, 'rows' | 'columns'>) => meta.rows > 100_000 || meta.columns.length > 50;

export type OverlapLine = { name: string; share: number | null; shared: number };

/**
 * How this dataset's rows compare with each other dataset in the project (5.4): its own comparisons made when it was
 * added, and the comparisons each later dataset made with it. shared: the columns they have in common.
 */
export function overlapLines(project: Project, hash: string): OverlapLine[] {
  const self = project.datasets.find((d) => d.meta.hash === hash);
  if (!self) return [];
  const names = new Set(self.meta.columns.map((c) => c.name));
  const line = (other: DatasetMeta, share: number | null): OverlapLine => ({
    name: datasetLabel(other),
    share,
    shared: other.columns.filter((c) => names.has(c.name)).length,
  });
  const lines: OverlapLine[] = [];
  for (const other of project.datasets) {
    if (other.meta.hash === hash) continue;
    const own = self.overlap.find((o) => o.with === other.meta.hash);
    const theirs = other.overlap.find((o) => o.with === hash);
    if (own) lines.push(line(other.meta, own.share));
    else if (theirs) lines.push(line(other.meta, theirs.reverse));
  }
  return lines;
}

export const counted = (n: number, thing: string) => `${formatCount(n)} ${thing}${n === 1 ? '' : 's'}`;

/** The article a column's name takes as it is said aloud: a year, an id, a unit, an nr (one with no vowel is spelled out). */
export function article(name: string): 'a' | 'an' {
  const vowel = /[aeiouy]/i.test(name) ? /^(?!uni(?!n|m)|use|us_|uk|uid)[aeiou]|^hour/i : /^[fhlmnrsx]/i;
  return vowel.test(name) ? 'an' : 'a';
}

type Rows = { count: number; rows: number[]; handled: boolean };

/** A health finding (5.2) and the block its one click adds; handled is the engine's: an enabled block does it. */
export type Finding =
  | ({ kind: 'missing'; column: string; block: CleanBlock } & Rows)
  | ({ kind: 'created'; column: string; block: CleanBlock } & Rows)
  | ({ kind: 'code'; column: string; value: Cell; nearest: number | null; block: CleanBlock } & Rows)
  | ({ kind: 'duplicates'; block: CleanBlock } & Rows)
  | ({ kind: 'repeats'; unit: string; time: string } & Rows)
  | { kind: 'constant'; column: string };

/**
 * The health check's findings in the order 5.2 lists them, the missing values the pipeline creates beside those as
 * loaded, each with the block its one click adds to the end of the pipeline under the column's name there.
 */
export function findings(report: HealthReport, { clean, panel }: Pick<Dataset, 'clean' | 'panel'>, newId: () => string): Finding[] {
  const drop = (column: string): CleanBlock => ({ id: newId(), enabled: true, kind: 'dropMissing', params: { columns: [columnName(column, clean)] } });
  return [
    ...report.missing.map((f): Finding => ({ kind: 'missing', ...f, block: drop(f.column) })),
    ...report.created.map((f): Finding => ({ kind: 'created', ...f, block: drop(f.column) })),
    ...report.codes.map(
      (f): Finding => ({ kind: 'code', ...f, block: { id: newId(), enabled: true, kind: 'markMissing', params: { columns: [columnName(f.column, clean)], values: [f.value] } } }),
    ),
    ...(report.duplicates.count > 0 ? [{ kind: 'duplicates', ...report.duplicates, block: { id: newId(), enabled: true, kind: 'dropDuplicates', params: {} } } as Finding] : []),
    // Which row to keep is the user's call, so it offers no block (P2.2).
    ...(panel?.time && report.repeats.count > 0 ? [{ kind: 'repeats', unit: panel.unit, time: panel.time, ...report.repeats } as Finding] : []),
    ...report.constant.map((column): Finding => ({ kind: 'constant', column })),
  ];
}

/** The key of the rows that repeat a unit and period, which Data's link opens. */
export const REPEATS = 'repeats';

/** A finding's name, the same each time the check runs, so the one selected stays selected. */
export const findingKey = (finding: Finding): string =>
  finding.kind === 'duplicates' ? 'duplicates' : finding.kind === 'repeats' ? REPEATS : finding.kind === 'code' ? `code:${finding.column}:${String(finding.value)}` : `${finding.kind}:${finding.column}`;

export type BlockEffect = PipelineResult['effects'][number];

/** The pipeline with the block at from moved to to. */
export function move<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  if (item === undefined || to < 0 || to > list.length - 1) return list;
  next.splice(to, 0, item);
  return next;
}

/** Whether an estimand on the dataset has been looked at, so a Clean change is listed as a sample change (rule 3). */
export function afterLook(project: Project, log: LogEntry[], hash: string): boolean {
  const threads = new Set(project.threads.filter((t) => t.dataset === hash).map((t) => t.id));
  return log.some((entry) => entry.type === 'look' && threads.has(entry.threadId));
}

/**
 * Whether the filter, placed after the dataset's first index blocks, cuts the sample on an estimand's outcome, on a
 * column the outcome is built from, or on one built from the outcome (a log or any recipe, built in Model or loaded, 5.1): each needs the
 * selection warning (5.2).
 */
export function filtersOutcome(project: Project, hash: string, block: CleanBlock, index: number): boolean {
  const dataset = project.datasets.find((d) => d.meta.hash === hash);
  if (block.kind !== 'filter' || !dataset) return false;
  const { clean, terms } = dataset;
  const column = dataset.meta.columns.find((c) => columnName(c.name, clean.slice(0, index)) === block.params.column);
  if (!column) return false;
  const built = datasetColumns(dataset, clean);
  const filtered = columnName(column.name, clean);
  const reached = builtFrom(filtered, terms, built);
  return project.threads.some((t) => {
    const outcome = t.dataset === hash && t.estimand.outcome !== null ? variableName(t.estimand.outcome, clean, terms) : null;
    return outcome !== null && (reached.has(outcome) || builtFrom(outcome, terms, built).has(filtered));
  });
}

/** The outcome and the variable of interest of the first estimand on the dataset that names both, as named in the frame (5.3). */
export function leadingPair(project: Project, hash: string): { y: string; x: string } | null {
  const dataset = project.datasets.find((d) => d.meta.hash === hash);
  if (!dataset) return null;
  for (const thread of project.threads) {
    const { outcome, focus } = thread.estimand;
    if (thread.dataset !== hash || !outcome || !focus) continue;
    const y = variableName(outcome, dataset.clean, dataset.terms);
    const x = variableName(focus, dataset.clean, dataset.terms);
    if (y && x) return { y, x };
  }
  return null;
}

/**
 * Each column of the built frame with the kind the project gives it: a loaded column keeps the type set on Data under
 * its renamed name; a built term takes the kind the engine inferred.
 */
export function frameKinds(columns: ColumnMeta[], built: ColumnMeta[], clean: CleanBlock[]): { name: string; kind: ColumnKind }[] {
  const typed = new Map(columns.map((c) => [columnName(c.name, clean), c.kind]));
  return built.map((c) => ({ name: c.name, kind: typed.get(c.name) ?? c.kind }));
}

/** Each kind of block in a few words, as its row in the pipeline names it. */
export const KIND_NAMES: Record<CleanBlock['kind'], string> = {
  dropMissing: 'Drop missing',
  filter: 'Filter',
  markMissing: 'Mark as missing',
  readNumber: 'Read as number',
  dropDuplicates: 'Drop duplicates',
  rename: 'Rename',
};

/** A cell as the block's line, its chip and a finding write it: text in quotes, a number with a minus sign (U+2212). */
export const shown = (value: Cell) => (typeof value === 'string' ? `“${value}”` : String(value).replace(/^-/, '−'));

type Op = Extract<CleanBlock, { kind: 'filter' }>['params']['op'];
export const OP_SIGNS: Record<Op, string> = { '==': '=', '!=': '≠', '<': '<', '<=': '≤', '>': '>', '>=': '≥' };

type NumberStyle = Extract<CleanBlock, { kind: 'readNumber' }>['params'];
const SEPARATORS: Record<NonNullable<NumberStyle['thousands']>, string> = { ',': 'commas', '.': 'points', ' ': 'spaces', "'": 'apostrophes' };

export const numberStyle = ({ decimal, thousands, currency, percent }: NumberStyle): string =>
  [
    `decimal ${decimal === ',' ? 'comma' : 'point'}`,
    ...(thousands === null ? [] : [`${SEPARATORS[thousands]} for thousands`]),
    ...(currency ? ['currency sign stripped'] : []),
    ...(percent ? ['% stripped'] : []),
  ].join(', ');

/** The columns Data suggests Read as number for, as loaded, less those a block already names (5.1). */
export const numbersToRead = ({ meta, clean }: Pick<Dataset, 'meta' | 'clean'>): string[] =>
  meta.reading.suggested.filter((name) => !clean.some((block, i) => block.kind === 'readNumber' && block.params.columns.includes(columnName(name, clean.slice(0, i)))));

/** What the block's settings say, for its row: "wage < 20", "income = −99", "tenure → job_tenure". */
export function blockWords(block: CleanBlock): Words {
  const names = (columns: string[]) => columns.flatMap((name, i) => (i === 0 ? [{ name }] : [', ', { name }]));
  switch (block.kind) {
    case 'dropMissing':
      return names(block.params.columns);
    case 'filter':
      return [{ name: block.params.column }, ` ${OP_SIGNS[block.params.op]} ${shown(block.params.value)}`];
    case 'markMissing':
      return [...names(block.params.columns), ` = ${block.params.values.map(shown).join(' or ')}`];
    case 'readNumber':
      return [...names(block.params.columns), `, ${numberStyle(block.params)}`];
    case 'dropDuplicates':
      return ['exact repeats'];
    case 'rename':
      return [{ name: block.params.from }, ' → ', { name: block.params.to }];
  }
}

/** A value as typed: a number when the column holds numbers and it reads as one, else the text itself, as is a whole number too long for a number here. */
export function parseCell(text: string, numbers: boolean): Cell {
  // A minus sign (U+2212), as this app writes one and a paste brings it, reads as the hyphen-minus a number takes.
  const plain = text.trim().replace(/^\u2212/, '-');
  if (numbers && /^-?\d+$/.test(plain) && !Number.isSafeInteger(Number(plain))) return plain;
  return numbers && plain !== '' && Number.isFinite(Number(plain)) ? Number(plain) : text;
}

/** "545 units · 8 periods · balanced"; nothing is said of balance while rows repeat a unit and period. */
export function shapeWords({ units, periods }: PanelShape): string {
  const balance = periods && periods.repeats.count === 0 && (periods.balanced ? 'balanced' : 'unbalanced');
  return [counted(units, 'unit'), periods && counted(periods.count, 'period'), balance].filter(Boolean).join(' · ');
}
