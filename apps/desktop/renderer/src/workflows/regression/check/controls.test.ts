// Bad controls asks once per variable (5.6), and what the cards store reads back for Robustness.
import type { CardState, CleanBlock, ColumnRecipe, TermRecipe } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { controlRows, pairReason } from './controls';
import { cardName, debatableControls, groupingColumn } from './index';

const columns = ['wage', 'lwage', 'educ', 'exper', 'tenure', 'female', 'married'].map((name) => ({ name, kind: 'numeric' as const }));
const clean: CleanBlock[] = [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'tenyears' } }];
const recipes: TermRecipe[] = [
  { id: 'sq', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } },
  { id: 'te', name: 'tenxexp', kind: 'interaction', inputs: ['tenyears', 'exper'], params: {} },
  { id: 'tsq', name: 'tensq', kind: 'power', inputs: ['tenyears'], params: { power: 2 } },
  {
    id: 'mar',
    name: 'marital',
    kind: 'dummies',
    inputs: ['female', 'married'],
    params: {
      dummies: [
        { id: 'mm', name: 'marrmale', values: [0, 1] },
        { id: 'mf', name: 'marrfem', values: [1, 1] },
      ],
      base: [0, 0],
    },
  },
];
const loaded: Record<string, ColumnRecipe> = { lwage: { kind: 'log', inputs: ['wage'], params: {} }, tenuresq: { kind: 'power', inputs: ['tenyears'], params: { power: 2 } } };
const frame = { columns, clean, recipes, loaded };

describe('Bad controls: one row per variable', () => {
  test("a variable's powers, logs and interactions, built or loaded, ride with it, a dummy set is one row, each with the variable's ref", () => {
    expect(controlRows(['expersq', 'exper', 'tensq', 'tenxexp', 'lwage', 'marrmale', 'marrfem', 'tenuresq'], frame)).toEqual([
      { key: 'exper', ref: { column: 'exper' }, terms: ['expersq', 'exper'] },
      // Without tenure itself in the model, the row is keyed by its first term.
      { key: 'tensq', ref: { column: 'tenure' }, terms: ['tensq', 'tenxexp', 'tenuresq'] },
      { key: 'lwage', ref: { column: 'wage' }, terms: ['lwage'] },
      { key: 'marrmale', ref: { term: 'mar' }, terms: ['marrmale', 'marrfem'] },
    ]);
  });

  test("a term the frame can't name stays a row of its own, with no ref", () => {
    expect(controlRows(['mystery'], frame)).toEqual([{ key: 'mystery', ref: null, terms: ['mystery'] }]);
  });
});

describe("MLR.3's closest pairs: why two terms move together", () => {
  test('worded from the recipe, built in Model or loaded, that builds one from the other, either way round, else empty', () => {
    expect(pairReason('exper', 'expersq', recipes, frame.loaded)).toBe('a variable and its square');
    expect(pairReason('expersq', 'exper', recipes, frame.loaded)).toBe('a variable and its square');
    expect(pairReason('tenxexp', 'tenyears', recipes, frame.loaded)).toBe('an interaction and one of its parts');
    expect(pairReason('wage', 'lwage', recipes, frame.loaded)).toBe('a variable and its log');
    expect(pairReason('tenyears', 'tenuresq', recipes, frame.loaded)).toBe('a variable and its square');
    expect(pairReason('exper', 'tenyears', recipes, frame.loaded)).toBe('');
  });
});

describe('what the cards store, read for other steps', () => {
  const card = (id: string, answers: Record<string, unknown>): CardState => ({ card: id, status: 'cant-test', answers });

  test('the controls marked debatable, as variable refs, and only well-formed ones', () => {
    expect(debatableControls([], 'ols')).toEqual([]);
    expect(debatableControls([card('mlr4-bad', { debatable: [{ column: 'tenure' }, { term: 'mar' }] })], 'ols')).toEqual([{ column: 'tenure' }, { term: 'mar' }]);
    expect(debatableControls([card('mlr4-bad', { debatable: 'tenure' })], 'ols')).toEqual([]);
  });

  test('fixed and random effects read their own card’s marks', () => {
    const cards = [card('mlr4-bad', { debatable: [{ column: 'tenure' }] }), card('fe4-bad', { debatable: [{ column: 'hours' }] })];
    expect(debatableControls(cards, 'ols')).toEqual([{ column: 'tenure' }]);
    for (const kind of ['fe', 're'] as const) expect(debatableControls(cards, kind)).toEqual([{ column: 'hours' }]);
  });

  test("the grouping column the MLR.2 card names, or null", () => {
    expect(groupingColumn([], 'ols')).toBeNull();
    expect(groupingColumn([card('mlr2', { groups: 'firm' })], 'ols')).toBe('firm');
    expect(groupingColumn([card('mlr2', { groups: null })], 'ols')).toBeNull();
    // '' is the MLR.2 card's "None".
    expect(groupingColumn([card('mlr2', { groups: '' })], 'ols')).toBeNull();
    // A 2SLS model has its own card.
    expect(groupingColumn([card('mlr2', { groups: 'firm' }), card('iv2', { groups: 'south' })], '2sls')).toBe('south');
  });

  test("the cards' ids and names, for the report", () => {
    expect(['mlr4', 'fe4', 'hausman', 'other'].map(cardName)).toEqual(['MLR.4 Zero conditional mean', 'FE.4 Strict exogeneity', 'Fixed or random effects', 'other']);
  });
});
