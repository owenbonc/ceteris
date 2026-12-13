// An action that failed says so where the user is looking, in the store's plain-English words; a screen that fails to
// draw says so too, with a way to carry on, instead of blanking the app.
import { Component, useSyncExternalStore, type ReactNode } from 'react';
import { actions } from '../state';
import { Button } from './buttons';
import { Notice } from './card';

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

/** Catches a screen that throws while drawing: it shows what went wrong and a way back to the start screen. */
export class FailureBoundary extends Component<{ children: ReactNode }, { error: unknown }> {
  override state: { error: unknown } = { error: null };

  static getDerivedStateFromError(error: unknown) {
    return { error };
  }

  override render() {
    if (this.state.error === null) return this.props.children;
    return (
      <div className="failed">
        <Notice
          actions={
            <Button
              onClick={() => {
                actions.navigate({ screen: 'start', groupId: null });
                this.setState({ error: null });
              }}
            >
              Go to the start screen
            </Button>
          }
        >
          This screen couldn't be shown: {plainMessage(this.state.error)}
        </Notice>
      </div>
    );
  }
}
