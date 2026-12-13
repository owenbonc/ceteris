import { describe, expect, test } from 'vitest';
import type { ShownCoef } from '../result/reading';
import { holds, summaryOf } from './summary';

const coef = (estimate: number, p: number, hc3p?: number): ShownCoef => ({
  state: 'shown',
  term: 'educ',
  estimate,
  se: 0.01,
  classicalSe: 0.01,
  t: 2,
  p,
  ci: [0, 1],
  ...(hc3p !== undefined && { hc3: { se: 0.011, t: 1.9, p: hc3p, ci: [0, 1] } }),
});

describe('the robustness summary (criterion 14)', () => {
  test('counts the rows that keep the sign and the significance: a sign flip and an insignificant row do not hold', () => {
    const main = coef(0.079, 0.0001);
    const rows = [coef(0.08, 0.0002), coef(0.07, 0.001), coef(-0.02, 0.0001), coef(0.05, 0.2)];
    expect(rows.map((row) => holds(main, row))).toEqual([true, true, false, false]);
    expect(summaryOf(main, rows)).toEqual({ lead: 'Holds in 2 of 4 alternatives:', rest: 'same sign, significant at 5%' });
  });

  test('an insignificant main result holds where a row stays insignificant with the same sign', () => {
    const main = coef(0.03, 0.3);
    expect(summaryOf(main, [coef(0.02, 0.4), coef(0.04, 0.01)])).toEqual({ lead: 'Holds in 1 of 2 alternatives:', rest: 'same sign, not significant at 5%' });
  });

  test('significance follows HC3 where the row carries it (rule 10)', () => {
    const main = coef(0.03, 0.01);
    // Significant under HC1, not under HC3: the conclusion follows HC3, so the row does not hold.
    expect(holds(main, coef(0.03, 0.04, 0.06))).toBe(false);
    expect(summaryOf(main, [coef(0.03, 0.04, 0.03)])).toEqual({ lead: 'Holds in 1 of 1 alternative:', rest: 'same sign, significant at 5%' });
  });

  test('no rows, no line', () => {
    expect(summaryOf(coef(1, 0.01), [])).toBeNull();
  });
});
