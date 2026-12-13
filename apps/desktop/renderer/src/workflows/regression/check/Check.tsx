// Placeholder until G: Check and lock builds this step; the step frame renders it for estimand/${threadId}/check.
import { StepPlaceholder } from '../../../shell/Placeholder';

export function Check({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/check`} owner="G: Check and lock" />;
}
