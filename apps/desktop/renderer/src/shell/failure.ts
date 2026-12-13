// An action that failed says so where the user is looking, in the store's plain-English words.
import { useSyncExternalStore } from 'react';

let message: string | null = null;
const listeners = new Set<() => void>();

function set(next: string | null) {
  message = next;
  for (const listener of listeners) listener();
}

export const useFailure = () =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => message,
  );

export const dismissFailure = () => {
  set(null);
};

/** An error in the user's words: Electron wraps an error from main in its own, and the user needs only main's. */
export const plainMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

/** Runs an action from a click or a menu: a failure shows as a notice instead of vanishing. */
export function attempt(action: Promise<unknown>): void {
  action.catch((error: unknown) => {
    set(plainMessage(error));
  });
}
