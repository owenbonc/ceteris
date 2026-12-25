import type { Dataset, ModelSpec, Project, Run, TermRecipe, Thread } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { automaticRows, rowInputs } from './alternatives';

const main: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'educsq', 'exper', 'tenure', 'tenursq'], se: 'HC1' };
const built = (term: string) => new Set(term === 'tenure' ? ['tenure', 'tenursq'] : term === 'exper' ? ['exper', 'educXexper'] : [term]);
const inputs = { main, hc3Shown: false, grouping: null, influential: [], debatable: [], focusTerms: new Set(['educ', 'educsq']), builtFrom: built };
const labelOf = ({ spec }: { spec: ModelSpec }) =>
  spec.se !== main.se ? (spec.se === 'cluster' ? `cluster ${spec.clusterBy}` : spec.se) : spec.excludeRows ? `rows ${spec.excludeRows.join()}` : `- ${main.regressors.filter((r) => !spec.regressors.includes(r)).join()}`;

describe('the rows the app fills in (5.8)', () => {
  test('the standard rows: every other SE type, except HC3 when its column is already shown, and without the influential points', () => {
    expect(automaticRows({ ...inputs, influential: [9, 3] }, [main]).map(labelOf)).toEqual(['classical', 'HC0', 'HC2', 'HC3', 'rows 3,9']);
    expect(automaticRows({ ...inputs, influential: [9, 3] }, [main]).every((row) => row.standard)).toBe(true);
    // Under the small-sample rule HC3 already sits beside the main model; with no influential rows that row is skipped.
    expect(automaticRows({ ...inputs, hc3Shown: true }, [main]).map(labelOf)).toEqual(['classical', 'HC0', 'HC2']);
  });

  test('influential rows are left out beside any rows the model already leaves out', () => {
    const excluding: ModelSpec = { ...main, excludeRows: [5] };
    expect(automaticRows({ ...inputs, main: excluding, influential: [8, 3] }, [excluding]).at(-1)?.spec).toEqual({ ...main, excludeRows: [3, 5, 8] });
  });

  test('cluster-robust by the grouping column the MLR.2 card names; a clustered main model gets HC1 and not its own clustering', () => {
    expect(automaticRows({ ...inputs, grouping: 'school' }, [main]).map(labelOf)).toContain('cluster school');
    const clustered: ModelSpec = { ...main, se: 'cluster', clusterBy: 'school' };
    const rows = automaticRows({ ...inputs, main: clustered, grouping: 'school' }, [clustered]);
    expect(rows.map((r) => r.spec)).toContainEqual({ ...main, se: 'HC1' });
    expect(rows.map((r) => r.spec)).not.toContainEqual(clustered);
  });

  test('without each debatable control and its terms, not standard; never a control a term built from the variable of interest uses', () => {
    const rows = automaticRows({ ...inputs, debatable: [['tenure']] }, [main]).filter((row) => !row.standard);
    expect(rows.map((r) => r.spec)).toEqual([{ ...main, regressors: ['educ', 'educsq', 'exper'] }]);
    const interacted: ModelSpec = { ...main, regressors: [...main.regressors, 'educXexper'] };
    const focusTerms = new Set(['educ', 'educsq', 'educXexper']);
    expect(automaticRows({ ...inputs, main: interacted, focusTerms, debatable: [['exper'], ['tenure']] }, [interacted]).filter((row) => !row.standard).map(labelOf)).toEqual([
      '- tenure,tenursq',
    ]);
  });

  test('rows already in the table are not filled in again', () => {
    const all = automaticRows({ ...inputs, influential: [3], debatable: [['tenure']] }, [main]);
    expect(automaticRows({ ...inputs, influential: [3], debatable: [['tenure']] }, [main, ...all.map((r) => r.spec)])).toEqual([]);
  });

  test('a control marked debatable is read by the locked model’s own recipes, a set of dummies by each of its dummies', () => {
    const dummies: TermRecipe = {
      id: 'r1', name: 'region', kind: 'dummies', inputs: ['region'],
      params: { base: ['west'], dummies: [{ id: 'd1', name: 'north', values: ['north'] }, { id: 'd2', name: 'south', values: ['south'] }] },
    };
    const renamed: TermRecipe = { ...dummies, params: { base: ['west'], dummies: [{ id: 'd1', name: 'n', values: ['north'] }, { id: 'd2', name: 's', values: ['south'] }] } };
    const locked: Run = { id: 'A', threadId: 't1', createdAt: '', spec: { ...main, regressors: ['educ', 'north', 'south'] }, pipelineHash: 'p', recipeHash: 'r', tests: [] };
    const read = rowInputs(
      { pipelines: { p: [] }, recipes: { r: [dummies] } } as unknown as Project,
      { cards: [{ card: 'mlr4-bad', status: 'reasoned', answers: { debatable: [{ term: 'r1' }] } }] } as unknown as Thread,
      { meta: { columns: [] }, clean: [], terms: [renamed], recipeHistory: [] } as unknown as Dataset,
      locked, 'educ', null,
    );
    expect(read.debatable).toEqual([['north', 'south']]);
    expect(automaticRows({ ...read, influential: [] }, []).filter((row) => !row.standard).map((r) => r.spec.regressors)).toEqual([['educ']]);
  });
});
