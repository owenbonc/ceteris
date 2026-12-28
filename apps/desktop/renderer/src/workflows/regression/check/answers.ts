// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself. An answer
// about a variable holds the variable's ref, never the name it had, so it stays with it through a Rename (5.6).
import { ESTIMATORS, variableRef, type CardState, type CleanBlock, type Dataset, type Estimator, type Run, type VariableRef } from '@ceteris/contracts';
import { columnName, refOf, sameRef } from '@ceteris/project';
import { z } from 'zod';
import { isolated } from '../../../ui/name';

const answersOf = (cards: CardState[], id: string): CardState['answers'] => cards.find((c) => c.card === id)?.answers ?? {};

/** The controls a Bad controls card's answers mark debatable (5.6), each as the variable it rides with. */
export function debatableOf({ debatable }: CardState['answers']): VariableRef[] {
  const parsed = z.array(variableRef).safeParse(debatable);
  return parsed.success ? parsed.data : [];
}

const said = z.enum(['yes', 'no', 'unsure']);
const instrumentAnswer = z.object({
  instrument: variableRef,
  /** The regressor it stands in for: the questions name both. */
  endogenous: variableRef,
  only: said.optional(),
  onlyWhy: z.string().optional(),
  unrelated: said.optional(),
  unrelatedWhy: z.string().optional(),
  reasoned: z.boolean(),
});
/** What the 2SLS.4 card holds of one instrument (P2.3). */
export type InstrumentAnswer = z.infer<typeof instrumentAnswer>;

/** Every instrument the estimand's 2SLS.4 card was answered for, those no longer in the model too. */
export function instrumentAnswers(cards: CardState[]): InstrumentAnswer[] {
  const parsed = z.array(instrumentAnswer).safeParse(answersOf(cards, 'iv4').instruments);
  return parsed.success ? parsed.data : [];
}

type Named = { name: string; ref: VariableRef };
/** The run's instruments and the regressor they stand in for, under the run's names. */
export type IvModel = { endogenous: Named; instruments: Named[] };

/** null for a model without instruments. frame: the dataset as the run read it. */
export function ivModel({ spec: { estimator } }: Run, frame: Pick<Dataset, 'meta' | 'clean' | 'terms'>): IvModel | null {
  const named = (name: string): Named => ({ name, ref: refOf(name, frame.meta.columns, frame.clean, frame.terms) ?? { column: name } });
  return estimator.kind === '2sls' ? { endogenous: named(estimator.endogenous), instruments: estimator.instruments.map(named) } : null;
}

export const answerFor = ({ endogenous }: IvModel, { ref }: Named) => (a: InstrumentAnswer) => sameRef(a.instrument, ref) && sameRef(a.endogenous, endogenous.ref);

/** The 2SLS.4 card's answers for the model's instruments, in their order; one not answered yet holds none. */
export const answersFor = (cards: CardState[], model: IvModel): InstrumentAnswer[] =>
  model.instruments.map((i) => instrumentAnswers(cards).find(answerFor(model, i)) ?? { instrument: i.ref, endogenous: model.endogenous.ref, reasoned: false });

export const INSTRUMENT_QUESTIONS = {
  only: (instrument: string, outcome: string, endogenous: string) => `Does ${instrument} affect ${outcome} only through ${endogenous}?`,
  unrelated: (instrument: string) => `Is ${instrument} unrelated to what the model leaves out, such as ability?`,
};

/** Those marked in the card the model's estimator asks: fixed and random effects have their own (P2.2). 2SLS asks none, so what was answered under OLS stands. */
export const debatableControls = (cards: CardState[], estimator: Estimator['kind']): VariableRef[] => debatableOf(answersOf(cards, ESTIMATORS[estimator].byUnit ? 'fe4-bad' : 'mlr4-bad'));

const columnAnswer = z.strictObject({ column: z.string().min(1) });
/** The column an answer names, as loaded, or null when it names none. */
export const columnIn = (answer: unknown): string | null => columnAnswer.safeParse(answer).data?.column ?? null;

/** The random sampling card of the model's estimator. */
const samplingCard = (estimator: Estimator['kind']) => (estimator === '2sls' ? 'iv2' : 'mlr2');

