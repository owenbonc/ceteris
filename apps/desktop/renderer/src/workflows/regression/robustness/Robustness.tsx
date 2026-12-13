// Placeholder until H: Result, Robustness, history, report builds this step; the step frame renders it for estimand/${threadId}/robustness.
import { StepPlaceholder } from '../../../shell/Placeholder';

export function Robustness({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/robustness`} owner="H: Result, Robustness, history, report" />;
}
