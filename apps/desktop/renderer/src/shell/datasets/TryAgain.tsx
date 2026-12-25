import { Button } from '../../ui/buttons';
import { askAgain, type Failure } from './requests';

/** The button goes as it is pressed, so focus moves to the part of the step it was in, not to the top of the window. */
export function TryAgain({ failure }: { failure: Failure }) {
  if (!failure.unanswered) return null;
  return (
    <Button variant="quiet" onClick={(event) => {
      const part = event.currentTarget.closest<HTMLElement>('[role="region"], section, .step-body');
      if (part && !part.hasAttribute('tabindex')) part.tabIndex = -1;
      part?.focus({ preventScroll: true });
      askAgain();
    }}>
      Try again
    </Button>
  );
}
