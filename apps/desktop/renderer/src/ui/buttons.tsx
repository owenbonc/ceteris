// Buttons. Icon buttons carry a tooltip and an accessible name with the same words, and a hit slop (section 10).
import { Tooltip } from '@base-ui/react/tooltip';
import type { ComponentProps, ReactElement, ReactNode } from 'react';
import { Icon, type IconName } from './icons';

export const cx = (...names: (string | false | null | undefined)[]) => names.filter(Boolean).join(' ');

type Side = 'top' | 'bottom' | 'left' | 'right';

/** Escape closes a tooltip and still reaches the side peek or centred view it shows in, which closes in the same press (5.6). */
const letEscapeThrough = (_: boolean, details: Tooltip.Root.ChangeEventDetails) => {
  if (details.reason === 'escape-key') details.allowPropagation();
};

function TipPopup({ side = 'bottom', children }: { side?: Side; children: ReactNode }) {
  return (
    <Tooltip.Portal>
      <Tooltip.Positioner side={side} sideOffset={8} className="tip-positioner">
        <Tooltip.Popup className="tip">{children}</Tooltip.Popup>
      </Tooltip.Positioner>
    </Tooltip.Portal>
  );
}

/** A tooltip on any trigger: hover after a short wait, keyboard focus at once; once one shows, the next shows instantly. */
export function Tip({ label, side, children }: { label: ReactNode; side?: Side; children: ReactElement }) {
  return (
    <Tooltip.Root onOpenChange={letEscapeThrough}>
      <Tooltip.Trigger render={children} />
      <TipPopup side={side}>{label}</TipPopup>
    </Tooltip.Root>
  );
}

export function TipProvider({ children }: { children: ReactNode }) {
  return (
    <Tooltip.Provider delay={500} closeDelay={0}>
      {children}
    </Tooltip.Provider>
  );
}

type ButtonProps = ComponentProps<'button'> & { variant?: 'primary' | 'secondary' | 'quiet' | 'danger'; icon?: IconName; trailingIcon?: IconName };

/** A text button, for when the words carry information an icon can't ("Lock and see result", a count). */
export function Button({ variant = 'secondary', icon, trailingIcon, className, children, type = 'button', ...rest }: ButtonProps) {
  return (
    <button type={type} className={cx('btn', `btn-${variant}`, className)} {...rest}>
      {icon && <Icon name={icon} />}
      {children}
      {trailingIcon && <Icon name={trailingIcon} />}
    </button>
  );
}

type IconButtonProps = Omit<ComponentProps<'button'>, 'children' | 'aria-label'> & {
  /** The tooltip and the accessible name. */
  label: string;
  icon: IconName;
  size?: 'md' | 'sm';
  look?: 'plain' | 'circle';
  side?: Side;
  /** Composes the button with another trigger, such as a menu's. */
  render?: ReactElement;
};

export function IconButton({ label, icon, size = 'md', look = 'plain', side, render, className, ...rest }: IconButtonProps) {
  return (
    <Tooltip.Root onOpenChange={letEscapeThrough}>
      <Tooltip.Trigger {...rest} render={render} aria-label={label} className={cx('ib', `ib-${size}`, `ib-${look}`, className)}>
        <Icon name={icon} small={size === 'sm'} />
      </Tooltip.Trigger>
      <TipPopup side={side}>{label}</TipPopup>
    </Tooltip.Root>
  );
}
