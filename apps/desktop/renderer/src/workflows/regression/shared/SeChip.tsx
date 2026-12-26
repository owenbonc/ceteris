// The SE type chip (rule 10): HC0 to HC3, classical, or clustered by a column the user picks. The SE type
// is part of the model, so a change makes a new run.
import type { SeType } from '@ceteris/contracts';
import { useState, type Ref } from 'react';
import { Tip } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import { Menu, MenuChoices, MenuItem, MenuSeparator, SubMenu } from '../../../ui/menu';

export type SeChoice = { se: Exclude<SeType, 'cluster'> } | { se: 'cluster'; clusterBy: string };

const TYPES = [
  { value: 'HC1', label: 'HC1', hint: 'Robust; the same as Stata’s , robust' },
  { value: 'HC0', label: 'HC0', hint: 'Robust, White’s original' },
  { value: 'HC2', label: 'HC2', hint: 'Robust, adjusted for leverage' },
  {
    value: 'HC3',
    label: 'HC3',
    hint: 'Robust, the most cautious in small samples',
  },
  {
    value: 'classical',
    label: 'Classical',
    hint: 'Assumes the same error variance in every row',
  },
] as const;

export const seChoiceLabel = (choice: SeChoice): string => (choice.se === 'cluster' ? `clustered by ${choice.clusterBy}` : choice.se);

/** The columns a model can cluster by: grouping columns first (categorical, text, binary), then the rest. */
export type ClusterColumns = { grouping: string[]; other: string[] };

/** busy: while a change is being estimated; off: why the type can't change. Either way the chip keeps its focus and opens no menu. */
export function SeChip({
  value,
  columns,
  unit = null,
  instruments = false,
  off = null,
  busy = false,
  ref,
  onChange,
}: {
  value: SeChoice;
  columns: ClusterColumns;
  /** The unit of a fixed or random effects model, which takes classical SEs or clustered ones, by it or by a column above it (P2.2). */
  unit?: string | null;
  /** 2SLS takes only HC1, classical or clustered SEs (P2.3). */
  instruments?: boolean;
  off?: string | null;
  busy?: boolean;
  ref?: Ref<HTMLButtonElement>;
  onChange: (next: SeChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const item = (column: string) => (
    <MenuItem
      key={column}
      icon={value.se === 'cluster' && value.clusterBy === column ? 'check' : undefined}
      onClick={() => {
        onChange({ se: 'cluster', clusterBy: column });
      }}
    >
      {column}
    </MenuItem>
  );
  const shown = seChoiceLabel(value);
  const chip = (
    <button ref={ref} type="button" className="chip chip-button" aria-disabled={busy || off !== null} aria-description={off ?? undefined} aria-label={`Standard error type: ${shown}${off === null ? '. Change it' : ''}`}>
      SE: {value.se === 'cluster' ? `cluster (${value.clusterBy})` : value.se}
      <Icon name="chevd" small />
    </button>
  );
  if (off !== null) return <Tip label={off}>{chip}</Tip>;
  const above = unit !== null && value.se === 'cluster' && value.clusterBy !== unit;
  return (
    <Menu
      label="Standard error type"
      open={open}
      onOpenChange={(next) => {
        setOpen(next && !busy);
      }}
      trigger={chip}
    >
      {/* A clustered model ticks its column in the submenu instead, unless that is the panel's unit. */}
      <MenuChoices<SeType>
        value={above ? null : value.se}
        onChange={(se) => {
          if (se !== 'cluster') onChange({ se });
          else if (unit !== null) onChange({ se, clusterBy: unit });
        }}
        options={unit === null ? TYPES.filter((t) => !instruments || t.value === 'HC1' || t.value === 'classical').map((t) => ({ ...t })) : [{ value: 'cluster', label: `Clustered by ${unit}`, hint: `Allows the errors of one ${unit} to move together` }, ...TYPES.filter((t) => t.value === 'classical')]}
      />
      {columns.grouping.length + columns.other.length > 0 && (
        <>
          <MenuSeparator />
          <SubMenu label="Cluster by">
            <div className="se-cluster">
              {columns.grouping.map(item)}
              {columns.grouping.length > 0 && columns.other.length > 0 && <MenuSeparator />}
              {columns.other.map(item)}
            </div>
          </SubMenu>
        </>
      )}
    </Menu>
  );
}
