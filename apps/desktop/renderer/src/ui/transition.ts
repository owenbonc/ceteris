// View transitions (section 10): the step cross-fades, the sidebar folds to its rail, its two sections swap, a card grows into its expanded
// view. Each is interruptible, since a new one skips the one running, and under reduced motion the change is instant.
import { flushSync } from 'react-dom';

export type TransitionType = 'step' | 'fold' | 'expand' | 'swap';

/**
 * Makes change, a React state update, as a view transition of the given type; its CSS times it by type. drawn runs once
 * the change is on screen, such as moving focus to a button the change revealed.
 */
export function transition(type: TransitionType, change: () => void, drawn?: () => void): void {
  if (!('startViewTransition' in document) || matchMedia('(prefers-reduced-motion: reduce)').matches) {
    if (drawn) {
      flushSync(change);
      drawn();
    } else change();
    return;
  }
  document.startViewTransition({
    update: () => {
      flushSync(change);
      drawn?.();
    },
    types: [type],
  });
}
