// Model's equation card (5.5): the equation, the instruments row under it, the tray, and dragging between them.
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { Cell } from '@ceteris/contracts';
import { draftOf } from '@ceteris/project';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { showRepeats } from '../../../shell/datasets/RowsAre';
import { Hint, useHintDone } from '../../../ui/explain';
import { add, ownRun, place, refIn, regressorsOf, remove } from './draft';
import { Equation } from './Equation';
import { InstrumentRow } from './InstrumentRow';
import { RefusedNotice, UnansweredNotice } from './notices';
import { periodSet } from './panel';
import { marksOf, Refusal, RefusedDrops } from './Refusal';
import type { useVariableDetails } from './terms';
import { Tray, trayItems, type DetailsHandlers, type TrayItem } from './Tray';
import type { useEstimate } from './useEstimate';
import type { useInstruments } from './useInstruments';
import { heldDraft, type Step } from './useModelDraft';

// A drag starts after 4px, so a click still opens the details card. Stable, so dnd-kit keeps one sensor per drag.
const LIFT = { activationConstraint: { distance: 4 } };
// Moves are announced in the step's own words (5.5), not dnd-kit's ids.
const QUIET = {
  announcements: {
    onDragStart: () => undefined,
    onDragOver: () => undefined,
    onDragEnd: () => undefined,
    onDragCancel: () => undefined,
  },
  screenReaderInstructions: { draggable: '' },
};
const dragLabel = (id: string, items: TrayItem[]) => (id.startsWith('tray:') ? (items.find((i) => `tray:${i.key}` === id)?.name ?? '') : id.slice(3));

type Props = {
  step: Step;
  instruments: ReturnType<typeof useInstruments>;
  estimating: ReturnType<typeof useEstimate>;
  periods: Cell[];
  details: ReturnType<typeof useVariableDetails>;
  onBuild: () => void;
  /** The estimator and Estimate before the first run; after it, the results card and the decision bar have them. */
  children: ReactNode;
};

