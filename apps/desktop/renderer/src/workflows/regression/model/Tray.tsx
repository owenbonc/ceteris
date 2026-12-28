// The tray under the equation (5.5): the dataset's variables not in it, in folding sections by type under a search pill,
// with the small plus that builds a new variable. Enter on a variable adds it; "/" opens search and Enter there adds
// the top match drawn; a click or a 2-second hover opens its details card. Its variables are one Tab stop (section 10).
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { Dataset, VariableRef } from '@ceteris/contracts';
import { refOf } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type KeyboardEvent, type PointerEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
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

/** The chip an arrow, Home or End goes to: along the reading order, or the nearest in the row drawn above or below. */
function chipAt(key: string, chips: HTMLElement[], from: HTMLElement): HTMLElement | undefined {
  const at = chips.indexOf(from);
  if (key === 'Home') return chips[0];
  if (key === 'End') return chips.at(-1);
  if (key === 'ArrowLeft') return chips[at - 1];
  if (key === 'ArrowRight') return chips[at + 1];
  const { left, right, top, bottom } = from.getBoundingClientRect();
  const down = key === 'ArrowDown';
  const boxes = chips.map((chip) => ({ chip, box: chip.getBoundingClientRect() })).filter(({ box }) => (down ? box.top >= bottom : box.bottom <= top));
  // In reading order the next row starts with the first chip below, and the row before ends with the last one above.
  const edge = (down ? boxes[0] : boxes.at(-1))?.box;
  const row = boxes.filter(({ box }) => edge && box.top < edge.bottom && box.bottom > edge.top);
  const middle = (left + right) / 2;
  const away = ({ box }: (typeof boxes)[number]) => Math.max(0, box.left - middle, middle - box.right);
  return row.sort((a, b) => away(a) - away(b))[0]?.chip;
}
const MOVES = ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'];

type ChipProps = { item: TrayItem; among: string[]; target: string; refused: boolean; tabStop: boolean; onFocus: () => void; onBlur: (event: FocusEvent) => void; onAdd: (item: TrayItem) => void; details: DetailsHandlers };

function TrayChip({ item, among, target, refused, tabStop, onFocus, onBlur, onAdd, details }: ChipProps) {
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
      tabIndex={tabStop ? 0 : -1}
      onFocus={onFocus}
      onBlur={onBlur}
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
        // Focus goes on to the next variable, which a key held down would add too.
        if (!e.repeat) onAdd(item);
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

/** refused: the names of its variables just refused as instruments, which the head marks and names while they are folded away. */
function SectionRow({ label, count, open, refused, onFold, children }: { label: string; count: number; open: boolean; refused: string[]; onFold: () => void; children: ReactNode }) {
  const marked = open || refused.length === 0 ? undefined : isolated(`Refused as an instrument: ${refused.join(', ')}`, refused);
  return (
    <div className="tray-sec" role="group" aria-label={label}>
      <button type="button" className={cx('tray-head', marked && 'tray-head-refused')} aria-label={marked && `${label} ${String(count)}. ${marked}`} title={marked} aria-expanded={open} onClick={onFold}>
        <Icon name={open ? 'chevd' : 'chev'} small />
        <span>{label}</span>
        <span className="muted tn">{count}</span>
        {marked && <Icon name="alert" small />}
      </button>
      {open && <div className="tray-items">{children}</div>}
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
  const place = usePlaceKey();
  const [query, setQuery] = useState('');
  const [kept, setKept] = useDraft<Section[]>(place, 'tray:folded', []);
  // A search opens every section with a match, and what is folded meanwhile lasts until it changes (5.5).
  const [foldedInSearch, setFoldedInSearch] = useState<Section[]>([]);
  // The key, and whether it still has focus.
  const [lastFocused, setLastFocused] = useDraft<string | null>(place, 'tray:last', null);
  const focused = useRef(false);
  const secs = useRef<HTMLDivElement>(null);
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
  const [folded, setFolded] = needle ? [foldedInSearch, setFoldedInSearch] : [kept, setKept];
  const searchFor = (text: string) => {
    setQuery(text);
    setFoldedInSearch([]);
    // The top match is the first one drawn, so it has to be in view.
    if (secs.current) secs.current.scrollTop = 0;
  };
  const shown = needle ? items.filter((item) => item.name.toLowerCase().includes(needle)) : items;
  const sections = SECTIONS.map((s) => ({
    ...s,
    items: shown.filter((item) => item.section === s.section),
  })).filter((s) => s.items.length > 0 || (s.section === 'built' && !needle));

  const isRefused = (item: TrayItem) => item.terms.some((t) => refused.includes(t));

  const chips = () => [...(secs.current?.querySelectorAll<HTMLElement>('.var') ?? [])];
  const drawn = sections.filter((s) => !folded.includes(s.section)).flatMap((s) => s.items.map((item) => item.key));
  const tabStop = lastFocused !== null && drawn.includes(lastFocused) ? lastFocused : drawn[0];
  const reading = SECTIONS.flatMap((s) => items.filter((item) => item.section === s.section).map((item) => item.key));
  const before = useRef(reading);
  useLayoutEffect(() => {
    const was = before.current;
    before.current = reading;
    if (lastFocused === null || reading.includes(lastFocused)) return;
    const at = was.indexOf(lastFocused);
    const next = [...was.slice(at + 1), ...was.slice(0, at).reverse()].find((key) => drawn.includes(key));
    setLastFocused(next ?? null);
    if (focused.current) (next === undefined ? search.current : chips()[drawn.indexOf(next)])?.focus();
  });

  return (
    <div ref={setNodeRef} className={cx('tray', isOver && 'tray-over')} role="group" aria-label="Variables not in the equation">
      <div
        ref={secs}
        className="tray-secs"
        onKeyDown={(e) => {
          const from = e.target;
          if (!(from instanceof HTMLElement) || !from.matches('.var') || !MOVES.includes(e.key) || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
          e.preventDefault();
          chipAt(e.key, chips(), from)?.focus();
        }}
      >
        {sections.map((s) => (
          <SectionRow
            key={s.section}
            label={s.label}
            count={s.items.length}
            open={!folded.includes(s.section)}
            refused={s.items.filter(isRefused).map((item) => item.name)}
            onFold={() => {
              setFolded((now) => (now.includes(s.section) ? now.filter((f) => f !== s.section) : [...now, s.section]));
            }}
          >
            {s.items.map((item) => (
              <TrayChip
                key={item.key}
                item={item}
                among={names}
                target={target}
                refused={isRefused(item)}
                tabStop={item.key === tabStop}
                onFocus={() => {
                  focused.current = true;
                  setLastFocused(item.key);
                }}
                onBlur={(e) => {
                  // Another window taking the keyboard leaves the focus here.
                  focused.current = document.activeElement === e.currentTarget;
                }}
                onAdd={onAdd}
                details={details}
              />
            ))}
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
            searchFor(e.target.value);
          }}
          onKeyDown={(e) => {
            // Enter and Escape then belong to the input method.
            if (e.nativeEvent.isComposing) return;
            if (e.key === 'Enter') {
              e.preventDefault();
              const top = items.find((item) => item.key === drawn[0]);
              // The key that took the tray's last variable can still be down as focus comes here, or be pressed again.
              if (top && needle && !e.repeat) {
                onAdd(top);
                searchFor('');
              }
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              flushSync(() => {
                searchFor('');
              });
              secs.current?.querySelector<HTMLElement>('.var[tabindex="0"]')?.focus();
            }
          }}
        />
      </label>
    </div>
  );
}
