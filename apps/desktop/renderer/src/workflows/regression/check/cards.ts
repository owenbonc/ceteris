// Check's assumption cards (5.6) as plain data and rules: the catalogue, each card's status, the cards a lock leaves open
// and when a lock asks Why switch (4.3). Statistics come from the engine's tests; this module only reads their verdicts.
import type { CardState, Project, Run, TestKind, TestView, Thread } from '@ceteris/contracts';
import type { Status } from '../../../ui/status';

export type CardId = 'mlr1' | 'mlr2' | 'mlr3' | 'mlr4' | 'mlr5' | 'mlr6' | 'influence';
/** MLR.4's reasoning cards, each saved on its own and reasoned through on its own. */
export type ReasoningId = 'mlr4-omitted' | 'mlr4-measurement' | 'mlr4-proxy' | 'mlr4-bad';

type Card = {
  name: string;
  /** Untestable cards' best status is reasoned through (rule 7). */
  testable: boolean;
  /** The diagnostics a testable card's status follows. */
  tests: TestKind[];
  /** What breaks if the assumption fails, in one line (5.6). */
  fails: string;
};

export const CARDS: Record<CardId, Card> = {
  mlr1: { name: 'MLR.1 Linear in parameters', testable: true, tests: ['reset'], fails: 'the estimates describe the wrong shape, so they are biased' },
  mlr3: { name: 'MLR.3 No perfect collinearity', testable: true, tests: [], fails: "the model can't be estimated at all" },
  mlr2: { name: 'MLR.2 Random sampling', testable: false, tests: [], fails: 'cut on the outcome: biased. Cut on a regressor in the model: fine' },
  mlr4: { name: 'MLR.4 Zero conditional mean', testable: false, tests: [], fails: "the estimate is biased, and more data doesn't fix it" },
  mlr5: {
    name: 'MLR.5 Homoskedasticity',
    testable: true,
    tests: ['breuschPagan', 'white'],
    fails: 'classical SEs and every test built on them are wrong. The estimates stay unbiased',
  },
  mlr6: { name: 'MLR.6 Normality', testable: true, tests: ['jarqueBera'], fails: 'classical t and F tests are off in small samples' },
  influence: { name: 'Influential points', testable: false, tests: [], fails: '' },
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

/** A test's verdict at 5 percent, following HC3 where the run carries it (rule 10); null when it is withheld. */
export function rejects(view: TestView): boolean | null {
  if (view.state === 'withheld') return null;
  return (view.hc3?.p ?? view.p) < 0.05;
}

export type Verdicts = Partial<Record<TestKind, boolean>>;

const stored = (cards: CardState[], id: string) => cards.find((c) => c.card === id);

/** A reasoning card is reasoned through once the user marks it, whatever else was saved; otherwise it can't be tested. */
export function reasonedStatus(cards: CardState[], id: string): 'reasoned' | 'cant-test' {
  return stored(cards, id)?.status === 'reasoned' ? 'reasoned' : 'cant-test';
}

/**
 * A card's status on the current run (5.6). Untestable cards read only whether they were reasoned through, so no stored
 * state can make them look fine (rule 7). Testable cards follow their tests: looks fine when none rejects, violated
 * when one does, not checked until every one has answered. MLR.3 is checked by the estimate itself. Influence has none.
 */
export function cardStatus(card: CardId, { cards, verdicts, estimated }: { cards: CardState[]; verdicts: Verdicts; estimated: boolean }): Status | null {
  if (card === 'influence') return null;
  if (card === 'mlr2') return reasonedStatus(cards, card);
  if (card === 'mlr4') return REASONING.every((r) => reasonedStatus(cards, r.id) === 'reasoned') ? 'reasoned' : 'cant-test';
  if (!estimated) return 'not-checked';
  const found = CARDS[card].tests.map((kind) => verdicts[kind]);
  if (found.some((v) => v === true)) return 'violated';
  return found.every((v) => v === false) ? 'looks-fine' : 'not-checked';
}

/** The cards a lock leaves open: testable ones not checked, untestable ones not reasoned through (5.6). */
export function openCards(context: Parameters<typeof cardStatus>[1]): CardId[] {
  return ORDER.filter((card) => {
    const status = cardStatus(card, context);
    return status === 'not-checked' || status === 'cant-test';
  });
}

/** The run Check works on: the locked one, else the estimand's latest. */
export function currentRun(project: Project, thread: Thread): Run | null {
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  return runs.find((r) => r.id === thread.lockedRunId) ?? runs.at(-1) ?? null;
}

/** Locking a different model from the last one locked, once the estimand has had its first look, asks Why switch (4.3). */
export function asksWhySwitch(project: Project, thread: Thread, runId: string): boolean {
  const looked = project.runs.some((r) => r.threadId === thread.id && r.lookedAt !== undefined);
  const last = thread.lockLog.findLast((entry) => entry.runId !== null)?.runId;
  return looked && last !== runId;
}
