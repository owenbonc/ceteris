// Column names: inside a sentence each is isolated, so a right-to-left name can't reorder the words around it; in a
// narrow place each is cut without reading like another beside it (section 10).
import { useMemo } from 'react';
import { cx } from './buttons';

/** A sentence's words, with each column name kept apart so it can be isolated where the sentence is shown. */
export type Words = (string | { name: string })[];

/** A sentence's words as one string, for a tooltip or an accessible name: invisible marks isolate its right-to-left names, as no element can there. */
export const plain = (words: Words): string => words.map((w) => (typeof w === 'string' ? w : isRightToLeft(w.name) ? `\u2068${w.name}\u2069` : w.name)).join('');

/** among: the names it could be read as, where the place may be too narrow for it, so it is cut with its whole text in a tooltip. */
export function Name({ children, among }: { children: string; among?: readonly string[] }) {
  if (!among) return <bdi>{children}</bdi>;
  return (
    <span className="name-in-words" title={children}>
      <Cut name={children} among={among} />
    </span>
  );
}

/** A sentence's words, with each of these names in it kept apart. */
export const wordsWith = (text: string, names: readonly string[]): Words =>
  [...new Set(names)]
    .sort((a, b) => b.length - a.length)
    .reduce<Words>((parts, name) => parts.flatMap((part) => (typeof part === 'string' ? part.split(name).flatMap((rest, i) => (i === 0 ? [rest] : [{ name }, rest])) : [part])), [text]);

/** The same as plain, of a sentence made as one string. */
export const isolated = (text: string, names: readonly string[]): string => plain(wordsWith(text, names));

/** A sentence made as one string, the right-to-left names in it isolated. */
export function Sentence({ text, names }: { text: string; names: readonly string[] }) {
  return wordsWith(text, names.filter(isRightToLeft)).map((word, i) => (typeof word === 'string' ? word : <Name key={i}>{word.name}</Name>));
}

/** Words on one line in a narrow place, their names cut before what is said of them. The element around it carries the whole text as its tooltip. */
export function Line({ words, among }: { words: Words; among: readonly string[] }) {
  // Names keep no readable part beside more than one other, or beside long words, so the line ends in an ellipsis.
  const names = words.filter((w) => typeof w !== 'string').length;
  const list = names > 2 || (names === 2 && words.filter((w) => typeof w === 'string').join('').length > LONG);
  return <span className={cx('line', list && 'line-list')}>{words.map((w, i) => (typeof w === 'string' ? <span key={i}>{w}</span> : <Cut key={i} name={w.name} among={among} />))}</span>;
}

/** More letters than this around two names leave them no room on a narrow line. */
const LONG = 24;
/** Names that begin with the same letters, this many, could be cut to the same text. */
const HEAD = 8;
/** The widest part of a name kept whole beside its cut, in narrow letters. */
const KEPT = 12;

const graphemes = new Intl.Segmenter();
const letters = (text: string) => [...graphemes.segment(text)].map((g) => g.segment);
const isWide = (letter: string) => /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\p{Regional_Indicator}\uFF01-\uFF60MW]/u.test(letter);
const width = (text: string) => letters(text).reduce((sum, letter) => sum + (isWide(letter) ? 2 : 1), 0);

const RTL = String.raw`\p{scx=Arab}\p{scx=Hebr}\p{scx=Syrc}\p{scx=Thaa}\p{scx=Nkoo}`;
const rightToLeft = new RegExp(`(?=\\p{L})[${RTL}]`, 'u');
const leftToRight = new RegExp(`(?=\\p{L})[^${RTL}]`, 'u');
export const isRightToLeft = (name: string) => rightToLeft.test(name);

/**
 * How a name is cut where it doesn't fit: the head and the rest give up letters, and the kept part between them, whole
 * words no other name has in its place, stays. Nothing is kept where no other name begins like it, so it ends in an
 * ellipsis. Null when it can't be cut: only a long part tells it from the others, or it mixes writing directions.
 */
export function cutOf(name: string, among: readonly string[]): { head: string; kept: string; rest: string } | null {
  // Each part of a cut is ordered on its own, so the words of a name in both directions would change places.
  if (rightToLeft.test(name) && leftToRight.test(name)) return null;
  const others = among.filter((other) => other !== name);
  const start = name.slice(0, HEAD);
  if (!others.some((other) => other.startsWith(start))) return { head: name, kept: '', rest: '' };
  const ownEnding = (text: string) => !others.some((other) => other.endsWith(text));
  const words = [...name.matchAll(/(?<=[\s_.,:;/-])[^\s_.,:;/-]/g)].map((found) => found.index).reverse();
  const at = words.find((index) => ownEnding(name.slice(index)));
  if (at !== undefined && width(name.slice(at)) <= KEPT) return { head: name.slice(0, at), kept: name.slice(at), rest: '' };
  // Names with the same long ending part before it: the kept part ends where this one first parts from all of them.
  const end = words.findLast((index) => !others.some((other) => other.startsWith(name.slice(0, index))));
  const from = words.find((index) => end !== undefined && index < end && !others.some((other) => other.includes(name.slice(index, end))));
  if (from !== undefined && width(name.slice(from, end)) <= KEPT) return { head: name.slice(0, from), kept: name.slice(from, end), rest: name.slice(end) };
  // A last word too long to keep is itself cut, at a letter.
  const all = letters(name);
  let kept = '';
  while (all.length > 0 && width(kept + (all.at(-1) ?? '')) <= KEPT) kept = (all.pop() ?? '') + kept;
  return ownEnding(kept) ? { head: all.join(''), kept, rest: '' } : null;
}

/** A name in at most this many letters, or whole where it can't be cut without reading like another. */
export function shortened(name: string, among: readonly string[], most: number): string {
  const cut = letters(name).length > most ? cutOf(name, among) : null;
  if (!cut) return name;
  const end = cut.kept + (cut.rest && '…');
  const head = letters(cut.head);
  const room = most - letters(end).length;
  return (head.length > room ? `${head.slice(0, room - 1).join('')}…` : cut.head) + end;
}

/**
 * A name cut where its place is too narrow, still telling it from the names it is among; one that can't be wraps. The
 * element around it carries the whole name as its tooltip and accessible name.
 */
export function Cut({ name, among, className }: { name: string; among: readonly string[]; className?: string }) {
  const cut = useMemo(() => cutOf(name, among), [name, among.join('\n')]);
  return (
    // Its parts are flex items, which the accessible name would put spaces between.
    <bdi className={cx('cut', !cut && 'cut-wraps', className)} aria-label={cut?.kept ? name : undefined}>
      {cut ? (
        <>
          <span className="cut-head">{cut.head}</span>
          {cut.kept && <span>{cut.kept}</span>}
          {cut.rest && <span className="cut-rest">{cut.rest}</span>}
        </>
      ) : (
        name
      )}
    </bdi>
  );
}
