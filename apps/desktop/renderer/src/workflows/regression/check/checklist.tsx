// A checklist: the assumption cards of one estimator family (5.6), each whole in one object, which Check renders without
// naming any. ols.tsx, panel.tsx and iv.tsx each build theirs; the cards two families share are built here.
import type { Run, Thread } from '@ceteris/contracts';
import type { ReactNode } from 'react';
import type { Status } from '../../../ui/status';
import { formats, listed, type Precision } from '../shared';
import { CARDS, shortName, verdictsOf, withoutDiagnose, withoutResult, type CardId, type NoNumbers, type ReasoningId } from './cards';
import type { ControlRow } from './controls';
import type { Note } from './notes';
import { UntestedShape } from './PanelCards';
import { BadControls, savedBadControls, savedCard, Selection, sentence, type Columns, type Saved } from './Reasoning';
import { highestVif, Mlr3, spreadFinding, type Evidence } from './TestCards';

/** What every family's cards are built from. */
export type CardContext = {
  run: Run;
  thread: Thread;
  evidence: Evidence;
  /** The declared panel's unit, a pooled OLS model's too. */
  unit: string | null;
  /** Rows in the file as loaded, and after the run's Clean pipeline (null until the engine answers). */
  loaded: number;
  cleaned: number | null;
  columns: Columns;
  controls: ControlRow[];
  /** The engine hasn't said yet which of them it finds are built from the variable of interest. */
  settling: boolean;
  fixInModel: () => void;
};

type Reasoned = 'reasoned' | 'cant-test';

/** Rule 7, by type: a card nothing tests is at best reasoned through or handled by the SEs, and 2SLS.4, whose test can only reject, never looks fine. */
type Standing =
  | { id: 'mlr2' | 'mlr4' | 'fe1' | 'fe2' | 'fe4' | 're4' | 'iv1' | 'iv2'; status: Reasoned }
  | { id: 'iv4'; status: Reasoned | 'violated' | 'not-checked' }
  | { id: 'fe5' | 're5' | 'fe6' | 'iv5'; status: 'handled' | 'not-checked' }
  | { id: 'influence'; status: null }
  | { id: 'mlr1' | 'mlr3' | 'mlr5' | 'mlr6' | 'fe3' | 'fe7' | 're3' | 'hausman' | 'iv3' | 'endogeneity'; status: Status };

/** What is reasoned through on its own inside a card, as a tab. */
export type Tab = { id: ReasoningId; name: string; notes: Note[]; saved: Saved; body: ReactNode; /** The controls its mark never covered. */ added?: string[] };

export function tabOf({ thread }: CardContext, id: ReasoningId, name: string, notes: Note[], body: (saved: Saved) => ReactNode): Tab {
  const saved = savedCard(thread.id, thread.cards, id);
  return { id, name, notes, saved, body: body(saved) };
}

/** MLR.4's and FE.4's bad controls, whose mark covers the controls it was given for. */
export function badControls({ thread, controls, evidence: { focus, outcome } }: CardContext, id: 'mlr4-bad' | 'fe4-bad', notes: Note[]): Tab {
  const saved = savedBadControls(thread.id, thread.cards, id, controls);
  const { added } = saved;
  return { id, name: 'Bad controls', notes, saved, added, body: <BadControls saved={saved} focus={focus} outcome={outcome} controls={controls} added={added} /> };
}

type Page = {
  /** precision: 'full' in the expanded view. */
  body: (precision: Precision) => ReactNode;
  notes: Note[];
  /** What Mark as reasoned through saves; absent on a card with nothing to reason through. */
  mark?: Pick<Saved, 'reasoned' | 'save'>;
};
/** A card is one page or its tabs, never both. */
type Pages = (Page & { tabs?: undefined }) | ({ tabs: Tab[] } & { [K in keyof Page]?: undefined });

export type Shown = Standing & {
  /** What its row says in place of its finding, unless the card is violated all the same. */
  missing?: NoNumbers;
  finding: (precision: Precision) => string;
  /** What breaks if the assumption fails, in one line (5.6). */
  fails?: string;
  /** Whether its footer leads to Model. */
  fixable?: boolean;
  /** Whether it opens in the expanded view too, and how wide. */
  expands?: 'card' | 'wide';
  /** What a card that needs the user says first, where its status and finding don't say it. */
  problem?: string;
  /** The model's SEs allow for a violation. */
  handled?: boolean;
  /** Whether a lock leaves it open, where its status alone doesn't say. */
  open?: boolean;
  /** Whether the engine has yet to answer something it rests on, where its status alone doesn't say. */
  waits?: boolean;
  /** What is left of it while open, unless that is only a test still being checked or reasoning not begun. */
  detail?: string;
} & Pages;

