import type { ModelSpec } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { influential, seAlternatives, withoutControls, withoutRows } from './alternatives';

const main: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'educsq', 'exper', 'tenure', 'tenursq'], se: 'HC1' };
const labels = (alternatives: { label: string }[]) => alternatives.map((a) => a.label);

describe('the robustness alternatives (5.8)', () => {
  test('the other SE types, except those already shown or already rows, and cluster-robust by a named grouping column', () => {
    expect(labels(seAlternatives(main, false, [], [main]))).toEqual(['HC0', 'HC2', 'HC3', 'Classical']);
    // Under the small-sample rule HC3 already sits beside the main model.
    expect(labels(seAlternatives(main, true, ['school'], [main, { ...main, se: 'HC0' }]))).toEqual(['HC2', 'Classical', 'Clustered by school']);
    const clustered: ModelSpec = { ...main, se: 'cluster', clusterBy: 'school' };
    expect(seAlternatives(clustered, false, ['school'], [clustered]).map((a) => a.spec)).toContainEqual({ ...main, se: 'HC1' });
    expect(labels(seAlternatives(clustered, false, ['school'], [clustered]))).not.toContain('Clustered by school');
  });

  test('influential points pass Cook’s distance 4/n; the row leaves them out beside any rows the model already leaves out', () => {
    expect(influential({ rows: [0, 3, 5, 8], cooks: [0.1, 1.2, 0.99, 1.01] })).toEqual([3, 8]);
    expect(withoutRows({ ...main, excludeRows: [5] }, [8, 3], [main])?.spec.excludeRows).toEqual([3, 5, 8]);
    expect(withoutRows(main, [], [main])).toBeNull();
    expect(withoutRows(main, [3], [main, { ...main, excludeRows: [3] }])).toBeNull();
  });

  test('without a control drops the terms built from it, never the variable of interest or its terms', () => {
    const built = (control: string) => new Set(control === 'tenure' ? ['tenure', 'tenursq'] : [control]);
    const offered = withoutControls(main, new Set(['educ', 'educsq']), built, [main]);
    expect(labels(offered)).toEqual(['exper', 'tenure', 'tenursq']);
    expect(offered[1]).toEqual({ label: 'tenure', hint: 'Without tenure, tenursq', spec: { ...main, regressors: ['educ', 'educsq', 'exper'] } });
    expect(labels(withoutControls(main, new Set(['educ', 'educsq']), built, [main, offered[0]?.spec ?? main]))).toEqual(['tenure', 'tenursq']);
  });
});
