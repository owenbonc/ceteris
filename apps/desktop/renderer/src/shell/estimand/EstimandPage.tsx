import { StepPlaceholder } from '../Placeholder';

export function EstimandPage({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/estimand`} owner="F: Estimand and Model" />;
}
