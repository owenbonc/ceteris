import { describe, expect, test } from 'vitest';
import { robustnessSummary, type Judged } from './robustness';

const coef = (estimate: number, p: number, significant: boolean, ownSignificant = significant, se: Judged['se'] = 'HC1'): Judged => ({
  se,
  coef: { state: 'shown', term: 'educ', estimate, se: 0.01, classicalSe: 0.01, t: 2, p, ci: [0, 1], ownSignificant, conclusion: { significant, borderline: significant !== ownSignificant } },
});

describe('the robustness summary (criterion 14)', () => {
  test('counts the rows that keep the sign and the significance: a sign flip and an insignificant row do not hold', () => {
    const main = coef(0.079, 0.0001, true);
    const rows = [coef(0.08, 0.0002, true), coef(0.07, 0.001, true), coef(-0.02, 0.0001, true), coef(0.05, 0.2, false)];
    expect(robustnessSummary(main, rows)).toEqual({
      lead: 'Holds in 2 of 4 alternatives:',
      rest: 'same sign, significant at 5%',
      holds: [true, true, false, false],
    });
  });

  test('a main estimate of exactly 0 has no sign to share: its rows are zero too', () => {
    const zero = coef(0, 1, false);
    expect(robustnessSummary(zero, [coef(0, 1, false), coef(0.02, 0.4, false)])).toMatchObject({ rest: 'zero too, not significant at 5%', holds: [true, false] });
  });

  test('where the reading is of another size than the coefficient, the line says it counts by the coefficient alone', () => {
    const main = coef(0.03, 0.3, false);
    expect(robustnessSummary(main, [coef(0.02, 0.4, false)], true)?.lead).toBe('The coefficient alone holds in 1 of 1 alternative:');
    const untested: Judged = { se: 'HC1', coef: { state: 'shown', term: 'educ', estimate: 0.03, classicalSe: 0.01, unavailable: 'why' } };
    expect(robustnessSummary(untested, [main], true)?.lead).toBe('The main result’s coefficient alone can’t be tested,');
  });

  test('an insignificant main result holds where a row stays insignificant with the same sign', () => {
    const main = coef(0.03, 0.3, false);
    expect(robustnessSummary(main, [coef(0.02, 0.4, false), coef(0.04, 0.01, true)])).toEqual({
      lead: 'Holds in 1 of 2 alternatives:',
      rest: 'same sign, not significant at 5%',
      holds: [true, false],
    });
  });

  test('P2.1: in a small-sample estimand a row under another SE type is judged by its own verdict, a row under the main SE type by the conclusion (rule 10)', () => {
    const main = coef(0.03, 0.01, true);
    // HC3 concludes significant for every row; classical SEs alone don't, so that row doesn't hold.
    expect(robustnessSummary(main, [coef(0.03, 0.08, true, false, 'classical'), coef(0.03, 0.02, true, true, 'HC0')])?.holds).toEqual([false, true]);
    // The main's own SE type on other rows or terms: significant under HC1 at p .04, not under HC3, so it doesn't hold.
    expect(robustnessSummary(main, [coef(0.03, 0.04, false, true)])?.holds).toEqual([false]);
    // The main result itself keeps the conclusion that follows HC3.
    expect(robustnessSummary(coef(0.03, 0.04, false, true), [coef(0.03, 0.03, false, true, 'HC0')])).toMatchObject({ rest: 'same sign, not significant at 5%', holds: [false] });
    expect(robustnessSummary(main, [coef(0.03, 0.06, true)])).toEqual({ lead: 'Holds in 1 of 1 alternative:', rest: 'same sign, significant at 5%', holds: [true] });
  });

  test('P2.2: a panel estimator’s row, clustered by unit, is judged by its own p beside a main model under another SE type', () => {
    // The engine gives fixed and random effects no HC3, so their conclusion is their own p's verdict.
    expect(robustnessSummary(coef(0.03, 0.01, true), [coef(0.03, 0.2, false, false, 'cluster'), coef(0.02, 0.01, true, true, 'cluster')])?.holds).toEqual([false, true]);
    expect(robustnessSummary(coef(0.03, 0.01, true, true, 'cluster'), [coef(0.03, 0.2, false, false, 'cluster')])?.holds).toEqual([false]);
  });

  const why = 'The outcome doesn’t vary where d1 is 1.';
  const untested = (estimate: number, se: Judged['se'] = 'HC1'): Judged => ({ se, coef: { state: 'shown', term: 'educ', estimate, unavailable: why, classicalSe: 0.01 } });
  const noHc3 = (estimate: number, se: Judged['se'] = 'HC1', ownSignificant = true): Judged => ({
    se,
    coef: { state: 'shown', term: 'educ', estimate, se: 0.01, classicalSe: 0.01, t: 9, p: 0.0001, ci: [0, 1], ownSignificant, hc3: { unavailable: why } },
  });

  test('a row whose significance the data can’t give doesn’t hold, whatever its sign and its other p, and is counted in words (section 8)', () => {
    const main = coef(0.079, 0.0001, true);
    expect(robustnessSummary(main, [coef(0.08, 0.0002, true), untested(0.08), coef(0.05, 0.2, false)])).toEqual({
      lead: 'Holds in 1 of 3 alternatives:',
      rest: 'same sign, significant at 5%; 1 can’t be tested',
      holds: [true, null, false],
    });
    expect(robustnessSummary(coef(0.03, 0.3, false), [untested(0.03), noHc3(0.03)])).toEqual({
      lead: 'Holds in 0 of 2 alternatives:',
      rest: 'same sign, not significant at 5%; 2 can’t be tested',
      holds: [null, null],
    });
  });

  test('a row under another SE type is judged by its own p though the data can’t give HC3’s, and can’t be tested only without its own (5.8)', () => {
    const main = coef(0.079, 0.0001, true);
    const rows = [noHc3(0.08, 'classical'), noHc3(0.08, 'classical', false), noHc3(-0.08, 'HC0'), untested(0.08, 'classical')];
    expect(robustnessSummary(main, rows)).toEqual({
      lead: 'Holds in 1 of 4 alternatives:',
      rest: 'same sign, significant at 5%; 1 can’t be tested',
      holds: [true, false, false, null],
    });
  });

  test('with the main result’s own significance not given there is no count, and the line says so', () => {
    for (const main of [untested(0.08), noHc3(0.08)]) {
      const summary = robustnessSummary(main, [coef(0.08, 0.0002, true), untested(0.08)]);
      expect(summary).toEqual({ lead: 'The main result can’t be tested,', rest: 'so there is no count of the alternatives it holds in' });
    }
  });

  test('no rows, no line', () => {
    expect(robustnessSummary(coef(1, 0.01, true), [])).toBeNull();
  });
});
