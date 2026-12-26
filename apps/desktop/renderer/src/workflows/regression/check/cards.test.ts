// The card rules: criterion 12 (no untestable card ever looks fine), criterion 10's 5 percent rule, the lock's open
// cards (criterion 8) and when Why switch is asked (4.3).
import type { CardState, LogEntry, TestKind, TestView } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import {
  asksWhySwitch,
  CARDS,
  cardStatus,
  cardWithoutNumbers,
  DIAGNOSTICS,
  firstLook,
  hausmanVerdict,
  IV_GROUPS,
  ivCardStatus,
  ivTests,
  labelIfLocked,
  openCards,
  openIvCards,
  openPanelCards,
  ORDER,
  PANEL_CARDS,
  PANEL_GROUPS,
  PANEL_REASONING,
  PANEL_TESTS,
  panelCardStatus,
  REASONING,
  verdictsOf,
  type CardId,
  type Diagnosed,
  type IvContext,
  type PanelCardId,
  type PanelContext,
  type PanelKind,
  type Tests,
  type Verdicts,
} from './cards';

const STATES: CardState['status'][] = ['not-checked', 'looks-fine', 'violated', 'cant-test', 'reasoned'];
const UNTESTABLE: CardId[] = ['mlr2', 'mlr4'];

/** Every combination of verdicts the four diagnostics can give: rejects, passes, can't be given or not answered. */
function* allVerdicts(): Generator<Verdicts> {
  const options = [true, false, 'cant-test' as const, undefined];
  for (const reset of options)
    for (const breuschPagan of options)
      for (const white of options)
        for (const jarqueBera of options) yield Object.fromEntries(Object.entries({ reset, breuschPagan, white, jarqueBera }).filter(([, v]) => v !== undefined));
}

// p values that disagree with the conclusion: the verdict is the engine's, never worked out here from p.
const shown = (significant: boolean, borderline = false): TestView => ({ state: 'shown', test: 'reset', statistic: 1, p: significant ? 0.9 : 0.001, reading: '', conclusion: { significant, borderline } });

const DIAGNOSE: Diagnosed = {
  state: 'shown',
  rows: [],
  fitted: [],
  residuals: [],
  leverage: [],
  cooks: [],
  studentized: [],
  influential: { cutoff: 1, rows: [] },
  qq: { theoretical: [], sample: [] },
  skewness: 0,
  kurtosis: 3,
  vif: [{ term: 'educ', value: 1.1, seFactor: 1.05 }],
  pairs: [],
};

describe('criterion 12: an untestable card never shows looks fine', () => {
  test('whatever is stored for it, its reasoning cards or the tests', () => {
    const ids = [...UNTESTABLE, ...REASONING.map((r) => r.id)];
    for (const verdicts of allVerdicts())
      for (const status of STATES)
        for (const estimated of [true, false]) {
          // The same stored status on the card and every reasoning card, and with each one alone.
          const all = ids.map((card) => ({ card, status, answers: {} }));
          for (const cards of [all, ...all.map((c) => [c])])
            for (const card of UNTESTABLE) {
              const got = cardStatus(card, { cards, verdicts, diagnose: null, estimated });
              expect(got).not.toBe('looks-fine');
              expect(['cant-test', 'reasoned']).toContain(got);
            }
        }
  });

  test('its best is reasoned through, which needs the mark; MLR.4 needs all four reasoning cards', () => {
    const context = (cards: CardState[]) => ({ cards, verdicts: {}, diagnose: null, estimated: true });
    const reasoned = (card: string): CardState => ({ card, status: 'reasoned', answers: {} });
    expect(cardStatus('mlr2', context([]))).toBe('cant-test');
    expect(cardStatus('mlr2', context([{ card: 'mlr2', status: 'cant-test', answers: { cut: 'none' } }]))).toBe('cant-test');
    expect(cardStatus('mlr2', context([reasoned('mlr2')]))).toBe('reasoned');
    expect(cardStatus('mlr4', context(REASONING.slice(0, 3).map((r) => reasoned(r.id))))).toBe('cant-test');
    expect(cardStatus('mlr4', context(REASONING.map((r) => reasoned(r.id))))).toBe('reasoned');
  });
});

