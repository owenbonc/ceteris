// What the UI receives of a run (rule 5): the types have no field for a hidden number until the bridge's reveal(runId).
import type { Coef, Effect, EstimateResult, HelperResult, NoSe, TestResult } from './engine';

export type { Effect, NoSe };

/**
 * hidden: the focus and every term built from it show only their standard errors; fit and their tests are withheld.
 * estimate: the model differs from a looked-at one only in SE type, so estimates and R² show while t, p, CI and F wait (rule 10).
 * revealed: its look is logged; everything shows.
 */
export type Visibility = 'hidden' | 'estimate' | 'revealed';

// A coefficient cut down to its SE columns, each its standard error or why the data can't give it (section 8): rule 5
// shows either before the lock.
type SeColumn = { se: number } | NoSe;
type StandardErrors = Pick<Coef, 'term' | 'classicalSe'> & SeColumn & { hc3?: SeColumn };

export type CoefView =
  | ({ state: 'shown' } & Coef)
  | ({ state: 'estimate' } & StandardErrors & Pick<Coef, 'estimate'>)
  | ({ state: 'hidden' } & StandardErrors);

type PanelResult = NonNullable<EstimateResult['panel']>;
/** The fit numbers rule 5 hides that no SE type changes; panel: a fixed or random effects model's own. */
type Fit = Pick<EstimateResult, 'r2' | 'adjR2'> & { panel?: Pick<PanelResult, 'r2' | 'unitShare'> };

export type FitView = ({ state: 'shown' } & Fit & Pick<EstimateResult, 'f'>) | ({ state: 'estimate' } & Fit) | { state: 'hidden' };

export type RunView = Pick<EstimateResult, 'estimator' | 'n' | 'df' | 'rowsLost' | 'binary' | 'gap' | 'seType' | 'clusterBy' | 'clusters' | 'mde'> & {
  runId: string;
  visibility: Visibility;
  coefs: CoefView[];
  fit: FitView;
  /** A fixed or random effects model's counts, which show before the look. */
  panel?: Pick<PanelResult, 'units' | 'rowsPerUnit' | 'belowMost' | 'singletons' | 'absorbed'>;
  /** 2SLS's, with no outcome in it, so it shows before the look. */
  firstStage?: EstimateResult['firstStage'];
  /** 2SLS's, present once the run is revealed: with one instrument, the estimate is it divided by the first stage. */
  reducedForm?: EstimateResult['reducedForm'];
};

/** terms: what the test is about, so one the data can't give still names it. */
export type TestView = ({ state: 'shown'; terms?: string[] } & TestResult) | { state: 'withheld'; test: TestResult['test']; terms: string[] };

export type HelperView = ({ state: 'shown' } & HelperResult) | { state: 'withheld'; kind: HelperResult['kind']; terms: string[] };
