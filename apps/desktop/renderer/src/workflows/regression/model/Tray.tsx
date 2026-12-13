// The tray under the equation (5.5): the dataset's variables not in it, in folding sections by type under a search pill,
// with the small plus that builds a new variable. Enter on a variable adds it; "/" opens search and Enter there adds
// the top match; a click or a half-second hover opens its details card.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { VariableRef } from '@ceteris/contracts';
import { useEffect, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IconButton, cx } from '../../../ui/buttons';
import { Hint } from '../../../ui/explain';
import { Icon } from '../../../ui/icons';
import { useDraft, usePlaceKey } from '../../../ui/place';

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

export type DetailsHandlers = {
  /** Opens the details card at once (a click, or Space from the keyboard). */
  open: (ref: VariableRef, anchor: Element) => void;
  /** Opens it after the pointer rests on the variable for half a second. */
  hover: (ref: VariableRef, anchor: Element) => void;
  /** The pointer left before the card opened. */
  leave: () => void;
};

const typing = (target: EventTarget | null) =>
  target instanceof HTMLElement && (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

function TrayChip({ item, onAdd, details }: { item: TrayItem; onAdd: (item: TrayItem) => void; details: DetailsHandlers }) {
  const { listeners, setNodeRef, isDragging } = useDraggable({
    id: `tray:${item.key}`,
    data: { item },
  });
  return (
    <button
      ref={setNodeRef}
      type="button"
      className={cx('chip chip-button var', isDragging && 'var-lifted')}
      aria-label={`${item.name}${item.terms.length > 1 ? `, ${String(item.terms.length)} dummies` : ''}. Enter adds it to the equation`}
      title={item.name}
      // Only the pointer drags: the keyboard adds with Enter and opens the details card with Space.
      onPointerDown={listeners?.onPointerDown as ((event: PointerEvent) => void) | undefined}
      onClick={(e) => {
        details.open(item.ref, e.currentTarget);
      }}
      onKeyDown={(e: KeyboardEvent) => {
        if (e.key !== 'Enter') return;
        e.preventDefault();
        onAdd(item);
      }}
      onPointerEnter={(e) => {
        details.hover(item.ref, e.currentTarget);
      }}
      onPointerLeave={details.leave}
    >
      <Icon name="grip" small />
      <span className="nm">{item.name}</span>
      {item.terms.length > 1 && <span className="muted tn">{item.terms.length}</span>}
    </button>
  );
}

function SectionRow({
  section,
  label,
  items,
  children,
  onAdd,
  details,
}: {
  section: Section;
  label: string;
  items: TrayItem[];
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
            <TrayChip key={item.key} item={item} onAdd={onAdd} details={details} />
          ))}
          {children}
        </div>
      )}
    </div>
  );
}

export function Tray({
  items,
  onAdd,
  onBuild,
  details,
}: {
  items: TrayItem[];
  onAdd: (item: TrayItem) => void;
  onBuild: () => void;
  details: DetailsHandlers;
}) {
  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const { setNodeRef, isOver } = useDroppable({ id: 'tray' });

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey || typing(e.target) || document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      setSearching(true);
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
    };
  }, []);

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
          <SectionRow key={s.section} section={s.section} label={s.label} items={s.items} onAdd={onAdd} details={details}>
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
      <div className="tray-search">
        {searching || query ? (
          <label className="tray-box">
            <Icon name="search" small />
            <input
              // It opens only when asked for, by "/" or the pill, so it takes the focus as it appears.
              autoFocus
              type="search"
              placeholder="Search variables"
              aria-label="Search variables. Enter adds the top match to the equation"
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
                  setSearching(false);
                }
              }}
              onBlur={() => {
                if (!query) setSearching(false);
              }}
            />
          </label>
        ) : (
          <IconButton
            icon="search"
            size="sm"
            label="Search variables (/)"
            onClick={() => {
              setSearching(true);
                    }}
          />
        )}
      </div>
    </div>
  );
}
