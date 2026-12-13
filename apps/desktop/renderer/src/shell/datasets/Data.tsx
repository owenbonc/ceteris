// Placeholder until E: Data, Clean, Summary builds this step; the step frame renders it for dataset/${dataset}/data.
import { StepPlaceholder } from '../Placeholder';

export function Data({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/data`} owner="E: Data, Clean, Summary" />;
}
