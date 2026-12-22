// A dataset declared as a panel (P2.2): its columns as named now, and the model a draft on it makes.
import type { Dataset, Estimator, ModelSpec, Panel, SeType } from '@ceteris/contracts';
import { columnName } from './variables';

export type SeChoice = { se: Exclude<SeType, 'cluster'> } | { se: 'cluster'; clusterBy: string };

/** A model as the user builds it, in the dataset's names now. estimator: null until the user chooses one (P2.2). */
export type ModelDraft = { outcome: string; regressors: string[]; estimator: Estimator['kind'] | null; se: SeChoice };

/**
 * The model to estimate, or why the draft makes none. no-estimator: the user has yet to choose one. se-type: fixed and
 * random effects take classical SEs or SEs clustered by the unit. repeated-periods: this many rows repeat a unit and
 * period, which neither can estimate with.
 */
export type DraftSpec = { spec: ModelSpec } | { refused: 'no-estimator' | 'se-type' } | { refused: 'repeated-periods'; rows: number };

/** The declared panel under its columns' names after Clean's Renames, or null: one row per unit. */
export const panelNow = ({ panel, clean }: Pick<Dataset, 'panel' | 'clean'>): Panel | null =>
  panel && { unit: columnName(panel.unit, clean), time: panel.time === null ? null : columnName(panel.time, clean) };

/** The SE type a new model starts with (rule 10): clustered by the unit on a panel, pooled OLS included, else HC1. */
export function seStart(dataset: Pick<Dataset, 'panel' | 'clean'>): SeChoice {
  const panel = panelNow(dataset);
  return panel ? { se: 'cluster', clusterBy: panel.unit } : { se: 'HC1' };
}

/** repeats: the rows panelShape counts as repeating a unit and period, 0 without a time column. */
export function specToEstimate(dataset: Pick<Dataset, 'panel' | 'clean'>, { outcome, regressors, estimator, se }: ModelDraft, repeats: number): DraftSpec {
  const panel = panelNow(dataset);
  // A cross-section has no estimator to choose.
  if (!panel || estimator === 'ols') return { spec: { outcome, regressors, estimator: { kind: 'ols' }, ...se } };
  if (estimator === null) return { refused: 'no-estimator' };
  if (se.se !== 'classical' && !(se.se === 'cluster' && se.clusterBy === panel.unit)) return { refused: 'se-type' };
  if (repeats > 0) return { refused: 'repeated-periods', rows: repeats };
  return { spec: { outcome, regressors, estimator: { kind: estimator, unit: panel.unit }, ...se } };
}
