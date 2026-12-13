// The report's lines in words (5.10), from the log-derived label and marking and from masked views: nothing here
// computes a statistic, it reads the p values and signs the views carry.
import type { CleanBlock, CoefView, Estimand, TestRequest, Thread } from '@ceteris/contracts';
import type { EstimandMarking, ModelLabel } from '@ceteris/project';
import { formatPercent } from '../../ui/format';
import { questionOf } from '../../workflows/regression/shared';

const DIAGNOSTIC_NAMES = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White', jarqueBera: 'Jarque-Bera' };

/** A test as the report's list of models names it; run: a run's number by its id, for a nested test's other run. */
export function testName(test: TestRequest, run: (runId: string) => number): string {
  if (test.kind in DIAGNOSTIC_NAMES) return DIAGNOSTIC_NAMES[test.kind as keyof typeof DIAGNOSTIC_NAMES];
  if (test.kind === 'joint') return `joint: ${test.terms.join(', ')}`;
  if (test.kind === 'nested') return `difference from Run ${String(run(test.against.runId))}`;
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
      ? `Exploratory: started after seeing the result of “${question(marking.after)}”`
      : `Exploratory: its data shares ${formatPercent(marking.overlap.share)} of its rows with the data of “${question(marking.overlap.from)}”`;
  return 'uncompared' in marking ? `Planned: its rows couldn’t be compared with the data of “${question(marking.uncompared.from)}”` : 'Planned';
}

type Shown = Extract<CoefView, { state: 'shown' }>;

/** Significant at 5 percent under the SE its conclusion follows: HC3 where the row carries it (rule 10). */
export const significant = (coef: Shown): boolean => (coef.hc3?.p ?? coef.p) < 0.05;

/** 5.8's summary: the rows keeping the main result's sign and its significance at 5 percent. A row not shown keeps nothing. */
export function holdsLine(main: Shown, rows: CoefView[]): string {
  const held = rows.filter((row) => row.state === 'shown' && Math.sign(row.estimate) === Math.sign(main.estimate) && significant(row) === significant(main));
  const of = `${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}`;
  return `Holds in ${String(held.length)} of ${of}: same sign, ${significant(main) ? '' : 'not '}significant at 5%`;
}

export function blockLine(block: CleanBlock): string {
  switch (block.kind) {
    case 'filter':
      return `Filter: ${block.params.column} ${block.params.op} ${String(block.params.value)}`;
    case 'dropMissing':
      return `Drop missing: ${block.params.columns.join(', ')}`;
    case 'markMissing':
      return `Mark as missing: ${block.params.values.map(String).join(', ')} in ${block.params.columns.join(', ')}`;
    case 'dropDuplicates':
      return 'Drop duplicate rows';
    case 'rename':
      return `Rename: ${block.params.from} → ${block.params.to}`;
  }
}

/** A run's part in the estimand: the reported model, a model locked and then changed, a robustness row. */
export function roleOf(runId: string, thread: Pick<Thread, 'lockedRunId' | 'robustness' | 'lockLog'>, clock: (iso: string) => string): string {
  const lockedAt = thread.lockLog.filter((entry) => entry.runId === runId).at(-1)?.at;
  return [
    lockedAt && (thread.lockedRunId === runId ? `Reported, locked ${clock(lockedAt)}` : `Locked ${clock(lockedAt)}, then changed`),
    thread.robustness.includes(runId) && 'Robustness row',
  ]
    .filter(Boolean)
    .join('. ');
}
