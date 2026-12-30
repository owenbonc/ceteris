// What Check's assumption cards (5.6) are read from: the catalogue of their ids, what the tests and the stored reasoning
// say, and what a lock would say (4.3). Statistics and every test's verdict come from the engine.
import { TEST_NAMES } from '../shared/hypothesis';
import type { CardState, DiagnoseResult, EngineErrorBody, Estimator, LogEntry, TestKind, TestView } from '@ceteris/contracts';
import { modelLabel, threadLog, type ModelLabel } from '@ceteris/project';
import { unmatchedIn } from './answers';

type Card = {
  name: string;
  /** A quiet line under the name, where the textbook's name hides what the card tests. */
  subtitle?: string;
  /** The diagnostics whose answers it reads. */
  tests: Diagnostic[];
};

// Project files hold these ids, so they never change.
const CATALOGUE = {
  mlr1: { name: 'MLR.1 Linear in parameters', subtitle: 'functional form (RESET)', tests: ['reset'] },
  mlr2: { name: 'MLR.2 Random sampling', tests: [] },
  mlr3: { name: 'MLR.3 No perfect collinearity', tests: [] },
  mlr4: { name: 'MLR.4 Zero conditional mean', tests: [] },
  mlr5: { name: 'MLR.5 Homoskedasticity', tests: ['breuschPagan', 'white'] },
  mlr6: { name: 'MLR.6 Normality', tests: ['jarqueBera'] },
  influence: { name: 'Influential points', tests: [] },
  fe1: { name: 'FE.1 Linear, with a unit effect', tests: [] },
  fe2: { name: 'FE.2 Random sampling', tests: [] },
  fe3: { name: 'FE.3 Variation over time', tests: [] },
  fe4: { name: 'FE.4 Strict exogeneity', tests: [] },
  fe5: { name: 'FE.5 Homoskedasticity', tests: [] },
  fe6: { name: 'FE.6 No serial correlation', tests: [] },
  fe7: { name: 'FE.7 Normality', tests: ['jarqueBera'] },
  re3: { name: 'RE.3 No perfect collinearity', tests: [] },
  re4: { name: 'RE.4 Strict exogeneity, and a unit effect unrelated to the regressors', tests: [] },
  re5: { name: 'RE.5 Homoskedasticity', tests: [] },
  hausman: { name: 'Fixed or random effects', subtitle: 'Hausman test', tests: ['hausman'] },
  iv1: { name: '2SLS.1 Linear in parameters', tests: [] },
  iv2: { name: '2SLS.2 Random sampling', tests: [] },
  iv3: { name: '2SLS.3 Rank condition', subtitle: 'relevance', tests: [] },
  iv4: { name: '2SLS.4 Exogenous instruments', subtitle: 'exclusion', tests: ['overid'] },
  iv5: { name: '2SLS.5 Homoskedasticity', tests: [] },
  endogeneity: { name: 'OLS or 2SLS', subtitle: 'endogeneity test', tests: ['endogeneity'] },
} satisfies Record<string, Card>;
export type CardId = keyof typeof CATALOGUE;
export const CARDS: Record<CardId, Card> = CATALOGUE;
/** A card's number, or the test a card without one is about, for a line that names several. */
export const shortName = (id: CardId): string => /^\w+\.\d/.exec(CARDS[id].name)?.[0] ?? CARDS[id].subtitle ?? CARDS[id].name;
/** A stored card id's name, as the lock's list of open cards names it in the report. */
export const cardName = (id: string): string => (id in CARDS ? CARDS[id as CardId].name : id);

/** The reasoning saved and marked on its own: a whole card's, or one tab's of MLR.4, FE.4 or RE.4. 2SLS.4 keeps an answer for each instrument instead. */
export type ReasoningId =
  | 'mlr2' | 'mlr4-omitted' | 'mlr4-measurement' | 'mlr4-proxy' | 'mlr4-bad'
  | 'fe1' | 'fe2' | 'fe4-omitted' | 'fe4-measurement' | 'fe4-bad' | 'fe4-feedback' | 'fe4-lagged' | 're4-unit'
  | 'iv1' | 'iv2';

export type Diagnostic = 'reset' | 'breuschPagan' | 'white' | 'jarqueBera' | 'hausman' | 'overid' | 'endogeneity';

