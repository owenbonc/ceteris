import { describe, expect, test } from 'vitest';
import { robustnessSummary, type ShownCoef } from './robustness';

// p and the conclusion as the engine gives them together: the summary reads only the conclusion and the sign.
const coef = (estimate: number, p: number, significant: boolean, borderline = false): ShownCoef => ({
  state: 'shown',
  term: 'educ',
  estimate,
  se: 0.01,
  classicalSe: 0.01,
  t: 2,
  p,
  ci: [0, 1],
  conclusion: { significant, borderline },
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

  test('significance is the engine’s conclusion, not the row’s own p (rule 10)', () => {
    const main = coef(0.03, 0.01, true);
    // Significant under HC1 at p .04, not under HC3: the engine concludes not significant, borderline, so it doesn't hold.
    expect(robustnessSummary(main, [coef(0.03, 0.04, false, true)])?.holds).toEqual([false]);
    expect(robustnessSummary(main, [coef(0.03, 0.06, true)])).toEqual({ lead: 'Holds in 1 of 1 alternative:', rest: 'same sign, significant at 5%', holds: [true] });
  });

  test('no rows, no line', () => {
    expect(robustnessSummary(coef(1, 0.01, true), [])).toBeNull();
  });
});
