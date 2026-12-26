// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself. An answer
// about a variable holds the variable's ref, never the name it had, so it stays with it through a Rename (5.6).
import { variableRef, type CardState, type CleanBlock, type VariableRef } from '@ceteris/contracts';
import { columnName, sameRef } from '@ceteris/project';
import { z } from 'zod';

const answersOf = (cards: CardState[], id: string): CardState['answers'] => cards.find((c) => c.card === id)?.answers ?? {};

/** The controls marked debatable in the Bad controls card (5.6), each as the variable it rides with. */
export function debatableControls(cards: CardState[]): VariableRef[] {
  const parsed = z.array(variableRef).safeParse(answersOf(cards, 'mlr4-bad').debatable);
  return parsed.success ? parsed.data : [];
}

const columnAnswer = z.strictObject({ column: z.string().min(1) });
/** The column an answer names, as loaded, or null when it names none. */
export const columnIn = (answer: unknown): string | null => columnAnswer.safeParse(answer).data?.column ?? null;

/** The grouping column the MLR.2 card names (5.6), under its name after this pipeline's Renames, or null when it names none. */
export function groupingColumn(cards: CardState[], clean: CleanBlock[]): string | null {
  const column = columnIn(answersOf(cards, 'mlr2').groups);
  return column === null ? null : columnName(column, clean);
}

const perVariable = z.array(z.looseObject({ variable: variableRef }));
type PerVariable = z.infer<typeof perVariable>;
/** What was answered about the variable under one of a card's answers, such as how it was recorded. */
export const answersAbout = (stored: unknown, variable: VariableRef): Record<string, unknown> => perVariable.safeParse(stored).data?.find((a) => sameRef(a.variable, variable)) ?? {};
/** stored with these answers about the variable added, or in place of those it had. */
export const withAnswers = (stored: unknown, variable: VariableRef, answers: Record<string, string>): PerVariable => [
  ...(perVariable.safeParse(stored).data ?? []).filter((a) => !sameRef(a.variable, variable)),
  { ...answersAbout(stored, variable), ...answers, variable },
];

const bareName = (answer: unknown) => (typeof answer === 'string' && answer !== '' ? answer : null);
const bareNames = (answer: unknown) => (typeof answer === 'object' && answer !== null && !Array.isArray(answer) ? Object.keys(answer) : []);

/** The answers saved under a bare name, which a Rename may since have given to another column, so none can be matched (5.6). */
export function unmatchedAnswers(cards: CardState[]): string[] {
  const groups = bareName(answersOf(cards, 'mlr2').groups);
  const proxy = bareName(answersOf(cards, 'mlr4-proxy').proxy);
  const recorded = bareNames(answersOf(cards, 'mlr4-measurement').recorded);
  const controls = bareNames(answersOf(cards, 'mlr4-bad').controls);
  return [
    ...(groups === null ? [] : [`the grouping column (${groups})`]),
    ...(proxy === null ? [] : [`the proxy column (${proxy})`]),
    ...(recorded.length > 0 ? [`how variables were recorded (${recorded.join(', ')})`] : []),
    ...(controls.length > 0 ? [`the questions about controls (${controls.join(', ')})`] : []),
  ];
}

/** Why no row clusters by the grouping column that was named, or null when it can be matched or none was. */
export function unmatchedGrouping(cards: CardState[]): string | null {
  const name = bareName(answersOf(cards, 'mlr2').groups);
  return name === null ? null : `The grouping column was saved only as the name ${name}, which can’t be matched to a column of this data, so no row clusters by it. Choose it again in MLR.2 on Check.`;
}
