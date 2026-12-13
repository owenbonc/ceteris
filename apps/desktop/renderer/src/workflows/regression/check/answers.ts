// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself.
import { variableRef, type CardState, type VariableRef } from '@ceteris/contracts';
import { z } from 'zod';

const answersOf = (cards: CardState[], id: string) => cards.find((c) => c.card === id)?.answers ?? {};

/** The controls marked debatable in the Bad controls card (5.6), each as the variable it rides with. */
export function debatableControls(cards: CardState[]): VariableRef[] {
  const parsed = z.array(variableRef).safeParse(answersOf(cards, 'mlr4-bad').debatable);
  return parsed.success ? parsed.data : [];
}

/** The grouping column the MLR.2 card names (5.6), or null when it names none. */
export function groupingColumn(cards: CardState[]): string | null {
  const { groups } = answersOf(cards, 'mlr2');
  return typeof groups === 'string' && groups !== '' ? groups : null;
}