export function EquationCard({ step, instruments, estimating, periods, details, onBuild, children }: Props) {
  const { key, dataset, outcome, focus, focusTerms, setDraft, askedAs, at, terms, iv, panel, asked, toRow, setToRow, refusedDrops, announce, edit } = step;
  const { judging, refuse, rowCard, judgeInstrument, takeInstrument, stopRow } = instruments;
  const { estimate, changeEstimator, noRetry, failure, refusedByEngine, why, card, refusal, focusNext } = estimating;
  const marked = marksOf(why, focus);
  const [dragging, setDragging] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const drop = useRef<number | undefined>(undefined);
  const dragged = useHintDone('model-drag');
  const sensors = useSensors(useSensor(PointerSensor, LIFT));

  const dummies = periodSet(dataset, periods);
  const items = trayItems(dataset, outcome, dummies).filter((item) => !item.terms.every((t) => terms.includes(t) || iv?.instruments.includes(t)));

  useEffect(
    () => () => {
      window.clearTimeout(drop.current);
    },
    [],
  );

  const addItem = (item: TrayItem, to?: number) => {
    const held = heldDraft(key);
    const added = add(held, item.terms, at, to);
    if (added === held) return;
    edit(added);
    dragged();
    announce(`Added ${item.name} to the equation.`);
  };
  const removeTerm = (term: string) => {
    if (term === focus) return;
    edit(remove(heldDraft(key), [term], at));
    announce(`Removed ${term} from the equation.`);
  };
  const leaveOut = (out: string[], name: string) => {
    focusNext.current = 'refusal';
    if (iv?.instruments.includes(name)) {
      takeInstrument(name);
      return;
    }
    edit(remove(heldDraft(key), out, at));
    announce(`Removed ${name} from the equation.`);
  };
  const moveTerm = (term: string, to: number) => {
    const held = heldDraft(key);
    const moved = place(held, term, to, at);
    if (moved === held) return;
    setDraft(ownRun(moved, at));
    const now = regressorsOf(moved, at);
    announce(`Moved ${term} to place ${String(now.indexOf(term) + 1)} of ${String(now.length)}.`);
  };

  const detailsHandlers: DetailsHandlers = {
    open: details.open,
    hover(ref, event) {
      if (!dragging) details.hover(ref, event);
    },
    press: details.press,
    leave: details.leave,
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    details.close();
    setDragging(String(active.id));
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    const to = over ? String(over.id) : null;
    const spot = to?.startsWith('eq:') ? terms.indexOf(to.slice(3)) : to === 'eq-line' ? terms.length : null;
    const id = String(active.id);
    // An instrument leaves its row for the tray; the equation has no place for it.
    if (id.startsWith('iv:')) return;
    const built = id.startsWith('eq:') ? focusTerms.has(id.slice(3)) : (items.find((i) => `tray:${i.key}` === id)?.terms.some((t) => focusTerms.has(t)) ?? false);
    // A term lands after those built from the variable of interest unless it is one of them.
    const pinned = terms.filter((t) => focusTerms.has(t)).length;
    setSlot(spot === null ? null : built ? Math.min(Math.max(1, spot), pinned) : Math.max(pinned, spot));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    setSlot(null);
    if (!over) return;
    const from = String(active.id);
    const to = String(over.id);
    const target = (current: string[]) => (to.startsWith('eq:') ? current.indexOf(to.slice(3)) : to === 'eq-line' ? current.length : null);
    // shortcut: dnd-kit 6.3.1 blocks clicks on the document until 50 ms after a drop, and unmounting the dragged chip
    // before then leaves the blocker for good, losing every later click; applied after it, the drop lands 100 ms late.
    // Upgrade when dnd-kit removes its blocker on unmount.
    window.clearTimeout(drop.current);
    drop.current = window.setTimeout(() => {
      if (from.startsWith('iv:')) {
        if (to === 'tray') takeInstrument(from.slice(3));
        return;
      }
      if (to === 'iv-row' && from.startsWith('eq:')) {
        refuse({ message: `${from.slice(3)} can’t be an instrument. It is already in the equation.`, terms: [from.slice(3)] });
        return;
      }
      if (from.startsWith('tray:')) {
        const item = items.find((i) => `tray:${i.key}` === from);
        if (item && to === 'iv-row') {
          judgeInstrument(item);
          return;
        }
        const spot = target(regressorsOf(heldDraft(key), at));
        if (item && spot !== null) addItem(item, Math.max(1, spot));
        return;
      }
      const term = from.slice(3);
      const spot = target(regressorsOf(heldDraft(key), at));
      if (to === 'tray') removeTerm(term);
      else if (spot !== null && to !== from) moveTerm(term, spot);
    }, 100);
  };

  return (
    <DndContext
      sensors={sensors}
      accessibility={QUIET}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDragEnd={onDragEnd}
      onDragCancel={() => {
        setDragging(null);
        setSlot(null);
      }}
    >
      <section ref={card} className="card eq-card" aria-label="Equation">
        {why && (
          <Refusal
            ref={refusal}
            refused={why}
            unit={panel?.unit ?? ''}
            time={panel?.time ?? null}
            focus={focus}
            periods={dummies}
            instruments={iv?.instruments ?? []}
            onWithoutInstruments={() => {
              focusNext.current = 'refusal';
              stopRow();
            }}
            onLeaveOut={leaveOut}
            onRandomEffects={() => {
              focusNext.current = 'refusal';
              void changeEstimator('re');
            }}
            onSeeRepeats={() => {
              showRepeats(dataset.meta.hash);
            }}
          />
        )}
        {refusedDrops.length > 0 && <RefusedDrops drops={refusedDrops} />}
        {failure && refusedByEngine && !why && <RefusedNotice ref={refusal} failure={failure} terms={terms} focus={focus} onRemove={(term) => { leaveOut([term], term); }} />}
        <div
          className="eq-line"
          onFocus={(e) => {
            if (!rowCard.current?.contains(e.target)) setToRow(false);
          }}
        >
          <Equation
            periods={dummies}
            refused={marked}
            refusedBy={iv ? 'refused beside instruments' : 'refused by fixed effects'}
            outcome={outcome}
            focus={focus}
            terms={terms}
            recipes={dataset.terms}
            focusTerms={focusTerms}
            refOf={(name) => refIn(name, dataset)}
            onRemove={removeTerm}
            slot={slot}
            onStep={(term, step) => {
              // The period dummies are one group on the line, which a term from outside it steps past whole.
              const inSet = (t: string | undefined) => dummies?.dummies.some((d) => d.name === t && !focusTerms.has(d.name)) ?? false;
              let to = terms.indexOf(term) + step;
              while (!inSet(term) && inSet(terms[to]) && inSet(terms[to + step])) to += step;
              moveTerm(term, to);
            }}
            details={detailsHandlers}
          />
          {terms.length === 1 && !iv && <Hint id="model-drag">Drag a variable in</Hint>}
          {iv && (
            <InstrumentRow
              ref={rowCard}
              {...iv}
              focusTerms={focusTerms}
              terms={terms}
              recipes={dataset.terms}
              periods={dummies}
              refused={marked}
              judging={judging.filter((i) => i.endogenous === iv.endogenous)}
              open={toRow || (dragging?.startsWith('tray:') ?? false)}
              refOf={(name) => refIn(name, dataset)}
              onRemove={takeInstrument}
              onFocus={() => {
                setToRow(true);
              }}
              onSearch={() => search.current?.focus()}
              details={detailsHandlers}
            />
          )}
          {asked && failure && !refusedByEngine && (
            <UnansweredNotice
              failure={failure}
              spec={asked.spec}
              why={noRetry(asked)}
              onRetry={noRetry(asked) === null ? () => void estimate(draftOf(asked.spec), asked.changes, 'results', { asked: askedAs, parentId: asked.parentId }) : undefined}
            />
          )}
        </div>
        <Tray
          items={items}
          target={iv && toRow ? `the instruments for ${iv.endogenous}` : 'the equation'}
          refused={refusedDrops.flatMap((d) => d.terms)}
          search={search}
          onAdd={iv && toRow ? judgeInstrument : addItem}
          onBuild={onBuild}
          details={detailsHandlers}
        />
        {children}
      </section>
      <DragOverlay dropAnimation={null}>{dragging && <span className="chip term var-overlay">{dragLabel(dragging, items)}</span>}</DragOverlay>
    </DndContext>
  );
}
