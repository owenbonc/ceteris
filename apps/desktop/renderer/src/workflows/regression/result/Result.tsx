import { StepPlaceholder } from '../../../shell/Placeholder';

export function Result({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/result`} owner="H: Result, Robustness, history, report" />;
}
