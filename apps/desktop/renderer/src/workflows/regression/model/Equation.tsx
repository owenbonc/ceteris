// The equation (5.5): outcome = variable of interest + …, always on one line. Terms reorder and leave by dragging, or
// from the keyboard with Alt and the arrows and Delete; when they don't fit they fold into group chips, then "+N more",
// and the variable of interest and terms built from it never fold.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { TermRecipe, VariableRef } from '@ceteris/contracts';
import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cx } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import { fold, groupsOf, type Fold, type Group } from './line';
import type { DetailsHandlers } from './Tray';

export type EquationProps = {
  outcome: string;
  focus: string;
  /** The regressors in order, the variable of interest among them. */
  terms: string[];
  recipes: TermRecipe[];
  /** The variable of interest and every term built from it. */
  focusTerms: ReadonlySet<string>;
  refOf: (name: string) => VariableRef | null;
  onRemove: (term: string) => void;
  onStep: (term: string, step: -1 | 1) => void;
  details: DetailsHandlers;
};

function TermChip({ term, focus, props }: { term: string; focus: boolean; props: EquationProps }) {
  const drag = useDraggable({
    id: `eq:${term}`,
    data: { term },
    disabled: focus,
  });
  const drop = useDroppable({ id: `eq:${term}`, data: { term } });
  const ref = props.refOf(term);
  return (
    <button
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      type="button"
      className={cx('chip chip-button term', focus && 'term-focus', drag.isDragging && 'var-lifted', drop.isOver && !drag.isDragging && 'term-over')}
      aria-label={focus ? `${term}, the variable of interest` : `${term}. Delete removes it; Alt and the arrow keys move it`}
      title={term}
      onPointerDown={drag.listeners?.onPointerDown as ((event: PointerEvent) => void) | undefined}
      onClick={(e) => {
        if (ref) props.details.open(ref, e.currentTarget);
      }}
      onPointerEnter={(e) => {
        if (ref) props.details.hover(ref, e.currentTarget);
      }}
      onPointerLeave={props.details.leave}
      onKeyDown={(e: KeyboardEvent<HTMLButtonElement>) => {
        if (focus) return;
        if (e.key === 'Delete' || e.key === 'Backspace') {
          e.preventDefault();
          // Focus goes to the next term, else the one before, else the tray, so the keyboard carries on from here.
          const chips = [...(e.currentTarget.closest('.eq-wrap')?.querySelectorAll<HTMLElement>('button.term') ?? [])];
          const at = chips.indexOf(e.currentTarget);
          (chips[at + 1] ?? chips[at - 1] ?? document.querySelector<HTMLElement>('.tray button'))?.focus();
          props.onRemove(term);
        } else if (e.altKey && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) {
          e.preventDefault();
          props.onStep(term, e.key === 'ArrowLeft' ? -1 : 1);
          // The chip keeps focus as it moves, so the next Alt+arrow carries on.
          const button = e.currentTarget;
          requestAnimationFrame(() => {
            button.focus();
          });
        }
      }}
    >
      <span className="nm">{term}</span>
    </button>
  );
}

const Plus = () => (
  <span className="eq-op" aria-hidden="true">
    +
  </span>
);

function GroupChip({ group, open, onToggle, count }: { group: Group; open: boolean; onToggle: () => void; count?: number }) {
  return (
    <button type="button" className={cx('chip chip-button eq-group', open && 'chip-on')} aria-expanded={open} onClick={onToggle}>
      <span className="nm">{group.label}</span>
      <span className="muted tn">{count ?? group.terms.length}</span>
      <Icon name={open ? 'chevu' : 'chevd'} small />
    </button>
  );
}