export type Checklist = { name: string; cards: Shown[] }[];

/** The cards in the order the rows read in, which the side peek's arrows and the up and down keys follow. */
export const cardsIn = (checklist: Checklist): Shown[] => checklist.flatMap((group) => group.cards);

const isOpen = ({ status, open }: Shown) => open ?? (status === 'not-checked' || status === 'cant-test');
/** The cards a lock leaves open: testable ones not checked or that can't be tested, untestable ones not reasoned through (5.6). */
export const openIn = (checklist: Checklist): Shown[] => cardsIn(checklist).filter(isOpen);
/** The cards the lock dialog lists, and Check's own list once their tests answer: the open ones, and the violated ones nothing in the model handles. */
export const unsettledIn = (checklist: Checklist): Shown[] => cardsIn(checklist).filter((card) => isOpen(card) || (card.status === 'violated' && !card.handled));

/** Its test is still being checked, so it is neither the user's to act on nor settled. */
const isWaiting = ({ status, waits, open, missing, detail }: Shown) => waits ?? (status === 'not-checked' && !open && !missing && !detail);

/** The list as Check opens on it (5.6): what needs the user, how many cards are still being checked, and the rest. */
export function sorted(checklist: Checklist): { needs: Shown[]; waiting: number; rest: Shown[] } {
  const unsettled = unsettledIn(checklist);
  const needs = unsettled.filter((card) => !isWaiting(card));
  return { needs, waiting: unsettled.length - needs.length, rest: cardsIn(checklist).filter((card) => !unsettled.includes(card)) };
}

/** What an unsettled card says in the lock dialog. */
export function unsettledDetail({ status, open, missing, detail, finding }: Shown): string {
  if (status === 'violated') return [finding('display'), ...(open && detail ? [detail] : [])].join(' · ');
  return (missing?.lead ?? detail) || (status === 'cant-test' ? 'no reasoning yet' : 'still checking');
}

/** What a card that needs the user says under its name, in sentences. */
export function needOf(card: Shown): string {
  const { status, missing, problem, open, detail, finding } = card;
  const said = status === 'violated' ? [problem ?? finding('display'), ...(open && detail ? [detail] : [])] : [...(status === 'cant-test' && !missing ? [problem ?? "The data can't test it"] : []), unsettledDetail(card)];
  return said.map((words) => `${sentence(words)}.`).join(' ');
}

const FOLDED = {
  'looks-fine': (n: number) => (n === 1 ? 'looks fine' : 'look fine'),
  violated: () => 'violated, handled by the SEs',
  handled: () => 'handled by the SEs',
  reasoned: () => 'reasoned through',
};
/** The cards that need nothing, by status, in the statuses' own words. */
export const foldedLine = (rest: Shown[]): { status: Status; text: string }[] =>
  (Object.keys(FOLDED) as (keyof typeof FOLDED)[]).flatMap((status) => {
    const names = rest.filter((card) => card.status === status).map(({ id }) => shortName(id));
    return names.length === 0 ? [] : [{ status, text: `${String(names.length)} ${FOLDED[status](names.length)}: ${names.join(', ')}` }];
  });

/**
 * The status of a card that follows its tests (5.6): looks fine when none rejects, not checked until every one has
 * answered, can't be tested when the data can't give one.
 * rejected: what a rejection at 5 percent makes of it.
 */
export function followed(card: CardId, { view, tests }: Evidence, rejected: 'violated' | 'looks-fine' = 'violated'): Status {
  if (!view) return 'not-checked';
  const verdicts = verdictsOf(tests);
  const found = CARDS[card].tests.map((kind) => verdicts[kind]);
  if (found.includes(true)) return rejected;
  if (found.includes(undefined)) return 'not-checked';
  return found.includes('cant-test') ? 'cant-test' : 'looks-fine';
}

/** Reasoned through once every part of it is marked. */
export const reasonedThrough = (parts: { reasoned: boolean }[]): Reasoned => (parts.every((part) => part.reasoned) ? 'reasoned' : 'cant-test');
/** Each of a card's questions, or of 2SLS.4's instruments, that the user marked. */
export const reasonedLine = (parts: { reasoned: boolean }[]) => `${String(parts.filter((part) => part.reasoned).length)} of ${String(parts.length)} reasoned`;

export const FAILS = {
  shape: 'the estimates describe the wrong shape, so they are biased',
  collinear: "the model can't be estimated at all",
  sample: 'cut on the outcome: biased. Cut on a regressor in the model: fine',
  spread: 'classical SEs and every test built on them are wrong',
  normal: 'classical t and F tests are off in small samples',
};

