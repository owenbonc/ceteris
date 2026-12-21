// Column names inside sentences: each is isolated, so a right-to-left name can't reorder the words around it.

/** A sentence's words, with each column name kept apart so it can be isolated where the sentence is shown. */
export type Words = (string | { name: string })[];

export const plain = (words: Words): string => words.map((w) => (typeof w === 'string' ? w : w.name)).join('');

export function Name({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

export function Said({ words }: { words: Words }) {
  return <>{words.map((w, i) => (typeof w === 'string' ? w : <Name key={i}>{w.name}</Name>))}</>;
}
