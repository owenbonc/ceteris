import { describe, expect, it } from 'vitest';
import { plain } from '../../../ui/name';
import { panelNotes } from './notes';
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

  it('names what it left out without a reason until the engine gives it', () => {
    expect(plain(leftOutWords(leftOut(['union', 'educ', 'd81'], ['union'], null, new Set(['d81'])), panel))).toBe('Leaves out educ, and the period dummies, which are the same for every nr in a year.');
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

describe('the notes beside a panel model’s card', () => {
  const on = (kind: 'fe' | 're', se: 'nr' | 'region' | 'classical', card: keyof ReturnType<typeof panelNotes> | 'fe4' | 're4', tab: keyof ReturnType<typeof panelNotes> = 'fe4-omitted') =>
    panelNotes({ focus: 'union', outcome: 'lwage', unit: 'nr', kind, clusterBy: se === 'classical' ? null : se })[card === 'fe4' || card === 're4' ? tab : card].map(([, text]) => text).join(' ');

  it('tell random effects that what is fixed about a unit still biases it, and fixed effects that it is held constant', () => {
    expect(on('fe', 'nr', 'fe4')).toContain('Only what changes over time within nr.');
    expect(on('re', 'nr', 're4')).toContain('Random effects doesn’t hold constant what is fixed about it');
    expect(on('re', 'nr', 're4', 'fe4-measurement')).toContain('part of');
    expect(on('fe', 'nr', 'fe4', 'fe4-measurement')).toContain('Comparing an nr with itself');
  });

  it('claim the SEs hold without equal spread only when they are clustered', () => {
    expect(on('fe', 'nr', 'fe5')).toContain('are right whether it holds or not');
    expect(on('fe', 'classical', 'fe5')).not.toContain('are right whether it holds or not');
    expect(on('fe', 'classical', 'fe5')).toContain('Classical SEs need it');
    // SEs clustered above the unit are named by their own column, wherever they are named.
    for (const card of ['fe5', 'fe6'] as const) expect(on('fe', 'region', card)).toMatch(/SEs clustered by region/);
    expect(on('fe', 'region', 'hausman')).toContain('errors of one region to move together');
  });
});
