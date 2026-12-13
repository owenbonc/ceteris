// The alternatives 5.8 offers as robustness rows, each the locked model with one choice changed: another SE type,
// without influential points, or without a control the user marks as debatable. Rows already in the table aren't offered.
import type { DiagnoseResult, ModelSpec } from '@ceteris/contracts';
import { sameValue } from '@ceteris/project';

export type Alternative = { label: string; hint?: string; spec: ModelSpec };

const SE_TYPES = ['HC0', 'HC1', 'HC2', 'HC3', 'classical'] as const;

const baseOf = ({ outcome, regressors, excludeRows }: ModelSpec) => ({ outcome, regressors, ...(excludeRows && { excludeRows }) });
const fresh = (taken: ModelSpec[]) => (alternative: Alternative) => !taken.some((spec) => sameValue(spec, alternative.spec));

/**
 * The SE types not already shown (5.8): never the main model's own, nor HC3 when its column already sits beside it
 * (rule 10); cluster-robust by each grouping column the user has named in this estimand.
 */
export function seAlternatives(main: ModelSpec, hc3Shown: boolean, grouping: string[], taken: ModelSpec[]): Alternative[] {
  const base = baseOf(main);
  const types = SE_TYPES.filter((se) => se !== main.se && !(se === 'HC3' && hc3Shown)).map((se) => ({
    label: se === 'classical' ? 'Classical' : se,
    spec: { ...base, se },
  }));
  const clusters = grouping
    .filter((column) => !(main.se === 'cluster' && main.clusterBy === column))
    .map((column) => ({ label: `Clustered by ${column}`, spec: { ...base, se: 'cluster' as const, clusterBy: column } }));
  return [...types, ...clusters].filter(fresh(taken));
}

/** Rows whose Cook's distance passes the usual cut-off, 4 divided by the number of rows: a threshold, not a statistic. */
export const influential = ({ rows, cooks }: Pick<DiagnoseResult, 'rows' | 'cooks'>): number[] => rows.filter((_, i) => (cooks[i] ?? 0) > 4 / rows.length);

/** The main model without its influential rows (rule 3: compared beside it, never deleted from it). */
export function withoutRows(main: ModelSpec, rows: number[], taken: ModelSpec[]): Alternative | null {
  if (rows.length === 0) return null;
  const excludeRows = [...new Set([...(main.excludeRows ?? []), ...rows])].sort((a, b) => a - b);
  const alternative = {
    label: 'Without influential points',
    hint: `${String(rows.length)} row${rows.length === 1 ? '' : 's'} past Cook’s distance 4/n`,
    spec: { ...main, excludeRows },
  };
  return fresh(taken)(alternative) ? alternative : null;
}

/**
 * Without each control the user might mark as debatable, and the terms built from it with it (tenure takes tenursq):
 * never the variable of interest or a term built from it. builtFrom: the model's terms built from a control.
 */
export function withoutControls(main: ModelSpec, focusTerms: Set<string>, builtFrom: (control: string) => Set<string>, taken: ModelSpec[]): Alternative[] {
  return main.regressors
    .filter((control) => !focusTerms.has(control))
    .map((control) => {
      const gone = main.regressors.filter((term) => builtFrom(control).has(term) && !focusTerms.has(term));
      return { label: control, hint: `Without ${gone.join(', ')}`, spec: { ...main, regressors: main.regressors.filter((term) => !gone.includes(term)) } };
    })
    .filter(fresh(taken));
}
