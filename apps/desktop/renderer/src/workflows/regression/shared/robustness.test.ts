import { describe, expect, test } from 'vitest';
import { robustnessSummary, type Judged } from './robustness';

// p and the conclusion as the engine gives them together: the summary reads only the conclusion and the sign.
const coef = (estimate: number, p: number, significant: boolean, ownSignificant = significant, se: Judged['se'] = 'HC1'): Judged => ({
  se,
  coef: { state: 'shown', term: 'educ', estimate, se: 0.01, classicalSe: 0.01, t: 2, p, ci: [0, 1], conclusion: { significant, borderline: significant !== ownSignificant, ownSignificant } },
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

  test('no rows, no line', () => {
    expect(robustnessSummary(coef(1, 0.01, true), [])).toBeNull();
  });
});
