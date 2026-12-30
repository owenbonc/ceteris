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

/** A tooltip on any trigger: hover after a short wait, keyboard focus at once; once one shows, the next shows instantly. label: null for none now; closeOnClick: false for one that says why a press did nothing. */
export function Tip({ label, side, closeOnClick, children }: { label: ReactNode; side?: Side; closeOnClick?: boolean; children: ReactElement }) {
  return (
    <Tooltip.Root disabled={label === null} onOpenChange={letEscapeThrough}>
      <Tooltip.Trigger closeOnClick={closeOnClick} render={children} />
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

/**
 * A button that can be off. off: why it is off, or null while it is on. Off, it keeps its place and its focus, does
 * nothing when pressed and says why in its tooltip; the menu or popover it triggers is the caller's to keep closed.
 */
export function OffButton({ off, type = 'button', ...rest }: ComponentProps<'button'> & { off: string | null }) {
  return (
    <Tooltip.Root disabled={off === null} onOpenChange={letEscapeThrough}>
      {/* A description by id would be read in the reason's place. A menu opens a frame after the mouse goes down, by when the button may be on. */}
      <Tooltip.Trigger closeOnClick={off === null} aria-disabled={off !== null} {...rest} type={type} {...(off !== null && { 'aria-disabled': true, 'aria-description': off, 'aria-describedby': undefined, onClick: undefined, onMouseDown: undefined })} />
      <TipPopup>{off}</TipPopup>
    </Tooltip.Root>
  );
}

type ButtonProps = ComponentProps<'button'> & { off?: string | null; variant?: 'primary' | 'secondary' | 'quiet' | 'danger'; icon?: IconName; trailingIcon?: IconName };

/** A text button, for when the words carry information an icon can't ("Lock and see result", a count). off: given for one that can be off, as OffButton's. */
export function Button({ off, variant = 'secondary', icon, trailingIcon, className, children, type = 'button', ...rest }: ButtonProps) {
  const props = { type, className: cx('btn', `btn-${variant}`, className), ...rest };
  const content = (
    <>
      {icon && <Icon name={icon} />}
      {children}
      {trailingIcon && <Icon name={trailingIcon} />}
    </>
  );
  return off === undefined ? <button {...props}>{content}</button> : <OffButton {...props} off={off}>{content}</OffButton>;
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
      <Tooltip.Trigger closeOnClick={rest['aria-disabled'] !== true} {...rest} render={render} aria-label={label} className={cx('ib', `ib-${size}`, `ib-${look}`, className)}>
        <Icon name={icon} small={size === 'sm'} />
      </Tooltip.Trigger>
      <TipPopup side={side}>{label}</TipPopup>
    </Tooltip.Root>
  );
}
