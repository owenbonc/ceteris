import { StepPlaceholder } from '../Placeholder';

export function Clean({ dataset }: { dataset: string }) {
  return <StepPlaceholder route={`dataset/${dataset}/clean`} owner="E: Data, Clean, Summary" />;
}
