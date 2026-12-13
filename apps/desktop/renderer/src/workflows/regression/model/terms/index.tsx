// The term builder and the variable details card (5.4, 5.5), shared by the Estimand page and Model.
import type { VariableRef } from '@ceteris/contracts';

export type TermBuilderProps = {
  /** The dataset's hash: the recipe joins this dataset's terms. */
  dataset: string;
  /** Called with the new recipe's id once it is saved. */
  onDone: (recipeId: string) => void;
  onClose: () => void;
};

export function TermBuilder(_props: TermBuilderProps): React.ReactNode {
  return null;
}

export type VariableDetailsProps = {
  dataset: string;
  variable: VariableRef;
  /** The tray or equation element the card sits beside. */
  anchor: Element | null;
  onClose: () => void;
};

export function VariableDetails(_props: VariableDetailsProps): React.ReactNode {
  return null;
}