export function Equation(props: EquationProps) {
  const { outcome, terms, recipes, focusTerms } = props;
  const { pinned, groups } = groupsOf(terms, recipes, focusTerms);
  const flat = terms.filter((t) => !focusTerms.has(t));
  const [layout, setLayout] = useState<Fold>({ kind: 'flat' });
  const [open, setOpen] = useState<string[]>([]);
  const line = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const { setNodeRef, isOver } = useDroppable({ id: 'eq-line' });

  // The measuring copy holds every chip the line could show; its widths decide the least folding that fits.
  useLayoutEffect(() => {
    const box = line.current;
    const copy = measure.current;
    if (!box || !copy) return;
    const widths = (selector: string) => [...copy.querySelectorAll<HTMLElement>(selector)].map((el) => el.offsetWidth);
    const decide = () => {
      const [fixed = 0] = widths('[data-m="fixed"]');
      const [more = 0] = widths('[data-m="more"]');
      setLayout(fold(box.clientWidth, fixed, widths('[data-m="flat"]'), widths('[data-m="group"]'), more));
    };
    decide();
    const observer = new ResizeObserver(decide);
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
  }, [terms.join('\u0000'), outcome]);

  const shownGroups = layout.kind === 'grouped' ? groups.slice(0, layout.shown) : [];
  const folded = layout.kind === 'grouped' ? groups.slice(layout.shown) : [];
  const more: Group | null =
    folded.length > 0
      ? {
          id: 'more',
          label: `+${String(folded.length)} more`,
          terms: folded.flatMap((g) => g.terms),
        }
      : null;
  const toggle = (id: string) => {
    setOpen(open.includes(id) ? open.filter((x) => x !== id) : [...open, id]);
  };
  const openGroups = layout.kind === 'grouped' ? [...shownGroups.filter((g) => open.includes(g.id)), ...(more && open.includes('more') ? folded : [])] : [];
  const chip = (term: string) => <TermChip key={term} term={term} focus={term === props.focus} props={props} />;

  const head = (
    <>
      <span className="chip term term-outcome" title={outcome}>
        <span className="nm">{outcome}</span>
      </span>
      <span className="eq-op" aria-hidden="true">
        =
      </span>
    </>
  );

  return (
    <div className="eq-wrap">
      <div
        ref={(node) => {
          line.current = node;
          setNodeRef(node);
        }}
        className={cx('eq', isOver && 'eq-over')}
        role="list"
        aria-label="Equation. Drop a variable here to add it"
      >
        <span role="listitem" className="eq-item">
          {head}
        </span>
        {pinned.map((term, i) => (
          <span key={term} role="listitem" className="eq-item">
            {i > 0 && <Plus />}
            {chip(term)}
          </span>
        ))}
        {layout.kind === 'flat'
          ? flat.map((term) => (
              <span key={term} role="listitem" className="eq-item">
                <Plus />
                {chip(term)}
              </span>
            ))
          : [...shownGroups, ...(more ? [more] : [])].map((group) => (
              <span key={group.id} role="listitem" className="eq-item">
                <Plus />
                <GroupChip
                  group={group}
                  open={open.includes(group.id)}
                  count={group.id === 'more' ? folded.length : undefined}
                  onToggle={() => {
                    toggle(group.id);
                  }}
                />
              </span>
            ))}
      </div>
      {openGroups.length > 0 && (
        <div className="eq-panel" role="group" aria-label="Terms in the open groups">
          {openGroups.map((group) => (
            <span key={group.id} className="eq-panel-group">
              <span className="eq-panel-label small muted">{group.label}</span>
              {group.terms.map(chip)}
            </span>
          ))}
        </div>
      )}
      <div className="eq-measure-box" aria-hidden="true">
        <div ref={measure} className="eq eq-measure">
          <span data-m="fixed" className="eq-run">
            {head}
            {pinned.map((term, i) => (
              <span key={term} className="eq-item">
                {i > 0 && <Plus />}
                <span className="chip term">
                  <span className="nm">{term}</span>
                </span>
              </span>
            ))}
          </span>
          {flat.map((term) => (
            <span key={term} data-m="flat" className="eq-item">
              <Plus />
              <span className="chip term">
                <span className="nm">{term}</span>
              </span>
            </span>
          ))}
          {groups.map((group) => (
            <span key={group.id} data-m="group" className="eq-item">
              <Plus />
              <span className="chip eq-group">
                <span className="nm">{group.label}</span>
                <span className="tn">{group.terms.length}</span>
                <Icon name="chevd" small />
              </span>
            </span>
          ))}
          <span data-m="more" className="eq-item">
            <Plus />
            <span className="chip eq-group">
              <span className="nm">+{String(groups.length)} more</span>
              <Icon name="chevd" small />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