describe("criterion 10: a testable card's status follows its tests at 5 percent", () => {
  test("a test's verdict is the engine's conclusion, borderline or not, and a withheld test gives none", () => {
    const verdict = (reset: Tests['reset']) => verdictsOf({ reset }).reset;
    expect(verdict(shown(true))).toBe(true);
    expect(verdict(shown(false))).toBe(false);
    expect(verdict(shown(true, true))).toBe(true);
    expect(verdict(shown(false, true))).toBe(false);
    expect(verdict({ state: 'withheld', test: 'reset', terms: ['educ'] })).toBeUndefined();
    expect(verdict({ state: 'shown', test: 'reset', unavailable: 'RESET adds nothing new here.' })).toBe('cant-test');
    expect(verdict({ state: 'failed', message: 'The engine stopped.' })).toBeUndefined();
  });

  test("looks fine when none rejects, violated when one does, can't be tested when the data can't give one, not checked until all answer or before an estimate", () => {
    for (const verdicts of allVerdicts())
      for (const card of ['mlr1', 'mlr5', 'mlr6'] as const) {
        const found = CARDS[card].tests.map((kind) => verdicts[kind]);
        const want = found.includes(true) ? (card === 'mlr6' ? 'looks-fine' : 'violated') : found.includes(undefined) ? 'not-checked' : found.includes('cant-test') ? 'cant-test' : 'looks-fine';
        expect(cardStatus(card, { cards: [], verdicts, diagnose: null, estimated: true })).toBe(want);
        expect(cardStatus(card, { cards: [], verdicts, diagnose: null, estimated: false })).toBe('not-checked');
      }
    expect(cardStatus('influence', { cards: [], verdicts: {}, diagnose: null, estimated: true })).toBeNull();
  });

  test('5.6: MLR.3 is not checked, so open at a lock, until its VIFs answer', () => {
    const context = (diagnose: Diagnosed) => ({ cards: [], verdicts: {}, diagnose, estimated: true });
    for (const diagnose of [null, { state: 'failed' as const, message: 'The engine stopped.' }]) {
      expect(cardStatus('mlr3', context(diagnose))).toBe('not-checked');
      expect(openCards(context(diagnose))).toContain('mlr3');
    }
    expect(cardStatus('mlr3', context(DIAGNOSE))).toBe('looks-fine');
    expect(openCards(context(DIAGNOSE))).not.toContain('mlr3');
    expect(cardStatus('mlr3', { ...context(DIAGNOSE), estimated: false })).toBe('not-checked');
  });

  test("5.6: a card names a check that didn't finish before one that can't be run", () => {
    const cannot: Tests[TestKind] = { state: 'shown', test: 'breuschPagan', unavailable: 'Too few rows.' };
    const failed: Tests[TestKind] = { state: 'failed', message: 'The engine stopped.' };
    expect(cardWithoutNumbers('mlr5', { breuschPagan: cannot, white: failed }, null, null)).toEqual({ lead: "White (special form) didn't finish", why: 'The engine stopped.' });
    expect(cardWithoutNumbers('mlr5', { breuschPagan: failed, white: cannot }, null, null)?.lead).toBe("Breusch-Pagan didn't finish");
    expect(cardWithoutNumbers('mlr5', { breuschPagan: cannot, white: shown(false) }, null, null)?.lead).toBe("Breusch-Pagan can't be run on this model");
  });

  test("5.6: MLR.6 looks fine whatever Jarque-Bera finds, since no model's conclusion needs normality", () => {
    const status = (jarqueBera?: boolean) => cardStatus('mlr6', { cards: [], verdicts: jarqueBera === undefined ? {} : { jarqueBera }, diagnose: null, estimated: true });
    expect(status(true)).toBe('looks-fine');
    expect(status(false)).toBe('looks-fine');
    // Still waiting for the test: not checked, so the lock lists it as open.
    expect(status()).toBe('not-checked');
    expect(openCards({ cards: [], verdicts: { jarqueBera: true }, diagnose: null, estimated: true })).not.toContain('mlr6');
    // MLR.1 and MLR.5 still follow their tests.
    expect(cardStatus('mlr1', { cards: [], verdicts: { reset: true }, diagnose: null, estimated: true })).toBe('violated');
    expect(cardStatus('mlr5', { cards: [], verdicts: { breuschPagan: true, white: false }, diagnose: null, estimated: true })).toBe('violated');
  });

  test('a stored status never decides a testable card', () => {
    const cards = STATES.map((status) => ({ card: 'mlr1', status, answers: {} }));
    expect(cardStatus('mlr1', { cards, verdicts: { reset: true }, diagnose: null, estimated: true })).toBe('violated');
    expect(cardStatus('mlr1', { cards, verdicts: { reset: false }, diagnose: null, estimated: true })).toBe('looks-fine');
    expect(DIAGNOSTICS.toSorted()).toEqual(([...new Set(ORDER.flatMap((c) => CARDS[c].tests))] as TestKind[]).toSorted());
  });
});

