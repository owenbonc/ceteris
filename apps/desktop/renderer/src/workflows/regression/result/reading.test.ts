import type { HelperRequest, HelperView } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { conclusionOf, readsOf, whereOf, type ShownCoef } from '../shared';
import { foundSign, percentTooLarge, significanceOf, sizeOf } from './reading';

// p and the conclusion as the engine gives them together.
const coef = (estimate: number, p: number, conclusion: Extract<ShownCoef, { conclusion: unknown }>['conclusion'], hc3p?: number): ShownCoef => ({
  state: 'shown',
  term: 'educ',
  estimate,
  se: 0.0074,
  classicalSe: 0.0072,
  t: 10.66,
  p,
  ci: [0.06437, 0.09345],
  ownSignificant: p < 0.05,
  conclusion,
  ...(hc3p !== undefined && {
    hc3: { se: 0.0081, t: 1.9, p: hc3p, ci: [-0.001, 0.06] },
  }),
});
const significant = { significant: true, borderline: false };
const ci = { se: 0.8, ci: [6.6, 9.8] as [number, number] };
// A combination of coefficients carries its own t, p and verdicts.
const told = { ...ci, t: 9.9, p: 0.0001, ownSignificant: true, conclusion: significant };
const none: ReadonlySet<string> = new Set();
const size = (helpers: { request: HelperRequest; view: HelperView }[], estimate = 0.07891) =>
  sizeOf({
    coef: coef(estimate, 0.0001, significant),
    helpers,
    focus: 'educ',
    outcome: 'lwage',
    level: 'wage',
    focusLevel: 'educ',
    dummies: none,
  });

