import { StepPlaceholder } from '../Placeholder';

export function Report({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/report`} owner="H: Result, Robustness, history, report" />;
}
