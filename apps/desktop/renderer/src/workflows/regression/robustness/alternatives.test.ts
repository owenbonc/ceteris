import { ESTIMATORS, type Dataset, type Estimator, type FixedEffectsTerms, type ModelSpec, type Project, type Run, type SeType, type TermRecipe, type Thread } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { EngineError } from '@ceteris/engine-bridge';
import { askPanel, automaticRows, leftOutLines, rowInputs, rowsLeftOut, stillRefused } from './alternatives';

const main: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'educsq', 'exper', 'tenure', 'tenursq'], estimator: { kind: 'ols' }, se: 'HC1' };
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

  test('the other SE types leave out the rows the model leaves out', () => {
    const excluding: ModelSpec = { ...main, excludeRows: [5] };
    const rows = automaticRows({ ...inputs, main: excluding, grouping: 'school' }, [excluding]);
    expect(rows.map((row) => row.spec.excludeRows)).toEqual(rows.map(() => [5]));
    expect(rows).toHaveLength(5);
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
    const locked: Run = { id: 'A', threadId: 't1', createdAt: '', spec: { ...main, regressors: ['educ', 'north', 'south'] }, pipelineHash: 'p', recipeHash: 'r', panel: null, columnRecipes: {}, tests: [] };
    const read = rowInputs(
      { pipelines: { p: [] }, recipes: { r: [dummies] } } as unknown as Project,
      { cards: [{ card: 'mlr4-bad', status: 'reasoned', answers: { debatable: [{ term: 'r1' }] } }] } as unknown as Thread,
      { meta: { columns: [] }, clean: [], terms: [renamed], recipeHistory: [] } as unknown as Dataset,
      locked, 'educ', null,
    );
    expect(read.debatable).toEqual([['north', 'south']]);
    expect(automaticRows({ ...read, influential: [] }, []).filter((row) => !row.standard).map((r) => r.spec.regressors)).toEqual([['educ']]);
  });

  test('a refused row under another panel estimator, or clustered by the unit, is named while the panel asks for it and it isn’t in the table (5.8, P2.2)', () => {
    const fixed: ModelSpec = { ...main, regressors: ['educ', 'educsq', 'exper'], estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' };
    const byUnit: ModelSpec = { ...main, se: 'cluster', clusterBy: 'nr' };
    const other: ModelSpec = { ...main, se: 'HC2' };
    const panel = (unit: string) => ({ unit, fixedTerms: { neverChange: ['tenure', 'tenursq'], collinear: [] }, repeats: 0 });
    const named = (more: object, added: ModelSpec[] = []) => stillRefused({ ...inputs, ...more }, [fixed, byUnit, other].map((spec) => ({ spec })), added).map(({ spec }) => spec);
    expect(named({ panel: panel('nr'), grouping: 'nr' })).toEqual([fixed, byUnit, other]);
    expect(named({ panel: panel('nr'), grouping: 'nr' }, [{ ...fixed, regressors: ['exper', 'educ', 'educsq'] }])).toEqual([byUnit, other]);
    expect(named({ panel: panel('firm'), grouping: 'firm' })).toEqual([other]);
    expect(named({})).toEqual([other]);
  });
});

test.each<[Estimator, SeType[]]>([
  [{ kind: 'ols' }, ['classical', 'HC0', 'HC1', 'HC2', 'HC3', 'cluster']],
  [{ kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] }, ['classical', 'HC1', 'cluster']],
  [{ kind: 'fe', unit: 'nr' }, ['classical', 'cluster']],
  [{ kind: 're', unit: 'nr' }, ['classical', 'cluster']],
])('a $kind model’s standard rows are every SE type it takes, and no other (rule 10)', (estimator, ses) => {
  // Under SEs clustered by a third column, so none of its types is the main model's own.
  const spec: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper'], estimator, se: 'cluster', clusterBy: 'region' };
  const rows = automaticRows({ ...inputs, main: spec, grouping: 'nr' }, [spec]).filter((row) => row.spec.estimator.kind === estimator.kind);
  expect(rows.map((row) => row.spec.se)).toEqual(ses);
  expect(ses).toEqual(ESTIMATORS[estimator.kind].se);
  expect(rows.at(-1)?.spec).toEqual({ ...spec, clusterBy: 'nr' });
});

