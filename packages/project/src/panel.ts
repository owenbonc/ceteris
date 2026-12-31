// A dataset declared as a panel (P2.2): its columns as named now, and the model a draft on it makes.
import { ESTIMATORS, type Dataset, type Estimator, type ModelSpec, type Panel, type Project, type Run, type SeType, type TestRequest } from '@ceteris/contracts';
import { retypedReason, type RetypedRole } from './estimands';
import { datasetOf, sameValue, unchanged, updateDataset, type Change } from './project';
import { columnName, loadedColumn, specNow } from './variables';

/** The estimator a draft names: a 2SLS one with its instruments, the others by their kind alone, since the unit is the declared panel's. */
export type EstimatorChoice = { kind: Exclude<Estimator['kind'], '2sls'> } | Extract<Estimator, { kind: '2sls' }>;

export type SeChoice = { se: Exclude<SeType, 'cluster'> } | { se: 'cluster'; clusterBy: string };

/**
 * A model before it is estimated, in the dataset's names now. estimator: null until the user chooses one (P2.2);
 * excludeRows: only in a robustness row the app makes, since the user never leaves rows out (rule 3).
 */
export type ModelDraft = { outcome: string; regressors: string[]; excludeRows?: number[]; estimator: EstimatorChoice | null; se: SeChoice };

/**
 * The model to estimate, or why the draft makes none. no-estimator: the user has yet to choose one. no-panel: fixed and
 * random effects need a declared panel. other-unit: a robustness row by a unit that isn't the locked model's. se-type: they take classical or clustered SEs, by a column only the engine can judge. iv-se-type: 2SLS takes
 * classical, HC1 or clustered ones. repeated-periods: this many rows repeat a unit and period, which neither panel estimator
 * can estimate with. not-number: the outcome or variable of interest stopped being a number on Data (5.4).
 */
export type DraftRefusal =
  | { refused: 'no-estimator' | 'no-panel' | 'other-unit' | 'se-type' | 'iv-se-type' }
  | { refused: 'repeated-periods'; rows: number }
  | { refused: 'not-number'; variables: [RetypedRole, ...RetypedRole[]] };
export type DraftSpec = { spec: ModelSpec } | DraftRefusal;

const REFUSED: Record<Exclude<DraftRefusal['refused'], 'repeated-periods' | 'not-number'>, string> = {
  'no-estimator': 'Choose an estimator for this model first.',
  'no-panel': 'Fixed and random effects need a dataset declared as a panel, and this one isn’t.',
  'other-unit': 'A robustness row’s fixed or random effects are by the unit of the locked model’s own panel.',
  'se-type': 'Fixed and random effects take classical or clustered SEs.',
  'iv-se-type': 'A model with instruments takes classical, HC1 or clustered SEs.',
};

/** Estimation refused before the engine is asked: the draft makes no model. */
export class DraftRefusedError extends Error {
  override readonly name = 'DraftRefusedError';
  constructor(readonly refusal: DraftRefusal) {
    super(
      refusal.refused === 'repeated-periods'
        ? `${refusal.rows.toLocaleString('en-US')} rows repeat a unit and period, so fixed and random effects can’t be estimated. Fix them in Clean, or use pooled OLS.`
        : refusal.refused === 'not-number'
          ? retypedReason(refusal.variables)
          : REFUSED[refusal.refused],
    );
  }
}

/** The declared panel under its columns' names after Clean's Renames, or null: one row per unit. */
export const panelNow = ({ panel, clean }: Pick<Dataset, 'panel' | 'clean'>): Panel | null =>
  panel && { unit: columnName(panel.unit, clean), time: panel.time === null ? null : columnName(panel.time, clean) };

/**
 * The panel a model stands on, in the frame's names: the one declared, or, for a fixed or random effects model whose unit
 * is no longer the declared one, that unit without a time column.
 */
export function panelOf(frame: Pick<Dataset, 'panel' | 'clean'>, spec: ModelSpec): Panel | null {
  const panel = panelNow(frame);
  const unit = unitOf(spec);
  return unit === null || unit === panel?.unit ? panel : { unit, time: null };
}

/** The SE type a new model starts with (rule 10): clustered by the unit on a panel, pooled OLS included, else HC1. */
export function seStart(dataset: Pick<Dataset, 'panel' | 'clean'>): SeChoice {
  const panel = panelNow(dataset);
  return panel ? { se: 'cluster', clusterBy: panel.unit } : { se: 'HC1' };
}

