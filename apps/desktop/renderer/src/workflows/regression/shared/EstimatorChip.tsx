// The estimator chip (P2.2), on a declared panel only: pooled OLS, fixed or random effects, each with what it assumes.
// The app picks none (section 1), and a change makes a new run.
import type { Estimator, Run } from '@ceteris/contracts';
import { estimatorName } from '@ceteris/project';
import { useState, type Ref } from 'react';
import { OffButton } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import { Menu, MenuChoices } from '../../../ui/menu';

type Kind = Estimator['kind'];
/** The estimators the user can choose; 2SLS comes from naming instruments (P2.3). */
export type PanelChoice = Exclude<Kind, '2sls'>;

const capital = (words: string) => words.charAt(0).toUpperCase() + words.slice(1);
export const estimatorLabel = (kind: Kind, onPanel: boolean): string => capital(estimatorName(kind, onPanel));
export const estimatorOf = ({ spec, panel }: Pick<Run, 'spec' | 'panel'>): string => estimatorLabel(spec.estimator.kind, panel !== null);

const assumes = (unit: string): Record<PanelChoice, string> => ({
  ols: `Treats every row as a separate observation. Biased if something fixed about each ${unit} is related to your regressors.`,
  fe: `Compares each ${unit} with itself over time, so everything about a unit that doesn’t change drops out. Can’t estimate a variable that never changes within a unit.`,
  re: 'Also compares units with each other, so it is more precise. Assumes that what is fixed about each unit is unrelated to your regressors.',
});

/**
 * shown: the name of the estimator the chip shows. chosen: the one the next estimate uses, ticked in the menu. Each is null while
 * the user has yet to choose. neverChanges: the variable of interest, when it never changes within a unit, so fixed
 * effects is off. endogenous: the regressor that has instruments, with which fixed and random effects are off too (P2.3).
 */
export function EstimatorChip({
  shown,
  chosen,
  unit,
  neverChanges,
  endogenous,
  off = null,
  busy = false,
  ref,
  onChange,
}: {
  shown: string | null;
  chosen: Kind | null;
  unit: string;
  neverChanges: string | null;
  endogenous: string | null;
  off?: string | null;
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
  onChange: (next: PanelChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const hints = assumes(unit);
  const why = off ?? (busy ? 'Estimating…' : null);
  return (
    <Menu
      label="Estimator"
      open={open}
      onOpenChange={(next) => {
        setOpen(next && why === null);
      }}
      trigger={
        <OffButton ref={ref} off={why} className="chip chip-button" aria-label={shown ? `Estimator: ${shown}${off === null ? '. Change it' : ''}` : 'Choose estimator'}>
          {shown ? capital(shown) : 'Choose estimator'}
          <Icon name="chevd" small />
        </OffButton>
      }
    >
      <MenuChoices<Kind>
        value={chosen}
        onChange={(next) => {
          if (next !== '2sls') onChange(next);
        }}
        options={(['ols', ...(endogenous === null ? [] : (['2sls'] as const)), 'fe', 're'] as const).map((kind) => ({
          value: kind,
          label: estimatorLabel(kind, true),
          ...(kind === '2sls'
            ? { hint: `Pooled, with the instruments you named for ${endogenous ?? ''}. Choosing Pooled OLS stops using them.` }
            : endogenous !== null && kind !== 'ols'
              ? { hint: `Off: instruments with ${estimatorName(kind, true)} come later.`, disabled: true }
              : kind === 'fe' && neverChanges !== null
                ? { hint: `Off: ${neverChanges}, your variable of interest, never changes within ${unit}, so fixed effects can’t estimate it.`, disabled: true }
                : { hint: hints[kind] }),
        }))}
      />
    </Menu>
  );
}
