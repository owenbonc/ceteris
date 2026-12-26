import { describe, expect, test } from 'vitest';
import { asTable, judgingHc3, robustnessSummary, type Judged } from './robustness';
import type { Read } from './verdict';

const alone = (se: Judged['se'], effect: Read['effect']): Judged => ({ se, reads: [{ effect, where: '', label: 'educ' }] });
const coef = (estimate: number, p: number, significant: boolean, ownSignificant = significant, se: Judged['se'] = 'HC1'): Judged =>
  alone(se, { estimate, se: 0.01, t: 2, p, ci: [0, 1], ownSignificant, conclusion: { significant, borderline: significant !== ownSignificant } });
/** Judged by effects read at values: each one's place, estimate and verdict. */
const read = (...effects: [where: string, estimate: number, significant: boolean | null][]): Judged => ({
  se: 'HC1',
  reads: effects.map(([where, estimate, significant]) => ({ where, label: `educ’s effect ${where}`, effect: significant === null ? { estimate, unavailable: why } : (coef(estimate, 0.01, significant).reads[0] as Read).effect })),
});
const why = 'The outcome doesn’t vary where d1 is 1.';

describe('the robustness summary (criterion 14)', () => {
  test('counts the rows that keep the sign and the significance: a sign flip and an insignificant row do not hold', () => {
    const main = coef(0.079, 0.0001, true);
    const rows = [coef(0.08, 0.0002, true), coef(0.07, 0.001, true), coef(-0.02, 0.0001, true), coef(0.05, 0.2, false)];
    expect(robustnessSummary(main, rows)).toEqual({
      lead: 'Holds in 2 of 4 alternatives:',
      rest: 'same sign, significant at 5%',
      holds: [[true], [true], [false], [false]],
    });
  });

  test('a main estimate of exactly 0 has no sign to share: its rows are zero too', () => {
    const zero = coef(0, 1, false);
    expect(robustnessSummary(zero, [coef(0, 1, false), coef(0.02, 0.4, false)])).toMatchObject({ rest: 'zero too, not significant at 5%', holds: [[true], [false]] });
  });

  test('an insignificant main result holds where a row stays insignificant with the same sign', () => {
    const main = coef(0.03, 0.3, false);
    expect(robustnessSummary(main, [coef(0.02, 0.4, false), coef(0.04, 0.01, true)])).toEqual({
      lead: 'Holds in 1 of 2 alternatives:',
      rest: 'same sign, not significant at 5%',
      holds: [[true], [false]],
    });
  });

  test('P2.1: in a small-sample estimand a row under another SE type is judged by its own verdict, a row under the main SE type by the conclusion (rule 10)', () => {
    const main = coef(0.03, 0.01, true);
    // HC3 concludes significant for every row; classical SEs alone don't, so that row doesn't hold.
    expect(robustnessSummary(main, [coef(0.03, 0.08, true, false, 'classical'), coef(0.03, 0.02, true, true, 'HC0')])?.holds).toEqual([[false], [true]]);
    // The main's own SE type on other rows or terms: significant under HC1 at p .04, not under HC3, so it doesn't hold.
    expect(robustnessSummary(main, [coef(0.03, 0.04, false, true)])?.holds).toEqual([[false]]);
    // The main result itself keeps the conclusion that follows HC3.
    expect(robustnessSummary(coef(0.03, 0.04, false, true), [coef(0.03, 0.03, false, true, 'HC0')])).toMatchObject({ rest: 'same sign, not significant at 5%', holds: [[false]] });
    expect(robustnessSummary(main, [coef(0.03, 0.06, true)])).toEqual({ lead: 'Holds in 1 of 1 alternative:', rest: 'same sign, significant at 5%', holds: [[true]] });
  });

  test('P2.2: a panel estimator’s row, clustered by unit, is judged by its own p beside a main model under another SE type', () => {
    // The engine gives fixed and random effects no HC3, so their conclusion is their own p's verdict.
    expect(robustnessSummary(coef(0.03, 0.01, true), [coef(0.03, 0.2, false, false, 'cluster'), coef(0.02, 0.01, true, true, 'cluster')])?.holds).toEqual([[false], [true]]);
    expect(robustnessSummary(coef(0.03, 0.01, true, true, 'cluster'), [coef(0.03, 0.2, false, false, 'cluster')])?.holds).toEqual([[false]]);
  });

  const untested = (estimate: number, se: Judged['se'] = 'HC1'): Judged => alone(se, { estimate, unavailable: why });
  const noHc3 = (estimate: number, se: Judged['se'] = 'HC1', ownSignificant = true): Judged =>
    alone(se, { estimate, se: 0.01, t: 9, p: 0.0001, ci: [0, 1], ownSignificant, hc3: { unavailable: why } });

  test('a row whose significance the data can’t give doesn’t hold, whatever its sign and its other p, and is counted in words (section 8)', () => {
    const main = coef(0.079, 0.0001, true);
    expect(robustnessSummary(main, [coef(0.08, 0.0002, true), untested(0.08), coef(0.05, 0.2, false)])).toEqual({
      lead: 'Holds in 1 of 3 alternatives:',
      rest: 'same sign, significant at 5%; 1 can’t be tested',
      holds: [[true], [null], [false]],
    });
    expect(robustnessSummary(coef(0.03, 0.3, false), [untested(0.03), noHc3(0.03)])).toEqual({
      lead: 'Holds in 0 of 2 alternatives:',
      rest: 'same sign, not significant at 5%; 2 can’t be tested',
      holds: [[null], [null]],
    });
  });

  test('a row under another SE type is judged by its own p though the data can’t give HC3’s, and can’t be tested only without its own (5.8)', () => {
    const main = coef(0.079, 0.0001, true);
    const rows = [noHc3(0.08, 'classical'), noHc3(0.08, 'classical', false), noHc3(-0.08, 'HC0'), untested(0.08, 'classical')];
    expect(robustnessSummary(main, rows)).toEqual({
      lead: 'Holds in 1 of 4 alternatives:',
      rest: 'same sign, significant at 5%; 1 can’t be tested',
      holds: [[true], [false], [false], [null]],
    });
  });

  test('with the main result’s own significance not given there is no count, and the line says so', () => {
    for (const main of [untested(0.08), noHc3(0.08)]) {
      const summary = robustnessSummary(main, [coef(0.08, 0.0002, true), untested(0.08)]);
      expect(summary).toEqual({ lead: 'The main result can’t be tested,', rest: 'so there is no count of the alternatives it holds in' });
    }
  });

  test('read at 0 and at 1, a row’s effect is held against the main result’s at the same value, and the row holds when both do (5.8)', () => {
    const main = read(['at female = 0', 0.09, true], ['at female = 1', 0.02, false]);
    const rows = [
      read(['at female = 0', 0.08, true], ['at female = 1', 0.03, false]),
      read(['at female = 0', 0.08, true], ['at female = 1', 0.03, true]),
      read(['at female = 0', 0.08, true], ['at female = 1', -0.03, false]),
      read(['at female = 0', 0.08, true], ['at female = 1', 0.03, null]),
      // One effect fails, so the row does, whatever the other would say.
      read(['at female = 0', -0.08, true], ['at female = 1', 0.03, null]),
    ];
    expect(robustnessSummary(main, rows)).toEqual({
      lead: 'Holds in 1 of 5 alternatives:',
      rest: 'same sign, significant at 5% at female = 0, not significant at 5% at female = 1; 1 can’t be tested',
      holds: [[true, true], [true, false], [true, false], [true, null], [false, null]],
    });
    const alike = read(['at female = 0', 0.09, true], ['at female = 1', 0.07, true]);
    expect(robustnessSummary(alike, [alike])).toMatchObject({ lead: 'Holds in 1 of 1 alternative:', rest: 'same sign, significant at 5%' });
    // One of the main result's two can't be tested, so its claim can't.
    expect(robustnessSummary(read(['at female = 0', 0.09, true], ['at female = 1', 0.02, null]), rows)?.holds).toBeUndefined();
  });

  test('where the two aren’t read at the same values, every effect of the row’s is held against every one of the main result’s (5.8)', () => {
    const both = read(['at female = 0', 0.09, true], ['at female = 1', 0.07, true]);
    const differ = read(['at female = 0', 0.09, true], ['at female = 1', 0.02, false]);
    const one = coef(0.08, 0.001, true);
    expect(robustnessSummary(both, [one, read(['at married = 0', 0.05, true], ['at married = 1', 0.06, false])])?.holds).toEqual([[true], [true, false]]);
    expect(robustnessSummary(differ, [one, coef(0.08, 0.3, false)])?.holds).toEqual([[false], [false]]);
    expect(robustnessSummary(one, [both, differ])?.holds).toEqual([[true, true], [true, false]]);
    // A mean over other rows is another value, and the row is held against the one effect the main result has.
    expect(robustnessSummary(read(['at educ = 12.56 (its mean)', 0.1, true]), [read(['at educ = 12.54 (its mean)', 0.09, true])])?.holds).toEqual([[true]]);
  });

  test('the same value of a variable renamed since is the same place, whatever each reading calls it (5.8)', () => {
    const at = (name: string) => {
      const both = read([`at ${name} = 0`, 0.09, true], [`at ${name} = 1`, 0.02, false]);
      return { ...both, reads: both.reads.map((r, i) => ({ ...r, place: `woman = ${String(i)}` })) };
    };
    expect(robustnessSummary(at('woman'), [at('female')])?.holds).toEqual([[true, true]]);
  });

  test('a row whose reading the engine refuses can’t be tested, and without the main result’s there is no count (5.8)', () => {
    const refused: Judged = { se: 'HC1', reads: [], refused: 'The mean of x is 0.' };
    const main = coef(0.079, 0.0001, true);
    expect(robustnessSummary(main, [refused, main])).toEqual({ lead: 'Holds in 1 of 2 alternatives:', rest: 'same sign, significant at 5%; 1 can’t be tested', holds: [[null], [true]] });
    expect(robustnessSummary(refused, [main])).toEqual({ lead: 'The main result can’t be tested,', rest: 'so there is no count of the alternatives it holds in' });
  });

  test('no rows, no line', () => {
    expect(robustnessSummary(coef(1, 0.01, true), [])).toBeNull();
  });
});

