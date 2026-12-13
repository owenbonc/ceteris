// The card rules: criterion 12 (no untestable card ever looks fine), criterion 10's 5 percent rule, the lock's open
// cards (criterion 8) and when Why switch is asked (4.3).
import type { CardState, Project, Run, TestKind, TestView, Thread } from '@ceteris/contracts';
import { describe, expect, test } from 'vitest';
import { asksWhySwitch, CARDS, cardStatus, currentRun, DIAGNOSTICS, openCards, ORDER, REASONING, rejects, type CardId, type Verdicts } from './cards';

const STATES: CardState['status'][] = ['not-checked', 'looks-fine', 'violated', 'cant-test', 'reasoned'];
const UNTESTABLE: CardId[] = ['mlr2', 'mlr4'];

/** Every combination of verdicts the four diagnostics can give: rejects, passes or not answered. */
function* allVerdicts(): Generator<Verdicts> {
  const options = [true, false, undefined];
  for (const reset of options)
    for (const breuschPagan of options)
      for (const white of options)
        for (const jarqueBera of options) yield Object.fromEntries(Object.entries({ reset, breuschPagan, white, jarqueBera }).filter(([, v]) => v !== undefined));
}

const shown = (p: number, hc3?: number): TestView => ({ state: 'shown', test: 'reset', statistic: 1, p, reading: '', ...(hc3 !== undefined && { hc3: { statistic: 1, p: hc3 } }) });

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
              const got = cardStatus(card, { cards, verdicts, estimated });
              expect(got).not.toBe('looks-fine');
              expect(['cant-test', 'reasoned']).toContain(got);
            }
        }
  });

  test('its best is reasoned through, which needs the mark; MLR.4 needs all four reasoning cards', () => {
    const context = (cards: CardState[]) => ({ cards, verdicts: {}, estimated: true });
    const reasoned = (card: string): CardState => ({ card, status: 'reasoned', answers: {} });
    expect(cardStatus('mlr2', context([]))).toBe('cant-test');
    expect(cardStatus('mlr2', context([{ card: 'mlr2', status: 'cant-test', answers: { cut: 'none' } }]))).toBe('cant-test');
    expect(cardStatus('mlr2', context([reasoned('mlr2')]))).toBe('reasoned');
    expect(cardStatus('mlr4', context(REASONING.slice(0, 3).map((r) => reasoned(r.id))))).toBe('cant-test');
    expect(cardStatus('mlr4', context(REASONING.map((r) => reasoned(r.id))))).toBe('reasoned');
    expect(CARDS.mlr2.testable || CARDS.mlr4.testable).toBe(false);
  });
});

describe("criterion 10: a testable card's status follows its tests at 5 percent", () => {
  test('a test rejects below 5 percent, following HC3 when the run carries it, and a withheld test gives no verdict', () => {
    expect(rejects(shown(0.049))).toBe(true);
    expect(rejects(shown(0.05))).toBe(false);
    expect(rejects(shown(0.01, 0.2))).toBe(false);
    expect(rejects(shown(0.2, 0.01))).toBe(true);
    expect(rejects({ state: 'withheld', test: 'joint', terms: ['educ'] })).toBeNull();
  });

  test('looks fine when none rejects, violated when one does, not checked until all answer or before an estimate', () => {
    for (const verdicts of allVerdicts())
      for (const card of ['mlr1', 'mlr5', 'mlr6'] as const) {
        const found = CARDS[card].tests.map((kind) => verdicts[kind]);
        const want = found.includes(true) ? 'violated' : found.includes(undefined) ? 'not-checked' : 'looks-fine';
        expect(cardStatus(card, { cards: [], verdicts, estimated: true })).toBe(want);
        expect(cardStatus(card, { cards: [], verdicts, estimated: false })).toBe('not-checked');
      }
    expect(cardStatus('mlr3', { cards: [], verdicts: {}, estimated: true })).toBe('looks-fine');
    expect(cardStatus('influence', { cards: [], verdicts: {}, estimated: true })).toBeNull();
  });

  test('a stored status never decides a testable card', () => {
    const cards = STATES.map((status) => ({ card: 'mlr1', status, answers: {} }));
    expect(cardStatus('mlr1', { cards, verdicts: { reset: true }, estimated: true })).toBe('violated');
    expect(cardStatus('mlr1', { cards, verdicts: { reset: false }, estimated: true })).toBe('looks-fine');
    expect(DIAGNOSTICS.toSorted()).toEqual(([...new Set(ORDER.flatMap((c) => CARDS[c].tests))] as TestKind[]).toSorted());
  });
});

describe('criterion 8: the cards a lock leaves open', () => {
  test('testable cards not checked and untestable ones not reasoned through, in reading order', () => {
    expect(openCards({ cards: [], verdicts: { reset: false, breuschPagan: true, white: false }, estimated: true })).toEqual(['mlr2', 'mlr4', 'mlr6']);
    const reasoned = ['mlr2', ...REASONING.map((r) => r.id)].map((card) => ({ card, status: 'reasoned' as const, answers: {} }));
    expect(openCards({ cards: reasoned, verdicts: { reset: true, breuschPagan: false, white: false, jarqueBera: false }, estimated: true })).toEqual([]);
  });
});

const run = (id: string, lookedAt?: string): Run => ({
  id,
  threadId: 't',
  createdAt: '2026-12-13T10:00:00.000Z',
  spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' },
  pipelineHash: 'b'.repeat(64),
  recipeHash: 'c'.repeat(64),
  tests: [],
  ...(lookedAt !== undefined && { lookedAt }),
});
const thread = (lockedRunId: string | null, lockLog: Thread['lockLog'] = []): Thread => ({
  id: 't',
  dataset: 'a'.repeat(64),
  estimand: { text: 'q', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: 'causal', expected: null },
  smallSample: false,
  lockedRunId,
  reached: [],
  lockLog,
  cards: [],
  robustness: [],
});
const project = (runs: Run[]) => ({ runs }) as Project;
const at = '2026-12-13T11:00:00.000Z';

describe('4.3: Why switch', () => {
  test('only after the estimand has a look, and only for a model other than the last one locked', () => {
    expect(asksWhySwitch(project([run('A'), run('B')]), thread(null), 'B')).toBe(false);
    const looked = project([run('A', at), run('B')]);
    const lockedA = [{ at, runId: 'A', openCards: [] }];
    expect(asksWhySwitch(looked, thread('A', lockedA), 'A')).toBe(false);
    expect(asksWhySwitch(looked, thread(null, [...lockedA, { at, runId: null, openCards: [] }]), 'B')).toBe(true);
    expect(asksWhySwitch(looked, thread(null, [...lockedA, { at, runId: null, openCards: [] }]), 'A')).toBe(false);
  });

  test("Check works on the locked run, else the estimand's latest", () => {
    expect(currentRun(project([]), thread(null))).toBeNull();
    expect(currentRun(project([run('A'), run('B')]), thread(null))?.id).toBe('B');
    expect(currentRun(project([run('A'), run('B')]), thread('A'))?.id).toBe('A');
  });
});
