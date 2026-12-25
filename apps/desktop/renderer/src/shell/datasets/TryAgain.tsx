import { Button } from '../../ui/buttons';
import { askAgain, type Failure } from './requests';

export function TryAgain({ failure }: { failure: Failure }) {
  if (!failure.unanswered) return null;
  return (
    <Button variant="quiet" onClick={askAgain}>
      Try again
    </Button>
  );
}
