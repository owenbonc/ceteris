// Assumption statuses as coloured symbols, never a tinted chip (section 10). The words live in the tooltip and accessible name.
import type { CardState } from '@ceteris/contracts';
import { Tip } from './buttons';
import { Icon, type IconName } from './icons';

export type Status = CardState['status'];

export const STATUS: Record<Status, { icon: IconName; label: string }> = {
  'looks-fine': { icon: 'checkc', label: 'Looks fine' },
  violated: { icon: 'alert', label: 'Violated' },
  'cant-test': { icon: 'help', label: "Can't be tested" },
  reasoned: { icon: 'pen', label: 'Reasoned through' },
  'not-checked': { icon: 'dashc', label: 'Not checked' },
};

export function StatusSymbol({ status }: { status: Status }) {
  const { icon, label } = STATUS[status];
  return (
    <Tip label={label}>
      <span className={`status status-${status}`} role="img" aria-label={label} tabIndex={0}>
        <Icon name={icon} />
      </span>
    </Tip>
  );
}

/** The legend on Check and in Help. */
export function StatusLegend() {
  return (
    <ul className="legend" aria-label="Assumption statuses">
      {(Object.keys(STATUS) as Status[]).map((status) => (
        <li key={status}>
          <span className={`status status-${status}`} aria-hidden="true">
            <Icon name={STATUS[status].icon} />
          </span>
          {STATUS[status].label}
        </li>
      ))}
    </ul>
  );
}
