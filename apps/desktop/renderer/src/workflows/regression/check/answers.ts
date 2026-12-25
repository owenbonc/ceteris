// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself.
import { variableRef, type CardState, type Dataset, type Estimator, type Run, type VariableRef } from '@ceteris/contracts';
import { refOf, sameRef } from '@ceteris/project';
import { z } from 'zod';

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

/** The card's two questions of each instrument, by the answer each is kept as. */
export const INSTRUMENT_QUESTIONS = {
  only: (instrument: string, outcome: string, endogenous: string) => `Does ${instrument} affect ${outcome} only through ${endogenous}?`,
  unrelated: (instrument: string) => `Is ${instrument} unrelated to what the model leaves out, such as ability?`,
};

/** Those marked in the card the model's estimator asks: fixed and random effects have their own (P2.2). 2SLS asks none, so what was answered under OLS stands. */
export const debatableControls = (cards: CardState[], estimator: Estimator['kind']): VariableRef[] => debatableOf(answersOf(cards, estimator === 'fe' || estimator === 're' ? 'fe4-bad' : 'mlr4-bad'));

/** The grouping column the random sampling card of the model's estimator names (5.6), or null when it names none. */
export function groupingColumn(cards: CardState[], estimator: Estimator['kind']): string | null {
  const { groups } = answersOf(cards, estimator === '2sls' ? 'iv2' : 'mlr2');
  return typeof groups === 'string' && groups !== '' ? groups : null;
}
