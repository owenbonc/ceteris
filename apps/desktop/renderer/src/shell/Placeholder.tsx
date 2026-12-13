// What a step not built yet shows: its route and the wave-2 builder who replaces it.
import { Card, StepBody } from '../ui/card';

export function StepPlaceholder({ route, owner }: { route: string; owner: string }) {
  return (
    <StepBody>
      <Card title="Not built yet" className="placeholder">
        <p className="muted">
          This step comes in wave 2 ({owner}). Route: <code>{route}</code>
        </p>
      </Card>
    </StepBody>
  );
}
