// Placeholder until F: Estimand and Model builds this step; the step frame renders it for estimand/${threadId}/model.
import { StepPlaceholder } from '../../../shell/Placeholder';

export function Model({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/model`} owner="F: Estimand and Model" />;
}