describe('the robustness table’s lines (5.8)', () => {
  const atMean = 'at lexper = 2.394 (its mean)';
  const words = (models: Judged[]) => {
    const { models: drawn, whereOf } = asTable(models);
    return drawn.map(({ reads }) => reads.map((r) => [r.effect.estimate, whereOf(r)]));
  };

  test('where each is read is said once any row’s is of a mean or a value, and never otherwise', () => {
    expect(words([coef(0.08, 0.01, true), coef(0.07, 0.01, true)])).toEqual([[[0.08, '']], [[0.07, '']]]);
    expect(words([read(['at educ = 12.56 (its mean)', 0.1, true]), coef(0.07, 0.01, true)])).toEqual([[[0.1, 'at educ = 12.56 (its mean)']], [[0.07, 'the same at every value']]]);
  });

  test('once one row’s effect is per 1 percent, every row’s is', () => {
    const plain: Judged = { ...coef(1.14, 0.01, true), perPercent: coef(0.0114, 0.01, true).reads };
    const square = read([atMean, 0.0033, true]);
    const squared: Judged = { ...square, perPercent: square.reads };
    expect(words([plain, plain])).toEqual([[[1.14, '']], [[1.14, '']]]);
    expect(words([plain, squared])).toEqual([[[0.0114, 'per 1%, the same at every value']], [[0.0033, `per 1%, ${atMean}`]]]);
  });

  test('a value-read row that has no size per 1 percent changes no other row’s units', () => {
    const plain: Judged = { ...coef(1.14, 0.01, true), perPercent: coef(0.0114, 0.01, true).reads };
    expect(words([plain, read([atMean, 0.3, true])])).toEqual([[[1.14, 'the same at every value']], [[0.3, atMean]]]);
  });

  test('HC3’s column judges the rows under the main result’s SE type alone', () => {
    const hc3 = { se: 0.02, t: 1, p: 0.3, ci: [0, 1] as [number, number] };
    const effect = { ...(read([atMean, 0.0033, true]).reads[0] as Read).effect, hc3 } as Read['effect'];
    expect(judgingHc3(effect, 'HC1', 'HC1')).toBe(hc3);
    expect(judgingHc3(effect, 'classical', 'HC1')).toBeUndefined();
  });
});
