// Check's assumption cards (5.6) as plain data and rules: the catalogue, each card's status, the cards a lock leaves open
// and what a lock would say (4.3). Statistics and every test's verdict come from the engine.
import type { CardState, DiagnoseResult, EngineErrorBody, Estimator, LogEntry, SeType, TestKind, TestView } from '@ceteris/contracts';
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

export type Diagnostic = 'reset' | 'breuschPagan' | 'white' | 'jarqueBera' | 'hausman' | 'overid' | 'endogeneity';
/** Every diagnostic Check runs on an OLS run. */
export const DIAGNOSTICS: Diagnostic[] = ['reset', 'breuschPagan', 'white', 'jarqueBera'];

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

/** A test's verdict, as the engine concludes it under rule 10; undefined when it is withheld or failed. */
function verdictOf(test: NonNullable<Tests[TestKind]>): Verdict | undefined {
  if (test.state !== 'shown') return undefined;
  return 'unavailable' in test ? 'cant-test' : test.conclusion.significant;
}

/** The verdicts of the tests that have one. */
export function verdictsOf(tests: Tests): Verdicts {
  const verdicts: Verdicts = {};
  for (const kind of [...DIAGNOSTICS, 'hausman', 'overid', 'endogeneity'] as const) {
    const verdict = tests[kind] && verdictOf(tests[kind]);
    if (verdict !== undefined) verdicts[kind] = verdict;
  }
  return verdicts;
}

/** The Hausman card's reading of its answer; undefined, so not checked, on any refusal but having nothing to compare. */
export function hausmanVerdict(answer: Tests['hausman']): PanelContext['hausman'] {
  if (answer?.state === 'failed') return answer.kind === 'nothing-to-compare' ? answer.kind : undefined;
  return answer && verdictOf(answer);
}

export const TEST_NAMES: Record<Diagnostic, string> = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White (special form)', jarqueBera: 'Jarque-Bera', hausman: 'The Hausman test', overid: 'The overidentification test', endogeneity: 'The endogeneity test' };

export type NoNumbers = { lead: string; why: string };

const unfinished = (name: string, { message }: Failed): NoNumbers => ({ lead: `${name} didn't finish`, why: message });

export const withoutResult = (failed: Failed): NoNumbers => unfinished('This check', failed);

export const withoutDiagnose = (name: string, diagnose: Diagnosed): NoNumbers[] => (diagnose?.state === 'failed' ? [unfinished(name, diagnose)] : []);

/** The tests among these that answered without numbers, each with what the user reads in their place. */
export function withoutNumbers(kinds: Diagnostic[], tests: Tests): NoNumbers[] {
  return kinds.flatMap((kind) => {
    const test = tests[kind];
    if (test?.state === 'failed') return [unfinished(TEST_NAMES[kind], test)];
    if (test?.state === 'shown' && 'unavailable' in test) return [{ lead: `${TEST_NAMES[kind]} can't be run on this model`, why: test.unavailable }];
    return [];
  });
}

export const DIAGNOSED = { mlr3: 'VIF', fe3: 'VIF', re3: 'VIF', influence: "Cook's distance" };

/** The cards that read the run's result itself, with no test or diagnostic of their own. */
const FROM_RESULT: AnyCardId[] = ['iv3', 'iv5', 'fe5', 're5', 'fe6'];
export const readsResult = (card: AnyCardId) => FROM_RESULT.includes(card);

