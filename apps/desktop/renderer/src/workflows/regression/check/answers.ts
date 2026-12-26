// What Check's cards store, read for the steps after it, so none of them reads the answers' shape itself. An answer
// about a variable holds the variable's ref, never the name it had, so it stays with it through a Rename (5.6).
import { variableRef, type CardState, type CleanBlock, type VariableRef } from '@ceteris/contracts';
import { columnName, sameRef } from '@ceteris/project';
import { z } from 'zod';
import { isolated } from '../../../ui/name';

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
};

/** The card's answers that can't be matched to a variable, in words, or null when all can. */
export function unmatchedIn(cards: CardState[], id: string): string | null {
  const naming = NAMING[id];
  const names = naming?.names(answersOf(cards, id)[naming.key]) ?? [];
  return naming && names.length > 0 ? `${naming.what} (${names.map((name) => isolated(name, [name])).join(', ')})` : null;
}
export const unmatchedAnswers = (cards: CardState[]): string[] => Object.keys(NAMING).flatMap((id) => unmatchedIn(cards, id) ?? []);

/** A card's answers once it is marked as reasoned through: without those that can't be matched, which its user has seen. */
export function settled(id: string, answers: CardState['answers']): CardState['answers'] {
  const naming = NAMING[id];
  const stored = naming && answers[naming.key];
  if (!naming || naming.names(stored).length === 0) return answers;
  return { ...answers, [naming.key]: typeof stored === 'string' ? null : entriesOf(stored).filter((entry) => !nameAlone.safeParse(entry).success) };
}

/** Why Robustness has no row for the grouping column that was named, or null when it can be matched or none was. */
export function unmatchedGrouping(cards: CardState[]): string | null {
  const [name] = columnNames(answersOf(cards, 'mlr2').groups);
  return name === undefined ? null : `The grouping column was saved only as the name ${isolated(name, [name])}, which can’t be matched to a column of this data, so Robustness adds no row for it. Choose it again in MLR.2 on Check.`;
}
