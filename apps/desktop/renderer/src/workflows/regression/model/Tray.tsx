// The tray under the equation (5.5): the dataset's variables not in it, in folding sections by type under a search pill,
// with the small plus that builds a new variable. Enter on a variable adds it; "/" opens search and Enter there adds
// the top match; a click or a 2-second hover opens its details card.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { Dataset, VariableRef } from '@ceteris/contracts';
import { refOf } from '@ceteris/project';
import { useEffect, useState, type KeyboardEvent, type PointerEvent, type RefObject } from 'react';
import { IconButton, cx } from '../../../ui/buttons';
import { Hint } from '../../../ui/explain';
import { Icon } from '../../../ui/icons';
import { Cut, isolated } from '../../../ui/name';
import { useDraft, usePlaceKey } from '../../../ui/place';
import type { PeriodSet } from './panel';
import { variablesOf, type Variable } from './terms/recipes';

export type Section = 'numeric' | 'binary' | 'categorical' | 'built';
const SECTIONS: { section: Section; label: string }[] = [
  { section: 'numeric', label: 'Numeric' },
  { section: 'binary', label: 'Binary' },
  { section: 'categorical', label: 'Categorical' },
  { section: 'built', label: 'Built' },
];

/** A variable in the tray. terms: what it adds to the equation, all of a dummy set's dummies for a set. */
export type TrayItem = {
  key: string;
  name: string;
  section: Section;
  terms: string[];
  ref: VariableRef;
};

const SECTION: Partial<Record<Variable['kind'], Section>> = { numeric: 'numeric', log: 'numeric', binary: 'binary', categorical: 'categorical', built: 'built' };

/** The tray's variables but the outcome: the dataset's variables by type, a dummy set as one variable, and so a panel's period dummies (P2.2). */
export function trayItems(dataset: Dataset, outcome: string, periods: PeriodSet | null): TrayItem[] {
  const items: TrayItem[] = [];
  const own = new Set(periods?.dummies.map((d) => d.name));
  for (const v of variablesOf(dataset)) {
    const section = SECTION[v.kind];
    if (!section || v.name === outcome || own.has(v.name)) continue;
    const set = v.recipe?.kind === 'dummies' ? items.find((item) => 'term' in item.ref && item.ref.term === v.recipe?.id) : undefined;
    if (set) set.terms.push(v.name);
    else if (v.recipe?.kind === 'dummies') items.push({ key: `t:${v.recipe.id}`, name: v.recipe.name, section, terms: [v.name], ref: { term: v.recipe.id } });
    else items.push({ key: 'column' in v.ref ? `c:${v.ref.column}` : `t:${v.ref.term}`, name: v.name, section, terms: [v.name], ref: v.ref });
  }
  const time = dataset.panel?.time;
  // One dummy alone goes by its own name, so its details are its own too.
  const lone = periods?.dummies.length === 1 ? refOf(periods.name, dataset.meta.columns, dataset.clean, dataset.terms) : null;
  if (periods && time)
    items.push({
      key: 'periods',
      name: periods.name,
      section: periods.dummies.every((d) => d.inFile) ? 'binary' : 'built',
      terms: periods.dummies.map((d) => d.name),
      ref: lone ?? (periods.recipe === null ? { column: time } : { term: periods.recipe }),
    });
  return items;
}

export type DetailsHandlers = {
  /** Opens the details card at once (a click, or Space from the keyboard). */
  open: (ref: VariableRef, anchor: Element) => void;
  /** Opens it after the pointer rests on the variable for 2 seconds, never while a button is down. */
  hover: (ref: VariableRef, event: PointerEvent) => void;
  /** A press may be a drag: it cancels a pending hover. */
  press: () => void;
  leave: () => void;
};

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

