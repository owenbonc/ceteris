// The variable details card (5.5): opened beside a variable after 2 seconds of hover, or at once on a click or from
// the keyboard, never by a press that may be a drag; it stays while the pointer is on it or once clicked into, and
// Escape closes it. Summary statistics come from the engine's summarize; nothing from a run is shown here (rule 5).
import type { ColumnSummary, Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';
import { Popover } from '@base-ui/react/popover';
import { panelNow, recipeFixed, renameTerm, sameRef, usedBy } from '@ceteris/project';
import { useCallback, useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { actions, plainMessage, useSession } from '../../../../state';
import { Button, IconButton } from '../../../../ui/buttons';
import { Chip, Notice, Skeleton } from '../../../../ui/card';
import { attempt } from '../../../../ui/failure';
import { columnFormats, formatCount, formatFull, formatValue } from '../../../../ui/format';
import { InfoLink } from '../../../../ui/help';
import { ExpandView } from '../../../../ui/overlays';
import { BuildForm } from './BuildForm';
import { Name } from '../../../../ui/name';
import { summaryOf } from './frame';
import { nameProblem, recipeText, takenNames, variableHint, variablesOf, type Variable } from './recipes';

export type VariableDetailsProps = {
  dataset: string;
  variable: VariableRef;
  /** The tray or equation element the card sits beside. */
  anchor: Element | null;
  onClose: () => void;
  /** Whether Model's equation, saved or not, holds it: deleting it or changing its recipe takes it out. */
  inEquation?: boolean;
  /** What Model adds at the card's end: instruments for one of the equation's regressors (P2.3). */
  children?: ReactNode;
};

/** How long the pointer must rest on a variable before its card opens, and may wander off before it closes. */
const OPEN_DELAY = 2000;
const CLOSE_DELAY = 250;

/**
 * What a variable's trigger needs: open after a 2-second hover, at once on a click (the keyboard's Enter and Space
 * click too); a press cancels a pending hover and no hover opens while a button is down, wherever it was pressed,
 * since a press may be a drag. While a card is open, resting on another variable swaps to it at once. The card it
 * opens closes itself when the pointer leaves both, unless clicked into. trigger gives a plain element its handlers;
 * open, hover, press and leave serve triggers that handle their own events.
 */
export function useVariableDetails() {
  const [shown, setShown] = useState<{ variable: VariableRef; anchor: Element } | null>(null);
  const timer = useRef<number>(undefined);
  useEffect(() => () => { window.clearTimeout(timer.current); }, []);
  const close = useCallback(() => {
    window.clearTimeout(timer.current);
    setShown(null);
  }, []);
  const open = (variable: VariableRef, anchor: Element) => {
    window.clearTimeout(timer.current);
    setShown({ variable, anchor });
  };
  const hover = (variable: VariableRef, event: React.PointerEvent) => {
    window.clearTimeout(timer.current);
    if (event.buttons !== 0) return;
    const anchor = event.currentTarget;
    timer.current = window.setTimeout(() => { setShown({ variable, anchor }); }, shown ? 0 : OPEN_DELAY);
  };
  const leave = () => { window.clearTimeout(timer.current); };
  const trigger = (variable: VariableRef) => ({
    onPointerEnter(event: React.PointerEvent) {
      if (event.pointerType === 'mouse') hover(variable, event);
    },
    onPointerLeave: leave,
    onPointerDown: leave,
    onClick(event: React.MouseEvent) {
      open(variable, event.currentTarget);
    },
  });
  return { shown, open, hover, press: leave, leave, close, trigger };
}

const withoutNote = ({ note: _note, ...recipe }: TermRecipe): TermRecipe => recipe;

export function VariableDetails({ dataset: hash, variable, anchor, onClose, inEquation = false, children }: VariableDetailsProps): React.ReactNode {
  const session = useSession();
  const dataset = session?.project.datasets.find((d) => d.meta.hash === hash);
  const found = dataset && variablesOf(dataset).find((v) => sameRef(v.ref, variable));
  const pinned = useRef(false);
  const leave = useRef<number>(undefined);
  const card = useRef<HTMLDivElement>(null);

  // Stays while the pointer is on the card or its variable, or once clicked into; otherwise leaving closes it.
  useEffect(() => {
    const stay = () => { window.clearTimeout(leave.current); };
    const go = (event: Event) => {
      const next = (event as PointerEvent).relatedTarget as Node | null;
      if (pinned.current || (next && (card.current?.contains(next) || anchor?.contains(next)))) return;
      window.clearTimeout(leave.current);
      leave.current = window.setTimeout(onClose, CLOSE_DELAY);
    };
    anchor?.addEventListener('pointerenter', stay);
    anchor?.addEventListener('pointerleave', go);
    return () => {
      window.clearTimeout(leave.current);
      anchor?.removeEventListener('pointerenter', stay);
      anchor?.removeEventListener('pointerleave', go);
    };
  }, [anchor, onClose]);

  if (!session || !dataset || !found) return null;
  const focusIn = anchor?.contains(document.activeElement) ?? false;
  return (
    <Popover.Root
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      <Popover.Portal>
        <Popover.Positioner anchor={anchor} side="right" align="start" sideOffset={8} collisionPadding={12} className="vcard-positioner">
          <Popover.Popup
            ref={card}
            className="vcard"
            aria-label={`${found.name}, details`}
            initialFocus={focusIn}
            // A variable that has left the tray meanwhile leaves the focus to the tray's Tab stop.
            finalFocus={() => (anchor instanceof HTMLElement && anchor.isConnected ? anchor : (document.querySelector<HTMLElement>('.tray .var[tabindex="0"]') ?? true))}
            onPointerDown={() => { pinned.current = true; }}
            onFocus={() => { pinned.current = true; }}
            onPointerEnter={() => { window.clearTimeout(leave.current); }}
            onPointerLeave={(event) => {
              const next = event.relatedTarget as Node | null;
              if (pinned.current || (next instanceof Node && anchor?.contains(next))) return;
              leave.current = window.setTimeout(onClose, CLOSE_DELAY);
            }}
          >
            <Details key={JSON.stringify(variable)} dataset={dataset} variable={found} inEquation={inEquation} onClose={onClose}>
              {children}
            </Details>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function Details({ dataset, variable, inEquation, onClose, children }: { dataset: Dataset; variable: Variable; inEquation: boolean; onClose: () => void; children: ReactNode }) {
  const session = useSession();
  const [name, setName] = useState(variable.name);
  const [description, setDescription] = useState(variable.description ?? '');
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const summary = useSummary(dataset, variable);
  const unit = panelNow(dataset)?.unit;
  if (!session) return null;
  const { project } = session;
  const hash = dataset.meta.hash;
  const recipe = variable.recipe;
  const renaming = name !== variable.name;
  const problem = renaming ? nameProblem(name, takenNames(dataset, [variable.name])) : null;
  const used = recipe ? usedBy(project, hash, recipe.id) : null;
  const fixed = recipe ? recipeFixed(project, hash, recipe.id) : null;

  const act = (action: () => Promise<void>) => {
    setFailure(null);
    action().catch((error: unknown) => { setFailure(plainMessage(error)); });
  };

  const rename = () => {
    const { ref } = variable;
    return 'term' in ref ? actions.changeTerms(hash, (terms) => renameTerm(terms, ref, name)) : actions.renameColumn(hash, ref.column, name);
  };

  function describe(text: string) {
    if (text.trim() === (variable.description ?? '')) return;
    if ('column' in variable.ref) {
      attempt(actions.describeColumn(hash, variable.ref.column, text));
      return;
    }
    const id = variable.ref.term;
    const note = text.trim();
    attempt(
      actions.changeTerms(hash, (terms) => terms.map((r): TermRecipe => (r.id !== id ? r : note ? { ...r, note } : withoutNote(r)))),
    );
  }

  const numbers = summary && summary !== 'loading' && summary.kind === 'numeric' ? summary : null;
  return (
    <div className="vcard-body">
      <div className="vcard-head">
        <Chip size="xs">{variable.kind}</Chip>
        <span className="vcard-end">
          {numbers && <IconButton icon="expand" size="sm" label={`Expand ${variable.name}`} onClick={() => { setExpanded(true); }} />}
          <IconButton icon="x" size="sm" label="Close" onClick={onClose} />
        </span>
      </div>
      <label className="field">
        <span className="field-label">Name</span>
        <input
          className="field-input vcard-name"
          value={name}
          spellCheck={false}
          autoComplete="off"
          aria-label={`Name of ${variable.name}. Type a new name to rename it`}
          aria-invalid={problem ? true : undefined}
          onChange={(event) => { setName(event.target.value.trim()); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing && renaming && !problem) act(rename);
          }}
        />
      </label>
      {renaming && (
        <div className="stack vcard-rename">
          {problem ? (
            <span className="field-error" role="status">
              {problem}
            </span>
          ) : (
            <span className="small" role="status">
              {'term' in variable.ref ? (
                'Changes its label everywhere it appears. Its recipe stays.'
              ) : (
                <>
                  Adds a Rename block to Clean: {variable.name} → <b>{name}</b>
                </>
              )}
            </span>
          )}
          <div className="vcard-actions">
            <Button onClick={() => { setName(variable.name); }}>Cancel</Button>
            {!problem && (
              <Button variant="primary" onClick={() => { act(rename); }}>
                Rename
              </Button>
            )}
          </div>
        </div>
      )}
      <label className="field">
        <span className="field-label">Description</span>
        <input
          className="field-input"
          value={description}
          placeholder="Add a description"
          aria-label={`Description of ${variable.name}`}
          onChange={(event) => { setDescription(event.target.value); }}
          onBlur={(event: FocusEvent<HTMLInputElement>) => { describe(event.target.value); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) describe(event.currentTarget.value);
          }}
        />
      </label>
      {recipe && (
        <div className="field">
          <span className="field-label">Recipe</span>
          {editing ? (
            <>
              <BuildForm
                project={project}
                dataset={dataset}
                kind={recipe.kind}
                editing={{ recipe, goes: !used }}
                submitLabel="Save"
                submitIcon="check"
                onLevels={() => { setEditing(false); }}
                onSubmit={async (changed) => {
                  await actions.changeRecipe(hash, recipe.id, changed);
                  onClose();
                }}
              />
              <span className="small muted">
                {used ? `Saved as a new recipe beside ${variable.name}, which stays: ${used}` : 'Saved as a new recipe: earlier runs keep theirs.'}
                {!used && inEquation && ` ${variable.name} leaves the equation.`} <InfoLink entry="kept" />
              </span>
              <div className="vcard-actions">
                <Button onClick={() => { setEditing(false); }}>Cancel</Button>
              </div>
            </>
          ) : (
            <div className="vcard-recipe">
              <span>{variableHint({ ...variable, description: undefined }) ?? recipeText(recipe)}</span>
              {!fixed && <IconButton icon="pen" size="sm" label="Change the recipe" onClick={() => { setEditing(true); }} />}
            </div>
          )}
          {fixed && <span className="small muted">{fixed}</span>}
        </div>
      )}
      <Stats summary={summary} />
      {unit !== undefined && unit !== variable.name && summary !== 'loading' && summary?.unitConstant && (
        <p className="small">
          Never changes within <Name>{unit}</Name>, so fixed effects can’t estimate it
        </p>
      )}
      {recipe && used && !editing && !fixed && <p className="vcard-actions vcard-apart small muted">Can’t be deleted: {used}</p>}
      {recipe && !used && !editing && (
        <div className="vcard-actions vcard-apart">
          <Button
            variant="quiet"
            icon="trash"
            onClick={() => {
              act(() => actions.changeTerms(hash, (terms) => terms.filter((r) => r.id !== recipe.id)).then(onClose));
            }}
          >
            Delete
          </Button>
          {inEquation && <span className="small muted">It leaves the equation too.</span>}
        </div>
      )}
      {failure && <Notice>{failure}</Notice>}
      {children}
      {numbers && (
        <ExpandView open={expanded} onOpenChange={setExpanded} title={variable.name}>
          <dl className="vstats vstats-full tn">
            <Stat label="Missing">{formatCount(numbers.missing)}</Stat>
            <Stat label="Mean">{numbers.mean === null ? '–' : columnFormats(numbers, formatFull).mean(numbers.mean)}</Stat>
            <Stat label="SD">{numbers.sd === null ? '–' : formatFull(numbers.sd)}</Stat>
          </dl>
        </ExpandView>
      )}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function Stats({ summary }: { summary: ColumnSummary | 'loading' | null }) {
  if (summary === 'loading') {
    return (
      <div className="vstats" aria-busy="true">
        <Skeleton width="100%" height={32} />
      </div>
    );
  }
  if (!summary) return null;
  if (summary.kind === 'categorical') {
    return (
      <>
        <div className="field">
          <span className="field-label">Categories ({formatCount(summary.frequencies.length)})</span>
          <span className="vcard-cats">{summary.frequencies.map((f) => String(f.value)).join(', ')}</span>
        </div>
        <dl className="vstats tn">
          <Stat label="Missing">{formatCount(summary.missing)}</Stat>
        </dl>
      </>
    );
  }
  return (
    <dl className="vstats tn">
      <Stat label="Missing">{formatCount(summary.missing)}</Stat>
      {summary.kind === 'numeric' && <Stat label="Mean">{summary.mean === null ? '–' : columnFormats(summary, formatValue).mean(summary.mean)}</Stat>}
      {summary.kind === 'numeric' && <Stat label="SD">{summary.sd === null ? '–' : formatValue(summary.sd)}</Stat>}
    </dl>
  );
}

/** The variable's summary in the dataset's current frame, from the engine; null when it can't be summarised. */
function useSummary(dataset: Dataset, variable: Variable): ColumnSummary | 'loading' | null {
  const [found, setFound] = useState<{ key: string; summary: ColumnSummary | null } | null>(null);
  const kind = variable.kind === 'built' ? (variable.dummy ? 'binary' : 'numeric') : variable.kind;
  const key = JSON.stringify([dataset.meta.hash, dataset.clean, dataset.terms, dataset.panel, variable.name, kind]);
  useEffect(() => {
    let live = true;
    summaryOf(dataset, variable.name, kind).then(
      (summary) => { if (live) setFound({ key, summary: summary ?? null }); },
      () => { if (live) setFound({ key, summary: null }); },
    );
    return () => { live = false; };
    // The key holds everything the summary depends on.
  }, [key]);
  return found?.key === key ? found.summary : 'loading';
}
