// Placeholder until F: Estimand and Model builds this step; the step frame renders it for estimand/${threadId}/estimand.
import { StepPlaceholder } from '../Placeholder';

export function EstimandPage({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/estimand`} owner="F: Estimand and Model" />;
}
