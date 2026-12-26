// The robustness table's opening line and what its rows are judged by (5.8), which Robustness and the Report share: how
// many rows keep the sign and the significance at 5 percent of the main result's reading, as the engine concludes them.
// A count of signs and conclusions, not a statistic.
import type { CoefView, ModelSpec, Project, Run } from '@ceteris/contracts';
import { runName } from '@ceteris/project';
import { saidOf, type Read } from './verdict';

export type ShownCoef = Extract<CoefView, { state: 'shown' }>;

/** place: the value of a 0/1 variable an effect is read at, by that variable's name now, so a rename since one of two runs keeps them the same. */
type Placed = Read & { place?: string };

export type Judged = {
  se: ModelSpec['se'];
  /** The variable of interest's effects as the model's reading gives them (5.7); none where the engine refused it. */
  reads: Placed[];
  refused?: string;
  /** The same per 1 percent, where the variable of interest alone is logged. */
  perPercent?: Placed[];
};

/**
 * HC3's column where the main result's or a row's verdict rests on it, not on the p of its own column, or why the data
 * can't give it there. undefined under another SE type than the main result's, beside no HC3, or with no own SE and so no verdict.
 */
export function judgingHc3(effect: Read['effect'], se: ModelSpec['se'], mainSe: ModelSpec['se']): Read['effect']['hc3'] {
  if (se !== mainSe || se === 'HC3' || !effect.hc3) return undefined;
  return 'conclusion' in effect || 'unavailable' in effect.hc3 ? effect.hc3 : undefined;
}

/** The main result's effects that a row's is held against: the one read at the same value, else each of them. */
export function against(main: Placed[], row: Placed): Placed[] {
  const same = main.filter((read) => (read.place ?? read.where) === (row.place ?? row.where));
  return same.length > 0 ? same : main;
}

/** The models in one unit, per 1 percent once one is read so, and what each line says of where it is read, nothing where every one is its coefficient. */
export function asTable<J extends Judged | null>(models: J[]): { models: J[]; whereOf: (read: Read) => string } {
  const placed = models.some((model) => model?.reads.some(({ where }) => where !== ''));
  const percent = models.some((model) => model?.perPercent?.some(({ where }) => where !== ''));
  return {
    models: percent ? models.map((model) => (model?.perPercent ? { ...model, reads: model.perPercent } : model)) : models,
    whereOf: ({ where }) => (placed ? `${percent ? 'per 1%, ' : ''}${where || 'the same at every value'}` : ''),
  };
}

/** holds: each row's answer for each of its effects, null where the data can't give its significance; absent when they can't give the main result's. */
export type RobustnessSummary = { lead: string; rest: string; holds?: (boolean | null)[][] };

/**
 * The summary of the main result's reading against each row's, or null with no rows yet. A row under another SE type is
 * there to show what that type says, so its own p judges it, never HC3's, given or not (rule 10's one exception).
 */
export function robustnessSummary(main: Judged, rows: Judged[]): RobustnessSummary | null {
  if (rows.length === 0) return null;
  const verdict = ({ effect }: Read, se: ModelSpec['se']) => {
    if (se !== main.se) return 'ownSignificant' in effect ? effect.ownSignificant : null;
    return 'conclusion' in effect ? effect.conclusion.significant : null;
  };
  if (main.reads.length === 0 || main.reads.some((read) => verdict(read, main.se) === null))
    return { lead: 'The main result can’t be tested,', rest: 'so there is no count of the alternatives it holds in' };
  const holds = rows.map(({ reads, se }) =>
    reads.length === 0
      ? [null]
      : reads.map((read) => {
          const found = verdict(read, se);
          return found === null ? null : against(main.reads, read).every((claim) => Math.sign(claim.effect.estimate) === Math.sign(read.effect.estimate) && verdict(claim, main.se) === found);
        }),
  );
  const held = holds.filter((row) => row.every(Boolean)).length;
  const untested = holds.filter((row) => row.includes(null) && !row.includes(false)).length;
  const sign = saidOf(main.reads, ({ effect }) => (effect.estimate === 0 ? 'zero too' : 'same sign'));
  const significance = saidOf(main.reads, (read) => `${verdict(read, main.se) ? '' : 'not '}significant at 5%`);
  return {
    lead: `Holds in ${String(held)} of ${String(rows.length)} alternative${rows.length === 1 ? '' : 's'}:`,
    rest: `${sign}, ${significance}${untested > 0 ? `; ${String(untested)} can’t be tested` : ''}`,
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
