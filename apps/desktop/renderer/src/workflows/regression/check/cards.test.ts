// The card rules: criterion 12 (no untestable card ever looks fine), criterion 10's 5 percent rule, the lock's open
// cards (criterion 8) and when Why switch is asked (4.3).
import type { CardState, LogEntry, TestKind, TestView } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { asksWhySwitch, CARDS, cardStatus, cardWithoutNumbers, DIAGNOSTICS, firstLook, labelIfLocked, openCards, ORDER, REASONING, verdictsOf, type CardId, type Diagnosed, type Tests, type Verdicts } from './cards';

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
    expect(cardWithoutNumbers('mlr5', { breuschPagan: cannot, white: failed }, null)).toEqual({ lead: "White (special form) didn't finish", why: 'The engine stopped.' });
    expect(cardWithoutNumbers('mlr5', { breuschPagan: failed, white: cannot }, null)?.lead).toBe("Breusch-Pagan didn't finish");
    expect(cardWithoutNumbers('mlr5', { breuschPagan: cannot, white: shown(false) }, null)?.lead).toBe("Breusch-Pagan can't be run on this model");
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

const at = '2026-12-13T11:00:00.000Z';
const spec = { outcome: 'lwage', regressors: ['educ'], se: 'HC1' as const };
const ran = (runId: string): LogEntry => ({ type: 'run', at, runId, threadId: 't', spec, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64) });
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