describe('criterion 8: the cards a lock leaves open', () => {
  test('testable cards not checked and untestable ones not reasoned through, in reading order', () => {
    expect(openCards({ cards: [], verdicts: { reset: false, breuschPagan: true, white: false }, diagnose: DIAGNOSE, estimated: true })).toEqual(['mlr2', 'mlr4', 'mlr6']);
    const reasoned = ['mlr2', ...REASONING.map((r) => r.id)].map((card) => ({ card, status: 'reasoned' as const, answers: {} }));
    expect(openCards({ cards: reasoned, verdicts: { reset: true, breuschPagan: false, white: false, jarqueBera: false }, diagnose: DIAGNOSE, estimated: true })).toEqual([]);
  });
});

// P2.2's Check table: which cards each panel estimator has, and what each may read (P2-7, P2-9).
const KINDS: PanelKind[] = ['fe', 're'];
const panelContext = (change: Partial<PanelContext> = {}): PanelContext => ({ estimator: 'fe', cards: [], se: 'cluster', n: 4360, estimated: true, diagnose: DIAGNOSE, ...change });
const cardsOf = (kind: PanelKind) => PANEL_GROUPS[kind].flatMap((g) => g.cards);
const reasoned = (ids: string[]): CardState[] => ids.map((card) => ({ card, status: 'reasoned', answers: {} }));

/** Every context the two estimators can be read in, whatever is stored for a card and whatever the tests found. */
function* everyContext(): Generator<PanelContext> {
  const ids = [...new Set(KINDS.flatMap((kind) => [...cardsOf(kind), ...Object.values(PANEL_REASONING).flat()]))];
  for (const estimator of KINDS)
    for (const se of ['classical', 'cluster'] as const)
      for (const n of [100, 249, 250, 4360])
        for (const estimated of [true, false])
          for (const jarqueBera of [true, false, 'cant-test', undefined] as const)
            for (const hausman of [true, false, 'cant-test', 'nothing-to-compare', undefined] as const)
              for (const status of STATES) yield { estimator, se, n, estimated, diagnose: DIAGNOSE, jarqueBera, hausman, cards: ids.map((card) => ({ card, status, answers: {} })) };
}

describe('the cards each estimator has (P2-9)', () => {
  test('fixed effects: FE.1 to FE.7 and the Hausman card among the Specification ones', () => {
    expect(PANEL_GROUPS.fe).toEqual([
      { name: 'Specification', cards: ['fe1', 'fe3', 'hausman'] },
      { name: 'Sample', cards: ['fe2'] },
      { name: 'Exogeneity', cards: ['fe4'] },
      { name: 'Inference', cards: ['fe5', 'fe6', 'fe7'] },
    ]);
  });

  test('random effects: RE.3, RE.4 and RE.5 in their places, and no normality card', () => {
    expect(PANEL_GROUPS.re).toEqual([
      { name: 'Specification', cards: ['fe1', 're3', 'hausman'] },
      { name: 'Sample', cards: ['fe2'] },
      { name: 'Exogeneity', cards: ['re4'] },
      { name: 'Inference', cards: ['re5', 'fe6'] },
    ]);
  });

  test('the tests Check asks for are the ones a card follows: Jarque-Bera on fixed effects alone', () => {
    expect(PANEL_TESTS.fe).toEqual(['hausman', 'jarqueBera']);
    expect(PANEL_TESTS.re).toEqual(['hausman']);
    expect(PANEL_CARDS.hausman.name).toBe('Fixed or random effects');
  });
});

