// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself.
import { variableRef, type CardState, type Estimator, type VariableRef } from '@ceteris/contracts';
import { z } from 'zod';

const answersOf = (cards: CardState[], id: string): CardState['answers'] => cards.find((c) => c.card === id)?.answers ?? {};

/** The controls a Bad controls card's answers mark debatable (5.6), each as the variable it rides with. */
export function debatableOf({ debatable }: CardState['answers']): VariableRef[] {
  const parsed = z.array(variableRef).safeParse(debatable);
  return parsed.success ? parsed.data : [];
}

/** Those marked in the card the model's estimator asks: fixed and random effects have their own (P2.2). */
export const debatableControls = (cards: CardState[], estimator: Estimator['kind']): VariableRef[] => debatableOf(answersOf(cards, estimator === 'ols' ? 'mlr4-bad' : 'fe4-bad'));

/** The grouping column the MLR.2 card names (5.6), or null when it names none. */
export function groupingColumn(cards: CardState[]): string | null {
  const { groups } = answersOf(cards, 'mlr2');
  return typeof groups === 'string' && groups !== '' ? groups : null;
}
