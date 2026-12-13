// Placeholder until E: Data, Clean, Summary builds this step; the step frame renders it for dataset/${dataset}/summary.
import { StepPlaceholder } from '../Placeholder';

export function Summary({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/summary`} owner="E: Data, Clean, Summary" />;
}
