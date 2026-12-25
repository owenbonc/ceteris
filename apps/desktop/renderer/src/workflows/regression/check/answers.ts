// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself.
import { variableRef, type CardState, type Estimator, type VariableRef } from '@ceteris/contracts';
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

/** Those marked in the card the model's estimator asks: fixed and random effects have their own (P2.2). 2SLS asks none, so what was answered under OLS stands. */
export const debatableControls = (cards: CardState[], estimator: Estimator['kind']): VariableRef[] => debatableOf(answersOf(cards, estimator === 'fe' || estimator === 're' ? 'fe4-bad' : 'mlr4-bad'));

/** The grouping column the random sampling card of the model's estimator names (5.6), or null when it names none. */
export function groupingColumn(cards: CardState[], estimator: Estimator['kind']): string | null {
  const { groups } = answersOf(cards, estimator === '2sls' ? 'iv2' : 'mlr2');
  return typeof groups === 'string' && groups !== '' ? groups : null;
}
