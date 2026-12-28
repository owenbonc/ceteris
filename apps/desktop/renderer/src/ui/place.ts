// Coming back keeps your place (SPEC section 10): each screen's scroll position, unsubmitted text and folded panels, held
// in memory while the project is open and never written to the project file. Choices about the work live in the project
// and the store, not here; menus, dropdowns and popovers keep their state in components, so they come back closed.
import { createContext, useCallback, useContext, useEffect, useRef, useState, type RefCallback } from 'react';
import { onProjectClosed } from '../state';

type Place = { scroll: number; drafts: Map<string, unknown> };
const places = new Map<string, Place>();

function place(key: string): Place {
  let found = places.get(key);
  if (!found) places.set(key, (found = { scroll: 0, drafts: new Map() }));
  return found;
}

// Screens inside the open project carry this prefix, whatever file the project is saved to.
const IN_PROJECT = 'project/';

/** The key of a screen: one inside the open project is forgotten when the project closes; one outside it is kept. */
export const placeKey = (inProject: boolean, screen: string): string => (inProject ? IN_PROJECT + screen : screen);

export const stepScreen = (dataset: string, step: string): string => `dataset/${dataset}/${step}`;

/** Counts the projects closed, so what a screen of one sets after that reaches no screen of the next (5.11). */
let closes = 0;
/** Forgets every screen inside the project, once it closes. */
export function forgetProjectPlaces(): void {
  closes++;
  for (const key of places.keys()) if (key.startsWith(IN_PROJECT)) places.delete(key);
}
onProjectClosed(forgetProjectPlaces);

/** The key of the screen being shown, which the shell provides; a screen's drafts and scroll go under it. */
export const PlaceContext = createContext(placeKey(false, 'start'));
export const usePlaceKey = (): string => useContext(PlaceContext);

/** Put on a screen's scrolling element: it opens where the user left it and remembers where they scroll to. */
export function useScrollPlace(key: string): RefCallback<HTMLElement> {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      const left = places.get(key)?.scroll ?? 0;
      node.scrollTop = left;
      // Content the screen is still waiting for, such as a table the engine is asked for, makes room for the place later.
      let short = node.scrollTop < left - 1;
      const arriving = new MutationObserver(() => {
        node.scrollTop = left;
      });
      if (short) arriving.observe(node, { childList: true, subtree: true, attributes: true, characterData: true });
      const arrived = () => {
        short = false;
        arriving.disconnect();
      };
      const onScroll = () => {
        // Held at its end by content still short of the place, which is not where the user scrolled to.
        if (short && node.scrollTop < left - 1 && node.scrollTop >= node.scrollHeight - node.clientHeight - 1) return;
        arrived();
        place(key).scroll = node.scrollTop;
      };
      node.addEventListener('scroll', onScroll, { passive: true });
      // Once the user acts on the step, what that brings in belongs where they are, not at the old place.
      const ACTS = ['pointerdown', 'keydown', 'wheel'] as const;
      for (const act of ACTS) node.addEventListener(act, arrived, { passive: true });
      return () => {
        arriving.disconnect();
        node.removeEventListener('scroll', onScroll);
        for (const act of ACTS) node.removeEventListener(act, arrived);
      };
    },
    [key],
  );
}

/** The screens showing each value a place holds: an answer to a screen since left reaches the one that took its place. */
const showing = new Map<string, Set<(value: unknown) => void>>();

/** What a screen holds, as when a link into it would overwrite it. */
export const draftLeft = (key: string, name: string): unknown => places.get(key)?.drafts.get(name);

/** Leaves a value for a screen to open with, as if set there: a link into another step that opens something on it. */
export function leaveDraft(key: string, name: string, value: unknown): void {
  place(key).drafts.set(name, value);
}

/**
 * A value typed or set on a screen but not yet submitted, such as a question, a note or a folded panel: it comes back
 * when the user returns. Set by a function, it changes from what the screen holds now, not as it was last drawn.
 * clear() once it is submitted. The screen is remounted for each key, so a value never carries over to another screen.
 */
export function useDraft<T>(key: string, name: string, initial: T): [T, (value: T | ((now: T) => T)) => void, () => void] {
  const [value, setValue] = useState<T>(() => (places.get(key)?.drafts.get(name) as T | undefined) ?? initial);
  const empty = useRef(initial);
  const [opened] = useState(() => closes);
  const closed = useCallback(() => key.startsWith(IN_PROJECT) && opened !== closes, [key, opened]);
  const held = `${key} ${name}`;
  const tell = useCallback(
    (next: T) => {
      setValue(() => next);
      for (const show of showing.get(held) ?? []) if (show !== setValue) show(() => next);
    },
    [held],
  );
  useEffect(() => {
    const all = showing.get(held) ?? new Set();
    showing.set(held, all.add(setValue as (value: unknown) => void));
    return () => {
      all.delete(setValue as (value: unknown) => void);
      if (all.size === 0) showing.delete(held);
    };
  }, [held]);
  const set = useCallback(
    (change: T | ((now: T) => T)) => {
      if (closed()) return;
      const { drafts } = place(key);
      const now = drafts.has(name) ? (drafts.get(name) as T) : empty.current;
      const next = change instanceof Function ? change(now) : change;
      drafts.set(name, next);
      tell(next);
    },
    [key, name, tell, closed],
  );
  const clear = useCallback(() => {
    if (closed()) return;
    places.get(key)?.drafts.delete(name);
    tell(empty.current);
  }, [key, name, tell, closed]);
  return [value, set, clear];
}
