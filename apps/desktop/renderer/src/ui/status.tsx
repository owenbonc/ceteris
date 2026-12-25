// Assumption statuses as coloured symbols, never a tinted chip (section 10). The words live in the tooltip and accessible name.
import type { CardState } from '@ceteris/contracts';
import { Tip } from './buttons';
import { Icon, type IconName } from './icons';

/** handled: on fixed and random effects, the SEs clustered by unit allow for a failure, which nothing has tested (P2.2). */
export type Status = CardState['status'] | 'handled';

export const STATUS: Record<Status, { icon: IconName; label: string }> = {
  'looks-fine': { icon: 'checkc', label: 'Looks fine' },
  violated: { icon: 'alert', label: 'Violated' },
  'cant-test': { icon: 'help', label: "Can't be tested" },
  reasoned: { icon: 'pen', label: 'Reasoned through' },
  'not-checked': { icon: 'dashc', label: 'Not checked' },
  handled: { icon: 'minusc', label: 'Handled by the SEs' },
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

/** The legend on Check and in Help. handled: with the status only fixed and random effects models have. */
export function StatusLegend({ handled = false }: { handled?: boolean }) {
  return (
    <ul className="legend" aria-label="Assumption statuses">
      {(Object.keys(STATUS) as Status[]).filter((status) => handled || status !== 'handled').map((status) => (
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
