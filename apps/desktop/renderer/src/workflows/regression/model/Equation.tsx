// The equation (5.5): outcome = variable of interest + …, always on one line. Terms reorder and leave by dragging, or
// from the keyboard with Alt and the arrows and Delete; when they don't fit they fold into group chips, then "+N more",
// and the variable of interest and terms built from it never fold.
import { useDraggable, useDroppable } from '@dnd-kit/core';
import type { TermRecipe, VariableRef } from '@ceteris/contracts';
import { Fragment, useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { cx } from '../../../ui/buttons';
import { Icon } from '../../../ui/icons';
import { Cut } from '../../../ui/name';
import { PERIODS, fold, groupsOf, type Fold, type Group } from './line';
import type { PeriodSet } from './panel';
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
  /** The panel's period dummies, which fold as one group (P2.2). */
  periods: PeriodSet | null;
  /** The terms the estimator refused, which carry a warning mark, as does a group one is folded into. */
  refused: ReadonlySet<string>;
  /** What refused them, as their names go on: "refused by fixed effects". */
  refusedBy: string;
  onRemove: (term: string) => void;
  /** Where a dragged variable would land, as a place in terms; null when nothing is dragged over the line. */
  slot: number | null;
  onStep: (term: string, step: -1 | 1) => void;
  details: DetailsHandlers;
};

function TermChip({ term, focus, names, props }: { term: string; focus: boolean; names: string[]; props: EquationProps }) {
  const drag = useDraggable({
    id: `eq:${term}`,
    data: { term },
    disabled: focus,
  });
  const drop = useDroppable({ id: `eq:${term}`, data: { term } });
  const ref = props.refOf(term);
  const refused = props.refused.has(term);
  return (
    <button
      ref={(node) => {
        drag.setNodeRef(node);
        drop.setNodeRef(node);
      }}
      type="button"
      className={cx('chip chip-button term', focus && 'term-focus', refused && 'term-refused', drag.isDragging && 'var-lifted')}
      aria-label={`${term}${refused ? `, ${props.refusedBy}` : ''}${focus ? ', the variable of interest' : '. Delete removes it; Alt and the arrow keys move it'}`}
      title={term}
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
      <Cut className="nm" name={term} among={names} />
      {refused && <Icon name="alert" small />}
    </button>
  );
}

/** The dashed place a dragged variable will land in (5.5). */
const Slot = () => (
  <span className="eq-item" aria-hidden="true">
    <Plus />
    <span className="eq-slot" />
  </span>
);

const Plus = () => (
  <span className="eq-op" aria-hidden="true">
    +
  </span>
);

function GroupChip({ group, names, open, refused, refusedBy, onToggle, count }: { group: Group; names: string[]; open: boolean; refused: number; refusedBy: string; onToggle: () => void; count?: number }) {
  return (
    <button type="button" className={cx('chip chip-button chip-choice eq-group', refused > 0 && 'term-refused')} data-checked={open || undefined} aria-label={refused > 0 ? `${group.label}, ${String(group.terms.length)} terms, ${String(refused)} ${refusedBy}` : undefined} aria-expanded={open} title={group.label} onClick={onToggle}>
      <Cut className="nm" name={group.label} among={names} />
      {count !== undefined && <span className="muted tn">{count}</span>}
      {refused > 0 && <Icon name="alert" small />}
      <Icon name={open ? 'chevu' : 'chevd'} small />
    </button>
  );
}

