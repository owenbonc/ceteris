import { StepPlaceholder } from '../Placeholder';

export function Summary({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/summary`} owner="E: Data, Clean, Summary" />;
}
