// Placeholder until E: Data, Clean, Summary builds this step; the step frame renders it for dataset/${dataset}/clean.
import { StepPlaceholder } from '../Placeholder';

export function Clean({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/clean`} owner="E: Data, Clean, Summary" />;
}
