// What opens over a step: the side peek (5.6), the expand-to-centre view (section 10) and the confirmation dialog. Each
// blurs the step behind, closes on Escape and returns focus to what opened it.
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { Dialog } from '@base-ui/react/dialog';
import type { ReactNode, RefObject } from 'react';
import { Button, cx, IconButton } from './buttons';
import { Chip } from './card';

type Overlay = { open: boolean; onOpenChange: (open: boolean) => void; title: ReactNode; children: ReactNode };

/**
 * A panel over the right half of the window, at least 600px wide, with the step slightly blurred behind it. initialFocus:
 * where focus starts; finalFocus: where it goes on close, when that isn't what opened it (Check's peek moves between rows).
 */
export function SidePeek({
  className,
  open,
  onOpenChange,
  title,
  actions,
  footer,
  initialFocus,
  finalFocus,
  children,
}: Overlay & { className?: string; actions?: ReactNode; footer?: ReactNode; initialFocus?: RefObject<HTMLElement | null>; finalFocus?: RefObject<HTMLElement | null> }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="scrim scrim-peek" />
        <Dialog.Popup className={cx('peek', className)} initialFocus={initialFocus} finalFocus={finalFocus}>
          <header className="peek-head">
            <Dialog.Title className="peek-title">{title}</Dialog.Title>
            <div className="card-actions">
              {actions}
              <Dialog.Close render={<IconButton icon="x" label="Close" />} />
            </div>
          </header>
          <div className="peek-body">{children}</div>
          {footer && <footer className="peek-foot">{footer}</footer>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** A card grown into a large centred view, every value at full precision; Escape or close shrinks it back. */
export function ExpandView({ className, open, onOpenChange, title, children }: Overlay & { className?: string }) {
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="scrim" />
        <Dialog.Popup className={cx('xcard', className)}>
          <header className="card-head">
            <Dialog.Title className="card-title">{title}</Dialog.Title>
            <div className="card-actions">
              <Chip size="xs">8 significant digits</Chip>
              <Dialog.Close render={<IconButton icon="x" label="Close" />} />
            </div>
          </header>
          <div className="xcard-body">{children}</div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

type Confirm = Omit<Overlay, 'children'> & {
  children?: ReactNode;
  description: ReactNode; confirm: string; onConfirm: () => void; destructive?: boolean };

/** Asks before an action that can't be undone: Cancel on the left, the action at the bottom right. */
export function ConfirmDialog({ open, onOpenChange, title, description, confirm, onConfirm, destructive = false, children }: Confirm) {
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="scrim" />
        <AlertDialog.Popup className="dlg">
          <AlertDialog.Title className="dlg-title">{title}</AlertDialog.Title>
          <AlertDialog.Description className="muted">{description}</AlertDialog.Description>
          {children}
          <div className="dlg-actions">
            <AlertDialog.Close render={<Button>Cancel</Button>} />
            <Button
              variant={destructive ? 'danger' : 'primary'}
              onClick={() => {
                onConfirm();
                onOpenChange(false);
              }}
            >
              {confirm}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