/** The tests Check asks for, which are those its cards read. One instrument has nothing to disagree with, so no overidentification test. */
export function testsOf(estimator: Estimator): Diagnostic[] {
  switch (estimator.kind) {
    case 'ols':
      return ['reset', 'breuschPagan', 'white', 'jarqueBera'];
    case 'fe':
      return ['hausman', 'jarqueBera'];
    case 're':
      return ['hausman'];
    case '2sls':
      return estimator.instruments.length > 1 ? ['overid', 'endogeneity'] : ['endogeneity'];
  }
}

/** kind: the engine's, when it answered with an error. */
export type Failed = { state: 'failed'; message: string; kind?: EngineErrorBody['kind'] | 'cancelled' | 'stopped' };

/** The diagnostics that have answered: each test's view, or what went wrong running it. */
export type Tests = Partial<Record<TestKind, TestView | Failed>>;

/** The engine's diagnose result, or what went wrong running it; null until it answers. */
export type Diagnosed = ({ state: 'shown' } & DiagnoseResult) | Failed | null;

/** Whether a test rejects at 5 percent, or that the data can't give it. */
type Verdict = boolean | 'cant-test';
/** A test that hasn't answered with either has no verdict. */
export type Verdicts = Partial<Record<TestKind, Verdict>>;

/** A test's verdict, as the engine concludes it under rule 10; undefined when it is withheld or failed. A test with nothing to compare is one the data can't give. */
function verdictOf(test: NonNullable<Tests[TestKind]>): Verdict | undefined {
  if (test.state === 'failed' && test.kind === 'nothing-to-compare') return 'cant-test';
  if (test.state !== 'shown') return undefined;
  return 'unavailable' in test ? 'cant-test' : test.conclusion.significant;
}

/** The verdicts of the tests that have one. */
export const verdictsOf = (tests: Tests): Verdicts =>
  Object.fromEntries(
    Object.entries(tests).flatMap(([kind, test]) => {
      const verdict = verdictOf(test);
      return verdict === undefined ? [] : [[kind, verdict]];
    }),
  );

export type NoNumbers = { lead: string; why: string };

const unfinished = (name: string, { message }: Failed): NoNumbers => ({ lead: `${name} didn't finish`, why: message });

export const withoutResult = (failed: Failed): NoNumbers => unfinished('This check', failed);

export const withoutDiagnose = (name: string, diagnose: Diagnosed): NoNumbers[] => (diagnose?.state === 'failed' ? [unfinished(name, diagnose)] : []);

/** The tests among these that answered without numbers, each with what the user reads in their place. */
export function withoutNumbers(kinds: Diagnostic[], tests: Tests): NoNumbers[] {
  return kinds.flatMap((kind) => {
    const test = tests[kind];
    if (test?.state === 'failed') return [test.kind === 'nothing-to-compare' ? { lead: `${TEST_NAMES[kind]} has nothing to compare`, why: test.message } : unfinished(TEST_NAMES[kind], test)];
    if (test?.state === 'shown' && 'unavailable' in test) return [{ lead: `${TEST_NAMES[kind]} can't be run on this model`, why: test.unavailable }];
    return [];
  });
}

/** What stands in for a card's numbers when a test it follows has none: one that didn't finish before one that can't be run. */
export function cardWithoutNumbers(card: CardId, tests: Tests): NoNumbers | undefined {
  const kinds = CARDS[card].tests;
  return withoutNumbers([...kinds.filter((kind) => tests[kind]?.state === 'failed'), ...kinds], tests)[0];
}

const stored = (cards: CardState[], id: string) => cards.find((c) => c.card === id);

/** A reasoning card is reasoned through once the user marks it, unless it holds an answer that can't be matched to a variable; otherwise it can't be tested. */
export function reasonedStatus(cards: CardState[], id: string): 'reasoned' | 'cant-test' {
  return stored(cards, id)?.status === 'reasoned' && unmatchedIn(cards, id) === null ? 'reasoned' : 'cant-test';
}

/** Fixed and random effects, whose Check lists P2.2's cards in place of the MLR ones. */
export type PanelKind = Extract<Estimator['kind'], 'fe' | 're'>;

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
