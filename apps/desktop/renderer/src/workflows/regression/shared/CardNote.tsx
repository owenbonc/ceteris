import type { ReactNode, Ref } from 'react';
import { cx } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import './shared.css';

/** What the user should know about a card's content, as a line at its top: a divider and space, not a box in the box. */
export function CardNote({ ref, tone = 'info', actions, children }: { ref?: Ref<HTMLDivElement>; tone?: 'warn' | 'info'; actions?: ReactNode; children: ReactNode }) {
  return (
    <div ref={ref} tabIndex={ref ? -1 : undefined} className={cx('card-note', tone === 'warn' && 'card-note-warn')} role={tone === 'warn' ? 'alert' : 'status'}>
      <Icon name={tone === 'warn' ? 'alert' : 'info'} small />
      <span className="card-note-text">{children}</span>
      {actions && <span className="card-note-actions">{actions}</span>}
    </div>
  );
}
