// A dataset declared as a panel (P2.2): its columns as named now, and the model a draft on it makes.
import type { Dataset, Estimator, LogEntry, ModelSpec, Panel, Project, Run, SeType } from '@ceteris/contracts';
import { panelAt } from './history';
import { datasetOf, sameValue, unchanged, updateDataset, type Change } from './project';
import { columnName, loadedColumn, specNow } from './variables';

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

/**
 * Declares the dataset's panel, changes it, or with null removes it (P2.2), in loaded-file names, so a Rename leaves it
 * as it is. Every estimand on the dataset shares it, and a run keeps the unit it was estimated with.
 */
export function setPanel(project: Project, { dataset, panel, now }: { dataset: string; panel: Panel | null; now: string }): Change {
  const own = datasetOf(project, dataset);
  if (sameValue(own.panel, panel)) return unchanged(project);
  if (panel) {
    if (panel.unit === panel.time) throw new Error('The unit and the time are two different columns.');
    for (const name of [panel.unit, panel.time]) {
      if (name !== null && !own.meta.columns.some((c) => c.name === name)) throw new Error(`The dataset has no column ${name}.`);
    }
  }
  return { project: updateDataset(project, dataset, (d) => ({ ...d, panel })), entries: [{ type: 'panelChange', at: now, dataset, panel }] };
}

export const ESTIMATORS: Record<Estimator['kind'], string> = { ols: 'pooled OLS', fe: 'fixed effects', re: 'random effects' };
export const unitOf = ({ estimator }: ModelSpec) => (estimator.kind === 'ols' ? null : estimator.unit);
const seChoice = (spec: ModelSpec): SeChoice => (spec.se === 'cluster' ? { se: spec.se, clusterBy: spec.clusterBy } : { se: spec.se });

/** Whether the run's unit column is other than the one declared now (P2.2); never for OLS, which has none. */
export function unitChanged(project: Project, dataset: Dataset, run: Run): boolean {
  const unit = unitOf(run.spec);
  return unit !== null && loadedColumn(project, dataset, run, unit) !== dataset.panel?.unit;
}

/**
 * What the estimand's next model starts from beside its equation, run being the one on screen, which it grows from
 * (P2.2). estimator: null on a panel until the user has chosen one there, which an OLS run made before the panel was
 * declared doesn't say. Another estimator chosen later starts from seStart again.
 */
export function startingModel(project: Project, log: LogEntry[], dataset: Dataset, run: Run | null): Pick<ModelDraft, 'estimator' | 'se'> {
  const start = seStart(dataset);
  const kind = run?.spec.estimator.kind;
  if (!dataset.panel) return { estimator: 'ols', se: run && kind === 'ols' ? seChoice(specNow(project, dataset, run)) : start };
  const declared = run && panelAt(log, dataset.meta.hash, run.id);
  if (!run || kind === undefined || (kind === 'ols' && !declared)) return { estimator: null, se: start };
  // SEs clustered by the unit follow the declaration; a pooled OLS model clustered by another column keeps the user's.
  const byUnit = run.spec.se === 'cluster' && (kind !== 'ols' || loadedColumn(project, dataset, run, run.spec.clusterBy) === declared?.unit);
  return { estimator: kind, se: byUnit ? start : seChoice(specNow(project, dataset, run)) };
}
