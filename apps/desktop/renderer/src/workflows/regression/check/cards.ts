// Check's assumption cards (5.6) as plain data and rules: the catalogue, each card's status, the cards a lock leaves open
// and what a lock would say (4.3). Statistics and every test's verdict come from the engine.
import type { CardState, DiagnoseResult, LogEntry, TestKind, TestView } from '@ceteris/contracts';
import { modelLabel, threadLog, type ModelLabel } from '@ceteris/project';
import type { Status } from '../../../ui/status';

export type CardId = 'mlr1' | 'mlr2' | 'mlr3' | 'mlr4' | 'mlr5' | 'mlr6' | 'influence';
/** MLR.4's reasoning cards, each saved on its own and reasoned through on its own. */
export type ReasoningId = 'mlr4-omitted' | 'mlr4-measurement' | 'mlr4-proxy' | 'mlr4-bad';

type Card = {
  name: string;
  /** A quiet line under the name, where the textbook's name hides what the card tests. */
  subtitle?: string;
  /** The diagnostics a testable card's status follows. */
  tests: Diagnostic[];
  /** What breaks if the assumption fails, in one line (5.6). */
  fails: string;
};

export const CARDS: Record<CardId, Card> = {
  mlr1: { name: 'MLR.1 Linear in parameters', subtitle: 'functional form (RESET)', tests: ['reset'], fails: 'the estimates describe the wrong shape, so they are biased' },
  mlr3: { name: 'MLR.3 No perfect collinearity', tests: [], fails: "the model can't be estimated at all" },
  mlr2: { name: 'MLR.2 Random sampling', tests: [], fails: 'cut on the outcome: biased. Cut on a regressor in the model: fine' },
  mlr4: { name: 'MLR.4 Zero conditional mean', tests: [], fails: "the estimate is biased, and more data doesn't fix it" },
  mlr5: {
    name: 'MLR.5 Homoskedasticity',
    tests: ['breuschPagan', 'white'],
    fails: 'classical SEs and every test built on them are wrong. The estimates stay unbiased',
  },
  mlr6: { name: 'MLR.6 Normality', tests: ['jarqueBera'], fails: 'classical t and F tests are off in small samples' },
  influence: { name: 'Influential points', tests: [], fails: '' },
};

export const GROUPS: { name: string; cards: CardId[] }[] = [
  { name: 'Specification', cards: ['mlr1', 'mlr3'] },
  { name: 'Sample', cards: ['mlr2'] },
  { name: 'Exogeneity', cards: ['mlr4'] },
  { name: 'Inference', cards: ['mlr5', 'mlr6'] },
  { name: 'Influence', cards: ['influence'] },
];

/** The order the rows read in, which the side peek's arrows and the up and down keys follow. */
export const ORDER: CardId[] = GROUPS.flatMap((g) => g.cards);

export const REASONING: { id: ReasoningId; name: string }[] = [
  { id: 'mlr4-omitted', name: 'Omitted variables' },
  { id: 'mlr4-measurement', name: 'Measurement error' },
  { id: 'mlr4-proxy', name: 'Proxy variables' },
  { id: 'mlr4-bad', name: 'Bad controls' },
];

export type Diagnostic = 'reset' | 'breuschPagan' | 'white' | 'jarqueBera';
/** Every diagnostic Check runs on the current run. */
export const DIAGNOSTICS: Diagnostic[] = ['reset', 'breuschPagan', 'white', 'jarqueBera'];

type Failed = { state: 'failed'; message: string };

/** The diagnostics that have answered: each test's view, or what went wrong running it. */
export type Tests = Partial<Record<TestKind, TestView | Failed>>;

/** The engine's diagnose result, or what went wrong running it; null until it answers. */
export type Diagnosed = ({ state: 'shown' } & DiagnoseResult) | Failed | null;

/** Whether each test rejects at 5 percent, or that the data can't give it; a test with neither has no verdict. */
export type Verdicts = Partial<Record<TestKind, boolean | 'cant-test'>>;

/** The tests' verdicts, as the engine concludes them under rule 10. */
export function verdictsOf(tests: Tests): Verdicts {
  const verdicts: Verdicts = {};
  for (const kind of DIAGNOSTICS) {
    const test = tests[kind];
    if (test?.state === 'shown') verdicts[kind] = 'unavailable' in test ? 'cant-test' : test.conclusion.significant;
  }
  return verdicts;
}

export const TEST_NAMES: Record<Diagnostic, string> = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White (special form)', jarqueBera: 'Jarque-Bera' };

/** What the user reads in the place of numbers that can't be shown. */
export type NoNumbers = { lead: string; why: string };

const unfinished = (name: string, { message }: Failed): NoNumbers => ({ lead: `${name} didn't finish`, why: message });

