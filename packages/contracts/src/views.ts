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

export type FitView =
  | ({ state: 'shown' } & Pick<EstimateResult, 'r2' | 'adjR2' | 'f'>)
  | ({ state: 'estimate' } & Pick<EstimateResult, 'r2' | 'adjR2'>)
  | { state: 'hidden' };

export type RunView = Pick<EstimateResult, 'n' | 'df' | 'rowsLost' | 'binary' | 'gap' | 'seType' | 'clusterBy' | 'mde'> & {
  runId: string;
  visibility: Visibility;
  coefs: CoefView[];
  fit: FitView;
};

/** terms: what the test is about, so one the data can't give still names it. */
export type TestView = ({ state: 'shown'; terms?: string[] } & TestResult) | { state: 'withheld'; test: TestResult['test']; terms: string[] };

export type HelperView = ({ state: 'shown' } & HelperResult) | { state: 'withheld'; kind: HelperResult['kind']; terms: string[] };