/** MLR.2, FE.2 and 2SLS.2. */
export function sampling(at: CardContext, id: 'mlr2' | 'fe2' | 'iv2', fails: string, notes: Note[]): Shown {
  const { view, outcome } = at.evidence;
  const saved = savedCard(at.thread.id, at.thread.cards, id);
  const lost = Object.entries(view?.rowsLost ?? {}).flatMap(([name, n]) => (n > 0 ? [name] : []));
  const gone = `rows lost to missing ${lost.join(', ')}`;
  return {
    id,
    status: reasonedThrough([saved]),
    finding: () => {
      if (saved.reasoned) return 'Reasoned through';
      if (!view) return '';
      return lost.length === 0 ? 'No rows lost to missing values' : sentence(gone);
    },
    detail: lost.length === 0 ? undefined : `no reasoning yet, ${gone}`,
    fails,
    notes,
    mark: saved,
    body: () => <Selection saved={saved} unit={at.unit} outcome={outcome} view={view} loaded={at.loaded} cleaned={at.cleaned} columns={at.columns} fixInModel={at.fixInModel} />,
  };
}

/** FE.1 and 2SLS.1, whose shape no test here checks. */
export function untestedShape({ thread, evidence }: CardContext, id: 'fe1' | 'iv1', notes: Note[]): Shown {
  const saved = savedCard(thread.id, thread.cards, id);
  return {
    id,
    status: reasonedThrough([saved]),
    finding: () => (saved.reasoned ? 'Reasoned through' : `No test for ${id === 'fe1' ? 'these estimators' : 'this estimator'}`),
    fails: FAILS.shape,
    notes,
    mark: saved,
    body: () => <UntestedShape saved={saved} evidence={evidence} transformed={id === 'fe1'} />,
  };
}

/** MLR.3, FE.3 and RE.3, which hold once the model estimated: checked when their VIFs have answered. unit: a panel model's. */
export function collinearity({ evidence }: CardContext, id: 'mlr3' | 'fe3' | 're3', notes: Note[], unit?: string): Shown {
  const { view, diagnose } = evidence;
  return {
    id,
    status: view && diagnose?.state === 'shown' ? 'looks-fine' : 'not-checked',
    missing: withoutDiagnose('VIF', diagnose)[0],
    finding: (precision) => {
      const highest = diagnose?.state === 'shown' && highestVif(diagnose);
      return highest ? `No exact combination · highest VIF ${formats(precision).stat(highest.value)}` : '';
    },
    fails: FAILS.collinear,
    expands: 'wide',
    notes,
    body: (precision) => <Mlr3 evidence={evidence} precision={precision} unit={unit} varies={id === 'fe3'} />,
  };
}

/** MLR.4, FE.4 and RE.4, reasoned through one tab at a time. */
export function exogeneity({ evidence, settling }: CardContext, id: 'mlr4' | 'fe4' | 're4', tabs: Tab[]): Shown {
  const parts = tabs.map((tab) => tab.saved);
  const added = tabs.flatMap((tab) => tab.added ?? []);
  const fails = `the estimate on ${evidence.focus} is biased, and more data doesn't fix it`;
  // What looks new may turn out to be built from the variable of interest, so no control at all.
  if (settling && added.length > 0) return { id, status: reasonedThrough(parts), waits: true, finding: () => '', detail: 'still checking', fails, tabs };
  // More names than two would crowd the row out; the card gives them all.
  const named = added.length > 2 ? `${String(added.length)} controls` : listed(added);
  const line = `${reasonedLine(parts)}${added.length === 0 ? '' : ` · ${named} ${added.length === 1 ? 'is' : 'are'} new`}`;
  return { id, status: reasonedThrough(parts), finding: () => line, detail: line, fails, tabs };
}

/** FE.5, RE.5, FE.6 and 2SLS.5, which no test here checks: SEs that allow for a failure handle it, classical ones assume there is none. */
export function handledBySes({ run, evidence: { view, viewFailed } }: CardContext, id: 'fe5' | 're5' | 'fe6' | 'iv5', notes: Note[], body: ReactNode): Shown {
  const classical = run.spec.se === 'classical';
  const found = view ? spreadFinding(view) : '';
  return {
    id,
    status: view && !classical ? 'handled' : 'not-checked',
    missing: viewFailed ? withoutResult(viewFailed) : undefined,
    finding: () => found,
    detail: found,
    fails: FAILS.spread,
    fixable: classical,
    notes,
    body: () => body,
  };
}
