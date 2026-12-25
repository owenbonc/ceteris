// The estimator chip (P2.2), on a declared panel only: pooled OLS, fixed or random effects, each with what it assumes.
// The app picks none (section 1), and a change makes a new run.
import type { Estimator } from '@ceteris/contracts';
import { estimatorName } from '@ceteris/project';
import { useState, type Ref } from 'react';
import { Icon } from '../../../ui/icons';
import { Menu, MenuChoices } from '../../../ui/menu';

type Kind = Estimator['kind'];
/** The estimators the menu offers; 2SLS comes from naming instruments (P2.3). */
export type PanelChoice = Exclude<Kind, '2sls'>;

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
/** "Fixed effects": the estimator's name on a chip or at the start of a line. */
export const estimatorLabel = (kind: Kind): string => capital(estimatorName(kind, kind));

const assumes = (unit: string): Record<PanelChoice, string> => ({
  ols: `Treats every row as a separate observation. Biased if something fixed about each ${unit} is related to your regressors.`,
  fe: `Compares each ${unit} with itself over time, so everything about a unit that doesn’t change drops out. Can’t estimate a variable that never changes within a unit.`,
  re: 'Also compares units with each other, so it is more precise. Assumes that what is fixed about each unit is unrelated to your regressors.',
});

/**
 * shown: the estimator the chip names, null while the user has yet to choose. chosen: the one the next estimate uses,
 * ticked in the menu. neverChanges: the variable of interest, when it never changes within a unit, so fixed effects is off.
 */
export function EstimatorChip({
  shown,
  chosen,
  unit,
  neverChanges,
  busy = false,
  ref,
  onChange,
}: {
  shown: Kind | null;
  chosen: Kind | null;
  unit: string;
  neverChanges: string | null;
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
  onChange: (next: PanelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const hints = assumes(unit);
  return (
    <Menu
      label="Estimator"
      open={open}
      onOpenChange={(next) => {
        setOpen(next && !busy);
      }}
      trigger={
        <button ref={ref} type="button" className="chip chip-button" aria-disabled={busy} aria-label={shown ? `Estimator: ${estimatorName(shown, shown)}. Change it` : 'Choose estimator'}>
          {shown ? estimatorLabel(shown) : 'Choose estimator'}
          <Icon name="chevd" small />
        </button>
      }
    >
      <MenuChoices<Kind>
        value={chosen}
        onChange={(next) => {
          if (next !== '2sls') onChange(next);
        }}
        options={(['ols', 'fe', 're'] as const).map((kind) => ({
          value: kind,
          label: estimatorLabel(kind),
          ...(kind === 'fe' && neverChanges !== null
            ? { hint: `Off: ${neverChanges}, your variable of interest, never changes within ${unit}, so fixed effects can’t estimate it.`, disabled: true }
            : { hint: hints[kind] }),
        }))}
      />
    </Menu>
  );
}