describe('the reading on Result (5.7, rule 10)', () => {
  test('reads the engine’s conclusion, beside the model’s own p without the HC3 column', () => {
    expect(conclusionOf(coef(0.03, 0.04, significant))).toEqual({
      significant: true,
      borderline: false,
      p: 0.04,
      followsHc3: false,
    });
  });

  test('under the small-sample rule it shows HC3’s p, and borderline is the engine’s', () => {
    expect(conclusionOf(coef(0.031, 0.04243, { significant: false, borderline: true }, 0.0585))).toEqual({
      significant: false,
      borderline: true,
      p: 0.0585,
      followsHc3: true,
    });
  });

  test('with an SE the conclusion follows not given, there is no conclusion and no p, only why (section 8)', () => {
    const own = 'The outcome doesn’t vary where d1 is 1.';
    const small = 'One row decides this one alone.';
    const kept = { state: 'shown' as const, term: 'educ', estimate: -0.03, classicalSe: 0.0072 };
    const column = { se: 0.0081, t: 9, p: 0.0001, ci: [-0.05, -0.01] as [number, number] };
    expect(conclusionOf({ ...kept, unavailable: own })).toEqual({ followsHc3: false, unavailable: own });
    expect(conclusionOf({ ...kept, unavailable: own, hc3: column })).toEqual({ followsHc3: true, unavailable: own });
    expect(conclusionOf({ ...kept, ...column, ownSignificant: true, hc3: { unavailable: small } })).toEqual({ followsHc3: true, unavailable: small });
    // Neither column given: the conclusion would follow HC3, so its reason is the one that counts (rule 10).
    expect(conclusionOf({ ...kept, unavailable: own, hc3: { unavailable: small } })).toEqual({ followsHc3: true, unavailable: small });
  });

  test('leads with the size from the helper about the variable of interest, in plain units', () => {
    const logs: HelperRequest = { kind: 'logs', term: 'educ' };
    const view: HelperView = {
      state: 'shown',
      kind: 'logs',
      form: 'log-level',
      effect: { estimate: 7.891, ...told },
      exact: { estimate: 8.211, ...ci },
    };
    expect(size([{ request: logs, view }])).toBe('+8.21% wage per one more educ');
    expect(size([{ request: logs, view: { ...view, form: 'log-log', exact: undefined } }])).toBe('+7.89% wage per 1% more educ');
  });

  test('a square reads the marginal effect at the mean before a log reading; no helper reads the estimate', () => {
    const quadratic: HelperRequest = {
      kind: 'quadratic',
      term: 'educ',
      square: 'educsq',
    };
    const helpers: { request: HelperRequest; view: HelperView }[] = [
      {
        request: { kind: 'logs', term: 'educ' },
        view: {
          state: 'shown',
          kind: 'logs',
          form: 'log-level',
          effect: { estimate: 7.9, ...told },
        },
      },
      {
        request: quadratic,
        view: {
          state: 'shown',
          kind: 'quadratic',
          form: 'level',
          at: 12.56,
          marginal: { estimate: 0.0521, ...told },
          turningPoint: { estimate: 30, ...ci },
          sharePast: 0,
        },
      },
      {
        request: { kind: 'logs', term: 'exper' },
        view: {
          state: 'shown',
          kind: 'logs',
          form: 'log-level',
          effect: { estimate: 1, ...told },
        },
      },
    ];
    expect(size(helpers)).toBe('+0.052 lwage per one more educ at educ = 12.560 (its mean)');
    expect(size([], -0.5414)).toBe('−0.541 lwage per one more educ');
    expect(
      size(
        [
          {
            request: quadratic,
            view: { state: 'withheld', kind: 'quadratic', terms: ['educ'] },
          },
        ],
        0.1,
      ),
    ).toBe('+0.100 lwage per one more educ');
  });

  test('an interaction with a 0/1 variable reads at 0 and at 1, both in the line; a continuous one at its mean', () => {
    const interaction: HelperRequest = { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] };
    const view = (ats: number[]): HelperView => ({ state: 'shown', kind: 'interaction', form: 'level', effects: ats.map((at, i) => ({ at, estimate: 0.08 - 0.03 * i, ...told })) });
    expect(size([{ request: interaction, view: view([0, 1]) }])).toBe('+0.080 lwage per one more educ at female = 0, +0.050 at female = 1');
    const atMean: HelperRequest = { kind: 'interaction', term: 'educ', by: 'exper', interaction: 'educ_exper' };
    expect(size([{ request: atMean, view: view([17.0175]) }])).toBe('+0.080 lwage per one more educ at exper = 17.018 (its mean)');
  });

  test('a 0/1 variable of interest compares its two groups, other things equal, never one more of it (5.7)', () => {
    const female = (helpers: { request: HelperRequest; view: HelperView }[]) =>
      sizeOf({ coef: { ...coef(-0.2967, 0.0001, significant), term: 'female' }, helpers, focus: 'female', outcome: 'lwage', level: 'wage', focusLevel: 'female', dummies: new Set(['female']) });
    expect(female([])).toBe('−0.297 lwage for female = 1 against female = 0, other things equal');
    const logs: HelperView = { state: 'shown', kind: 'logs', form: 'log-level', effect: { estimate: -29.67, ...told }, exact: { estimate: -25.67, ...ci } };
    expect(female([{ request: { kind: 'logs', term: 'female' }, view: logs }])).toBe('−25.67% wage for female = 1 against female = 0, other things equal');
    const interaction: HelperRequest = { kind: 'interaction', term: 'female', by: 'educ', interaction: 'female_educ' };
    const atMean: HelperView = { state: 'shown', kind: 'interaction', form: 'level', effects: [{ at: 12.56, estimate: -0.31, ...told }] };
    expect(female([{ request: interaction, view: atMean }])).toBe('−0.310 lwage for female = 1 against female = 0 at educ = 12.560 (its mean)');
  });

  test('P2.1: a product of two 0/1 variables of interest reads as the extra gap in the outcome’s own units, never a percentage', () => {
    const fm = (estimate: number, helpers: { request: HelperRequest; view: HelperView }[] = []) =>
      sizeOf({
        coef: { ...coef(estimate, 0.0001, significant), term: 'female_married' },
        helpers,
        focus: 'female_married',
        outcome: 'lwage',
        level: 'wage',
        focusLevel: 'female_married',
        dummies: new Set(['female_married']),
        gap: { term: 'female_married', of: 'married', at: 'female' },
      });
    expect(fm(-0.3006)).toBe('The gap between married = 1 and married = 0 is 0.301 lwage lower at female = 1 than at female = 0, other things equal');
    expect(fm(0.1234)).toBe('The gap between married = 1 and married = 0 is 0.123 lwage higher at female = 1 than at female = 0, other things equal');
    expect(fm(0)).toBe('The gap between married = 1 and married = 0 is no different at female = 1 than at female = 0, other things equal');
    // In a further interaction the extra gap changes with the third variable, so it reads at its value.
    const request: HelperRequest = { kind: 'interaction', term: 'female_married', by: 'educ', interaction: 'fm_educ' };
    const view: HelperView = { state: 'shown', kind: 'interaction', form: 'log-level', effects: [{ at: 12.5627, estimate: -0.2512, ...told }] };
    expect(fm(-0.9, [{ request, view }])).toBe('The gap between married = 1 and married = 0 is 0.251 lwage lower at female = 1 than at female = 0 at educ = 12.563 (its mean)');
  });

  test('with more than one term built from the variable of interest, the size is its effect at the averages, each mean named as Check names it', () => {
    const read = (focus: string, dummies: string[], view: Extract<HelperView, { state: 'shown'; kind: 'average' }>, gap?: Parameters<typeof sizeOf>[0]['gap']) =>
      sizeOf({ coef: { ...coef(0.9, 0.9, significant), term: focus }, helpers: [{ request: { kind: 'average', term: focus }, view }], focus, outcome: 'lwage', level: 'wage', focusLevel: focus, dummies: new Set(dummies), gap });
    const at = { exper: 17.0171, female: 0.479 };
    const average = { state: 'shown', kind: 'average', form: 'log-level', at, effect: { estimate: 0.083, ...told, exact: { estimate: 8.654, ...ci } } } as const;
    expect(read('educ', ['female'], average)).toBe('+8.65% wage per one more educ, at the average exper (17.017) and the share of female (0.479)');
    expect(read('educ', ['female'], { ...average, form: 'level', effect: { estimate: -3.374, ...told } })).toBe('−3.374 lwage per one more educ, at the average exper (17.017) and the share of female (0.479)');
    expect(read('fm', ['fm'], { ...average, at: { educ: 12.5627 }, effect: { estimate: -0.2512, ...told } }, { term: 'fm', of: 'married', at: 'female' })).toBe(
      'The gap between married = 1 and married = 0 is 0.251 lwage lower at female = 1 than at female = 0, at the average educ (12.563), other things equal',
    );
  });

  describe('the verdict is of the size it stands beside, never of the coefficient at 0 (5.7)', () => {
    // educ's own coefficient, its effect at 0, is positive and significant throughout.
    const own = coef(0.9, 0.0001, significant);
    const not = { significant: false, borderline: false };
    const square: HelperRequest = { kind: 'quadratic', term: 'educ', square: 'educsq' };
    const byFemale: HelperRequest = { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] };
    const quadratic = (marginal: object): HelperView => ({ state: 'shown', kind: 'quadratic', form: 'level', at: 12.56, marginal, turningPoint: { estimate: 30, ...ci }, sharePast: 0 }) as HelperView;
    const both = (first: object, second: object): HelperView => ({ state: 'shown', kind: 'interaction', form: 'level', effects: [{ at: 0, ...first }, { at: 1, ...second }] }) as HelperView;
    const reads = (request: HelperRequest, view: HelperView) => readsOf(own, [{ request, view }], 'educ', none);

    test('at a mean: its p, its sign and its row, not the coefficient’s', () => {
      const found = reads(square, quadratic({ estimate: -0.02, ...ci, t: -1.2, p: 0.2134, conclusion: not }));
      expect(significanceOf(found)).toBe('not significant at 5% (p = 0.213)');
      expect(foundSign(found)).toBe('−');
      expect(found.map(({ label }) => label)).toEqual(['educ’s effect at educ = 12.560 (its mean)']);
      const typed = reads({ ...square, at: 20 }, { ...quadratic({ estimate: -0.02, ...told }), at: 20 } as HelperView);
      expect(typed.map(({ label }) => label)).toEqual(['educ’s effect at educ = 20']);
      expect(significanceOf(typed)).toBe('p < 0.001');
    });

    test('at 0 and at 1: each effect’s own verdict and sign, said once where they agree', () => {
      const found = reads(byFemale, both({ estimate: 0.08, ...told }, { estimate: -0.01, ...ci, t: -1, p: 0.21, conclusion: not }));
      expect(significanceOf(found)).toBe('p < 0.001 at female = 0, not significant at 5% (p = 0.210) at female = 1');
      expect(foundSign(found)).toBe('+ at female = 0, − at female = 1');
      const same = reads(byFemale, both({ estimate: 0.08, ...told }, { estimate: 0.05, ...told }));
      expect(significanceOf(same)).toBe('p < 0.001');
      expect(foundSign(same)).toBe('+');
    });

    test('borderline and an SE that can’t be given are the effect’s own, and are named by where it is read', () => {
      const hc3 = { se: 1, t: 1.9, p: 0.06, ci: [-1, 2] as [number, number] };
      const found = reads(byFemale, both({ estimate: 0.08, ...told, p: 0.04, ownSignificant: true, conclusion: { significant: false, borderline: true }, hc3 }, { estimate: 0.05, unavailable: 'No SE here.', hc3 }));
      expect(significanceOf(found)).toBe('borderline at female = 0, the data can’t test it at female = 1');
      expect(whereOf(found, ({ effect }) => 'conclusion' in effect && effect.conclusion.borderline)).toBe(' at female = 0');
      expect(whereOf(found, () => true)).toBe('');
      expect(conclusionOf(found[1]?.effect ?? own)).toMatchObject({ unavailable: 'No SE here.' });
    });

    test('a row is per 1% only where its figure is: with the variable of interest alone logged, not for an elasticity', () => {
      const of = (form: 'level-log' | 'log-log') => reads(square, { ...quadratic({ estimate: 0.01, ...told }), form } as HelperView)[0]?.label;
      expect(of('level-log')).toBe('educ’s effect per 1% at educ = 12.560 (its mean)');
      expect(of('log-log')).toBe('educ’s effect at educ = 12.560 (its mean)');
    });

    test('a withheld helper, one of another variable and a plain log reading leave the coefficient’s own row', () => {
      expect(reads(square, { state: 'withheld', kind: 'quadratic', terms: ['educ'] })).toEqual([{ effect: own, where: '', label: 'educ' }]);
      expect(reads({ ...square, term: 'exper' }, quadratic({ estimate: 1, ...told }))[0]?.effect).toBe(own);
      expect(reads({ kind: 'logs', term: 'educ' }, { state: 'shown', kind: 'logs', form: 'log-level', effect: { estimate: 7.9, ...told } })[0]?.effect).toBe(own);
    });
  });

  test('an estimate of exactly 0 reads with no sign before it, and is found zero', () => {
    expect(size([], 0)).toBe('0.000 lwage per one more educ');
    expect(foundSign(readsOf(coef(0, 0.9, { significant: false, borderline: false }), [], 'educ', none))).toBe('zero');
  });

  test('with a logged outcome a square or an interaction reads the engine’s exact percentage change, never log points (C12)', () => {
    const interaction: HelperRequest = { kind: 'interaction', term: 'educ', by: 'female', interaction: 'educ_female', at: [0, 1] };
    const effects = [
      { at: 0, estimate: 0.09027, ...told, exact: { estimate: 9.448, ...ci } },
      { at: 1, estimate: 0.08303, ...told, exact: { estimate: 8.658, ...ci } },
    ];
    const byFemale: HelperView = { state: 'shown', kind: 'interaction', form: 'log-level', effects };
    expect(size([{ request: interaction, view: byFemale }])).toBe('+9.45% wage per one more educ at female = 0, +8.66% at female = 1');
    const quadratic: HelperRequest = { kind: 'quadratic', term: 'educ', square: 'educsq' };
    const marginal = { estimate: 0.1004, ...told, exact: { estimate: 10.56, ...ci } };
    const square: HelperView = { state: 'shown', kind: 'quadratic', form: 'log-level', at: 12.5627, marginal, turningPoint: { estimate: 30, ...ci }, sharePast: 0 };
    expect(size([{ request: quadratic, view: square }])).toBe('+10.56% wage per one more educ at educ = 12.563 (its mean)');
    const elasticity: HelperView = { state: 'shown', kind: 'interaction', form: 'log-log', effects: [{ at: 17.18, estimate: 0.2544, ...told }] };
    const byRoe: HelperRequest = { kind: 'interaction', term: 'educ', by: 'roe', interaction: 'educ_roe' };
    expect(size([{ request: byRoe, view: elasticity }])).toBe('+0.25% wage per 1% more educ at roe = 17.180 (its mean)');
  });

  test('with a logged outcome and no exact percentage from the engine, the reading is in log points of the outcome, as the detectable effect is (5.7)', () => {
    // The engine's answers for rate in [1e-6, 5e-6] under lwage (seed 7, 400 rows, HC1): e^b is beyond a float, so it leaves exact out.
    const rate = (estimate: number, helpers: { request: HelperRequest; view: HelperView }[]) =>
      sizeOf({ coef: { ...coef(estimate, 0.59, { significant: false, borderline: false }), term: 'rate' }, helpers, focus: 'rate', outcome: 'lwage', level: 'wage', focusLevel: 'rate', dummies: none });
    const logs: HelperView = { state: 'shown', kind: 'logs', form: 'log-level', effect: { estimate: -2236179.613842418, se: 4137269.8639277923, t: -0.54, p: 0.59, ci: [-10369876.034334552, 5897516.806649717], ownSignificant: false, conclusion: { significant: false, borderline: false } } };
    expect(rate(-22361.79613842418, [{ request: { kind: 'logs', term: 'rate' }, view: logs }])).toBe('−22,361.796 lwage per one more rate');
    const atZero = { at: 0, estimate: -24653.629847523604, se: 41456.79499867591, t: -0.59, p: 0.55, ci: [-106156.55324985788, 56849.29355481068] as [number, number], ownSignificant: false, conclusion: { significant: false, borderline: false } };
    const byZ: HelperView = { state: 'shown', kind: 'interaction', form: 'log-level', effects: [atZero] };
    expect(rate(-1, [{ request: { kind: 'interaction', term: 'rate', by: 'z', interaction: 'rate_z', at: [0] }, view: byZ }])).toBe(
      '−24,653.630 lwage per one more rate at z = 0',
    );
    // Where one value's exact change fits a number and another's doesn't, each names its own unit.
    const mixed: HelperView = { ...byZ, effects: [{ at: 1, estimate: 0.05, ...told, exact: { estimate: 5.13, se: 1, ci: [3, 7] } }, atZero] };
    expect(rate(-1, [{ request: { kind: 'interaction', term: 'rate', by: 'z', interaction: 'rate_z', at: [1, 0] }, view: mixed }])).toBe(
      '+5.13% wage per one more rate at z = 1, −24,653.630 lwage at z = 0',
    );
    const square: HelperView = {
      state: 'shown',
      kind: 'quadratic',
      form: 'log-level',
      at: 3.0167093872762993e-6,
      marginal: { estimate: -23447.399424724295, se: 41213.45882007798, t: -0.57, p: 0.57, ci: [-104471.93056528541, 57577.13171583682], ownSignificant: false, conclusion: { significant: false, borderline: false } },
      turningPoint: { estimate: 2.541517087413255e-6, se: 1.2144261462545903e-6, ci: [1.539885488674944e-7, 4.929045625959016e-6] },
      sharePast: 0.6125,
    };
    expect(rate(-1, [{ request: { kind: 'quadratic', term: 'rate', square: 'ratesq' }, view: square }])).toMatch(/^−23,447\.399 lwage per one more rate at rate = /);
  });

  test('P2.1: the engine’s flag, not a missing percentage, says it was too large for a number', () => {
    const one = { estimate: 5, ...told };
    const tooLarge = (request: HelperRequest, view: HelperView) => percentTooLarge([{ request, view }], 'rate');
    const logs: HelperRequest = { kind: 'logs', term: 'rate' };
    expect(tooLarge(logs, { state: 'shown', kind: 'logs', form: 'log-level', effect: one, percentTooLarge: true })).toBe(true);
    expect(tooLarge(logs, { state: 'shown', kind: 'logs', form: 'log-log', effect: one })).toBe(false);
    const byZ: HelperRequest = { kind: 'interaction', term: 'rate', by: 'z', interaction: 'rate_z', at: [0, 1] };
    const effects = [{ at: 0, ...one, exact: { estimate: 5, ...ci } }, { at: 1, ...one, percentTooLarge: true as const }];
    expect(tooLarge(byZ, { state: 'shown', kind: 'interaction', form: 'log-level', effects })).toBe(true);
    const squared: HelperRequest = { kind: 'quadratic', term: 'rate', square: 'ratesq' };
    const square = { state: 'shown', kind: 'quadratic', at: 1, turningPoint: { estimate: 5, ...ci }, sharePast: 0.5 } as const;
    expect(tooLarge(squared, { ...square, form: 'log-level', marginal: { ...one, percentTooLarge: true } })).toBe(true);
    expect(tooLarge(squared, { ...square, form: 'level', marginal: one })).toBe(false);
    const average = { state: 'shown', kind: 'average', form: 'log-level', at: { z: 1 } } as const;
    expect(tooLarge({ kind: 'average', term: 'rate' }, { ...average, effect: { ...one, percentTooLarge: true } })).toBe(true);
    expect(tooLarge({ kind: 'average', term: 'rate' }, { ...average, effect: one })).toBe(false);
    expect(tooLarge({ kind: 'logs', term: 'z' }, { state: 'shown', kind: 'logs', form: 'log-level', effect: one, percentTooLarge: true })).toBe(false);
  });

  test('with only the variable of interest logged a square or an interaction reads per 1% more of its level, as Check does (5.5)', () => {
    const lexper = (request: HelperRequest, view: HelperView) =>
      sizeOf({ coef: { ...coef(1.2, 0.0001, significant), term: 'lexper' }, helpers: [{ request, view }], focus: 'lexper', outcome: 'wage', level: 'wage', focusLevel: 'exper', dummies: none });
    const marginal = { estimate: 0.01008, ...told };
    const square: HelperView = { state: 'shown', kind: 'quadratic', form: 'level-log', at: 2.6, marginal, turningPoint: { estimate: 3, ...ci }, sharePast: 0 };
    expect(lexper({ kind: 'quadratic', term: 'lexper', square: 'lexpersq' }, square)).toBe('+0.010 wage per 1% more exper at lexper = 2.600 (its mean)');
    const byFemale: HelperView = { state: 'shown', kind: 'interaction', form: 'level-log', effects: [{ at: 0, estimate: 0.012, ...told }, { at: 1, estimate: 0.004, ...told }] };
    const interaction: HelperRequest = { kind: 'interaction', term: 'lexper', by: 'female', interaction: 'lexper_female', at: [0, 1] };
    expect(lexper(interaction, byFemale)).toBe('+0.012 wage per 1% more exper at female = 0, +0.004 at female = 1');
  });

  test('a 1% change is of the level, so the plain level-log and log-log readings name it; a log with no known level keeps its name', () => {
    const read = (form: 'level-log' | 'log-log', focusLevel: string) =>
      sizeOf({
        coef: { ...coef(1.2, 0.0001, significant), term: 'lexper' },
        helpers: [{ request: { kind: 'logs', term: 'lexper' }, view: { state: 'shown', kind: 'logs', form, effect: { estimate: 0.012, ...told } } }],
        focus: 'lexper',
        outcome: form === 'log-log' ? 'lwage' : 'wage',
        level: 'wage',
        focusLevel,
        dummies: none,
      });
    expect(read('level-log', 'exper')).toBe('+0.012 wage per 1% more exper');
    expect(read('log-log', 'exper')).toBe('+0.01% wage per 1% more exper');
    expect(read('level-log', 'lexper')).toBe('+0.012 wage per 1% more lexper');
  });
});