export function Equation(props: EquationProps) {
  const { outcome, terms, recipes, focusTerms } = props;
  const { pinned, groups } = groupsOf(terms, recipes, focusTerms, props.periods);
  const names = [outcome, ...terms];
  const labels = [outcome, ...pinned, ...groups.map((g) => g.label)];
  const flat = terms.filter((t) => !focusTerms.has(t));
  // A panel's period dummies stay one group though every term fits (P2.2), where the first of them stands.
  const periodGroup = groups.find((g) => g.id === PERIODS);
  const flatItems = flat.flatMap((term): (string | Group)[] => (periodGroup?.terms.includes(term) ? (term === periodGroup.terms[0] ? [periodGroup] : []) : [term]));
  const [layout, setLayout] = useState<Fold>({ kind: 'flat', scale: 1 });
  const [open, setOpen] = useState<string[]>([]);
  const line = useRef<HTMLDivElement>(null);
  const measure = useRef<HTMLDivElement>(null);
  const { setNodeRef } = useDroppable({ id: 'eq-line' });

  // The measuring copy holds every chip the line could show; its widths decide the least folding that fits.
  useLayoutEffect(() => {
    const box = line.current;
    const copy = measure.current;
    if (!box || !copy) return;
    // 1% over, since a chip's border keeps its width as the text steps down: a line a pixel too long cuts its short names.
    const widths = (selector: string) => [...copy.querySelectorAll<HTMLElement>(selector)].map((el) => el.offsetWidth * 1.01);
    // The text steps down from the headline size to the body size before anything folds (5.5).
    const root = getComputedStyle(document.documentElement);
    const shrink = parseFloat(root.getPropertyValue('--text-md')) / parseFloat(root.getPropertyValue('--text-headline')) || 1;
    const decide = () => {
      const [fixed = 0] = widths('[data-m="fixed"]');
      const [more = 0] = widths('[data-m="more"]');
      setLayout(fold(box.clientWidth, fixed, widths('[data-m="flat"]'), widths('[data-m="group"]'), more, shrink));
    };
    decide();
    const observer = new ResizeObserver(decide);
    observer.observe(box);
    return () => {
      observer.disconnect();
    };
    // A mark widens the chip it is on.
  }, [terms.join('\u0000'), outcome, [...props.refused].join('\u0000'), groups.length, periodGroup?.terms.length]);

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
  const openGroups = layout.kind === 'flat' ? groups.filter((g) => g === periodGroup && open.includes(g.id)) : [...shownGroups.filter((g) => open.includes(g.id)), ...(more && open.includes('more') ? folded : [])];
  const refusedIn = (group: Group) => group.terms.filter((t) => props.refused.has(t)).length;
  const chip = (term: string) => <TermChip key={term} term={term} focus={term === props.focus} names={names} props={props} />;
  const groupChip = (group: Group) => (
    <GroupChip
      group={group}
      names={labels}
      open={open.includes(group.id)}
      refused={refusedIn(group)}
      refusedBy={props.refusedBy}
      count={group === more ? undefined : group.terms.length}
      onToggle={() => {
        toggle(group.id);
      }}
    />
  );
  const groupMeasure = (group: Group) => (
    <span className="chip eq-group">
      <Cut className="nm" name={group.label} among={labels} />
      <span className="tn">{group.terms.length}</span>
      {refusedIn(group) > 0 && <Icon name="alert" small />}
      <Icon name="chevd" small />
    </span>
  );

  const head = (
    <>
      <span className="chip term term-outcome" title={outcome}>
        <Cut className="nm" name={outcome} among={names} />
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
        className="eq"
        style={{ fontSize: `calc(var(--text-headline) * ${String(layout.scale)})` }}
        role="list"
        aria-label="Equation. Drop a variable here to add it"
      >
        <span role="listitem" className="eq-item">
          {head}
        </span>
        {pinned.map((term, i) => (
          <Fragment key={term}>
            {props.slot === i && i > 0 && <Slot />}
            <span role="listitem" className="eq-item">
              {i > 0 && <Plus />}
              {chip(term)}
            </span>
          </Fragment>
        ))}
        {layout.kind === 'flat'
          ? flatItems.map((item) => {
              const first = typeof item === 'string' ? item : item.terms[0] ?? '';
              return (
                <Fragment key={first}>
                  {props.slot === pinned.length + flat.indexOf(first) && <Slot />}
                  <span role="listitem" className="eq-item">
                    <Plus />
                    {typeof item === 'string' ? chip(item) : groupChip(item)}
                  </span>
                </Fragment>
              );
            })
          : [...shownGroups, ...(more ? [more] : [])].map((group) => (
              <span key={group.id} role="listitem" className="eq-item">
                <Plus />
                {groupChip(group)}
              </span>
            ))}
        {props.slot !== null && (layout.kind === 'grouped' || props.slot >= terms.length) && <Slot />}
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
                  {props.refused.has(term) && <Icon name="alert" small />}
                  <Cut className="nm" name={term} among={names} />
                </span>
              </span>
            ))}
          </span>
          {flatItems.map((item) => (
            <span key={typeof item === 'string' ? item : item.id} data-m="flat" className="eq-item">
              <Plus />
              {typeof item === 'string' ? (
                <span className="chip term">
                  <Cut className="nm" name={item} among={names} />
                  {props.refused.has(item) && <Icon name="alert" small />}
                </span>
              ) : (
                groupMeasure(item)
              )}
            </span>
          ))}
          {groups.map((group) => (
            <span key={group.id} data-m="group" className="eq-item">
              <Plus />
              {groupMeasure(group)}
            </span>
          ))}
          <span data-m="more" className="eq-item">
            <Plus />
            <span className="chip eq-group">
              {props.refused.size > 0 && <Icon name="alert" small />}
              <span className="nm">+{String(groups.length)} more</span>
              <Icon name="chevd" small />
            </span>
          </span>
        </div>
      </div>
    </div>
  );
}
