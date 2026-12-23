// The robustness table's opening line (5.8), which Robustness and the Report share: how many rows keep the main
// result's sign and its significance at 5 percent, as the engine concludes them. A count of signs and conclusions, not a statistic.
import type { CoefView, ModelSpec, Project, Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';

export type ShownCoef = Extract<CoefView, { state: 'shown' }>;

/** A model's variable of interest with the SE type it was estimated under. */
export type Judged = { coef: ShownCoef; se: ModelSpec['se'] };

export type RobustnessSummary = { lead: string; rest: string; holds: boolean[] };

/**
 * The summary of the main result's variable of interest against each row's, or null with no rows yet. A row under
 * another SE type is there to show what that type says, so its own p judges it, never HC3's (rule 10's one exception).
 */
export function robustnessSummary(main: Judged, rows: Judged[]): RobustnessSummary | null {
  if (rows.length === 0) return null;
  const { significant } = main.coef.conclusion;
  const holds = rows.map(
    ({ coef, se }) =>
      Math.sign(coef.estimate) === Math.sign(main.coef.estimate) && (se === main.se ? coef.conclusion.significant : coef.conclusion.ownSignificant) === significant,
  );
  const held = holds.filter(Boolean).length;
  return {
    lead: `Holds in ${String(held)} of ${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}:`,
    rest: `same sign, ${significant ? '' : 'not '}significant at 5%`,
    holds,
  };
}

/** A robustness row's label: what differs from the locked model (5.8). */
export const rowName = (project: Project, run: Run, locked: Run): string => runName(project, { ...run, parentId: locked.id });