describe('a fixed effects reading (P2.2)', () => {
  const read = (over: Partial<Parameters<typeof sizeOf>[0]>) =>
    sizeOf({ coef: coef(0.08, 0.0001, significant), helpers: [], focus: 'union', outcome: 'lwage', level: 'wage', focusLevel: 'union', dummies: new Set(['union', 'married']), unit: 'nr', ...over });
  const exact = { request: { kind: 'logs' as const, term: 'union' }, view: { state: 'shown' as const, kind: 'logs' as const, form: 'log-level' as const, effect: { estimate: 8, ...told }, exact: { estimate: 8.33, ...ci } } };

  test('names the comparison of a unit with itself before what is held fixed', () => {
    expect(read({ helpers: [exact] })).toBe('+8.33% wage for union = 1 against union = 0, for the same nr over time, other things equal');
    expect(read({ helpers: [exact], unit: null })).toBe('+8.33% wage for union = 1 against union = 0, other things equal');
    expect(read({ focus: 'hours', dummies: none })).toBe('+0.080 lwage per one more hours, for the same nr over time');
    expect(read({ gap: { term: 'union', of: 'married', at: 'union' } })).toBe('The gap between married = 1 and married = 0 is 0.080 lwage higher at union = 1 than at union = 0, for the same nr over time, other things equal');
  });

  test('says it last where the reading names the value it is read at, or a 1 percent change', () => {
    const at = { state: 'shown' as const, kind: 'quadratic' as const, form: 'level' as const, at: 6.5, marginal: { estimate: 0.05, ...told }, turningPoint: { estimate: 20, ...ci }, sharePast: 0 };
    expect(read({ focus: 'exper', dummies: none, helpers: [{ request: { kind: 'quadratic', term: 'exper', square: 'expersq' }, view: at }] })).toMatch(/^\+0\.050 lwage per one more exper at exper = 6\.5\S* \(its mean\), for the same nr over time$/);
    const elastic = { ...exact.view, form: 'log-log' as const, effect: { estimate: 0.3, ...told } };
    expect(read({ focus: 'lhours', focusLevel: 'hours', dummies: none, helpers: [{ request: { kind: 'logs', term: 'lhours' }, view: elastic }] })).toMatch(/ wage per 1% more hours, for the same nr over time$/);
    const average = { state: 'shown' as const, kind: 'average' as const, form: 'level' as const, at: { exper: 6.5 }, effect: { estimate: 0.05, ...told } };
    const helpers = [{ request: { kind: 'average' as const, term: 'hours' }, view: average }];
    expect(read({ focus: 'hours', dummies: none, helpers })).toMatch(/^\+0\.050 lwage per one more hours, at the average exper \(6\.5\S*\), for the same nr over time$/);
    expect(read({ focus: 'union', helpers: [{ request: { kind: 'average', term: 'union' }, view: average }], gap: { term: 'union', of: 'married', at: 'union' } })).toMatch(
      / higher at union = 1 than at union = 0, at the average exper \(6\.5\S*\), for the same nr over time, other things equal$/,
    );
  });
});