describe('an untestable card never shows looks fine (rule 7)', () => {
  test('FE.1, FE.2, FE.4 and RE.4, whatever is stored and whatever the tests found', () => {
    for (const c of everyContext())
      for (const card of ['fe1', 'fe2', 'fe4', 're4'] satisfies PanelCardId[]) expect(['cant-test', 'reasoned']).toContain(panelCardStatus(card, c));
  });

  test('FE.4 needs its five questions, RE.4 those and the unit effect’s own', () => {
    const fe4 = PANEL_REASONING.fe4;
    const re4 = PANEL_REASONING.re4;
    expect(fe4).toEqual(['fe4-omitted', 'fe4-measurement', 'fe4-bad', 'fe4-feedback', 'fe4-lagged']);
    expect(re4).toEqual([...fe4, 're4-unit']);
    expect(panelCardStatus('fe4', panelContext({ cards: reasoned(fe4.slice(1)) }))).toBe('cant-test');
    expect(panelCardStatus('fe4', panelContext({ cards: reasoned(fe4) }))).toBe('reasoned');
    expect(panelCardStatus('re4', panelContext({ estimator: 're', cards: reasoned(fe4) }))).toBe('cant-test');
    expect(panelCardStatus('re4', panelContext({ estimator: 're', cards: reasoned(re4) }))).toBe('reasoned');
    // The MLR cards ask about other things, so their answers don't carry over.
    expect(panelCardStatus('fe4', panelContext({ cards: reasoned(['mlr4-omitted', 'mlr4-measurement', 'mlr4-bad', 'mlr4-proxy']) }))).toBe('cant-test');
  });
});

describe('the cards the estimate and the SE type decide', () => {
  test('FE.3 and RE.3 are checked once their VIFs have answered, as MLR.3 is', () => {
    for (const card of ['fe3', 're3'] as const) {
      expect(panelCardStatus(card, panelContext())).toBe('looks-fine');
      expect(panelCardStatus(card, panelContext({ estimated: false }))).toBe('not-checked');
      for (const diagnose of [null, { state: 'failed' as const, message: 'Out of memory.' }]) expect(panelCardStatus(card, panelContext({ diagnose }))).toBe('not-checked');
    }
  });

  test('FE.5, RE.5 and FE.6 read handled under clustered SEs and not checked under classical ones, never looks fine or violated', () => {
    for (const card of ['fe5', 're5', 'fe6'] as const) {
      expect(panelCardStatus(card, panelContext())).toBe('handled');
      expect(panelCardStatus(card, panelContext({ se: 'classical' }))).toBe('not-checked');
      expect(panelCardStatus(card, panelContext({ estimated: false }))).toBe('not-checked');
    }
  });

  test('FE.7 is not needed with clustered SEs or 250 rows; otherwise it follows Jarque-Bera', () => {
    const status = (change: Partial<PanelContext>) => panelCardStatus('fe7', panelContext(change));
    expect(status({ n: 100, jarqueBera: true })).toBe('looks-fine');
    expect(status({ se: 'classical', n: 250, jarqueBera: true })).toBe('looks-fine');
    expect(status({ se: 'classical', n: 249, jarqueBera: true })).toBe('violated');
    expect(status({ se: 'classical', n: 249, jarqueBera: false })).toBe('looks-fine');
    expect(status({ n: 100, jarqueBera: 'cant-test' })).toBe('cant-test');
    // Still waiting for the test, as on MLR.6.
    expect(status({ n: 100 })).toBe('not-checked');
  });
});

