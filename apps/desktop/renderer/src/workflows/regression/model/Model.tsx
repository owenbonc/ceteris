import { StepPlaceholder } from '../../../shell/Placeholder';

export function Model({ threadId }: { threadId: string }) {
  return <StepPlaceholder route={`estimand/${threadId}/model`} owner="F: Estimand and Model" />;
}
