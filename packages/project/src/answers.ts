// The answers Check's cards store, and those saved under a name alone, which no Rename can follow (5.6).
import type { CardState } from '@ceteris/contracts';
import { z } from 'zod';

export const answersOf = (cards: CardState[], id: string): CardState['answers'] => cards.find((c) => c.card === id)?.answers ?? {};

const nameAlone = z.strictObject({ name: z.string() });
/** The entries of a per-variable answer. A record by name gives each name alone, so it is still asked about once another is answered. */
export const entriesOf = (stored: unknown): unknown[] =>
  Array.isArray(stored) ? stored : typeof stored === 'object' && stored !== null ? Object.keys(stored).map((name) => ({ name })) : [];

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
export function settledAnswers(id: string, answers: CardState['answers']): CardState['answers'] {
  const naming = NAMING[id];
  const stored = naming && answers[naming.key];
  if (!naming || naming.names(stored).length === 0) return answers;
  return { ...answers, [naming.key]: typeof stored === 'string' ? null : entriesOf(stored).filter((entry) => !nameAlone.safeParse(entry).success) };
}
