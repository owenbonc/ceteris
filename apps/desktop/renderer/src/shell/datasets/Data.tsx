import { StepPlaceholder } from '../Placeholder';

export function Data({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/data`} owner="E: Data, Clean, Summary" />;
}
