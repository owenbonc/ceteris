// Column names inside sentences: each is isolated, so a right-to-left name can't reorder the words around it.

/** A sentence's words, with each column name kept apart so it can be isolated where the sentence is shown. */
export type Words = (string | { name: string })[];

/** The sentence as plain text, for an accessible name or a tooltip. */
export const plain = (words: Words): string => words.map((w) => (typeof w === 'string' ? w : w.name)).join('');

/** A column's name inside a sentence. */
export function Name({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

/** The sentence on screen, each name isolated. */
export function Said({ words }: { words: Words }) {
  return <>{words.map((w, i) => (typeof w === 'string' ? w : <Name key={i}>{w.name}</Name>))}</>;
}
