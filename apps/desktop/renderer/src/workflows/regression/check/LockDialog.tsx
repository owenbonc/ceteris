// The lock dialog (5.6, 4.3): never a gate. It opens on the estimand's first look, with its Pre-specified line, and
// whenever cards are violated or still open, listing them and offering Lock anyway; after the first look, locking a different model
// asks Why switch to this model? (optional). Focus starts on Back, so Enter can't lock by accident.
import { AlertDialog } from '@base-ui/react/alert-dialog';
import type { ModelLabel } from '@ceteris/project';
import { useId, useRef, type ReactNode } from 'react';
import { Button } from '../../../ui/buttons';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, type Status } from '../../../ui/status';

export type UnsettledCard = { id: string; name: string; status: Status; detail: string };

export function LockDialog({
  open,
  onOpenChange,
  run,
  cards,
  focus,
  firstLook,
  whySwitch,
  label,
  seen,
  current,
  onLock,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  run: ReactNode;
  /** The violated cards and the open ones. */
  cards: UnsettledCard[];
  /** The variable of interest's name, which a first look's title names. */
  focus: string;
  firstLook: boolean;
  whySwitch: boolean;
  /** The label the model would carry if it is the one reported (5.10); null says nothing about it. */
  label: ModelLabel | null;
  /** The run whose result was shown last in this estimand, and when (as `clock` gives it); null before the first look. */
  seen: { run: string; at: string } | null;
  /** The number of the run this lock would lock, such as "Run 4". */
  current: string;
  onLock: (reason?: string) => Promise<boolean>;
}) {
  const back = useRef<HTMLButtonElement>(null);
  const [reason, setReason, clearReason] = useDraft(usePlaceKey(), `why-switch ${current}`, '');
  const field = useId();
  const n = cards.length;
  const violated = cards.filter(({ status }) => status === 'violated').length;
  // The noun goes with the first count: "1 assumption violated and 2 open".
  const counts = ([[violated, 'violated'], [n - violated, 'open']] as const).filter(([count]) => count > 0);
  const said = counts.map(([count, what], i) => `${String(count)} ${i > 0 ? '' : count === 1 ? 'assumption ' : 'assumptions '}${what}`).join(' and ');
  const title = n > 0 ? `Lock with ${said}?` : firstLook ? `Lock this model and see the result on ${focus}?` : 'Lock this model?';
  return (
    <AlertDialog.Root open={open} onOpenChange={onOpenChange}>
      <AlertDialog.Portal>
        <AlertDialog.Backdrop className="scrim" />
        <AlertDialog.Popup className="dlg lock-dlg" initialFocus={back}>
          <AlertDialog.Title className="dlg-title">{title}</AlertDialog.Title>
          <AlertDialog.Description render={<div />} className="stack">
            <p className="small lock-run">{run}</p>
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
            {firstLook && (
              <p className="small">
                First lock in this estimand: <b>Pre-specified</b> if it is the model you report <InfoLink entry="prespecified" />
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
              {(seen || label?.kind === 'chosen-after') && (
                <p className="small">
                  {seen && `You saw ${seen.run}'s result at ${seen.at}. `}
                  {label?.kind === 'chosen-after' && (
                    <>
                      If you report this model, {current}, its label reads{' '}
                      <b>
                        Chosen after looking at {label.looked} of {label.of} {label.of === 1 ? 'model' : 'models'}
                      </b>
                      , with your reason beside it, or &ldquo;no reason given&rdquo; <InfoLink entry="label" />
                    </>
                  )}
                </p>
              )}
            </div>
          )}
          <div className="dlg-actions">
            <AlertDialog.Close render={<Button ref={back}>{n > 0 ? 'Back to the assumptions' : 'Back to Check'}</Button>} />
            <Button
              variant="primary"
              icon="lock"
              onClick={() => {
                onOpenChange(false);
                void onLock(whySwitch && reason.trim() ? reason.trim() : undefined).then((locked) => {
                  if (locked) clearReason();
                });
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
