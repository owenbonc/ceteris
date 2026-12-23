// What the UI receives of a run (rule 5): the types have no field for a hidden number until the bridge's reveal(runId).
import type { Coef, EstimateResult, HelperResult, TestResult } from './engine';

/**
 * hidden: the focus and every term built from it show only their standard errors; fit and their tests are withheld.
 * estimate: the model differs from a looked-at one only in SE type, so estimates and R² show while t, p, CI and F wait (rule 10).
 * revealed: its look is logged; everything shows.
 */
export type Visibility = 'hidden' | 'estimate' | 'revealed';

type StandardErrors = Pick<Coef, 'term' | 'se' | 'classicalSe'> & { hc3?: { se: number } };

export type CoefView =
  | ({ state: 'shown' } & Coef)
  | ({ state: 'estimate' } & StandardErrors & Pick<Coef, 'estimate'>)
  | ({ state: 'hidden' } & StandardErrors);

type PanelResult = NonNullable<EstimateResult['panel']>;
/** The fit numbers rule 5 hides that no SE type changes; panel: a fixed or random effects model's own. */
type Fit = Pick<EstimateResult, 'r2' | 'adjR2'> & { panel?: Pick<PanelResult, 'r2' | 'unitShare'> };

export type FitView = ({ state: 'shown' } & Fit & Pick<EstimateResult, 'f'>) | ({ state: 'estimate' } & Fit) | { state: 'hidden' };

export type RunView = Pick<EstimateResult, 'estimator' | 'n' | 'df' | 'rowsLost' | 'binary' | 'gap' | 'seType' | 'clusterBy' | 'mde'> & {
  runId: string;
  visibility: Visibility;
  coefs: CoefView[];
  fit: FitView;
  /** A fixed or random effects model's counts, which show before the look. */
  panel?: Pick<PanelResult, 'units' | 'rowsPerUnit' | 'singletons' | 'absorbed'>;
};

/** terms: what the test is about, so one the data can't give still names it. */
export type TestView = ({ state: 'shown'; terms?: string[] } & TestResult) | { state: 'withheld'; test: TestResult['test']; terms: string[] };

export type HelperView = ({ state: 'shown' } & HelperResult) | { state: 'withheld'; kind: HelperResult['kind']; terms: string[] };
