// Cards (never nested), collapsible panels, chips, skeletons, empty states and the decision bar.
import { Collapsible } from '@base-ui/react/collapsible';
import { useId, type ComponentProps, type ReactNode } from 'react';
import { IconButton, cx } from './buttons';
import { Icon, type IconName } from './icons';
import { useDraft, usePlaceKey, useScrollPlace } from './place';
import { transition } from './transition';

/** Every card that reports numbers opens at full precision in the centre (section 10). name: what Expand names, where the title holds more than words. */
type Titled = { title?: string; name?: undefined; onExpand?: () => void } | { title: ReactNode; name: string; onExpand?: () => void } | { title: ReactNode; name?: undefined; onExpand?: undefined };

type CardProps = Omit<ComponentProps<'section'>, 'title'> & Titled & {
  /** Controls at the header's right end. */
  actions?: ReactNode;
};

export function ExpandButton({ name, onExpand }: { name: string; onExpand: () => void }) {
  return (
    <IconButton
      icon="expand"
      label={`Expand ${name}`}
      onClick={(event) => {
        // The card and the expanded view share one view-transition name, so the view grows out of the card.
        const card = event.currentTarget.closest<HTMLElement>('.card');
        if (card) card.style.viewTransitionName = 'expand';
        transition('expand', () => {
          if (card) card.style.viewTransitionName = '';
          onExpand();
        });
      }}
    />
  );
}

export function Card({ title, name, actions, onExpand, className, children, ...rest }: CardProps) {
  const header = title !== undefined || actions !== undefined || onExpand !== undefined;
  return (
    <section className={cx('card', className)} {...rest}>
      {header && (
        <header className="card-head">
          {title !== undefined && <h3 className="card-title">{title}</h3>}
          <div className="card-actions">
            {actions}
            {onExpand && <ExpandButton name={name ?? String(title)} onExpand={onExpand} />}
          </div>
        </header>
      )}
      {children}
    </section>
  );
}

/**
 * A card the user can fold to its header, such as the assumption cards, History and Robustness (section 10, "Panels
 * hide too"). id: unique on its screen; open or folded is remembered per screen while the project is open.
 */
export function Panel({ id, title, actions, defaultOpen = true, className, children }: { id: string; title: string; actions?: ReactNode; defaultOpen?: boolean; className?: string; children: ReactNode }) {
  const [open, setOpen] = useDraft(usePlaceKey(), `panel:${id}`, defaultOpen);
  const titleId = useId();
  return (
    <Collapsible.Root open={open} onOpenChange={setOpen} render={<section className={cx('card', 'panel', className)} aria-labelledby={titleId} />}>
      <header className="card-head">
        <h3 className="card-title" id={titleId}>
          {title}
        </h3>
        <div className="card-actions">
          {open && actions}
          <Collapsible.Trigger render={<IconButton icon="chevd" label={open ? `Hide ${title}` : `Show ${title}`} className="panel-fold" />} />
        </div>
      </header>
      <Collapsible.Panel className="panel-body">{children}</Collapsible.Panel>
    </Collapsible.Root>
  );
}

/** What goes in an empty place, in a line, and the one action that fills it. */
export function EmptyState({ icon, title, action, children }: { icon?: IconName; title: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      {icon && <Icon name={icon} />}
      <p className="empty-title">{title}</p>
      {children && <p className="small muted">{children}</p>}
      {action}
    </div>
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

/** A bar in the shape of what is loading; shimmers, and holds still under reduced motion. */
export function Skeleton({ width, height = 12, className }: { width?: number | string; height?: number; className?: string }) {
  return <span className={cx('skeleton', className)} style={{ width, height }} aria-hidden="true" />;
}

/** Pinned to the bottom of the step: going back on a decision, such as Unlock, on the left, the step's own at the right (section 10). */
export function DecisionBar({ back, children, note }: { back?: ReactNode; note?: ReactNode; children: ReactNode }) {
  return (
    <footer className="decision-bar">
      {back && <div className="decision-back">{back}</div>}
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