describe('the Hausman card follows the robust test (P2-7)', () => {
  test('on random effects a rejection is violated and none looks fine', () => {
    expect(panelCardStatus('hausman', panelContext({ estimator: 're', hausman: true }))).toBe('violated');
    expect(panelCardStatus('hausman', panelContext({ estimator: 're', hausman: false }))).toBe('looks-fine');
  });

  test('on fixed effects it never reads violated', () => {
    for (const c of everyContext()) if (c.estimator === 'fe') expect(panelCardStatus('hausman', c)).not.toBe('violated');
    expect(panelCardStatus('hausman', panelContext({ hausman: true }))).toBe('looks-fine');
  });

  test('with nothing to compare it can’t be tested, and before an answer it is not checked', () => {
    for (const estimator of KINDS) {
      expect(panelCardStatus('hausman', panelContext({ estimator, hausman: 'nothing-to-compare' }))).toBe('cant-test');
      expect(panelCardStatus('hausman', panelContext({ estimator }))).toBe('not-checked');
    }
  });

  test('a refused test is told apart by the engine’s kind, never by its words', () => {
    const words = 'There is nothing to compare: too few clusters.';
    expect(hausmanVerdict({ state: 'failed', kind: 'nothing-to-compare', message: words })).toBe('nothing-to-compare');
    expect(hausmanVerdict({ state: 'failed', kind: 'internal', message: words })).toBeUndefined();
    expect(hausmanVerdict({ state: 'failed', kind: 'bad-request', message: words })).toBeUndefined();
  });

  test('one the data can’t give can’t be tested, and the lock lists it as open', () => {
    const view: TestView = { state: 'shown', test: 'hausman', unavailable: 'These terms vary in too few clusters.', terms: [] };
    expect(hausmanVerdict(view)).toBe('cant-test');
    for (const estimator of KINDS) {
      const context = panelContext({ estimator, jarqueBera: false, hausman: hausmanVerdict(view) });
      expect(panelCardStatus('hausman', context)).toBe('cant-test');
      expect(openPanelCards(context)).toContain('hausman');
    }
  });

  test('the verdict is the robust test’s, whatever the textbook statistic beside it says', () => {
    const view: TestView = { state: 'shown', test: 'hausman', statistic: 0.4, df: [3, 544], p: 0.75, reading: '', textbook: { statistic: 28.12, df: 3, p: 0.000003 }, conclusion: { significant: false, borderline: false } };
    expect(panelCardStatus('hausman', panelContext({ estimator: 're', hausman: hausmanVerdict(view) }))).toBe('looks-fine');
  });
});

describe('the cards a lock leaves open', () => {
  test('those not checked and the untestable ones not reasoned through, in reading order; not a handled one', () => {
    expect(openPanelCards(panelContext({ jarqueBera: true, hausman: true }))).toEqual(['fe1', 'fe2', 'fe4']);
    expect(openPanelCards(panelContext({ estimator: 're', se: 'classical', hausman: true }))).toEqual(['fe1', 'fe2', 're4', 're5', 'fe6']);
  });

  test('a Hausman card with nothing to compare is not left open: no reasoning could close it', () => {
    expect(openPanelCards(panelContext({ jarqueBera: false, hausman: 'nothing-to-compare' }))).not.toContain('hausman');
    expect(openPanelCards(panelContext({ jarqueBera: false }))).toContain('hausman');
  });
});

