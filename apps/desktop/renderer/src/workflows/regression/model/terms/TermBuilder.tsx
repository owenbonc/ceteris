// The builder (5.5): a small window over the step as it stands, with one tab per build. Closing it returns to the step.
import { Dialog } from '@base-ui/react/dialog';
import type { VariableRef } from '@ceteris/contracts';
import { Tabs } from '@base-ui/react/tabs';
import { useState } from 'react';
import { actions, useSession } from '../../../../state';
import { IconButton } from '../../../../ui/buttons';
import { Teach } from '../../../../ui/explain';
import { BuildForm, USES, type EstimandUse } from './BuildForm';
import { KINDS, type Kind } from './recipes';

export type TermBuilderProps = {
  /** The dataset's hash: the recipe joins this dataset's terms. */
  dataset: string;
  /** Called once the recipe is saved, with the built variable: for a dummy set built for the estimand, the dummy chosen. */
  onDone: (variable: VariableRef) => void;
  onClose: () => void;
  /** Built on the Estimand page as its outcome or variable of interest (5.4); otherwise it lands in Model's tray. */
  use?: EstimandUse;
};

export function TermBuilder({ dataset: hash, onDone, onClose, use }: TermBuilderProps): React.ReactNode {
  const session = useSession();
  const [kind, setKind] = useState<Kind>('log');
  const dataset = session?.project.datasets.find((d) => d.meta.hash === hash);
  if (!session || !dataset) return null;
  return (
    <Dialog.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Dialog.Portal>
        <Dialog.Popup className="builder">
          <header className="builder-head">
            <Dialog.Title className="builder-title">New variable</Dialog.Title>
            <Dialog.Close render={<IconButton icon="x" label="Close" />} />
          </header>
          <Teach>Built variables are kept as recipes, such as "square of exper", so every run knows what each term means and earlier runs keep theirs.</Teach>
          <Tabs.Root
            value={kind}
            onValueChange={(next: Kind) => {
              setKind(next);
            }}
          >
            <Tabs.List className="builder-tabs" aria-label="Build a new variable">
              {KINDS.map((k) => (
                <Tabs.Tab key={k.kind} value={k.kind} className="chip chip-choice builder-tab">
                  {k.label}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            {KINDS.map((k) => (
              <Tabs.Panel key={k.kind} value={k.kind} className="builder-panel" keepMounted>
                <BuildForm
                  project={session.project}
                  dataset={dataset}
                  kind={k.kind}
                  submitLabel={use ? `Use as ${USES[use.as]}` : 'Add to tray'}
                  use={use}
                  onLevels={onClose}
                  onExisting={onDone}
                  onSubmit={async (recipe, dummy) => {
                    await actions.changeTerms(hash, (terms) => [...terms, recipe]);
                    onDone(dummy === undefined ? { term: recipe.id } : { term: recipe.id, dummy });
                  }}
                />
              </Tabs.Panel>
            ))}
          </Tabs.Root>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
