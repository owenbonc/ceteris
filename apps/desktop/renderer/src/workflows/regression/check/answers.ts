// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself. An answer
// about a variable holds the variable's ref, never the name it had, so it stays with it through a Rename (5.6).
import { ESTIMATORS, variableRef, type CardState, type CleanBlock, type Dataset, type Estimator, type Run, type VariableRef } from '@ceteris/contracts';
import { answersOf, columnName, entriesOf, refOf, sameRef, unmatchedAnswer } from '@ceteris/project';
import { z } from 'zod';
import { isolated } from '../../../ui/name';

export { settledAnswers as settled } from '@ceteris/project';

const refsIn = (stored: unknown): VariableRef[] => z.array(variableRef).safeParse(stored).data ?? [];
/** The controls a Bad controls card's answers mark debatable (5.6), each as the variable it rides with. */
export const debatableOf = ({ debatable }: CardState['answers']): VariableRef[] => refsIn(debatable);
/** The controls its mark as reasoned through was given for (5.6). */
export const coveredOf = ({ covers }: CardState['answers']): VariableRef[] => refsIn(covers);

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
const isAbout = (entry: unknown, variable: VariableRef) => sameRef(about.safeParse(entry).data?.variable ?? null, variable);

/** What was answered about the variable under one of a card's answers, such as how it was recorded. */
export const answersAbout = (stored: unknown, variable: VariableRef): Record<string, unknown> => about.safeParse(entriesOf(stored).find((entry) => isAbout(entry, variable))).data ?? {};
/** stored with these answers about the variable added, or in place of those it had. */
export const withAnswers = (stored: unknown, variable: VariableRef, answers: Record<string, string>): unknown[] => [
  ...entriesOf(stored).filter((entry) => !isAbout(entry, variable)),
  { ...answersAbout(stored, variable), ...answers, variable },
];

const written = (name: string) => isolated(name, [name]);
export const unmatchedIn = (cards: CardState[], id: string): string | null => unmatchedAnswer(cards, id, written);

/** Why Robustness has no row for the grouping column that was named, or null when it can be matched or none was. */
export function unmatchedGrouping(cards: CardState[], estimator: Estimator['kind']): string | null {
  const card = samplingCard(estimator);
  const { groups } = answersOf(cards, card);
  return typeof groups !== 'string' || groups === '' ? null : `The grouping column was saved only as the name ${written(groups)}, which can’t be matched to a column of this data, so Robustness adds no row for it. Choose it again in ${card === 'iv2' ? '2SLS.2' : 'MLR.2'} on Check.`;
}
