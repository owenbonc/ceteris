// The report's lines in words (5.10): the log-derived label and marking, tests, Clean blocks and each run's part.
import type { CleanBlock, Estimand, Project, Run, TestRequest, Thread } from '@ceteris/contracts';
import { estimatorName, lastLock, runName, unitOf, type EstimandMarking, type ModelLabel } from '@ceteris/project';
import { dateAndTime, formatCount, formatPercent } from '../../ui/format';
import { numberStyle } from '../datasets/logic';
import { equationLine, questionOf } from '../../workflows/regression/shared';

const DIAGNOSTIC_NAMES = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White', jarqueBera: 'Jarque-Bera', hausman: 'Hausman', overid: 'Overidentification', endogeneity: 'Endogeneity' };

/** A model as a reader who has never seen the app knows it: its equation, estimator, unit and how many rows it leaves out. */
export function modelLine({ spec, panel }: Pick<Run, 'spec' | 'panel'>): string {
  const [unit, left] = [unitOf(spec), spec.excludeRows?.length ?? 0];
  return `${equationLine(spec)} · ${estimatorName(spec.estimator.kind, panel !== null)}${unit === null ? '' : ` by ${unit}`}${left > 0 ? `, ${formatCount(left)} ${left === 1 ? 'row' : 'rows'} left out` : ''}`;
}

/** Each model's heading, by its run's id: what it is, then what changed in it where another model reads the same. */
export function headingsOf(project: Project, runs: Run[]): Map<string, string> {
  const headings = new Map(runs.map((run) => [run.id, modelLine(run)]));
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const line of headings.values()) {
    if (seen.has(line)) repeated.add(line);
    seen.add(line);
  }
  for (const run of runs) {
    const line = headings.get(run.id);
    if (run.parentId && line && repeated.has(line)) headings.set(run.id, `${line} · ${runName(project, run)}`);
  }
  return headings;
}

/** A test as the report's list of models names it. */
export function testName(test: TestRequest): string {
  if (test.kind in DIAGNOSTIC_NAMES) return DIAGNOSTIC_NAMES[test.kind as keyof typeof DIAGNOSTIC_NAMES];
  if (test.kind === 'joint') return `joint: ${test.terms.join(', ')}`;
  if (test.kind === 'nested') return `difference from ${equationLine(test.against.spec)}`;
  return questionOf(test);
}

export const SIGNS: Record<NonNullable<Estimand['expected']>['sign'], string> = { '+': 'positive', '-': 'negative', '0': 'none', '?': 'unsure' };

export function labelLine(label: ModelLabel): string {
  return label.kind === 'pre-specified' ? 'Pre-specified' : `Chosen after looking at ${String(label.looked)} of ${String(label.of)} models`;
}

/** question: an estimand's question, by its id. */
export function markingLine(marking: EstimandMarking, question: (threadId: string) => string): string {
  if (marking.kind === 'exploratory')
    return 'after' in marking
      ? `Exploratory: set after seeing the result of “${question(marking.after)}”`
      : `Exploratory: copied from “${question(marking.overlap.from)}” and asked on data that shares ${formatPercent(marking.overlap.share)} of its rows with the data it came from`;
  return 'uncompared' in marking ? `Planned: copied from “${question(marking.uncompared.from)}”, and its rows couldn’t be compared with the data it came from` : 'Planned';
}

export function blockLine(block: CleanBlock): string {
  switch (block.kind) {
    case 'filter':
      return `Filter: ${block.params.column} ${block.params.op} ${String(block.params.value)}`;
    case 'dropMissing':
      return `Drop missing: ${block.params.columns.join(', ')}`;
    case 'markMissing':
      return `Mark as missing: ${block.params.values.map(String).join(', ')} in ${block.params.columns.join(', ')}`;
    case 'readNumber':
      return `Read as number: ${block.params.columns.join(', ')}, ${numberStyle(block.params)}`;
    case 'dropDuplicates':
      return 'Drop duplicate rows';
    case 'rename':
      return `Rename: ${block.params.from} → ${block.params.to}`;
  }
}

/**
 * A run's part in the estimand: the reported model, whose table prints once under the result, a model locked and then
 * changed, a robustness row of the reported model or of another locked one (5.8).
 */
export function roleOf(
  runId: string,
  thread: Pick<Thread, 'lockedRunId' | 'robustness' | 'lockLog'>,
  model: (runId: string) => string,
): string {
  const lockedAt = lastLock(thread, runId)?.at;
  const rowOf = Object.entries(thread.robustness).flatMap(([lockedId, rows]) => (rows.some((row) => row.runId === runId) ? [lockedId] : []));
  return [
    thread.lockedRunId === runId ? 'Reported model, shown above' : lockedAt && `Locked ${dateAndTime(lockedAt)}, then changed`,
    ...rowOf.map((lockedId) => (lockedId === thread.lockedRunId ? 'Robustness row' : `Robustness row of ${model(lockedId)}`)),
  ]
    .filter(Boolean)
    .join('. ');
}