/** The grouping column that card names (5.6), under its name after this pipeline's Renames, or null when it names none. */
export function groupingColumn(cards: CardState[], estimator: Estimator['kind'], clean: CleanBlock[]): string | null {
  const column = columnIn(answersOf(cards, samplingCard(estimator)).groups);
  return column === null ? null : columnName(column, clean);
}

const about = z.looseObject({ variable: variableRef });
const nameAlone = z.strictObject({ name: z.string() });
/** The entries of a per-variable answer. A record by name gives each name alone, so it is still asked about once another is answered. */
const entriesOf = (stored: unknown): unknown[] =>
  Array.isArray(stored) ? stored : typeof stored === 'object' && stored !== null ? Object.keys(stored).map((name) => ({ name })) : [];
const isAbout = (entry: unknown, variable: VariableRef) => sameRef(about.safeParse(entry).data?.variable ?? null, variable);

/** What was answered about the variable under one of a card's answers, such as how it was recorded. */
export const answersAbout = (stored: unknown, variable: VariableRef): Record<string, unknown> => about.safeParse(entriesOf(stored).find((entry) => isAbout(entry, variable))).data ?? {};
/** stored with these answers about the variable added, or in place of those it had. */
export const withAnswers = (stored: unknown, variable: VariableRef, answers: Record<string, string>): unknown[] => [
  ...entriesOf(stored).filter((entry) => !isAbout(entry, variable)),
  { ...answersAbout(stored, variable), ...answers, variable },
];

const columnNames = (stored: unknown) => (typeof stored === 'string' && stored !== '' ? [stored] : []);
const variableNames = (stored: unknown) => entriesOf(stored).flatMap((entry) => nameAlone.safeParse(entry).data?.name ?? []);
/** Each card's answer that names variables, with the bare names in it, which a Rename may since have given to other columns (5.6). */
const NAMING: Record<string, { key: string; what: string; names: (stored: unknown) => string[] }> = {
  mlr2: { key: 'groups', what: 'the grouping column', names: columnNames },
  'mlr4-proxy': { key: 'proxy', what: 'the proxy column', names: columnNames },
  'mlr4-measurement': { key: 'recorded', what: 'how variables were recorded', names: variableNames },
  'mlr4-bad': { key: 'controls', what: 'the questions about controls', names: variableNames },
  iv2: { key: 'groups', what: 'the grouping column in 2SLS.2', names: columnNames },
  'fe4-measurement': { key: 'recorded', what: 'how variables were recorded in FE.4 or RE.4', names: variableNames },
  'fe4-bad': { key: 'controls', what: 'the questions about controls in FE.4 or RE.4', names: variableNames },
};

/** The card's answers that can't be matched to a variable, in words, or null when all can. written: a name as those words hold it. */
export function unmatchedAnswer(cards: CardState[], id: string, written: (name: string) => string): string | null {
  const naming = NAMING[id];
  const names = naming?.names(answersOf(cards, id)[naming.key]) ?? [];
  return naming && names.length > 0 ? `${naming.what} (${names.map(written).join(', ')})` : null;
}
export const unmatchedAnswers = (cards: CardState[], written: (name: string) => string): string[] =>
  Object.keys(NAMING).flatMap((id) => unmatchedAnswer(cards, id, written) ?? []);

/** A card's answers once it is marked as reasoned through: without those that can't be matched, which its user has seen. */
export function settled(id: string, answers: CardState['answers']): CardState['answers'] {
  const naming = NAMING[id];
  const stored = naming && answers[naming.key];
  if (!naming || naming.names(stored).length === 0) return answers;
  return { ...answers, [naming.key]: typeof stored === 'string' ? null : entriesOf(stored).filter((entry) => !nameAlone.safeParse(entry).success) };
}

const written = (name: string) => isolated(name, [name]);
export const unmatchedIn = (cards: CardState[], id: string): string | null => unmatchedAnswer(cards, id, written);

/** Why Robustness has no row for the grouping column that was named, or null when it can be matched or none was. */
export function unmatchedGrouping(cards: CardState[], estimator: Estimator['kind']): string | null {
  const card = samplingCard(estimator);
  const { groups } = answersOf(cards, card);
  return typeof groups !== 'string' || groups === '' ? null : `The grouping column was saved only as the name ${written(groups)}, which can’t be matched to a column of this data, so Robustness adds no row for it. Choose it again in ${card === 'iv2' ? '2SLS.2' : 'MLR.2'} on Check.`;
}
