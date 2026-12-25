// The robustness table's opening line (5.8), which Robustness and the Report share: how many rows keep the main
// result's sign and its significance at 5 percent, as the engine concludes them. A count of signs and conclusions, not a statistic.
import type { CoefView, ModelSpec, Project, Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';

export type ShownCoef = Extract<CoefView, { state: 'shown' }>;

/** A model's variable of interest with the SE type it was estimated under. */
export type Judged = { coef: ShownCoef; se: ModelSpec['se'] };

/**
 * HC3's column where the main result's or a row's verdict rests on it, not on the p of its own column, or why the data
 * can't give it there. undefined under another SE type than the main result's, beside no HC3, or with no own SE and so no verdict.
 */
export function judgingHc3({ coef, se }: Judged, mainSe: ModelSpec['se']): ShownCoef['hc3'] {
  if (se !== mainSe || se === 'HC3' || !coef.hc3) return undefined;
  return 'conclusion' in coef || 'unavailable' in coef.hc3 ? coef.hc3 : undefined;
}

/** holds: each row's answer, null where the data can't give its significance; absent when they can't give the main result's. */
export type RobustnessSummary = { lead: string; rest: string; holds?: (boolean | null)[] };

/**
 * The summary of the main result's variable of interest against each row's, or null with no rows yet. A row under
 * another SE type is there to show what that type says, so its own p judges it, never HC3's, given or not (rule 10's one
 * exception). alone: the reading is of another size than the coefficient the rows are judged by, which the line then says.
 */
export function robustnessSummary(main: Judged, rows: Judged[], alone = false): RobustnessSummary | null {
  if (rows.length === 0) return null;
  if (!('conclusion' in main.coef)) return { lead: `${alone ? 'The main result’s coefficient alone' : 'The main result'} can’t be tested,`, rest: 'so there is no count of the alternatives it holds in' };
  const { significant } = main.coef.conclusion;
  const holds = rows.map(({ coef, se }) => {
    const own = 'ownSignificant' in coef ? coef.ownSignificant : null;
    const concluded = 'conclusion' in coef ? coef.conclusion.significant : null;
    const verdict = se === main.se ? concluded : own;
    return verdict === null ? null : Math.sign(coef.estimate) === Math.sign(main.coef.estimate) && verdict === significant;
  });
  const held = holds.filter(Boolean).length;
  const untested = holds.filter((h) => h === null).length;
  return {
    lead: `${alone ? 'The coefficient alone holds' : 'Holds'} in ${String(held)} of ${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}:`,
    rest: `${main.coef.estimate === 0 ? 'zero too' : 'same sign'}, ${significant ? '' : 'not '}significant at 5%${untested > 0 ? `; ${String(untested)} can’t be tested` : ''}`,
    holds,
  };
}

/** A model in one line, as Result and the report head it. */
export const equationLine = ({ outcome, regressors, estimator }: ModelSpec): string =>
  `${outcome} on ${regressors.join(', ')}${estimator.kind === '2sls' ? ` · instruments: ${estimator.instruments.join(', ')}` : ''}`;

/** A robustness row's label: what differs from the locked model (5.8). */
export const rowName = (project: Project, run: Run, locked: Run): string => runName(project, { ...run, parentId: locked.id });

/** The names a run's name or a line about Clean can hold: the columns, before and after each rename, and the terms. */
export const namesOf = ({ datasets, pipelines, runs }: Project): string[] => [
  ...datasets.flatMap(({ meta }) => meta.columns.map((c) => c.name)),
  ...[...datasets.map((d) => d.clean), ...Object.values(pipelines)].flat().flatMap((b) => (b.kind === 'rename' ? [b.params.from, b.params.to] : [])),
  ...runs.flatMap(({ spec }) => [spec.outcome, ...spec.regressors, ...(spec.estimator.kind === '2sls' ? spec.estimator.instruments : [])]),
];
