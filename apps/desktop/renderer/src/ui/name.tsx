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

/** The most letters a cut name always starts with, back to the end of a word, since a script may join letters across a cut. */
const HEAD = 8;
/** Letters kept each side of where two names part inside one long word. */
const BEFORE = 10;
const AFTER = 12;
/** A run of letters as short as its ellipsis is kept instead. */
const SHORT = 4;

const graphemes = new Intl.Segmenter();
const letters = (text: string) => [...graphemes.segment(text)].map((g) => g.segment);
const isBreak = (letter: string | undefined) => letter !== undefined && /^[\s_.,:;/-]$/.test(letter);

/**
 * The name in pieces: the kept ones show whole and the rest give up their letters first. Kept are its first letters and
 * each word where it parts from another of the names, or its last word where the other goes on from it.
 */
export function pieces(name: string, among: readonly string[]): { text: string; kept: boolean }[] {
  const own = letters(name);
  const kept = own.map(() => false);
  const words = own.slice(0, HEAD + 1).findLastIndex(isBreak);
  const head = words > 0 ? words : HEAD;
  for (const other of among) {
    if (other === name) continue;
    const others = letters(other);
    let at = 0;
    while (at < own.length && own[at] === others[at]) at++;
    if (at < head) continue;
    while (at < own.length && isBreak(own[at])) at++;
    if (at === own.length) at--;
    while (at > 0 && isBreak(own[at])) at--;
    let from = at;
    while (from > 0 && at - from < BEFORE && !isBreak(own[from - 1])) from--;
    let to = at;
    while (to < own.length && to - at < AFTER && !isBreak(own[to])) to++;
    kept.fill(true, from, to);
  }
  if (!kept.includes(true)) return [{ text: name, kept: false }];
  kept.fill(true, 0, head);
  const runs: { text: string; kept: boolean }[] = [];
  for (let i = 0; i < own.length; ) {
    let end = i;
    while (end < own.length && kept[end] === kept[i]) end++;
    const run = { text: own.slice(i, end).join(''), kept: kept[i] === true || end - i < SHORT };
    const last = runs.at(-1);
    if (last?.kept && run.kept) last.text += run.text;
    else runs.push(run);
    i = end;
  }
  return runs;
}

/**
 * A name that ends in an ellipsis where its place is too narrow, still telling it from the names it is among. The
 * element around it carries the whole name as its tooltip and accessible name.
 */
export function Cut({ name, among, className }: { name: string; among: readonly string[]; className?: string }) {
  const key = among.join('\n');
  const parts = useMemo(() => pieces(name, among), [name, key]);
  return (
    <bdi className={cx('cut', className)}>
      {parts.map((part, i) => (
        <span key={i} className={part.kept ? 'cut-kept' : undefined}>
          {part.text}
        </span>
      ))}
    </bdi>
  );
}
