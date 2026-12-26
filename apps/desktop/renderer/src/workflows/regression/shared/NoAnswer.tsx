import { Button } from '../../../ui/buttons';
import { focusPart } from '../../../ui/focus';
import { CardNote } from './CardNote';

export function Retry({ onRetry }: { onRetry: () => void }) {
  return (
    <Button
      variant="quiet"
      onClick={(event) => {
        focusPart(event.currentTarget);
        onRetry();
      }}
    >
      Retry
    </Button>
  );
}

/** In the place of a run's results: why the engine gave none, and Retry (section 8). */
export function NoAnswer({ reason, onRetry }: { reason: string; onRetry: () => void }) {
  return (
    <CardNote tone="warn" actions={<Retry onRetry={onRetry} />}>
      {reason}
    </CardNote>
  );
}
