// Column names: inside a sentence each is isolated, so a right-to-left name can't reorder the words around it; in a
// narrow place each is cut without reading like another beside it (section 10).
import { useMemo } from 'react';
import { cx } from './buttons';

/** A sentence's words, with each column name kept apart so it can be isolated where the sentence is shown. */
export type Words = (string | { name: string })[];

export const plain = (words: Words): string => words.map((w) => (typeof w === 'string' ? w : w.name)).join('');

export function Name({ children }: { children: string }) {
  return <bdi>{children}</bdi>;
}

export function Said({ words }: { words: Words }) {
  return <>{words.map((w, i) => (typeof w === 'string' ? w : <Name key={i}>{w.name}</Name>))}</>;
}

/** Names that begin with the same letters, this many, could be cut to the same text. */
const HEAD = 8;
/** The widest ending kept whole beside a cut beginning, in narrow letters. */
const TAIL = 12;

const graphemes = new Intl.Segmenter();
const letters = (text: string) => [...graphemes.segment(text)].map((g) => g.segment);
const isWide = (letter: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(letter);
const width = (text: string) => letters(text).reduce((sum, letter) => sum + (isWide(letter) ? 2 : 1), 0);

/**
 * How a name is cut where it doesn't fit. With no tail, no other name begins like it, so it ends in an ellipsis. A tail
 * is its shortest ending, from the start of a word, that no other name has: it stays and the head gives up its letters.
 * Null when only a long ending tells the name from the others, so it can't be cut.
 */
export function cutOf(name: string, among: readonly string[]): { head: string; tail: string } | null {
  const others = among.filter((other) => other !== name);
  const start = name.slice(0, HEAD);
  if (!others.some((other) => other.startsWith(start))) return { head: name, tail: '' };
  const own = (tail: string) => !others.some((other) => other.endsWith(tail));
  const words = [...name.matchAll(/(?<=[\s_.,:;/-])[^\s_.,:;/-]/g)].map((found) => found.index).reverse();
  const at = words.find((index) => own(name.slice(index)));
  if (at !== undefined && width(name.slice(at)) <= TAIL) return { head: name.slice(0, at), tail: name.slice(at) };
  // A last word too long to keep is itself cut, at a letter.
  const all = letters(name);
  let tail = '';
  while (all.length > 0 && width(tail + (all.at(-1) ?? '')) <= TAIL) tail = (all.pop() ?? '') + tail;
  return own(tail) ? { head: all.join(''), tail } : null;
}

/** A name in at most this many letters, or whole where it can't be cut without reading like another. */
export function shortened(name: string, among: readonly string[], most: number): string {
  const cut = letters(name).length > most ? cutOf(name, among) : null;
  if (!cut) return name;
  return `${letters(cut.head)
    .slice(0, most - 1 - letters(cut.tail).length)
    .join('')}…${cut.tail}`;
}

/**
 * A name cut where its place is too narrow, still telling it from the names it is among; one that can't be wraps. The
 * element around it carries the whole name as its tooltip and accessible name.
 */
export function Cut({ name, among, className }: { name: string; among: readonly string[]; className?: string }) {
  const cut = useMemo(() => cutOf(name, among), [name, among.join('\n')]);
  return (
    <bdi className={cx('cut', !cut && 'cut-wraps', className)}>
      {cut ? (
        <>
          <span className="cut-head">{cut.head}</span>
          {cut.tail && <span>{cut.tail}</span>}
        </>
      ) : (
        name
      )}
    </bdi>
  );
}
