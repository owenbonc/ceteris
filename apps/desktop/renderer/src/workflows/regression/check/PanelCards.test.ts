import { describe, expect, it } from 'vitest';
import { plain } from '../../../ui/name';
import { hausmanFinding, leftOut, leftOutWords } from './PanelCards';

const panel = { unit: 'nr', time: 'year' };
const said = (regressors: string[], compared: string[], neverChange: string[], collinear: string[][] = [], time: string | null = 'year') =>
  plain(leftOutWords(leftOut(regressors, compared, { neverChange, collinear: collinear.map((terms) => ({ terms, leaveOut: null })) }, new Set(['d81', 'd82'])), { ...panel, time }));

describe('what the Hausman test left out, and why (P2.2)', () => {
  it('names each regressor by its reason, and the period dummies as one', () => {
    expect(said(['union', 'educ', 'd81', 'd82'], ['union'], ['educ'])).toBe('Leaves out educ, which never changes within nr, and the period dummies, which are the same for every nr in a year.');
    expect(said(['union', 'educ', 'black'], ['union'], ['educ', 'black'])).toBe('Leaves out educ and black, which never change within nr.');
    expect(said(['union', 'educ', 'exper', 'd81'], ['union'], ['educ'], [['exper', 'd81']])).toBe(
      'Leaves out educ, which never changes within nr, exper, which the unit effects and the other regressors already hold, and the period dummies, which are the same for every nr in a year.',
    );
  });

  it('says a regressor every unit shares is the same in a period, with or without a time column', () => {
    expect(said(['union', 'cpi'], ['union'], [])).toBe('Leaves out cpi, which is the same for every nr in a year.');
    expect(said(['union', 'cpi'], ['union'], [], [], null)).toBe('Leaves out cpi, which is the same for every nr in a period.');
  });
});

describe('the Hausman card’s row', () => {
  it('reads the verdict for the estimator chosen, and only for the rest when the test can’t speak for the variable of interest', () => {
    expect((['re', 'fe'] as const).flatMap((kind) => [true, false].map((rejects) => hausmanFinding(kind, rejects, null)))).toEqual([
      'Rejects: the estimates differ',
      'No evidence against',
      'Consistent with fixed effects',
      'No evidence that they differ',
    ]);
    expect(hausmanFinding('re', true, 'educ')).toBe('Can’t speak for educ; rejects for the rest');
  });
});
