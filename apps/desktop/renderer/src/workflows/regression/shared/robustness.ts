// The robustness table's opening line (5.8), which Robustness and the Report share: how many rows keep the main
// result's sign and the engine's conclusion on its significance at 5 percent. A count of signs and conclusions, not a statistic.
import type { CoefView, Project, Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';

export type ShownCoef = Extract<CoefView, { state: 'shown' }>;

/** holds: each row's answer, null where the data can't give its significance; absent when they can't give the main result's. */
export type RobustnessSummary = { lead: string; rest: string; holds?: (boolean | null)[] };

/** The summary of the main result's variable of interest against each row's, or null with no rows yet. */
export function robustnessSummary(main: ShownCoef, rows: ShownCoef[]): RobustnessSummary | null {
  if (rows.length === 0) return null;
  if (!('conclusion' in main)) return { lead: 'The main result can’t be tested,', rest: 'so there is no count of the alternatives it holds in' };
  const { significant } = main.conclusion;
  const holds = rows.map((row) => ('conclusion' in row ? Math.sign(row.estimate) === Math.sign(main.estimate) && row.conclusion.significant === significant : null));
  const held = holds.filter(Boolean).length;
  const untested = holds.filter((h) => h === null).length;
  return {
    lead: `Holds in ${String(held)} of ${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}:`,
    rest: `same sign, ${significant ? '' : 'not '}significant at 5%${untested > 0 ? `; ${String(untested)} can’t be tested` : ''}`,
    holds,
  };
}

/** A robustness row's label: what differs from the locked model (5.8). */
export const rowName = (project: Project, run: Run, locked: Run): string => runName(project, { ...run, parentId: locked.id });