describe('the standard rows of a 2SLS model (P2.3, P2-21)', () => {
  const iv: ModelSpec = { ...main, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] } };
  const of = (spec: ModelSpec, more = {}) => automaticRows({ ...inputs, main: spec, ...more }, [spec]).map((row) => row.spec);

  test('its other SE types, and OLS on the same equation under its own', () => {
    expect(of(iv)).toEqual([
      { ...iv, se: 'classical' },
      { ...main },
    ]);
    const clustered: ModelSpec = { ...iv, se: 'cluster', clusterBy: 'school' };
    expect(of(clustered, { grouping: 'school' })).toEqual([{ ...iv, se: 'classical' }, iv, { ...clustered, estimator: { kind: 'ols' } }]);
    expect(of(iv, { grouping: 'nr', panel: { unit: 'nr', fixedTerms: { neverChange: [], collinear: [] }, repeats: 0 } })).toEqual([{ ...iv, se: 'classical' }, { ...iv, se: 'cluster', clusterBy: 'nr' }, main]);
  });

  test('never without the endogenous regressor, though a debatable control goes as under OLS', () => {
    const control: ModelSpec = { ...iv, estimator: { kind: '2sls', endogenous: 'exper', instruments: ['age'] } };
    const rows = automaticRows({ ...inputs, main: control, debatable: [['exper'], ['tenure']] }, [control]).filter((row) => !row.standard);
    expect(rows.map((row) => row.spec)).toEqual([{ ...control, regressors: ['educ', 'educsq', 'exper'] }]);
  });
});