describe('a 2SLS model’s cards (P2.3)', () => {
  const iv = (change: Partial<IvContext> = {}): IvContext => ({ cards: [], se: 'HC1', estimated: true, weak: false, reasoned: [false, false], overid: false, endogeneity: false, ...change });

  test('they sit in Wooldridge’s groups, and one instrument asks for no overidentification test', () => {
    expect(IV_GROUPS.map((g) => [g.name, g.cards])).toEqual([
      ['Specification', ['iv1', 'endogeneity']],
      ['Sample', ['iv2']],
      ['Exogeneity', ['iv3', 'iv4']],
      ['Inference', ['iv5']],
    ]);
    expect(ivTests(1)).toEqual(['endogeneity']);
    expect(ivTests(2)).toEqual(['overid', 'endogeneity']);
  });

  test('rule 7: 2SLS.1, 2SLS.2 and 2SLS.4 never look fine, whatever is stored and whatever the tests found', () => {
    for (const card of ['iv1', 'iv2', 'iv4'] as const)
      for (const status of ['looks-fine', 'reasoned', 'cant-test'] as const)
        for (const overid of [false, true, 'cant-test', undefined] as const)
          for (const reasoned of [[true, true], [false, true], [true], [false]])
            expect(ivCardStatus(card, iv({ cards: [{ card, status, answers: {} }], overid, reasoned }))).not.toBe('looks-fine');
  });

  test('2SLS.3 follows the engine’s word on weakness, and can’t be tested without an F', () => {
    expect(ivCardStatus('iv3', iv())).toBe('looks-fine');
    expect(ivCardStatus('iv3', iv({ weak: true }))).toBe('violated');
    expect(ivCardStatus('iv3', iv({ weak: undefined }))).toBe('cant-test');
    expect(ivCardStatus('iv3', iv({ estimated: false, weak: undefined }))).toBe('not-checked');
  });

  test('2SLS.4 needs every instrument’s mark; a rejection is violated whatever was marked, and a waiting test isn’t passed over', () => {
    expect(ivCardStatus('iv4', iv({ reasoned: [true, false] }))).toBe('cant-test');
    expect(ivCardStatus('iv4', iv({ reasoned: [true, true] }))).toBe('reasoned');
    expect(ivCardStatus('iv4', iv({ reasoned: [true, true], overid: 'cant-test' }))).toBe('reasoned');
    expect(ivCardStatus('iv4', iv({ reasoned: [true, true], overid: undefined }))).toBe('not-checked');
    expect(ivCardStatus('iv4', iv({ reasoned: [true], overid: undefined }))).toBe('reasoned');
    expect(ivCardStatus('iv4', iv({ reasoned: [true, true], overid: true }))).toBe('violated');
  });

  test('OLS or 2SLS is never violated, and 2SLS.5 is handled except under classical SEs', () => {
    for (const endogeneity of [true, false]) expect(ivCardStatus('endogeneity', iv({ endogeneity }))).toBe('looks-fine');
    expect(ivCardStatus('endogeneity', iv({ endogeneity: 'cant-test' }))).toBe('cant-test');
    expect(ivCardStatus('endogeneity', iv({ endogeneity: undefined }))).toBe('not-checked');
    expect(ivCardStatus('iv5', iv())).toBe('handled');
    expect(ivCardStatus('iv5', iv({ se: 'cluster' }))).toBe('handled');
    expect(ivCardStatus('iv5', iv({ se: 'classical' }))).toBe('not-checked');
  });

  test('a lock leaves open what isn’t checked or reasoned through, the instruments a test rejects among them until they are marked', () => {
    expect(openIvCards(iv())).toEqual(['iv1', 'iv2', 'iv4']);
    expect(openIvCards(iv({ overid: true, weak: true, se: 'classical' }))).toEqual(['iv1', 'iv2', 'iv4', 'iv5']);
    expect(openIvCards(iv({ overid: true, reasoned: [true, true] }))).toEqual(['iv1', 'iv2']);
  });
});

const at = '2026-12-13T11:00:00.000Z';
const spec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const };
const ran = (runId: string): LogEntry => ({ type: 'run', at, runId, threadId: 't', spec, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null });
const locked = (runId: string): LogEntry[] => [
  { type: 'lock', at, threadId: 't', runId, openCards: [] },
  { type: 'look', at, runId, threadId: 't' },
];
const unlocked = (runId: string): LogEntry => ({ type: 'unlock', at, threadId: 't', runId });

describe('4.3: Why switch and the first look', () => {
  test('only after the first look, and only for a model other than the last one locked', () => {
    const log = [ran('A'), ran('B')];
    expect(firstLook(log, 't')).toBe(true);
    expect(asksWhySwitch(log, 't', 'B')).toBe(false);
    const lookedA = [...log, ...locked('A')];
    expect(firstLook(lookedA, 't')).toBe(false);
    expect(asksWhySwitch(lookedA, 't', 'A')).toBe(false);
    expect(asksWhySwitch([...lookedA, unlocked('A')], 't', 'B')).toBe(true);
    expect(labelIfLocked([...lookedA, unlocked('A')], 't', 'B')).toEqual({ kind: 'chosen-after', looked: 1, of: 2 });
    // Another estimand's look is not this one's.
    expect(firstLook([{ type: 'look', at, runId: 'X', threadId: 'u' }], 't')).toBe(true);
  });

  test("criterion 9: lock A, unlock, lock B, unlock, relock A: A is pre-specified, so relocking it asks nothing", () => {
    const log = [ran('A'), ...locked('A'), unlocked('A'), ran('B'), ...locked('B'), unlocked('B')];
    expect(labelIfLocked(log, 't', 'A')).toEqual({ kind: 'pre-specified' });
    expect(asksWhySwitch(log, 't', 'A')).toBe(false);
    expect(labelIfLocked(log, 't', 'B')).toEqual({ kind: 'chosen-after', looked: 2, of: 2 });
    // B was the last one locked: locking it again is no switch either.
    expect(asksWhySwitch(log, 't', 'B')).toBe(false);
    expect(asksWhySwitch([...log, ran('C')], 't', 'C')).toBe(true);
  });
});