/** repeats: the rows panelShape counts as repeating a unit and period, 0 without a time column. */
export function specToEstimate(dataset: Pick<Dataset, 'panel' | 'clean'>, { estimator, se, ...equation }: ModelDraft, repeats: number): DraftSpec {
  const panel = panelNow(dataset);
  // A cross-section has no estimator to choose.
  if (estimator === null) return panel ? { refused: 'no-estimator' } : { spec: { ...equation, estimator: { kind: 'ols' }, ...se } };
  const { kind } = estimator;
  if (kind === 'ols') return { spec: { ...equation, estimator: { kind }, ...se } };
  const takes = ESTIMATORS[kind].se.includes(se.se);
  if (kind === '2sls') return takes ? { spec: { ...equation, estimator, ...se } } : { refused: 'iv-se-type' };
  if (!panel) return { refused: 'no-panel' };
  if (!takes) return { refused: 'se-type' };
  if (repeats > 0) return { refused: 'repeated-periods', rows: repeats };
  return { spec: { ...equation, estimator: { kind, unit: panel.unit }, ...se } };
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

const NAMES: Record<Exclude<Estimator['kind'], 'ols'>, string> = { fe: 'fixed effects', re: 'random effects', '2sls': '2SLS' };
/** An estimator's name: OLS is pooled only on a panel, the one its run was asked for under or its draft stands on (P2.2). */
export const estimatorName = (kind: Estimator['kind'], onPanel: boolean) => (kind === 'ols' ? (onPanel ? 'pooled OLS' : 'OLS') : NAMES[kind]);
/** "motheduc, fatheduc for educ"; empty for a run without instruments. */
export const instrumentsOf = ({ estimator }: ModelSpec) => (estimator.kind === '2sls' ? `${estimator.instruments.join(', ')} for ${estimator.endogenous}` : '');
export const unitOf = ({ estimator }: Pick<ModelSpec, 'estimator'>) => ('unit' in estimator ? estimator.unit : null);
const choiceOf = ({ estimator }: ModelSpec): EstimatorChoice => (estimator.kind === '2sls' ? estimator : { kind: estimator.kind });
const seChoice = (spec: ModelSpec): SeChoice => (spec.se === 'cluster' ? { se: spec.se, clusterBy: spec.clusterBy } : { se: spec.se });

/** The draft that makes this model, on the panel panelOf names. */
export const draftOf = (spec: ModelSpec): ModelDraft => ({
  outcome: spec.outcome,
  regressors: spec.regressors,
  ...(spec.excludeRows && { excludeRows: spec.excludeRows }),
  estimator: choiceOf(spec),
  se: seChoice(spec),
});

/** Whether the run's unit column is other than the one declared now (P2.2); never for OLS or 2SLS, which have none. */
export function unitChanged(project: Project, dataset: Dataset, run: Run): boolean {
  const unit = unitOf(run.spec);
  return unit !== null && loadedColumn(project, dataset, run, unit) !== dataset.panel?.unit;
}

const byOwnUnit = (spec: ModelSpec) => spec.se === 'cluster' && spec.clusterBy === unitOf(spec);
const byPanel = ({ spec, panel }: Pick<Run, 'spec' | 'panel'>) => spec.se === 'cluster' && spec.clusterBy === panel?.unit;

/** What a run's clustered SEs group its rows by, as a word: the panel's units, or clusters of another column (P2.2). */
export const groupedBy = (run: Pick<Run, 'spec' | 'panel'>): 'units' | 'clusters' => (byOwnUnit(run.spec) || byPanel(run) ? 'units' : 'clusters');

/** A fixed or random effects model under run's unit, its SEs too where both cluster by their own; another as it is. */
export function underUnit(spec: ModelSpec, run: ModelSpec): ModelSpec {
  const unit = unitOf(run);
  if (!('unit' in spec.estimator) || unit === null) return spec;
  const estimator = { ...spec.estimator, unit };
  return byOwnUnit(spec) && byOwnUnit(run) ? { ...spec, estimator, se: 'cluster', clusterBy: unit } : { ...spec, estimator };
}

/**
 * What the estimand's next model starts from beside its equation, run being the one on screen, which it grows from
 * (P2.2). estimator: null on a panel until the user has chosen one there, which an OLS or 2SLS run asked for under none
 * doesn't say. Another estimator chosen later starts from seStart again.
 */
export function startingModel(project: Project, dataset: Dataset, run: Run | null): Pick<ModelDraft, 'estimator' | 'se'> {
  const start = seStart(dataset);
  if (!run) return { estimator: dataset.panel ? null : { kind: 'ols' }, se: start };
  const now = specNow(project, dataset, run);
  const pooled = !ESTIMATORS[now.estimator.kind].byUnit;
  if (!dataset.panel) return pooled ? { estimator: choiceOf(now), se: seChoice(now) } : { estimator: { kind: 'ols' }, se: start };
  if (pooled && !run.panel) return { estimator: null, se: start };
  // SEs clustered by the unit follow the declaration; those clustered by another column stay the user's.
  const byUnit = pooled ? byPanel(run) : byOwnUnit(run.spec);
  return { estimator: choiceOf(now), se: byUnit ? start : seChoice(now) };
}

/**
 * Whether a pooled model's SEs were clustered by the panel's unit and another is declared now. Its next estimate clusters
 * by the new one, so its data changed as a fixed effects model's did, which unitChanged says (P2.2).
 */
export function followsUnit(project: Project, dataset: Dataset, run: Run): boolean {
  const now = specNow(project, dataset, run);
  const start = startingModel(project, dataset, run);
  return !ESTIMATORS[now.estimator.kind].byUnit && now.se === 'cluster' && start.estimator !== null && !sameValue(start.se, seChoice(now));
}

type HausmanRequest = Extract<TestRequest, { kind: 'hausman' }>;

/** A run's Hausman test, over the panel the run records, so a time column declared since gives it no second one (P2.2). */
export const hausmanOf = ({ panel }: Pick<Run, 'panel'>): HausmanRequest => ({ kind: 'hausman', ...(panel?.time && { time: panel.time }) });

/** The Hausman test the report prints under a fixed or random effects model none was run of (P2.2). */
export const reportsHausman = (run: Run): HausmanRequest | null => (!ESTIMATORS[run.spec.estimator.kind].byUnit || run.tests.some((test) => test.kind === 'hausman') ? null : hausmanOf(run));

/** The project as both scripts are written from it: every run with each test the report prints under it (5.10). */
export const withPrintedTests = (project: Project): Project => ({
  ...project,
  runs: project.runs.map((run) => {
    const hausman = reportsHausman(run);
    return hausman ? { ...run, tests: [...run.tests, hausman] } : run;
  }),
});