describe('the standard rows on a declared panel (P2.2, P2-10)', () => {
  const byUnit = { se: 'cluster', clusterBy: 'nr' } as const;
  const equation = { outcome: 'lwage', regressors: ['union', 'educ', 'black', 'married'] };
  const pooled: ModelSpec = { ...equation, estimator: { kind: 'ols' }, ...byUnit };
  const fixed: ModelSpec = { ...equation, regressors: ['union', 'married'], estimator: { kind: 'fe', unit: 'nr' }, ...byUnit };
  const random: ModelSpec = { ...equation, estimator: { kind: 're', unit: 'nr' }, ...byUnit };
  const fixedTerms: FixedEffectsTerms = { neverChange: ['educ', 'black'], collinear: [] };
  const panel = { unit: 'nr', fixedTerms, repeats: 0 };
  const on = (main: ModelSpec, change: Partial<Parameters<typeof automaticRows>[0]> = {}) => ({ ...inputs, main, focusTerms: new Set(['union']), panel, ...change });
  const specs = (...args: Parameters<typeof on>) => automaticRows(on(...args), [args[0]]).map((row) => row.spec);

  test('pooled OLS clustered by another column has the row clustered by the unit too', () => {
    expect(specs({ ...pooled, clusterBy: 'region' }, { grouping: 'nr' })).toContainEqual(pooled);
  });

  test('pooled OLS: its other SE types, without the influential points, then fixed and random effects clustered by unit', () => {
    expect(specs(pooled, { influential: [4] })).toEqual([
      ...(['classical', 'HC0', 'HC1', 'HC2', 'HC3'] as const).map((se) => ({ ...equation, estimator: { kind: 'ols' }, se })),
      { ...pooled, excludeRows: [4] },
      fixed,
      random,
    ]);
    expect(automaticRows(on(pooled), [pooled]).every((row) => row.standard)).toBe(true);
  });

  test('the declared unit answers the grouping question under its name in the locked model’s frame, whatever a card says (P2.2, P2.3)', () => {
    const grouping = (estimator: ModelSpec['estimator'], panel: Dataset['panel']) =>
      rowInputs(
        { pipelines: { p: [{ id: 'b', enabled: true, kind: 'rename', params: { from: 'nr', to: 'person' } }] }, recipes: { r: [] } } as unknown as Project,
        { cards: ['mlr2', 'iv2'].map((card) => ({ card, status: 'reasoned', answers: { groups: { column: 'industry' } } })) } as unknown as Thread,
        { meta: { columns: [] }, clean: [], terms: [], recipeHistory: [], panel } as unknown as Dataset,
        { id: 'A', threadId: 't1', createdAt: '', spec: { ...equation, estimator, se: 'HC1' }, pipelineHash: 'p', recipeHash: 'r', panel: null, columnRecipes: {}, tests: [] },
        'union', null,
      ).grouping;
    const estimators: ModelSpec['estimator'][] = [{ kind: 'ols' }, { kind: '2sls', endogenous: 'union', instruments: ['educ'] }];
    for (const estimator of estimators) {
      expect(grouping(estimator, { unit: 'nr', time: 'year' })).toBe('person');
      expect(grouping(estimator, null)).toBe('industry');
    }
  });

  test('fixed effects: its classical SEs, random effects and pooled OLS clustered by unit, and no row without influential points', () => {
    expect(specs(fixed, { influential: [4], grouping: 'industry' })).toEqual([
      { ...equation, regressors: ['union', 'married'], estimator: { kind: 'fe', unit: 'nr' }, se: 'classical' },
      { ...fixed, estimator: { kind: 're', unit: 'nr' } },
      { ...fixed, estimator: { kind: 'ols' } },
    ]);
  });

  test('random effects: its classical SEs, fixed effects without the controls it can’t estimate, and pooled OLS', () => {
    expect(specs(random)).toEqual([{ ...equation, estimator: { kind: 're', unit: 'nr' }, se: 'classical' }, fixed, pooled]);
  });

  test('a panel model locked under classical SEs has the clustered ones as a row', () => {
    const classical: ModelSpec = { outcome: 'lwage', regressors: ['union'], estimator: { kind: 're', unit: 'nr' }, se: 'classical' };
    expect(specs(classical)[0]).toEqual({ ...classical, ...byUnit });
  });

  test('a panel model clustered above its unit has its classical SEs and those clustered by unit as rows', () => {
    expect(specs({ ...random, se: 'cluster', clusterBy: 'region' })).toEqual([{ ...equation, estimator: { kind: 're', unit: 'nr' }, se: 'classical' }, random, fixed, pooled]);
  });

  test('a panel model’s rows keep its own unit, whatever the dataset’s panel is now', () => {
    expect(specs(fixed, { panel: { ...panel, unit: 'id' } })).toEqual(specs(fixed));
    expect(specs(fixed, { panel: undefined })).toEqual(specs(fixed));
  });

  test('no fixed effects row when the variable of interest never changes within a unit, and the reason names it', () => {
    const educ = on(pooled, { focusTerms: new Set(['educ', 'educsq']) });
    expect(automaticRows(educ, [pooled]).map((row) => row.spec.estimator.kind)).not.toContain('fe');
    expect(rowsLeftOut(educ)).toEqual([{ estimator: 'fe', why: 'focus-never-changes', terms: ['educ'] }]);
    expect(automaticRows(educ, [pooled]).map((row) => row.spec.estimator.kind)).toContain('re');
    expect(rowsLeftOut(on(pooled))).toEqual([]);
    // On a fixed effects model there is no fixed effects row to leave out.
    expect(rowsLeftOut(on(fixed, { focusTerms: new Set(['educ']) }))).toEqual([]);
  });

  describe('regressors the unit effects make collinear', () => {
    // Example 14.4's WAGEPAN equation, as the engine answers for it.
    const years = ['d81', 'd82', 'd83', 'd84', 'd85', 'd86', 'd87'];
    const wagepan: ModelSpec = { ...pooled, regressors: ['educ', 'black', 'hisp', 'exper', 'expersq', 'married', 'union', ...years] };
    const answer = (leaveOut: string[] | null): FixedEffectsTerms => ({ neverChange: ['educ', 'black', 'hisp'], collinear: [{ terms: ['exper', ...years], leaveOut }] });
    const locked = (leaveOut: string[] | null, focus = ['union']) => on(wagepan, { panel: { ...panel, fixedTerms: answer(leaveOut) }, focusTerms: new Set(focus) });
    const fixedRows = (of: ReturnType<typeof on>) => automaticRows(of, [wagepan]).filter((row) => row.spec.estimator.kind === 'fe');

    test('the terms the period dummies already hold are left out beside the ones that never change', () => {
      expect(fixedRows(locked(['exper']))).toEqual([{ spec: { ...fixed, regressors: ['expersq', 'married', 'union', ...years] }, standard: true }]);
      expect(rowsLeftOut(locked(['exper']))).toEqual([]);
    });

    test('no row when which to leave out is the user’s choice, and the reason names the set', () => {
      expect(fixedRows(locked(null))).toEqual([]);
      expect(rowsLeftOut(locked(null))).toEqual([{ estimator: 'fe', why: 'collinear', sets: [['exper', ...years]] }]);
    });

    test('no row when the variable of interest is among the terms left out, and the reason names it', () => {
      expect(fixedRows(locked(['exper'], ['exper', 'expersq']))).toEqual([]);
      expect(rowsLeftOut(locked(['exper'], ['exper', 'expersq']))).toEqual([{ estimator: 'fe', why: 'focus-held', terms: ['exper'] }]);
    });
  });

  describe('what the engine is asked for them', () => {
    const engine = () => {
      const asked: unknown[] = [];
      const none = { count: 0, rows: [] };
      const request = (type: string, payload: { panel?: { time: string | null } }) => {
        asked.push([type, payload]);
        const periods = payload.panel?.time ? { count: 8, balanced: true, repeats: { count: 6, rows: [] }, noTime: none } : null;
        return Promise.resolve(type === 'panelShape' ? { units: 545, rowsPerUnit: [8, 8, 8], noUnit: none, periods } : fixedTerms);
      };
      return { asked, engine: { request } as unknown as Parameters<typeof askPanel>[0] };
    };
    const key = { dataset: 'a', pipeline: 'b', recipes: 'c' };

    test('the shape of the declared panel, and what the equation’s fixed effects model can’t hold', async () => {
      const { asked, engine: fake } = engine();
      expect(await askPanel(fake, key, pooled, { unit: 'nr', time: 'year' })).toEqual({ unit: 'nr', fixedTerms, repeats: 6 });
      expect(asked).toEqual([
        ['panelShape', { key, panel: { unit: 'nr', time: 'year' } }],
        ['fixedEffectsTerms', { key, spec: { ...equation, estimator: { kind: 'fe', unit: 'nr' }, ...byUnit }, time: 'year' }],
      ]);
    });

    test('a panel model is asked about under its own unit, with no time column once another is declared', async () => {
      const { asked, engine: fake } = engine();
      for (const now of [{ unit: 'id', time: 'year' }, null]) expect(await askPanel(fake, key, random, now)).toEqual({ unit: 'nr', fixedTerms, repeats: 0 });
      expect(asked).toHaveLength(4);
      expect(asked[1]).toMatchObject(['fixedEffectsTerms', { spec: { estimator: { unit: 'nr' } }, time: null }]);
    });

    test('a refusal of the units or the outcome leaves both panel estimators out with its reason, and any other failure is one', async () => {
      const { engine: fake } = engine();
      const failing = (error: Error) => ({ request: (type: string, payload: never) => (type === 'fixedEffectsTerms' ? Promise.reject(error) : fake.request(type as 'panelShape', payload)) }) as typeof fake;
      const reason = 'Every nr has one row here, and fixed and random effects need units with more than one.';
      const answer = await askPanel(failing(new EngineError({ kind: 'bad-request', message: reason })), key, pooled, { unit: 'nr', time: null });
      const single = on(pooled, { panel: answer });
      expect(automaticRows(single, [pooled]).map((row) => row.spec.estimator.kind)).toEqual(['ols', 'ols', 'ols', 'ols', 'ols']);
      expect(rowsLeftOut(single)).toEqual([
        { estimator: 'fe', why: 'refused', reason },
        { estimator: 're', why: 'refused', reason },
      ]);
      for (const error of [new EngineError({ kind: 'cancelled', message: 'Stopped.' }), new Error('The engine stopped.')])
        await expect(askPanel(failing(error), key, pooled, { unit: 'nr', time: null })).rejects.toBe(error);
    });

    test('nothing for an OLS model on a dataset with no declared panel, nor for 2SLS on one, which has no panel rows', async () => {
      const { asked, engine: fake } = engine();
      expect(await askPanel(fake, key, main, null)).toBeUndefined();
      expect(await askPanel(fake, key, { ...main, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['female'] } }, { unit: 'nr', time: 'year' })).toBeUndefined();
      expect(asked).toEqual([]);
    });
  });

  test('neither panel estimator has a row while rows repeat a unit and period, and the reason counts them', () => {
    const repeated = on(pooled, { panel: { ...panel, repeats: 6 } });
    expect(new Set(automaticRows(repeated, [pooled]).map((row) => row.spec.estimator.kind))).toEqual(new Set(['ols']));
    expect(rowsLeftOut(repeated)).toEqual([
      { estimator: 'fe', why: 'repeated-periods', rows: 6 },
      { estimator: 're', why: 'repeated-periods', rows: 6 },
    ]);
  });

  test('each row that can’t exist reads as one line, shared by the two estimators when the reason is', () => {
    const declared = { unit: 'nr', time: 'year' };
    expect(leftOutLines([{ estimator: 'fe', why: 'focus-never-changes', terms: ['educ'] }], declared)).toEqual(['No fixed effects row: educ never changes within nr, so fixed effects can’t estimate it.']);
    expect(leftOutLines([{ estimator: 'fe', why: 'focus-held', terms: ['exper'] }], declared)).toEqual([
      'No fixed effects row: the period dummies already hold exper once each nr has its own effect, so fixed effects can’t estimate it.',
    ]);
    expect(leftOutLines([{ estimator: 'fe', why: 'collinear', sets: [['exper', 'age']] }], declared)).toEqual([
      'No fixed effects row: once each nr has its own effect, exper and age are collinear, and which to leave out is your choice.',
    ]);
    const both = (['fe', 're'] as const).map((estimator) => ({ estimator, why: 'repeated-periods' as const, rows: 1200 }));
    expect(leftOutLines(both, declared)).toEqual(['No fixed effects or random effects row: 1,200 rows repeat a pair of nr and year, which neither estimator can use.']);
    expect(leftOutLines([{ estimator: 'fe', why: 'refused', reason: 'Every nr has one row here.' }], declared)).toEqual(['No fixed effects row: Every nr has one row here.']);
    expect(leftOutLines([], declared)).toEqual([]);
  });

  test('the locked model is never one of its own rows, and is left as it was', () => {
    for (const main of [pooled, fixed, random]) {
      const before = structuredClone(main);
      expect(automaticRows(on(main), [])).not.toContainEqual({ spec: main, standard: true });
      expect(main).toEqual(before);
    }
  });

  test('a debatable control’s row keeps a panel model’s estimator', () => {
    const rows = automaticRows(on(random, { debatable: [['married']] }), [random]).filter((row) => !row.standard);
    expect(rows.map((row) => row.spec)).toEqual([{ ...random, regressors: ['union', 'educ', 'black'] }]);
  });

  test('without a panel an OLS model has Phase 1’s rows alone', () => {
    expect(new Set(automaticRows({ ...inputs, influential: [3] }, [main]).map((row) => row.spec.estimator.kind))).toEqual(new Set(['ols']));
  });
});
