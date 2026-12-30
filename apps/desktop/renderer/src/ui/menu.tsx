// Menus: base-ui's, so arrow keys, typeahead, Escape and focus return work as people expect. Each grows from its trigger.
import { ContextMenu as BaseContext } from '@base-ui/react/context-menu';
import { Menu as Base } from '@base-ui/react/menu';
import { useRef, type ReactElement, type ReactNode } from 'react';
import { Icon, type IconName } from './icons';

type Side = 'top' | 'bottom' | 'left' | 'right';

// Focus goes back to the trigger only when nothing else took it: an item that opens a naming field or a dialog keeps it there.
const returnFocus = () => {
  const focused = document.activeElement;
  return focused === null || focused === document.body || focused.closest('.menu') !== null;
};

/**
 * trigger: the element that opens it, usually an IconButton; its own props reach the trigger through render. open: set
 * it to open the menu from elsewhere, such as a right-click on the trigger's row.
 */
export function Menu({
  trigger,
  label,
  side = 'bottom',
  align = 'start',
  open,
  onOpenChange,
  children,
}: {
  trigger: ReactElement;
  label: string;
  side?: Side;
  align?: 'start' | 'end';
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
  children: ReactNode;
}) {
  return (
    <Base.Root open={open} onOpenChange={onOpenChange}>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner side={side} align={align} sideOffset={6} className="menu-positioner">
          <Base.Popup className="menu" aria-label={label} finalFocus={returnFocus}>
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

/**
 * A menu that a right-click or Control-click on an area opens at the pointer; area: the area's element, which keeps its
 * own props. Closing hands focus back to what had it, unless an item took it.
 */
export function ContextMenu({ label, area, items, children }: { label: string; area: ReactElement; items: ReactNode; children: ReactNode }) {
  const before = useRef<Element | null>(null);
  return (
    <BaseContext.Root
      onOpenChange={(open) => {
        if (open) before.current = document.activeElement;
      }}
    >
      <BaseContext.Trigger
        render={area}
        onContextMenu={(event) => {
          // React bubbles events out of portals: a menu or dialog the area opened, or a name being edited, keeps its own.
          if (!(event.target instanceof Element) || !event.currentTarget.contains(event.target) || event.target.closest('[data-editing]')) event.preventBaseUIHandler();
        }}
      >
        {children}
      </BaseContext.Trigger>
      <BaseContext.Portal>
        <BaseContext.Positioner className="menu-positioner">
          <BaseContext.Popup
            className="menu"
            aria-label={label}
            finalFocus={() => (returnFocus() && before.current instanceof HTMLElement && before.current !== document.body ? before.current : false)}
          >
            {items}
          </BaseContext.Popup>
        </BaseContext.Positioner>
      </BaseContext.Portal>
    </BaseContext.Root>
  );
}

function Body({ icon, hint, shortcut, children }: { icon?: IconName; hint?: ReactNode; shortcut?: string; children: ReactNode }) {
  return (
    <>
      {icon && <Icon name={icon} />}
      <span className="menu-text">
        {children}
        {hint && <span className="menu-hint">{hint}</span>}
      </span>
      {shortcut && <kbd className="kbd menu-end">{shortcut}</kbd>}
    </>
  );
}

type ItemProps = { icon?: IconName; hint?: ReactNode; shortcut?: string; disabled?: boolean; onClick: () => void; children: ReactNode };

export function MenuItem({ icon, hint, shortcut, disabled, onClick, children }: ItemProps) {
  return (
    <Base.Item className="menu-item" disabled={disabled} onClick={onClick}>
      <Body icon={icon} hint={hint} shortcut={shortcut}>
        {children}
      </Body>
    </Base.Item>
  );
}

export const MenuSeparator = () => <Base.Separator className="menu-sep" />;

/** A submenu opened from its row, beside it. */
export function SubMenu({ icon, label, children }: { icon?: IconName; label: string; children: ReactNode }) {
  return (
    <Base.SubmenuRoot>
      <Base.SubmenuTrigger className="menu-item">
        <Body icon={icon}>{label}</Body>
        <Icon name="chev" small className="menu-end" />
      </Base.SubmenuTrigger>
      <Base.Portal>
        <Base.Positioner side="right" align="start" sideOffset={2} alignOffset={-7} className="menu-positioner">
          <Base.Popup className="menu" aria-label={label}>
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.SubmenuRoot>
  );
}

/** One choice among several, with a tick on the current one, if any; a disabled one says why in its hint. */
export function MenuChoices<T extends string>({ value, onChange, options }: { value: T | null; onChange: (value: T) => void; options: { value: T; label: string; hint?: string; disabled?: boolean }[] }) {
  return (
    <Base.RadioGroup value={value} onValueChange={(next: T) => { onChange(next); }}>
      {options.map((option) => (
        <Base.RadioItem key={option.value} value={option.value} className="menu-item" disabled={option.disabled} closeOnClick>
          <span className="menu-tick">
            <Base.RadioItemIndicator>
              <Icon name="check" small />
            </Base.RadioItemIndicator>
          </span>
          <Body hint={option.hint}>{option.label}</Body>
        </Base.RadioItem>
      ))}
    </Base.RadioGroup>
  );
}
