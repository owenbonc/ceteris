// Bad controls asks once per variable (5.6), and what the cards store reads back for Robustness.
import type { CardState, CleanBlock, ColumnRecipe, TermRecipe } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { answersAbout, withAnswers } from './answers';
import { controlRows, pairReason } from './controls';
import { CARDS, debatableControls, groupingColumn, unmatchedAnswers, unmatchedGrouping } from './index';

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
      { key: 'exper', ref: { column: 'exper' }, about: { column: 'exper' }, terms: ['expersq', 'exper'] },
      // Without tenure itself in the model, the row is named by its first term.
      { key: 'tensq', ref: { column: 'tenure' }, about: { column: 'tenure' }, terms: ['tensq', 'tenxexp', 'tenuresq'] },
      { key: 'lwage', ref: { column: 'wage' }, about: { column: 'wage' }, terms: ['lwage'] },
      { key: 'marrmale', ref: { term: 'mar' }, about: { term: 'mar' }, terms: ['marrmale', 'marrfem'] },
    ]);
  });

  test("a term the frame can't name stays a row of its own, with no ref", () => {
    // The log of a variable the data don't have: the answers are about the log itself.
    expect(controlRows(['lwage'], { ...frame, loaded: { lwage: { kind: 'log', inputs: ['pay'], params: {} } } })).toEqual([{ key: 'lwage', ref: null, about: { column: 'lwage' }, terms: ['lwage'] }]);
    expect(controlRows(['mystery'], frame)).toEqual([{ key: 'mystery', ref: null, about: { column: 'mystery' }, terms: ['mystery'] }]);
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
  const about = { column: 'tenure' };
  const card = (id: string, answers: Record<string, unknown>): CardState => ({ card: id, status: 'cant-test', answers });

  test('the controls marked debatable, as variable refs, and only well-formed ones', () => {
    expect(debatableControls([])).toEqual([]);
    expect(debatableControls([card('mlr4-bad', { debatable: [{ column: 'tenure' }, { term: 'mar' }] })])).toEqual([{ column: 'tenure' }, { term: 'mar' }]);
    expect(debatableControls([card('mlr4-bad', { debatable: 'tenure' })])).toEqual([]);
  });

  test('the grouping column the MLR.2 card names, under its name after the Renames, or null', () => {
    const grouped = (groups: unknown) => groupingColumn([card('mlr2', { groups })], clean);
    expect(groupingColumn([], clean)).toBeNull();
    expect(grouped({ column: 'female' })).toBe('female');
    expect(grouped({ column: 'tenure' })).toBe('tenyears');
    expect(grouped(null)).toBeNull();
    // A bare name is no column: it may be another's since.
    expect(grouped('female')).toBeNull();
  });

  test('answers about a variable are found and replaced by its ref, the others kept', () => {
    const others = [{ variable: { term: 'mar' }, channel: 'no' }];
    const stored = withAnswers(withAnswers(others, about, { channel: 'yes' }), about, { caused: 'no' });
    expect(answersAbout(stored, about)).toEqual({ variable: about, channel: 'yes', caused: 'no' });
    expect(answersAbout(withAnswers(stored, about, { channel: 'maybe' }), about)).toMatchObject({ channel: 'maybe', caused: 'no' });
    expect(answersAbout(stored, { term: 'mar' })).toMatchObject({ channel: 'no' });
    expect(answersAbout(stored, { term: 'mar', dummy: 'mm' })).toEqual({});
  });

  test('each answer saved under a bare name is listed, and only the grouping column says no row clusters by it', () => {
    const byName = [
      card('mlr2', { groups: 'south', cut: 'none' }),
      card('mlr4-proxy', { proxy: 'IQ', for: 'ability' }),
      card('mlr4-measurement', { recorded: { educ: 'rounded', wage: 'estimated' } }),
      card('mlr4-bad', { controls: { tenure: { channel: 'maybe' } }, debatable: [about] }),
    ];
    expect(unmatchedAnswers(byName)).toEqual(['the grouping column (south)', 'the proxy column (IQ)', 'how variables were recorded (educ, wage)', 'the questions about controls (tenure)']);
    expect(unmatchedGrouping(byName)).toMatch(/^The grouping column was saved only as the name south, .* no row clusters by it\./);
    const byRef = [
      card('mlr2', { groups: { column: 'south' } }),
      card('mlr4-proxy', { proxy: null }),
      card('mlr4-measurement', { recorded: [{ variable: about, how: 'rounded' }] }),
      card('mlr4-bad', { controls: [{ variable: about, channel: 'no' }] }),
    ];
    for (const cards of [byRef, [], [card('mlr2', { groups: null })]]) expect([unmatchedAnswers(cards), unmatchedGrouping(cards)]).toEqual([[], null]);
  });

  test("the cards' ids and names, for the report", () => {
    expect(CARDS.mlr4.name).toBe('MLR.4 Zero conditional mean');
  });
});
