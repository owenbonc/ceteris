// The instruments of one regressor (P2.3), under the equation and written as the first-stage equation: the regressor on its
// instruments and, as quiet text, the equation's other regressors. An empty row leaves the model OLS.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';
import { variableName } from '@ceteris/project';
import type { FocusEvent, KeyboardEvent, PointerEvent, Ref } from 'react';
import { cx } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import { Cut, Name } from '../../../ui/name';
import { groupsOf } from './line';
import type { PeriodSet } from './panel';
import type { DetailsHandlers, TrayItem } from './Tray';

/** The row as the draft holds it, so a Rename since leaves it on the same variables. */
export type InstrumentDraft = { endogenous: VariableRef; instruments: VariableRef[] };
export type Instruments = { endogenous: string; instruments: string[] };

/** Null while no row is open, or once its regressor has left the equation; a deleted variable leaves the row. */
export function instrumentsNow(draft: InstrumentDraft | 'none', terms: string[], frame: Pick<Dataset, 'clean' | 'terms'>): Instruments | null {
  const named = (ref: VariableRef) => variableName(ref, frame.clean, frame.terms);
  const endogenous = draft === 'none' ? null : named(draft.endogenous);
  if (draft === 'none' || endogenous === null || !terms.includes(endogenous)) return null;
  return { endogenous, instruments: draft.instruments.flatMap((ref) => named(ref) ?? []) };
}

type Props = Instruments & {
  ref: Ref<HTMLDivElement>;
  /** The variable of interest and every term built from it, which the equation puts first. */
  focusTerms: ReadonlySet<string>;
  /** The equation's regressors in order, the endogenous one among them. */
  terms: string[];
  recipes: TermRecipe[];
  periods: PeriodSet | null;
  refused: ReadonlySet<string>;
  /** Variables the engine is judging, not yet instruments. */
  judging: Pick<TrayItem, 'key' | 'name'>[];
  /** Whether Enter in the tray adds here, or a variable is being dragged, so the slot is drawn beside the instruments. */
  open: boolean;
  refOf: (name: string) => VariableRef | null;
  onRemove: (name: string) => void;
  onFocus: () => void;
  /** The slot's press: on to the tray's search, whose Enter adds here. */
  onSearch: () => void;
  details: DetailsHandlers;
};

const Op = ({ children }: { children: string }) => (
  <span className="eq-op" aria-hidden="true">
    {children}
  </span>
);

function InstrumentChip({ name, props }: { name: string; props: Props }) {
  const drag = useDraggable({ id: `iv:${name}` });
  const ref = props.refOf(name);
  const refused = props.refused.has(name);
  return (
    <button
      ref={drag.setNodeRef}
      type="button"
      className={cx('chip chip-button iv-chip', refused && 'term-refused', drag.isDragging && 'var-lifted')}
      aria-label={`${name}${refused ? ', refused as an instrument' : ''}. Delete takes it out of the instruments`}
      title={name}
      onPointerDown={(e) => {
        props.details.press();
        (drag.listeners?.onPointerDown as ((event: PointerEvent) => void) | undefined)?.(e);
      }}
      onClick={(e) => {
        if (ref) props.details.open(ref, e.currentTarget);
      }}
      onPointerEnter={(e) => {
        if (ref) props.details.hover(ref, e);
      }}
      onPointerLeave={props.details.leave}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (e.key !== 'Delete' && e.key !== 'Backspace') return;
        e.preventDefault();
        // Focus goes to the next instrument, else the one before, else the slot, so the keyboard carries on from here.
        const row = [...(e.currentTarget.closest('.iv-row')?.querySelectorAll<HTMLElement>('button') ?? [])];
        const at = row.indexOf(e.currentTarget);
        (row[at + 1] ?? row[at - 1])?.focus();
        props.onRemove(name);
      }}
    >
      <Cut className="nm" name={name} among={props.instruments} />
      {refused && <Icon name="alert" small />}
    </button>
  );
}

export function InstrumentRow(props: Props) {
  const { endogenous, instruments, judging, open } = props;
  const { setNodeRef, isOver } = useDroppable({ id: 'iv-row' });
  const { pinned, groups } = groupsOf(props.terms.filter((t) => t !== endogenous), props.recipes, props.focusTerms, props.periods);
  // A dummy set stands here by its name, as it does folded in the equation.
  const others = [...pinned, ...groups.flatMap((g) => (g.id === 'controls' || g.id === 'interactions' ? g.terms : [g.label]))];
  return (
    <div
      ref={(node) => {
        setNodeRef(node);
        if (typeof props.ref === 'function') props.ref(node);
        else if (props.ref) props.ref.current = node;
      }}
      className="iv-row"
      role="group"
      aria-label={`Instruments for ${endogenous}`}
      onFocus={(e: FocusEvent) => {
        if (e.target instanceof HTMLElement && e.target.closest('.iv-chip, .iv-slot')) props.onFocus();
      }}
    >
      <span className="iv-label small muted">
        Instruments for <Name>{endogenous}</Name>
      </span>
      <span className="chip iv-left" title={endogenous}>
        <Cut className="nm" name={endogenous} among={[endogenous]} />
      </span>
      <Op>=</Op>
      {instruments.map((name, i) => (
        <span key={name} className="eq-item">
          {i > 0 && <Op>+</Op>}
          <InstrumentChip name={name} props={props} />
        </span>
      ))}
      {judging.map(({ key, name }, i) => (
        <span key={key} className="eq-item">
          {instruments.length + i > 0 && <Op>+</Op>}
          <span className="chip iv-chip iv-judging" title={`Checking ${name}`} aria-hidden="true">
            <Cut className="nm" name={name} among={judging.map((j) => j.name)} />
          </span>
        </span>
      ))}
      {(open || instruments.length + judging.length === 0) && (
        <span className="eq-item">
          {instruments.length + judging.length > 0 && <Op>+</Op>}
          <button type="button" className={cx('iv-slot', isOver && 'iv-slot-over')} aria-label={`Add an instrument for ${endogenous}: search the variables, and Enter adds one here`} onClick={props.onSearch}>
            Drag a variable in
          </button>
        </span>
      )}
      {others.length > 0 && (
        <span className="iv-others muted">
          {others.map((name, i) => (
            <span key={name}>
              {i > 0 ? ' + ' : '+ '}
              <Name>{name}</Name>
            </span>
          ))}
        </span>
      )}
    </div>
  );
}