function TrayChip({ item, among, target, refused, onAdd, details }: { item: TrayItem; among: string[]; target: string; refused: boolean; onAdd: (item: TrayItem) => void; details: DetailsHandlers }) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `tray:${item.key}`,
    data: { item },
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={cx('chip chip-button var', refused && 'term-refused', isDragging && 'var-lifted')}
      aria-label={`${isolated(item.name, [item.name])}${item.terms.length > 1 ? `, ${String(item.terms.length)} dummies` : ''}${refused ? ', refused as an instrument' : ''}. Enter adds it to ${target}`}
      title={item.name}
      // Only the pointer drags: the keyboard adds with Enter and opens the details card with Space.
      onPointerDown={(e) => {
        details.press();
        (listeners?.onPointerDown as ((event: PointerEvent) => void) | undefined)?.(e);
      }}
      onClick={(e) => {
        details.open(item.ref, e.currentTarget);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        onAdd(item);
      }}
      onPointerEnter={(e) => {
        details.hover(item.ref, e);
      }}
      onPointerLeave={details.leave}
    >
      <Icon name="grip" small />
      <Cut className="nm" name={item.name} among={among} />
      {item.terms.length > 1 && <span className="muted tn">{item.terms.length}</span>}
      {refused && <Icon name="alert" small />}
    </button>
  );
}

function SectionRow({
  section,
  label,
  items,
  among,
  target,
  refused,
  children,
  onAdd,
  details,
}: {
  section: Section;
  label: string;
  items: TrayItem[];
  among: string[];
  target: string;
  refused: string[];
  children?: React.ReactNode;
  onAdd: (item: TrayItem) => void;
  details: DetailsHandlers;
}) {
  const [open, setOpen] = useDraft(usePlaceKey(), `tray:${section}`, true);
  return (
    <div className="tray-sec" role="group" aria-label={label}>
      <button
        type="button"
        className="tray-head"
        aria-expanded={open}
        onClick={() => {
          setOpen(!open);
        }}
      >
        <Icon name={open ? 'chevd' : 'chev'} small />
        <span>{label}</span>
        <span className="muted tn">{items.length}</span>
      </button>
      {open && (
        <div className="tray-items">
          {items.map((item) => (
            <TrayChip key={item.key} item={item} among={among} target={target} refused={item.terms.some((t) => refused.includes(t))} onAdd={onAdd} details={details} />
          ))}
          {children}
        </div>
      )}
    </div>
  );
}

/** target: where Enter adds a variable, as its controls name it: the equation or the instruments. refused: the terms just refused as instruments. search: the search field. */
export function Tray({
  items,
  target,
  refused,
  search,
  onAdd,
  onBuild,
  details,
}: {
  items: TrayItem[];
  target: string;
  refused: string[];
  search: RefObject<HTMLInputElement | null>;
  onAdd: (item: TrayItem) => void;
  onBuild: () => void;
  details: DetailsHandlers;
}) {
  const [query, setQuery] = useState('');
  const { setNodeRef, isOver } = useDroppable({ id: 'tray' });

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      search.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  const names = items.map((item) => item.name);
  const needle = query.trim().toLowerCase();
  const shown = needle ? items.filter((item) => item.name.toLowerCase().includes(needle)) : items;
  const sections = SECTIONS.map((s) => ({
    ...s,
    items: shown.filter((item) => item.section === s.section),
  })).filter((s) => s.items.length > 0 || (s.section === 'built' && !needle));

  return (
    <div ref={setNodeRef} className={cx('tray', isOver && 'tray-over')} role="group" aria-label="Variables not in the equation">
      <div className="tray-secs">
        {sections.map((s) => (
          <SectionRow key={s.section} section={s.section} label={s.label} items={s.items} among={names} target={target} refused={refused} onAdd={onAdd} details={details}>
            {s.section === 'built' && (
              <>
                <IconButton icon="plus" size="sm" label="Build a new variable" className="tray-plus" onClick={onBuild} />
                {s.items.length === 0 && <Hint id="model-build">Press + to build a new variable</Hint>}
              </>
            )}
          </SectionRow>
        ))}
        {needle && shown.length === 0 && <p className="small muted tray-none">No variable matches “{query}”.</p>}
      </div>
      {/* The search pill opens into a box while it has focus or a query, and closes once it is empty and left (5.5). */}
      <label className={cx('tray-pill', query && 'tray-pill-open')}>
        <Icon name="search" small />
        <input
          ref={search}
          type="search"
          placeholder="Search variables"
          aria-label={`Search variables. Enter adds the top match to ${target}`}
          aria-keyshortcuts="/"
          autoComplete="off"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              const top = shown[0];
              if (top) {
                onAdd(top);
                setQuery('');
              }
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setQuery('');
              e.currentTarget.blur();
            }
          }}
        />
      </label>
    </div>
  );
}
