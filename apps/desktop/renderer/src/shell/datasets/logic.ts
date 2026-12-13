// The Datasets steps' rules over the project, kept out of the components so they are tested on their own: which block
// a health finding offers, what each block did, which change rule 3 lists, and which pair Summary leads with.
import type { Cell, CleanBlock, ColumnKind, ColumnMeta, DatasetMeta, HealthReport, LogEntry, PipelineResult, Project } from '@ceteris/contracts';
import { builtFrom, columnName, frameLogs, variableName } from '@ceteris/project';
import { datasetLabel } from '../tree';

const NUMBER_KINDS: ColumnKind[] = ['numeric', 'log', 'binary'];

/** The types Data offers a column: the number kinds only for a column loaded as numbers (5.1). */
export function typeOptions(loadedKind: ColumnKind): ColumnKind[] {
  const other: ColumnKind[] = ['categorical', 'text', 'date'];
  return NUMBER_KINDS.includes(loadedKind) ? [...NUMBER_KINDS, ...other] : other;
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

export type Finding =
  | { kind: 'missing'; column: string; count: number; block: CleanBlock | null; handled: boolean }
  | { kind: 'code'; column: string; value: Cell; count: number; block: CleanBlock | null; handled: boolean }
  | { kind: 'duplicates'; count: number; block: CleanBlock | null; handled: boolean }
  | { kind: 'constant'; column: string };

/**
 * The health check's findings in the order 5.2 lists them, each with the block its one click adds to the end of the
 * pipeline, under the column's name there (after any Rename). handled: the pipeline already holds such a block.
 */
export function findings(report: HealthReport, clean: CleanBlock[], newId: () => string): Finding[] {
  const at = (column: string, index: number) => columnName(column, clean.slice(0, index));
  const end = (column: string) => columnName(column, clean);
  const has = (test: (block: CleanBlock, index: number) => boolean) => clean.some(test);
  return [
    ...report.missing.map(({ column, count }): Finding => ({
      kind: 'missing',
      column,
      count,
      handled: has((b, i) => b.kind === 'dropMissing' && b.params.columns.includes(at(column, i))),
      block: { id: newId(), enabled: true, kind: 'dropMissing', params: { columns: [end(column)] } },
    })),
    ...report.codes.map(({ column, value, count }): Finding => ({
      kind: 'code',
      column,
      value,
      count,
      handled: has((b, i) => b.kind === 'markMissing' && b.params.columns.includes(at(column, i)) && b.params.values.includes(value)),
      block: { id: newId(), enabled: true, kind: 'markMissing', params: { columns: [end(column)], values: [value] } },
    })),
    ...(report.duplicates > 0
      ? [{ kind: 'duplicates', count: report.duplicates, handled: has((b) => b.kind === 'dropDuplicates'), block: { id: newId(), enabled: true, kind: 'dropDuplicates', params: {} } } as Finding]
      : []),
    ...report.constant.map((column): Finding => ({ kind: 'constant', column })),
  ];
}

export type BlockEffect = PipelineResult['effects'][number];

/** Rows left after each block, from the effects of the enabled ones; null for a block that is off. */
export function rowsKept(rows: number, clean: CleanBlock[], effects: BlockEffect[]): (number | null)[] {
  let left = rows;
  return clean.map((block) => {
    if (!block.enabled) return null;
    left -= effects.find((e) => e.block === block.id)?.dropped ?? 0;
    return left;
  });
}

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
 * Whether the filter, placed after the dataset's first index blocks, cuts the sample on an estimand's outcome or on a
 * column the outcome is built from (a log of it, in Model or typed on Data), which needs the selection warning (5.2).
 */
export function filtersOutcome(project: Project, hash: string, block: CleanBlock, index: number): boolean {
  const dataset = project.datasets.find((d) => d.meta.hash === hash);
  if (block.kind !== 'filter' || !dataset) return false;
  const { clean, terms } = dataset;
  const column = dataset.meta.columns.find((c) => columnName(c.name, clean.slice(0, index)) === block.params.column);
  if (!column) return false;
  const reached = builtFrom(columnName(column.name, clean), terms, frameLogs(dataset, clean));
  return project.threads.some((t) => t.dataset === hash && t.estimand.outcome !== null && reached.has(variableName(t.estimand.outcome, clean, terms) ?? ''));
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
  dropDuplicates: 'Drop duplicates',
  rename: 'Rename',
};

const shown = (value: Cell) => (typeof value === 'string' ? `"${value}"` : String(value));

/** What the block's settings say, for its row: "wage < 20", "income = −99", "tenure → job_tenure". */
export function blockParams(block: CleanBlock): string {
  switch (block.kind) {
    case 'dropMissing':
      return block.params.columns.join(', ');
    case 'filter':
      return `${block.params.column} ${block.params.op === '==' ? '=' : block.params.op === '!=' ? '≠' : block.params.op} ${shown(block.params.value)}`;
    case 'markMissing':
      return `${block.params.columns.join(', ')} = ${block.params.values.map(shown).join(' or ')}`;
    case 'dropDuplicates':
      return 'exact repeats';
    case 'rename':
      return `${block.params.from} → ${block.params.to}`;
  }
}

/** A value as typed: a number when the column holds numbers and it reads as one, else the text itself. */
export const parseCell = (text: string, numbers: boolean): Cell => (numbers && text.trim() !== '' && Number.isFinite(Number(text)) ? Number(text) : text);
