// Check's list (5.6): what needs the user first, the rest folded into one line under it, or every card in its group.
import type { ReactNode, Ref } from 'react';
import { Button, cx, Tip } from '../../../ui/buttons';
import { Skeleton } from '../../../ui/card';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Sentence } from '../../../ui/name';
import { STATUS, StatusLegend, type Status } from '../../../ui/status';
import { CARDS, type CardId } from './cards';
import { sentence } from './Reasoning';
import { cardsIn, foldedLine, needOf, sorted, type Checklist, type Shown } from './checklist';

function Symbol({ status }: { status: Status | null }) {
  if (!status)
    return (
      <span className="status" aria-hidden="true">
        <Icon name="pin" />
      </span>
    );
  return (
    <Tip label={STATUS[status].label}>
      <span className={`status status-${status}`} role="img" aria-label={STATUS[status].label}>
        <Icon name={STATUS[status].icon} />
      </span>
    </Tip>
  );
}

function headingOf(needs: number, waiting: number): string {
  const still = `still checking ${String(waiting)}`;
  if (needs > 0) return `${String(needs)} ${needs === 1 ? 'needs' : 'need'} your attention${waiting > 0 ? ` · ${still}` : ''}`;
  return waiting > 0 ? sentence(still) : 'Nothing left to act on, and every reasoning card is reasoned through.';
}

export function AssumptionList({
  checklist,
  all,
  onAll,
  toggle,
  onRow,
  onOpen,
  found,
  names,
  loading,
  handled,
}: {
  checklist: Checklist;
  /** Every card in its group, in place of what needs the user. */
  all: boolean;
  onAll: (all: boolean) => void;
  toggle: Ref<HTMLButtonElement>;
  /** Each row as it is drawn, and null once it goes, for focus to come back to. */
  onRow: (id: CardId, node: HTMLButtonElement | null) => void;
  onOpen: (id: CardId) => void;
  found: (shown: Shown) => string;
  /** The variables a row may name. */
  names: string[];
  /** The run's result is still to come. */
  loading: boolean;
  /** Whether the legend has the status OLS models never have. */
  handled: boolean;
}) {
  const row = (shown: Shown, said: ReactNode, needs = false) => {
    const { id, status } = shown;
    const { name, subtitle } = CARDS[id];
    const words = (
      <>
        <span className="check-name">
          {name}
          {subtitle && <span className="check-sub">{subtitle}</span>}
        </span>
        <span className="check-found tn">{said}</span>
      </>
    );
    return (
      <button
        key={id}
        type="button"
        className={cx('check-item', needs && 'check-need')}
        aria-haspopup="dialog"
        ref={(node) => {
          onRow(id, node);
        }}
        onClick={() => {
          onOpen(id);
        }}
      >
        <Symbol status={status} />
        {needs ? <span className="check-what">{words}</span> : words}
        {needs && <span className="check-act">{status === 'cant-test' && (shown.mark ?? shown.tabs) ? 'Reason through' : 'Review'}</span>}
        <Icon name="chev" small />
      </button>
    );
  };
  const { needs, waiting, rest } = sorted(checklist);
  const points = cardsIn(checklist).find(({ status }) => status === null);
  return (
    <>
      {all ? (
        <>
          <div className="check-legend">
            <StatusLegend handled={handled} />
            <InfoLink entry="status" />
          </div>
          {checklist.map((group) => (
            <section key={group.name} className="check-group" aria-labelledby={`check-${group.name}`}>
              <h4 className="check-group-name" id={`check-${group.name}`}>
                {group.name}
              </h4>
              {group.cards.map((shown) => {
                const said = found(shown);
                return row(shown, said ? <Sentence text={said} names={names} /> : loading && <Skeleton width={120} />);
              })}
            </section>
          ))}
        </>
      ) : (
        <section className="check-needs" aria-labelledby="check-needs">
          <h4 className="check-group-name" id="check-needs">
            {headingOf(needs.length, waiting)}
          </h4>
          {needs.map((shown) => row(shown, <Sentence text={needOf(shown)} names={names} />, true))}
        </section>
      )}
      <div className="check-fold">
        {!all && (
          <ul className="check-folded">
            {foldedLine(rest).map(({ status, text }) => (
              <li key={status}>
                <Symbol status={status} />
                {text}
              </li>
            ))}
            {points && found(points) && (
              <li>
                <Symbol status={null} />
                {CARDS[points.id].name}: {found(points)}
              </li>
            )}
          </ul>
        )}
        <Button
          ref={toggle}
          variant="quiet"
          onClick={() => {
            onAll(!all);
          }}
        >
          {all ? 'Show what needs you' : 'View all assumptions'}
        </Button>
      </div>
    </>
  );
}