export function cardWithoutNumbers(card: AnyCardId, tests: Tests, diagnose: Diagnosed, viewFailed: Failed | null): NoNumbers | undefined {
  if (viewFailed && readsResult(card)) return withoutResult(viewFailed);
  if (card in DIAGNOSED) return withoutDiagnose(DIAGNOSED[card as keyof typeof DIAGNOSED], diagnose)[0];
  if (card === 'hausman' && hausmanVerdict(tests.hausman) === 'nothing-to-compare') return { lead: 'Nothing to compare', why: tests.hausman?.state === 'failed' ? tests.hausman.message : '' };
  const kinds = cardOf(card).tests;
  // Without an overidentification test the instruments still have their reasoning.
  if (card === 'iv4' && tests.overid?.state !== 'failed') return undefined;
  const failed = kinds.filter((kind) => tests[kind]?.state === 'failed');
  return withoutNumbers([...failed, ...kinds], tests)[0];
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
 * on a rejection too, since no conclusion rests on normality: SEs are robust, HC3 leads (rule 10), or the sample is large.
 * MLR.3 looks fine once its VIFs have answered, and is not checked until then. Influence has none.
 */
export function cardStatus(
  card: CardId,
  { cards, verdicts, diagnose, estimated }: { cards: CardState[]; verdicts: Verdicts; diagnose: Diagnosed; estimated: boolean },
): Status | null {
  if (card === 'influence') return null;
  if (card === 'mlr2') return reasonedStatus(cards, card);
  if (card === 'mlr4') return REASONING.every((r) => reasonedStatus(cards, r.id) === 'reasoned') ? 'reasoned' : 'cant-test';
  if (!estimated || (card === 'mlr3' && diagnose?.state !== 'shown')) return 'not-checked';
  const found = CARDS[card].tests.map((kind) => verdicts[kind]);
  if (found.includes(true)) return card === 'mlr6' ? 'looks-fine' : 'violated';
  if (found.includes(undefined)) return 'not-checked';
  return found.includes('cant-test') ? 'cant-test' : 'looks-fine';
}

/** done: each of the card's questions, or of 2SLS.4's instruments, and whether the user marked it. */
export const reasonedLine = (done: boolean[]) => `${String(done.filter(Boolean).length)} of ${String(done.length)} reasoned`;

/** The cards a lock leaves open: testable ones not checked or that can't be tested, untestable ones not reasoned through (5.6). */
export function openCards(context: Parameters<typeof cardStatus>[1]): CardId[] {
  return ORDER.filter((card) => {
    const status = cardStatus(card, context);
    return status === 'not-checked' || status === 'cant-test';
  });
}

/** Fixed and random effects, whose Check lists P2.2's cards in place of the MLR ones. */
export type PanelKind = Extract<Estimator['kind'], 'fe' | 're'>;
export type PanelCardId = 'fe1' | 'fe2' | 'fe3' | 'fe4' | 'fe5' | 'fe6' | 'fe7' | 're3' | 're4' | 're5' | 'hausman';
export type PanelReasoningId = 'fe1' | 'fe2' | 'fe4-omitted' | 'fe4-measurement' | 'fe4-bad' | 'fe4-feedback' | 'fe4-lagged' | 're4-unit';

const BIASED = "the estimate is biased, and more data doesn't fix it";
const CLASSICAL_WRONG = 'classical SEs and every test built on them are wrong';
export const PANEL_CARDS: Record<PanelCardId, Card> = {
  fe1: { name: 'FE.1 Linear, with a unit effect', tests: [], fails: CARDS.mlr1.fails },
  fe2: { name: 'FE.2 Random sampling', tests: [], fails: 'units missing for a reason related to the outcome: biased' },
  fe3: { name: 'FE.3 Variation over time', tests: [], fails: CARDS.mlr3.fails },
  fe4: { name: 'FE.4 Strict exogeneity', tests: [], fails: BIASED },
  fe5: { name: 'FE.5 Homoskedasticity', tests: [], fails: CLASSICAL_WRONG },
  fe6: { name: 'FE.6 No serial correlation', tests: [], fails: CLASSICAL_WRONG },
  fe7: { name: 'FE.7 Normality', tests: ['jarqueBera'], fails: CARDS.mlr6.fails },
  re3: { name: 'RE.3 No perfect collinearity', tests: [], fails: CARDS.mlr3.fails },
  re4: { name: 'RE.4 Strict exogeneity, and a unit effect unrelated to the regressors', tests: [], fails: BIASED },
  re5: { name: 'RE.5 Homoskedasticity', tests: [], fails: CLASSICAL_WRONG },
  hausman: { name: 'Fixed or random effects', subtitle: 'Hausman test', tests: ['hausman'], fails: 'random effects estimates are biased' },
};

/** 2SLS, whose Check lists P2.3's cards. */
export type IvCardId = 'iv1' | 'iv2' | 'iv3' | 'iv4' | 'iv5' | 'endogeneity';
export type IvReasoningId = 'iv1' | 'iv2' | 'iv4';
export const IV_CARDS: Record<IvCardId, Card> = {
  iv1: { name: '2SLS.1 Linear in parameters', tests: [], fails: CARDS.mlr1.fails },
  endogeneity: { name: 'OLS or 2SLS', subtitle: 'endogeneity', tests: ['endogeneity'], fails: '' },
  iv2: { name: '2SLS.2 Random sampling', tests: [], fails: CARDS.mlr2.fails },
  iv3: { name: '2SLS.3 Rank condition', subtitle: 'relevance', tests: [], fails: '2SLS has nothing to work with' },
  iv4: { name: '2SLS.4 Exogenous instruments', subtitle: 'exclusion', tests: ['overid'], fails: "2SLS is biased, and more data doesn't fix it" },
  iv5: { name: '2SLS.5 Homoskedasticity', tests: [], fails: CLASSICAL_WRONG },
};

export type AnyCardId = CardId | PanelCardId | IvCardId;
export const cardOf = (card: AnyCardId): Card => ({ ...CARDS, ...PANEL_CARDS, ...IV_CARDS })[card];
/** A stored card id's name, as the lock's list of open cards names it in the report. */
export const cardName = (id: string): string => (id in CARDS || id in PANEL_CARDS || id in IV_CARDS ? cardOf(id as AnyCardId).name : id);

export const PANEL_GROUPS: Record<PanelKind, { name: string; cards: PanelCardId[] }[]> = {
  fe: [
    { name: 'Specification', cards: ['fe1', 'fe3', 'hausman'] },
    { name: 'Sample', cards: ['fe2'] },
    { name: 'Exogeneity', cards: ['fe4'] },
    { name: 'Inference', cards: ['fe5', 'fe6', 'fe7'] },
  ],
  re: [
    { name: 'Specification', cards: ['fe1', 're3', 'hausman'] },
    { name: 'Sample', cards: ['fe2'] },
    { name: 'Exogeneity', cards: ['re4'] },
    { name: 'Inference', cards: ['re5', 'fe6'] },
  ],
};

/** The names of FE.4's and RE.4's tabs, in PANEL_REASONING's order. */
export const PANEL_TABS: Partial<Record<PanelReasoningId, string>> = {
  'fe4-omitted': 'Omitted variables',
  'fe4-measurement': 'Measurement error',
  'fe4-bad': 'Bad controls',
  'fe4-feedback': 'Feedback',
  'fe4-lagged': 'Lagged outcome',
  're4-unit': 'Unit effect',
};

/** The tests Check runs on a panel model: the ones its cards follow. */
export const PANEL_TESTS: Record<PanelKind, ('hausman' | 'jarqueBera')[]> = { fe: ['hausman', 'jarqueBera'], re: ['hausman'] };

const STRICT: PanelReasoningId[] = ['fe4-omitted', 'fe4-measurement', 'fe4-bad', 'fe4-feedback', 'fe4-lagged'];
/** Each untestable card's questions, saved and reasoned through one by one. RE.4 asks FE.4's, then its own. */
export const PANEL_REASONING: Record<'fe1' | 'fe2' | 'fe4' | 're4', PanelReasoningId[]> = { fe1: ['fe1'], fe2: ['fe2'], fe4: STRICT, re4: [...STRICT, 're4-unit'] };

export type PanelContext = {
  estimator: PanelKind;
  cards: CardState[];
  se: SeType;
  n: number;
  estimated: boolean;
  /** FE.3 and RE.3 wait for its VIFs, as MLR.3 does. */
  diagnose: Diagnosed;
  /** Each test's verdict, the Hausman one's by its robust test; absent until it answers. */
  jarqueBera?: Verdict;
  hausman?: Verdict | 'nothing-to-compare';
};

/** A fixed or random effects card's status (P2.2). FE.1, FE.2, FE.4 and RE.4 read only their reasoning (rule 7). */
export function panelCardStatus(card: PanelCardId, { estimator, cards, se, n, estimated, diagnose, jarqueBera, hausman }: PanelContext): Status {
  switch (card) {
    case 'fe1':
    case 'fe2':
    case 'fe4':
    case 're4':
      return PANEL_REASONING[card].every((id) => reasonedStatus(cards, id) === 'reasoned') ? 'reasoned' : 'cant-test';
    case 'fe3':
    case 're3':
      return estimated && diagnose?.state === 'shown' ? 'looks-fine' : 'not-checked';
    case 'fe5':
    case 're5':
    case 'fe6':
      return estimated && se === 'cluster' ? 'handled' : 'not-checked';
    case 'fe7':
      if (!estimated || jarqueBera === undefined) return 'not-checked';
      if (jarqueBera === 'cant-test') return 'cant-test';
      return jarqueBera && se === 'classical' && n < 250 ? 'violated' : 'looks-fine';
    case 'hausman':
      if (!estimated || hausman === undefined) return 'not-checked';
      if (hausman === 'nothing-to-compare' || hausman === 'cant-test') return 'cant-test';
      // On fixed effects a rejection is consistent with the choice, so only random effects can be violated.
      return hausman && estimator === 're' ? 'violated' : 'looks-fine';
  }
}

/** openCards for a panel model. A Hausman card with nothing to compare isn't open: no reasoning could close it. */
export function openPanelCards(context: PanelContext): PanelCardId[] {
  return PANEL_GROUPS[context.estimator]
    .flatMap((g) => g.cards)
    .filter((card) => {
      const status = panelCardStatus(card, context);
      return status === 'not-checked' || (status === 'cant-test' && !(card === 'hausman' && context.hausman === 'nothing-to-compare'));
    });
}

export const IV_GROUPS: { name: string; cards: IvCardId[] }[] = [
  { name: 'Specification', cards: ['iv1', 'endogeneity'] },
  { name: 'Sample', cards: ['iv2'] },
  { name: 'Exogeneity', cards: ['iv3', 'iv4'] },
  { name: 'Inference', cards: ['iv5'] },
];

/** The tests Check runs on a 2SLS model: one instrument has nothing to disagree with. */
export const ivTests = (instruments: number): ('overid' | 'endogeneity')[] => (instruments > 1 ? ['overid', 'endogeneity'] : ['endogeneity']);

export type IvContext = {
  cards: CardState[];
  se: SeType;
  estimated: boolean;
  /** Whether the first-stage F is under 10; absent when the data can't give it. */
  weak?: boolean;
  /** Each instrument's own mark, in the model's order. */
  reasoned: boolean[];
  /** The tests' verdicts, absent until they answer. */
  overid?: Verdict;
  endogeneity?: Verdict;
};

/** A 2SLS card's status (P2.3). 2SLS.1, 2SLS.2 and 2SLS.4 are at best reasoned through (rule 7). */
export function ivCardStatus(card: IvCardId, { cards, se, estimated, weak, reasoned, overid, endogeneity }: IvContext): Status {
  switch (card) {
    case 'iv1':
    case 'iv2':
      return reasonedStatus(cards, card);
    case 'iv3':
      if (!estimated) return 'not-checked';
      return weak === undefined ? 'cant-test' : weak ? 'violated' : 'looks-fine';
    case 'iv4':
      if (overid === true) return 'violated';
      if (reasoned.length > 1 && overid === undefined) return 'not-checked';
      return reasoned.every(Boolean) ? 'reasoned' : 'cant-test';
    case 'iv5':
      return estimated && se !== 'classical' ? 'handled' : 'not-checked';
    case 'endogeneity':
      if (!estimated || endogeneity === undefined) return 'not-checked';
      // A rejection is consistent with using instruments, so it is never violated.
      return endogeneity === 'cant-test' ? 'cant-test' : 'looks-fine';
  }
}

/** openCards for a 2SLS model: instruments the overidentification test rejects still leave their reasoning open. */
export function openIvCards(context: IvContext): IvCardId[] {
  return IV_GROUPS.flatMap((g) => g.cards).filter((card) => {
    const status = ivCardStatus(card, context);
    return status === 'not-checked' || status === 'cant-test' || (card === 'iv4' && !context.reasoned.every(Boolean));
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
