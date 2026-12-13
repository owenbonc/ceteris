// Placeholder until H: Result, Robustness, history, report builds this step; the step frame renders it for estimand/${threadId}/report.
import { StepPlaceholder } from '../Placeholder';

export function Report({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/report`} owner="H: Result, Robustness, history, report" />;
}
