// Placeholder until H: Result, Robustness, history, report builds this step; the step frame renders it for estimand/${threadId}/result.
import { StepPlaceholder } from '../../../shell/Placeholder';

export function Result({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/result`} owner="H: Result, Robustness, history, report" />;
}
