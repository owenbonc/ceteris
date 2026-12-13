// The SE type chip (rule 10): HC1 by default, HC0 to HC3, classical, or clustered by a column the user picks. The SE
// type is part of the model, so a change makes a new run.
import type { SeType } from '@ceteris/contracts';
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

/** disabled: while a change is being estimated. */
export function SeChip({
  value,
  columns,
  disabled = false,
  onChange,
}: {
  value: SeChoice;
  columns: ClusterColumns;
  disabled?: boolean;
  onChange: (next: SeChoice) => void;
}) {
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
  return (
    <Menu
      label="Standard error type"
      trigger={
        <button type="button" className="chip chip-button" disabled={disabled} aria-label={`Standard error type: ${shown}. Change it`}>
          SE: {value.se === 'cluster' ? `cluster (${value.clusterBy})` : value.se}
          <Icon name="chevd" small />
        </button>
      }
    >
      {/* A clustered model ticks its column in the submenu instead. */}
      <MenuChoices<SeType>
        value={value.se}
        onChange={(se) => {
          if (se !== 'cluster') onChange({ se });
        }}
        options={TYPES.map((t) => ({ ...t }))}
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
