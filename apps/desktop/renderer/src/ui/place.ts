// Coming back keeps your place (SPEC section 10): each screen's scroll position and unsubmitted text, held in memory
// while the app runs and never written to the project file. Choices live in the project and the store, not here, and
// menus, dropdowns and expandable sections keep their state in components, so they come back closed.
import { createContext, useCallback, useContext, useRef, useState, type RefCallback } from 'react';

type Place = { scroll: number; drafts: Map<string, unknown> };
const places = new Map<string, Place>();

function place(key: string): Place {
  let found = places.get(key);
  if (!found) places.set(key, (found = { scroll: 0, drafts: new Map() }));
  return found;
}

export const recallScroll = (key: string): number => places.get(key)?.scroll ?? 0;
export const rememberScroll = (key: string, top: number): void => {
  place(key).scroll = top;
};
export const recallDraft = (key: string, name: string): unknown => places.get(key)?.drafts.get(name);
export function rememberDraft(key: string, name: string, value: unknown): void {
  place(key).drafts.set(name, value);
}

/** Forgets every screen whose key starts with prefix: a project's screens once it closes. */
export function forgetPlaces(prefix: string): void {
  for (const key of places.keys()) if (key.startsWith(prefix)) places.delete(key);
}

/** The key of a screen inside a project, or of a screen outside any project when projectId is null. */
export const placeKey = (projectId: string | null, screen: string): string => `${projectId ?? '-'}:${screen}`;

/** The key of the screen being shown, which the shell provides; a screen's drafts and scroll go under it. */
export const PlaceContext = createContext(placeKey(null, 'start'));
export const usePlaceKey = (): string => useContext(PlaceContext);

/** Put on a screen's scrolling element: it opens where the user left it and remembers where they scroll to. */
export function useScrollPlace(key: string): RefCallback<HTMLElement> {
  return useCallback(
    (node: HTMLElement | null) => {
      if (!node) return;
      node.scrollTop = recallScroll(key);
      const onScroll = () => {
        rememberScroll(key, node.scrollTop);
      };
      node.addEventListener('scroll', onScroll, { passive: true });
      return () => {
        node.removeEventListener('scroll', onScroll);
      };
    },
    [key],
  );
}

/**
 * A value typed on a screen but not yet submitted, such as a question or a note: it comes back when the user returns.
 * clear() once it is submitted. The screen is remounted for each key, so a value never carries over to another screen.
 */
export function useDraft<T>(key: string, name: string, initial: T): [T, (value: T) => void, () => void] {
  const [value, setValue] = useState<T>(() => (recallDraft(key, name) as T | undefined) ?? initial);
  const empty = useRef(initial);
  const set = useCallback(
    (next: T) => {
      rememberDraft(key, name, next);
      setValue(next);
    },
    [key, name],
  );
  const clear = useCallback(() => {
    places.get(key)?.drafts.delete(name);
    setValue(empty.current);
  }, [key, name]);
  return [value, set, clear];
}
