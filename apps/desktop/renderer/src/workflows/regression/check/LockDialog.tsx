// The lock dialog (5.6, 4.3): never a gate. It lists the cards still open and offers Lock anyway, and after the
// estimand's first look, locking a different model asks Why switch to this model? (optional). Focus starts on Back, so
// Enter can't lock by accident.
import { AlertDialog } from '@base-ui/react/alert-dialog';
import { useId, useRef } from 'react';
import { Button } from '../../../ui/buttons';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, type Status } from '../../../ui/status';

export type OpenCard = { id: string; name: string; status: Status; detail: string };

export function LockDialog({
  open,
  onOpenChange,
  cards,
  whySwitch,
  firstLock,
  onLock,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  cards: OpenCard[];
  whySwitch: boolean;
  firstLock: boolean;
  onLock: (reason?: string) => void;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const [reason, setReason, clearReason] = useDraft(usePlaceKey(), 'why-switch', '');
  const field = useId();
  const n = cards.length;
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="scrim" />
        <AlertDialog.Popup className="dlg lock-dlg" initialFocus={back}>
          <AlertDialog.Title className="dlg-title">{n === 0 ? 'Lock this model?' : `Lock with ${String(n)} ${n === 1 ? 'assumption' : 'assumptions'} open?`}</AlertDialog.Title>
          <AlertDialog.Description render={<div />} className="stack">
            {n > 0 && (
              <ul className="lock-open">
                {cards.map((card) => (
                  <li key={card.id}>
                    <span className={`status status-${card.status}`} role="img" aria-label={STATUS[card.status].label}>
                      <Icon name={STATUS[card.status].icon} />
                    </span>
                    <span>
                      {card.name} <span className="muted">· {card.detail}</span>
                    </span>
                  </li>
                ))}
              </ul>
            )}
            {firstLock && !whySwitch && (
              <p className="small">
                First lock in this estimand: <b>Pre-specified</b> if it is the model you report <InfoLink entry="label" />
              </p>
            )}
          </AlertDialog.Description>
          {whySwitch && (
            <div className="field">
              <label className="field-label" htmlFor={field}>
                Why switch to this model? <span className="muted">(optional)</span>
              </label>
              <p className="small muted" id={`${field}-hint`}>
                A reason about the economics, not the result, for example: tenure affects both education and pay, so it belongs.
              </p>
              <textarea
                id={field}
                className="field-input lock-why"
                rows={2}
                aria-describedby={`${field}-hint`}
                value={reason}
                onChange={(event) => {
                  setReason(event.target.value);
                }}
              />
              <p className="small">
                You have looked at a model in this estimand, so if you report this one its label reads <b>Chosen after looking</b>, with your reason beside it, or
                &ldquo;no reason given&rdquo; <InfoLink entry="label" />
              </p>
            </div>
          )}
          <div className="dlg-actions">
            <AlertDialog.Close render={<Button ref={back}>Back to the assumptions</Button>} />
            <Button
              variant="primary"
              icon="lock"
              onClick={() => {
                onLock(whySwitch && reason.trim() ? reason.trim() : undefined);
                clearReason();
                onOpenChange(false);
              }}
            >
              {n > 0 ? 'Lock anyway' : 'Lock and see result'}
            </Button>
          </div>
        </AlertDialog.Popup>
      </AlertDialog.Portal>
    </AlertDialog.Root>
  );
}
