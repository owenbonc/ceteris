// Cards (never nested), chips, skeletons and the decision bar.
import type { ComponentProps, ReactNode } from 'react';
import { IconButton, cx } from './buttons';
import { Icon, type IconName } from './icons';
import { usePlaceKey, useScrollPlace } from './place';

type CardProps = Omit<ComponentProps<'section'>, 'title'> & {
  title?: ReactNode;
  /** Controls at the header's right end. */
  actions?: ReactNode;
  /** Every card that reports numbers opens at full precision in the centre (section 10). */
  onExpand?: () => void;
};

export function Card({ title, actions, onExpand, className, children, ...rest }: CardProps) {
  const header = title !== undefined || actions !== undefined || onExpand !== undefined;
  return (
    <section className={cx('card', className)} {...rest}>
      {header && (
        <header className="card-head">
          {title !== undefined && <h3 className="card-title">{title}</h3>}
          <div className="card-actions">
            {actions}
            {onExpand && <IconButton icon="expand" label="Expand" onClick={onExpand} />}
          </div>
        </header>
      )}
      {children}
    </section>
  );
}

type ChipProps = ComponentProps<'span'> & { icon?: IconName; size?: 'md' | 'xs' };

export function Chip({ icon, size = 'md', className, children, ...rest }: ChipProps) {
  return (
    <span className={cx('chip', size === 'xs' && 'chip-xs', className)} {...rest}>
      {icon && <Icon name={icon} small />}
      {children}
    </span>
  );
}

/** A chip that is a choice: on shows a soft plum border. */
export function ChoiceChip({ on, className, children, ...rest }: ComponentProps<'button'> & { on?: boolean }) {
  return (
    <button type="button" aria-pressed={on} className={cx('chip', 'chip-choice', className)} {...rest}>
      {children}
    </button>
  );
}

/** A bar in the shape of what is loading; shimmers, and holds still under reduced motion. */
export function Skeleton({ width, height = 12, className }: { width?: number | string; height?: number; className?: string }) {
  return <span className={cx('skeleton', className)} style={{ width, height }} aria-hidden="true" />;
}

/** Pinned to the bottom of the step: going back on the left, the step's decision at the right (section 10). */
export function DecisionBar({ back, children, note }: { back?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <footer className="decision-bar">
      <div className="decision-back">{back}</div>
      {note && <div className="decision-note">{note}</div>}
      <div className="decision-main">{children}</div>
    </footer>
  );
}

/** A step's scrolling body, above its decision bar: it comes back scrolled where the user left it (section 10). */
export function StepBody({ className, children }: { className?: string; children: ReactNode }) {
  return (
    <div className={cx('step-body', className)} ref={useScrollPlace(usePlaceKey())}>
      {children}
    </div>
  );
}

/** A calm line for what the user should know, such as a warning a project opened with; actions sit at its end. */
export function Notice({ tone = 'warn', actions, children }: { tone?: 'warn' | 'info'; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx('notice', `notice-${tone}`)} role={tone === 'warn' ? 'alert' : 'status'}>
      <Icon name={tone === 'warn' ? 'alert' : 'info'} small />
      <span className="notice-text">{children}</span>
      {actions && <span className="notice-actions">{actions}</span>}
    </div>
  );
}