/** What reads in the place of name, a part of the diagnose result, once that has failed. */
export const undiagnosed = (name: string, diagnose: Diagnosed): NoNumbers[] => (diagnose?.state === 'failed' ? [unfinished(name, diagnose)] : []);

/** The tests among these that answered without numbers, each with what the user reads in their place. */
export function withoutNumbers(kinds: Diagnostic[], tests: Tests): NoNumbers[] {
  return kinds.flatMap((kind) => {
    const test = tests[kind];
    if (test?.state === 'failed') return [unfinished(TEST_NAMES[kind], test)];
    if (test?.state === 'shown' && 'unavailable' in test) return [{ lead: `${TEST_NAMES[kind]} can't be run on this model`, why: test.unavailable }];
    return [];
  });
}

/** What the diagnose result gives a card whose finding rests on it. */
export const DIAGNOSED = { mlr3: 'VIF', influence: "Cook's distance" };

/** What a card's row and the lock dialog read when a check the card rests on answered without numbers. */
export function cardWithoutNumbers(card: CardId, tests: Tests, diagnose: Diagnosed): NoNumbers | undefined {
  return (card === 'mlr3' || card === 'influence' ? undiagnosed(DIAGNOSED[card], diagnose) : withoutNumbers(CARDS[card].tests, tests))[0];
}

const stored = (cards: CardState[], id: string) => cards.find((c) => c.card === id);

/** A reasoning card is reasoned through once the user marks it, whatever else was saved; otherwise it can't be tested. */
export function reasonedStatus(cards: CardState[], id: string): 'reasoned' | 'cant-test' {
  return stored(cards, id)?.status === 'reasoned' ? 'reasoned' : 'cant-test';
}

/**
 * A card's status on the current run (5.6). Untestable cards read only whether they were reasoned through, so no stored
 * state can make them look fine (rule 7). Testable cards follow their tests: looks fine when none rejects, violated
 * when one does, not checked until every one has answered, can't be tested when the data can't give one. MLR.6 looks fine
 * on a rejection when normality isn't needed: robust: the model's SEs are robust or its conclusion follows HC3 (rule 10).
 * MLR.3 is checked by the estimate itself, unless its VIFs didn't finish: then it is not checked. Influence has none.
 */
export function cardStatus(
  card: CardId,
  { cards, verdicts, diagnose, estimated, robust }: { cards: CardState[]; verdicts: Verdicts; diagnose: Diagnosed; estimated: boolean; robust: boolean },
): Status | null {
  if (card === 'influence') return null;
  if (card === 'mlr2') return reasonedStatus(cards, card);
  if (card === 'mlr4') return REASONING.every((r) => reasonedStatus(cards, r.id) === 'reasoned') ? 'reasoned' : 'cant-test';
  if (!estimated || (card === 'mlr3' && diagnose?.state === 'failed')) return 'not-checked';
  const found = CARDS[card].tests.map((kind) => verdicts[kind]);
  if (found.includes(true)) return card === 'mlr6' && robust ? 'looks-fine' : 'violated';
  if (found.includes(undefined)) return 'not-checked';
  return found.includes('cant-test') ? 'cant-test' : 'looks-fine';
}

export const reasonedLine = (cards: CardState[]) =>
  `${String(REASONING.filter((r) => reasonedStatus(cards, r.id) === 'reasoned').length)} of ${String(REASONING.length)} reasoned`;

/** The cards a lock leaves open: testable ones without a verdict, untestable ones not reasoned through (5.6). */
export function openCards(context: Parameters<typeof cardStatus>[1]): CardId[] {
  return ORDER.filter((card) => {
    const status = cardStatus(card, context);
    return status === 'not-checked' || status === 'cant-test';
  });
}

/** No result of the estimand has been shown yet: its next lock is its first look (4.3). */
export const firstLook = (log: LogEntry[], threadId: string) => !threadLog(log, threadId).some((entry) => entry.type === 'look');

/** The 5.10 label the run would carry if this lock's model is the one reported. */
export function labelIfLocked(log: LogEntry[], threadId: string, runId: string): ModelLabel | null {
  // modelLabel reads only the entries' order, so the lock about to happen needs no time.
  return modelLabel([...log, { type: 'lock', at: '', threadId, runId, openCards: [] }], threadId);
}

/**
 * Locking a model other than the last one locked, after the estimand's first look, asks Why switch (4.3); relocking the
 * model locked at the first look is no switch, since it stays pre-specified (5.10).
 */
export function asksWhySwitch(log: LogEntry[], threadId: string, runId: string): boolean {
  const last = threadLog(log, threadId).findLast((entry) => entry.type === 'lock')?.runId;
  return !firstLook(log, threadId) && last !== runId && labelIfLocked(log, threadId, runId)?.kind !== 'pre-specified';
}
