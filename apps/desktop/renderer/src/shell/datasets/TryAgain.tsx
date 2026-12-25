import { Button } from '../../ui/buttons';
import { focusPart } from '../../ui/focus';
import { askAgain, type Failure } from './requests';

export function TryAgain({ failure }: { failure: Failure }) {
  if (!failure.unanswered) return null;
  return (
    <Button variant="quiet" onClick={(event) => {
      focusPart(event.currentTarget);
      askAgain();
    }}>
      Try again
    </Button>
  );
}
