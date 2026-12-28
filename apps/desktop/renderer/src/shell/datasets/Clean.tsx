// Clean (5.2): the data health check, each finding with its one-click block, then the pipeline as a flow of blocks from
// the original data to the rows used. Every block turns off, moves (drag or keyboard) and deletes; the original data never
// changes. A change after an estimand's first look says first that the report lists it as a sample change (rule 3).
import type { Cell, CleanBlock, Dataset } from '@ceteris/contracts';
import { columnName, namesOnly } from '@ceteris/project';
import { useEffect, useRef, useState } from 'react';
import { actions, plainMessage, useSession } from '../../state';
import { Button, IconButton, Tip, cx } from '../../ui/buttons';
import { Card, DecisionBar, EmptyState, Skeleton, StepBody } from '../../ui/card';
import { Teach } from '../../ui/explain';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { formatCount, formatValue } from '../../ui/format';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { isEnter } from '../../ui/keys';
import { Menu, MenuItem } from '../../ui/menu';
import { Cut, Line, Name, isolated, plain, type Words } from '../../ui/name';
import { ConfirmDialog } from '../../ui/overlays';
import { leaveDraft, useDraft, usePlaceKey } from '../../ui/place';
import { KIND_NAMES, OP_SIGNS, afterLook, article, blockWords, filtersOutcome, findingKey, findings, isNumberKind, move, parseCell, shown, type BlockEffect, type Finding } from './logic';
import { useAsLoaded, usePipeline, useRequest, type Answer, type Failure } from './requests';
import { TryAgain } from './TryAgain';
import { RowsGrid } from './RowsGrid';
import { datasetLabel } from '../tree';
import './datasets.css';

const newId = () => crypto.randomUUID();

/** A pipeline change: the block to open once it lands, or the block moved from the keyboard, to keep its focus. */
type Pending = { update: (clean: CleanBlock[]) => CleanBlock[]; select?: string; move?: string };
const NO_TERMS: never[] = [];
/** Every name a column has in the pipeline, which a cut one must not read like. */
const namesIn = ({ meta, clean }: Dataset) => [...meta.columns.map((c) => c.name), ...clean.flatMap((b) => (b.kind === 'rename' ? [b.params.to] : []))];

type WithRows = Exclude<Finding, { kind: 'constant' }>;

/** What the editor on the right holds: a block of the pipeline, or a new one not yet added. */
type Editing = { id: string } | { fresh: CleanBlock['kind'] } | null;

export function Clean({ dataset: hash }: { dataset: string }) {
  const session = useSession();
  const dataset = session?.project.datasets.find((d) => d.meta.hash === hash);
  const place = usePlaceKey();
  const [editing, setEditing] = useDraft<Editing>(place, 'editing', null);
  // The open block's settings as edited and not yet applied: they come back with the step (section 10).
  const [draft, setDraft, clearDraft] = useDraft<Draft | null>(place, 'draft', null);
  const edit = (next: Editing) => {
    if (JSON.stringify(next) !== JSON.stringify(editing)) clearDraft();
    setEditing(next);
  };
  // The finding whose rows show on the right while no block is open: null for the first, false for none.
  const [picked, setPicked] = useDraft<string | false | null>(place, 'finding', null);
  // The finding another screen opened, whose button takes the keyboard once.
  const [arriving, , arrived] = useDraft<string | null>(place, 'arriving', null);
  const [pending, setPending] = useState<Pending | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [moved, setMoved] = useState<string | null>(null);
  const loaded = useAsLoaded(dataset?.meta);
  const current = usePipeline(dataset?.meta, dataset?.clean ?? NO_TERMS, NO_TERMS);
  const health = useLatest(hash, useRequest('healthCheck', current.data && dataset ? { key: current.data.key, panel: dataset.panel } : null));
  if (!session || !dataset) return null;
  const { clean } = dataset;
  const looked = afterLook(session.project, session.log, hash);

  const commit = async ({ update, select, move }: Pending) => {
    setError(null);
    try {
      await actions.changeClean(hash, update);
      if (select !== undefined) {
        clearDraft();
        setEditing({ id: select });
      }
      if (move !== undefined) setMoved(move);
    } catch (failure) {
      setError(plainMessage(failure));
    }
  };
  /** Every change goes through here: after a look one that touches rows asks first (rule 3); a Rename touches none. */
  const change = (next: Pending) => {
    if (looked && !namesOnly(dataset, next.update(clean))) setPending(next);
    else void commit(next);
  };

  const selected = editing && 'id' in editing ? clean.findIndex((b) => b.id === editing.id) : -1;
  const effects = current.data?.effects ?? null;
  const found = health.data && findings(health.data, dataset, newId);
  const withRows = found?.filter((f): f is WithRows => f.kind !== 'constant') ?? [];
  const shown = editing === null && picked !== false ? (withRows.find((f) => findingKey(f) === picked) ?? withRows[0]) : undefined;
  return (
    <>
      <StepBody className="cl-step">
        <div className="cl-left">
          <Teach title="Clean. ">
            The health check looks only at whether the data is valid, never at how a column relates to the outcome. Each block works on rows, in order from the
            top, and the original data is never changed: turn a block off to see the data without it.
          </Teach>
          <Health
            dataset={dataset}
            findings={found}
            error={health.error ?? current.error}
            selected={shown && findingKey(shown)}
            arriving={arriving}
            onArrived={arrived}
            onSelect={(finding) => {
              setPicked(findingKey(finding));
              edit(null);
            }}
            onAdd={(block) => { change({ update: (blocks) => [...blocks, block], select: block.id }); }}
          />
          <Card
            className="ds-card cl-pipeline"
            title={
              <>
                Pipeline<span className="sub">applied top to bottom · rows kept after each</span>
              </>
            }
          >
            <Pipeline
              dataset={dataset}
              effects={effects}
              used={current.data?.meta.rows ?? null}
              selected={editing && 'id' in editing ? editing.id : null}
              moved={moved}
              onSelect={(id) => { edit({ id }); }}
              onChange={change}
              onFocused={() => { setMoved(null); }}
              onAdd={(kind) => { edit({ fresh: kind }); }}
            />
            {error && <p className="pad small grid-error" role="alert">{error}</p>}
          </Card>
        </div>
        {shown ? (
          <FindingRows finding={shown} names={namesIn(dataset)} frame={loaded} onClose={() => { setPicked(false); }} />
        ) : (
        <Editor
          key={editing === null ? 'none' : 'id' in editing ? editing.id : `fresh-${editing.fresh}`}
          dataset={dataset}
          index={selected >= 0 ? selected : editing && 'fresh' in editing ? clean.length : -1}
          editing={editing}
          draft={draft}
          onDraft={setDraft}
          effect={selected >= 0 ? (effects?.find((e) => e.block === clean[selected]?.id) ?? null) : null}
          onSave={(block) => {
            change({ update: (blocks) => (blocks.some((b) => b.id === block.id) ? blocks.map((b) => (b.id === block.id ? block : b)) : [...blocks, block]), select: block.id });
          }}
          onClose={() => { edit(null); }}
        />
        )}
      </StepBody>
      <DecisionBar back={<Button onClick={() => { actions.navigate({ screen: 'dataset', dataset: hash, step: 'data' }); }}>Back</Button>}>
        <Button variant="primary" trailingIcon="arrowr" onClick={() => { attempt(actions.reach({ screen: 'dataset', dataset: hash, step: 'summary' })); }}>
          Next: Summary
        </Button>
      </DecisionBar>
      <ConfirmDialog
        open={pending !== null}
        onOpenChange={(open) => { if (!open) setPending(null); }}
        title="This change is a sample change"
        description={
          <>
            An estimand on this dataset has already been looked at, so the report will list this change as a sample change. <InfoLink entry="sample" />
          </>
        }
        confirm="Apply change"
        onConfirm={() => {
          if (pending) void commit(pending);
        }}
      />
    </>
  );
}

/** The dataset's last answer while the next one runs, so the health check doesn't blink at each pipeline change. */
function useLatest<T>(dataset: string, answer: Answer<T>): Answer<T> {
  const last = useRef({ dataset, answer });
  if (answer.data !== null || answer.error !== null || last.current.answer.error !== null || last.current.dataset !== dataset) last.current = { dataset, answer };
  return last.current.answer;
}

function Health({
  dataset,
  findings: found,
  error,
  selected,
  arriving,
  onArrived,
  onSelect,
  onAdd,
}: {
  dataset: Dataset;
  findings: Finding[] | null;
  error: Failure | null;
  selected: string | undefined;
  arriving: string | null;
  onArrived: () => void;
  onSelect: (finding: Finding) => void;
  onAdd: (block: CleanBlock) => void;
}) {
  const names = namesIn(dataset);
  const opened = useRef<HTMLButtonElement>(null);
  const checked = found !== null;
  useEffect(() => {
    if (!checked) return;
    // Unless the user has moved the keyboard since: a step just opened has it on the step itself (section 10).
    if ([document.body, opened.current?.closest('.work')].includes(document.activeElement)) opened.current?.focus();
    onArrived();
  }, [arriving, checked]);
  if (error) return <Card className="ds-card cl-health" title="Data health"><p className="pad grid-error">{error.message} <TryAgain failure={error} /></p></Card>;
  if (!found) {
    return (
      <Card className="ds-card cl-health" title="Data health" aria-busy="true">
        <div className="pad stack">
          <Skeleton width="80%" />
          <Skeleton width="60%" />
        </div>
      </Card>
    );
  }
  if (found.length === 0) {
    return (
      <Card className="ds-card cl-health">
        <p className="cl-allclear">
          <Icon name="check" small />
          <span>
            <b>Data health</b> · 0 missing values · no missing codes · 0 duplicate rows · no constant columns
          </span>
        </p>
      </Card>
    );
  }
  return (
    <Card
      className="ds-card cl-health"
      aria-label="Data health check"
      title={
        <>
          Data health
          <span className="sub">
            {formatCount(found.length)} finding{found.length === 1 ? '' : 's'} · checked on this device
          </span>
        </>
      }
    >
      <ul className="cl-findings">
        {found.map((finding) => {
          const { what, note } = describe(finding, dataset.meta.rows);
          const text = (
            <>
              <b>{what.map((w, i) => (typeof w === 'string' ? w : <Name key={i} among={names}>{w.name}</Name>))}</b> · {note}
            </>
          );
          return (
            <li key={findingKey(finding)} className={cx('cl-finding', findingKey(finding) === selected && 'cl-selected')}>
              <Icon name={finding.kind === 'constant' ? 'info' : finding.handled ? 'check' : 'flag'} small />
              {finding.kind === 'constant' ? (
                <span className="cl-finding-text">{text}</span>
              ) : (
                <button ref={findingKey(finding) === arriving ? opened : undefined} type="button" className="cl-finding-text cl-open" aria-label={`${plain(what)} · ${note}`} aria-current={findingKey(finding) === selected ? 'true' : undefined} onClick={() => { onSelect(finding); }}>
                  {text}
                </button>
              )}
              {finding.kind === 'constant' ? (
                <InfoLink entry="collinear" />
              ) : finding.kind === 'repeats' ? (
                finding.handled && (
                  <span className="small muted cl-added">
                    <Icon name="check" small /> None left
                  </span>
                )
              ) : finding.handled ? (
                <span className="small muted cl-added">
                  <Icon name="check" small /> {KIND_NAMES[finding.block.kind]} added
                </span>
              ) : (
                <Button icon="plus" className="cl-add" onClick={() => { onAdd(finding.block); }}>
                  {KIND_NAMES[finding.block.kind]}
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

/** What was found, and a word on it. */
function describe(finding: Finding, rows: number): { what: Words; note: string } {
  const counted = (thing: string) => ('count' in finding ? `${formatCount(finding.count)} ${thing}${finding.count === 1 ? '' : 's'}` : '');
  switch (finding.kind) {
    case 'missing':
      return { what: [{ name: finding.column }, `: ${counted('missing value')}`], note: `of ${formatCount(rows)} rows` };
    case 'created':
      return { what: [{ name: finding.column }, `: ${counted('value')} made missing`], note: 'by Mark as missing' };
    case 'code':
      return { what: [{ name: finding.column }, `: ${shown(finding.value)} on ${counted('row')}`], note: 'likely a missing code' };
    case 'duplicates':
      return { what: [counted('duplicate row')], note: 'exact repeats' };
    case 'repeats':
      return { what: [`${counted('row')} ${finding.count === 1 ? 'repeats' : 'repeat'} ${article(finding.unit)} `, { name: finding.unit }, ' and ', { name: finding.time }], note: 'one row expected for each' };
    case 'constant':
      return { what: [{ name: finding.column }, ' never varies'], note: 'can’t enter a model' };
  }
}

/** A finding's rows from the data as loaded, the first of them in a grid, so the user can judge it before adding its block. */
function FindingRows({
  finding,
  names,
  frame,
  onClose,
}: {
  finding: WithRows;
  names: string[];
  frame: ReturnType<typeof useAsLoaded>;
  onClose: () => void;
}) {
  const more = finding.count - finding.rows.length;
  const title = findingTitle(finding);
  return (
    <Card
      className="ds-card cl-editor"
      aria-label="The selected finding’s rows"
      title={
        <>
          <span className="cl-title" title={plain(title)}>
            <Line words={title} among={names} />
          </span>
          <span className="sub">
            {formatCount(finding.count)} row{finding.count === 1 ? '' : 's'}
            {finding.kind === 'code' && finding.nearest !== null && ` · nearest other value ${formatValue(finding.nearest)}`}
          </span>
        </>
      }
      actions={<IconButton icon="x" label="Close" onClick={onClose} />}
    >
      {frame.data ? (
        <RowsGrid frame={frame.data.key} columns={frame.data.meta.columns.map((c) => c.name)} total={finding.rows.length} positions={finding.rows} label={`Rows of ${plain(title)}`} />
      ) : (
        frame.error && <p className="pad grid-error">{frame.error.message} <TryAgain failure={frame.error} /></p>
      )}
      {more > 0 && (
        <p className="pad small muted tn">
          {formatCount(more)} more row{more === 1 ? '' : 's'}
        </p>
      )}
    </Card>
  );
}

function findingTitle(finding: WithRows): Words {
  switch (finding.kind) {
    case 'missing':
      return [{ name: finding.column }, ' missing'];
    case 'created':
      return [{ name: finding.column }, ' made missing'];
    case 'code':
      return [{ name: finding.column }, ` = ${shown(finding.value)}`];
    case 'duplicates':
      return ['Duplicate rows'];
    case 'repeats':
      return ['Rows that repeat ', { name: finding.unit }, ' and ', { name: finding.time }];
  }
}

const KINDS: CleanBlock['kind'][] = ['dropMissing', 'filter', 'markMissing', 'readNumber', 'dropDuplicates', 'rename'];
const KIND_HINTS: Record<CleanBlock['kind'], string> = {
  dropMissing: 'Drops rows missing any chosen column',
  filter: 'Keeps rows that meet a condition',
  markMissing: 'Turns codes such as −99 into missing values',
  readNumber: 'Turns text such as 1.234,56 or 45% into numbers',
  dropDuplicates: 'Drops rows that repeat another exactly',
  rename: 'Gives a column a new name',
};

function Pipeline({
  dataset,
  effects,
  used,
  selected,
  moved,
  onSelect,
  onChange,
  onFocused,
  onAdd,
}: {
  dataset: Dataset;
  effects: BlockEffect[] | null;
  used: number | null;
  selected: string | null;
  moved: string | null;
  onSelect: (id: string) => void;
  onChange: (change: Pending) => void;
  onFocused: () => void;
  onAdd: (kind: CleanBlock['kind']) => void;
}) {
  const session = useSession();
  const [dragged, setDragged] = useState<number | null>(null);
  const [over, setOver] = useState<number | null>(null);
  const list = useRef<HTMLOListElement>(null);
  const { clean, meta } = dataset;
  const names = namesIn(dataset);
  useEffect(() => {
    if (moved === null) return;
    list.current?.querySelector<HTMLElement>(`[data-block="${moved}"] .cl-grip`)?.focus();
    onFocused();
  }, [moved]);
  const bar = (rows: number | null, off = false) => (
    <span className={cx('cl-bar', off && 'cl-bar-off')} aria-hidden="true">
      {rows !== null && meta.rows > 0 && <span style={{ width: `${String((rows / meta.rows) * 100)}%` }} />}
    </span>
  );
  const original = `${datasetLabel(meta)}, never changed`;
  const count = (rows: number | null) => (rows === null ? <Skeleton width={36} className="ds-inline-sk" /> : formatCount(rows));
  return (
    <ol className="cl-flow" ref={list}>
      <li className="cl-row cl-ends">
        <Icon name="tbl" small />
        <span className="cl-row-text">
          <b>Original data</b>
          <span className="small muted nm" title={original}>
            {original}
          </span>
        </span>
        {bar(meta.rows)}
        <span className="cl-count tn">{formatCount(meta.rows)}</span>
      </li>
      {clean.map((block, i) => {
        const effect = effects?.find((e) => e.block === block.id);
        const name = KIND_NAMES[block.kind];
        const outcome = session ? filtersOutcome(session.project, meta.hash, block, i) : false;
        const words: Words = [...blockWords(block), ' ·'];
        const does = block.enabled ? effectText(block, effect) : 'off';
        // Two blocks of one kind differ by their detail, so each control names it.
        const label = `${name}: ${plain(blockWords(block))}`;
        return (
          <li
            key={block.id}
            data-block={block.id}
            className={cx('cl-row', 'cl-block', block.id === selected && 'cl-selected', over === i && dragged !== null && dragged !== i && (dragged < i ? 'cl-drop-after' : 'cl-drop-before'))}
            draggable
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              setDragged(i);
            }}
            onDragOver={(event) => {
              if (dragged === null) return;
              event.preventDefault();
              setOver(i);
            }}
            onDrop={(event) => {
              event.preventDefault();
              if (dragged !== null && dragged !== i) onChange({ update: moveTo(clean[dragged]?.id, i) });
              setDragged(null);
              setOver(null);
            }}
            onDragEnd={() => {
              setDragged(null);
              setOver(null);
            }}
          >
            <Tip label={`Move ${label}: drag, or the up and down arrow keys`}>
              <button
                type="button"
                className="cl-grip"
                aria-label={`Move ${label}`}
                aria-keyshortcuts="ArrowUp ArrowDown"
                onKeyDown={(event) => {
                  const to = event.key === 'ArrowUp' ? i - 1 : event.key === 'ArrowDown' ? i + 1 : null;
                  if (to === null || to < 0 || to >= clean.length) return;
                  event.preventDefault();
                  onChange({ update: moveTo(block.id, to), move: block.id });
                }}
              >
                <Icon name="grip" small />
              </button>
            </Tip>
            <Tip label={`${label}, ${block.enabled ? 'on' : 'off'}`}>
              <button
                type="button"
                role="switch"
                className="cl-switch"
                aria-checked={block.enabled}
                aria-label={label}
                onClick={() => { onChange({ update: (blocks) => blocks.map((b) => (b.id === block.id ? { ...b, enabled: !block.enabled } : b)) }); }}
              >
                <span />
              </button>
            </Tip>
            <button type="button" className="cl-row-text cl-open" onClick={() => { onSelect(block.id); }} aria-current={block.id === selected ? 'true' : undefined}>
              <b>{name}</b>
              <span className="small muted cl-detail" title={`${plain(words)} ${does}`}>
                <Line words={words} among={names} />{' '}
                <span>{does}</span>
              </span>
              {outcome && (
                <span className="small cl-warn">
                  <Icon name="alert" small /> On the outcome: selection risk
                </span>
              )}
            </button>
            {outcome && <InfoLink entry="sample" />}
            {bar(block.enabled ? (effect?.kept ?? null) : null, !block.enabled)}
            <span className="cl-count tn">{block.enabled ? count(effect?.kept ?? null) : ''}</span>
            <IconButton icon="trash" size="sm" label={`Delete ${label}`} onClick={() => { onChange({ update: (blocks) => blocks.filter((b) => b.id !== block.id) }); }} />
          </li>
        );
      })}
      <li className="cl-row cl-addrow">
        <Menu label="Add a block" trigger={<IconButton icon="plus" label="Add a block" />}>
          {KINDS.map((kind) => (
            <MenuItem key={kind} hint={KIND_HINTS[kind]} onClick={() => { onAdd(kind); }}>
              {KIND_NAMES[kind]}
            </MenuItem>
          ))}
        </Menu>
      </li>
      <li className="cl-row cl-ends">
        <Icon name="check" small />
        <span className="cl-row-text">
          <b>Rows used</b>
          <span className="small muted">{used === null ? <Skeleton width={80} className="ds-inline-sk" /> : `${formatCount(meta.rows - used)} lost in Clean`}</span>
        </span>
        {bar(used)}
        <span className="cl-count tn cl-used">{count(used)}</span>
      </li>
    </ol>
  );
}

/** Moves the block to a place, in whatever pipeline the change reaches. */
const moveTo = (id: string | undefined, to: number) => (blocks: CleanBlock[]) => {
  const from = blocks.findIndex((b) => b.id === id);
  return from < 0 ? blocks : move(blocks, from, to);
};

function effectText(block: CleanBlock, effect: BlockEffect | undefined): string {
  if (!effect) return '…';
  if (block.kind === 'rename') return 'a name changes, no row or value does';
  if (block.kind === 'markMissing') return `${formatCount(effect.changed)} value${effect.changed === 1 ? '' : 's'} changed · drops ${formatCount(effect.dropped)}`;
  if (block.kind === 'readNumber') return `${formatCount(effect.changed)} value${effect.changed === 1 ? '' : 's'} read`;
  return `drops ${formatCount(effect.dropped)}`;
}

/** A new block of the kind, with every setting still to choose. */
function blank(kind: CleanBlock['kind']): Draft {
  return { id: newId(), enabled: true, kind, columns: [], column: '', op: '==', value: '', codes: [], to: '', decimal: null, thousands: 'none', strip: [] };
}

/** Leaves a new Read as number for these columns open in the dataset's Clean, for when the user gets there from Data (5.1). */
export function draftReadNumber(place: string, columns: string[]): void {
  leaveDraft(place, 'editing', { fresh: 'readNumber' } satisfies Editing);
  leaveDraft(place, 'draft', { ...blank('readNumber'), columns } satisfies Draft);
}

type NumberParams = Extract<CleanBlock, { kind: 'readNumber' }>['params'];
type Strip = 'currency' | 'percent';

/** A block being edited, with room for settings not yet complete. */
type Draft = { id: string; enabled: boolean; kind: CleanBlock['kind']; columns: string[]; column: string; op: Extract<CleanBlock, { kind: 'filter' }>['params']['op']; value: string; codes: string[]; to: string; decimal: NumberParams['decimal'] | null; thousands: NonNullable<NumberParams['thousands']> | 'none'; strip: Strip[] };

function draftOf(block: CleanBlock): Draft {
  const base = blank(block.kind);
  const { id, enabled } = block;
  switch (block.kind) {
    case 'dropMissing':
      return { ...base, id, enabled, columns: block.params.columns };
    case 'filter':
      return { ...base, id, enabled, column: block.params.column, op: block.params.op, value: String(block.params.value) };
    case 'markMissing':
      return { ...base, id, enabled, columns: block.params.columns, codes: typedCodes(block.params.values) };
    case 'readNumber': {
      const { columns, decimal, thousands, currency, percent } = block.params;
      return { ...base, id, enabled, columns, decimal, thousands: thousands ?? 'none', strip: [...(currency ? ['currency' as const] : []), ...(percent ? ['percent' as const] : [])] };
    }
    case 'dropDuplicates':
      return { ...base, id, enabled };
    case 'rename':
      return { ...base, id, enabled, column: block.params.from, to: block.params.to };
  }
}

const COLUMN = 'Choose a column';

/** The block the draft makes, or what it still needs. numbers: whether a column holds numbers there. */
function blockOf(draft: Draft, numbers: (column: string) => boolean): CleanBlock | string {
  const { id, enabled } = draft;
  switch (draft.kind) {
    case 'dropMissing':
      return draft.columns.length > 0 ? { id, enabled, kind: 'dropMissing', params: { columns: draft.columns } } : COLUMN;
    case 'filter':
      if (!draft.column) return COLUMN;
      return draft.value.trim() ? { id, enabled, kind: 'filter', params: { column: draft.column, op: draft.op, value: parseCell(draft.value, numbers(draft.column)) } } : 'Give a value';
    case 'markMissing': {
      // Codes stay as typed until the block is built, so they are read by the kinds of the columns finally picked.
      const values = [...new Set(draft.codes.flatMap((code) => readCode(code, draft.columns.map(numbers))))];
      if (draft.columns.length === 0) return COLUMN;
      return values.length > 0 ? { id, enabled, kind: 'markMissing', params: { columns: draft.columns, values } } : 'Give a code';
    }
    case 'readNumber': {
      const { columns, decimal, strip } = draft;
      const thousands = draft.thousands === 'none' ? null : draft.thousands;
      if (columns.length === 0) return COLUMN;
      if (decimal === null) return 'Say which mark is the decimal';
      if (decimal === thousands) return 'The decimal and thousands marks can’t be the same';
      return { id, enabled, kind: 'readNumber', params: { columns, decimal, thousands, currency: strip.includes('currency'), percent: strip.includes('percent') } };
    }
    case 'dropDuplicates':
      return { id, enabled, kind: 'dropDuplicates', params: {} };
    case 'rename':
      if (!draft.column) return COLUMN;
      if (!draft.to.trim()) return 'Give a new name';
      return draft.to.trim() !== draft.column ? { id, enabled, kind: 'rename', params: { from: draft.column, to: draft.to.trim() } } : `${isolated(draft.column, [draft.column])} is its name already`;
  }
}

/** A code in each form the chosen columns read it (a number column's before any is chosen): the engine matches each column by its own type. */
const readCode = (code: string, numbers: boolean[]): Cell[] => [...new Set((numbers.length > 0 ? numbers : [true]).map((n) => parseCell(code, n)))];

/** The codes as typed, from the values readCode made of them: a number is a text code's other form when that text reads as it. */
const typedCodes = (values: Cell[]): string[] =>
  values.filter((v) => typeof v === 'string' || !values.some((t) => typeof t === 'string' && parseCell(t, true) === v)).map(String);

const OPS = (['==', '!=', '<', '<=', '>', '>='] as const).map((value) => ({ value, label: OP_SIGNS[value] }));

/** The selected block's settings and the rows it leaves, or a new block's settings until it is added. */
function Editor({
  dataset,
  index,
  editing,
  draft: stored,
  onDraft,
  effect,
  onSave,
  onClose,
}: {
  dataset: Dataset;
  index: number;
  editing: Editing;
  draft: Draft | null;
  onDraft: (draft: Draft) => void;
  effect: BlockEffect | null;
  onSave: (block: CleanBlock) => void;
  onClose: () => void;
}) {
  const session = useSession();
  const { clean, meta } = dataset;
  const block = index >= 0 && index < clean.length ? clean[index] : undefined;
  const [initial] = useState<Draft | null>(() => (block ? draftOf(block) : editing && 'fresh' in editing ? blank(editing.fresh) : null));
  const draft = stored ?? initial;
  const above = clean.slice(0, index < 0 ? clean.length : index);
  // The columns as the blocks above leave them: their names after any Rename, and which hold numbers.
  const before = usePipeline(meta, above, NO_TERMS);
  const numbers = new Set(before.data?.meta.columns.filter((c) => isNumberKind(c.kind)).map((c) => c.name));
  // On or off is the switch's to set, so a draft kept from before a switch never turns the block back.
  const read = draft && blockOf({ ...draft, enabled: block?.enabled ?? draft.enabled }, (column) => numbers.has(column));
  const made = typeof read === 'string' ? null : read;
  // The preview runs the draft in the block's place, so a change is seen before it is applied and logged.
  const frame = usePipeline(meta, !draft ? clean : made ? [...above, made] : block ? [...above, block] : above, NO_TERMS);
  const names = meta.columns.map((c) => columnName(c.name, above));
  const options = names.map((name) => ({ value: name, label: name }));

  if (!draft) {
    return (
      <Card className="ds-card cl-editor" title={<>Rows used<span className="sub">after every block</span></>}>
        {clean.length === 0 && <EmptyState icon="lines" title="No blocks yet">The original data is used as loaded. Add a block with the plus under the pipeline.</EmptyState>}
        {frame.data && <RowsGrid frame={frame.data.key} columns={frame.data.meta.columns.map((c) => c.name)} total={frame.data.meta.rows} label="Rows used" />}
      </Card>
    );
  }
  const changed = made !== null && (block === undefined || JSON.stringify(made) !== JSON.stringify(block));
  const set = (change: Partial<Draft>) => { onDraft({ ...draft, ...change }); };
  const placed = made && session ? filtersOutcome(session.project, meta.hash, made, index) : false;
  return (
    <Card
      className="ds-card cl-editor"
      title={
        <>
          {KIND_NAMES[draft.kind]}
          <span className="sub">
            {block ? (block.enabled ? `on · ${effectText(block, effect ?? undefined)}` : 'off') : 'new block'}
          </span>
        </>
      }
      actions={<IconButton icon="x" label="Close" onClick={onClose} />}
    >
      <div className="sec cl-settings">
        {(draft.kind === 'dropMissing' || draft.kind === 'markMissing' || draft.kind === 'readNumber') && (
          <Picks label="Columns" items={draft.columns} names={names} options={options.filter((o) => !draft.columns.includes(o.value))} onChange={(columns) => { set({ columns }); }} />
        )}
        {draft.kind === 'markMissing' && <Codes codes={draft.codes} numbers={draft.columns.map((c) => numbers.has(c))} onChange={(codes) => { set({ codes }); }} />}
        {draft.kind === 'readNumber' && <NumberStyle draft={draft} onChange={set} />}
        {draft.kind === 'filter' && (
          <span className="cl-line">
            <span>Keep rows where</span>
            <Select label="Column" value={draft.column || null} placeholder="column" options={options} onChange={(column) => { set({ column }); }} />
            <Select label="Comparison" value={draft.op} options={OPS} onChange={(op) => { set({ op }); }} />
            <input className="field-input cl-value" aria-label="Value" placeholder="value" value={draft.value} onChange={(event) => { set({ value: event.target.value }); }} />
          </span>
        )}
        {draft.kind === 'dropDuplicates' && <p className="small muted">Drops each row that repeats an earlier row exactly, in every column.</p>}
        {draft.kind === 'rename' && (
          <span className="cl-line">
            <span>Column</span>
            <Select label="Column to rename" value={draft.column || null} placeholder="column" options={options} onChange={(column) => { set({ column }); }} />
            <Icon name="arrowr" small />
            <input className="field-input cl-value" aria-label="New name" placeholder="new name" value={draft.to} onChange={(event) => { set({ to: event.target.value }); }} />
          </span>
        )}
        {draft.kind === 'rename' && <p className="small muted">A name changes, never a value; the report lists the old and new name.</p>}
        {placed && (
          <p className="small cl-warn">
            <Icon name="alert" small /> This filter is on an estimand’s outcome: cutting the sample on the outcome biases the estimate. <InfoLink entry="sample" />
          </p>
        )}
        {(block === undefined || changed) && (
          <span className="cl-save">
            <Button off={typeof read === 'string' ? read : null} onClick={() => { if (made) onSave(made); }}>
              {block ? 'Apply change' : 'Add block'}
            </Button>
          </span>
        )}
      </div>
      {frame.data ? (
        <RowsGrid frame={frame.data.key} columns={frame.data.meta.columns.map((c) => c.name)} total={frame.data.meta.rows} label={made ? (changed ? 'Rows after the change' : `Rows after ${KIND_NAMES[draft.kind]}`) : block ? `Rows after ${KIND_NAMES[draft.kind]}` : 'Rows before the new block'} />
      ) : (
        frame.error && <p className="pad grid-error">{frame.error.message} <TryAgain failure={frame.error} /></p>
      )}
    </Card>
  );
}

const DECIMALS: { value: NumberParams['decimal']; label: string }[] = [
  { value: '.', label: 'Point, 1.5' },
  { value: ',', label: 'Comma, 1,5' },
];
const THOUSANDS: { value: Draft['thousands']; label: string }[] = [
  { value: 'none', label: 'None' },
  { value: ',', label: 'Comma, 1,234' },
  { value: '.', label: 'Point, 1.234' },
  { value: ' ', label: 'Space, 1 234' },
  { value: "'", label: 'Apostrophe, 1’234' },
];
const STRIPS: { value: Strip; label: string }[] = [
  { value: 'currency', label: 'a currency sign' },
  { value: 'percent', label: 'a percent sign' },
];

/** How the chosen columns' numbers are written, which only the user can say: 1.234 is one number or another (5.2). */
function NumberStyle({ draft, onChange }: { draft: Draft; onChange: (change: Partial<Draft>) => void }) {
  return (
    <>
      <span className="cl-line">
        <span className="small cl-label">Decimals</span>
        {/* The mark a separator already is can't be the other. */}
        <Select label="Decimal mark" value={draft.decimal} placeholder="Point or comma?" options={DECIMALS} onChange={(decimal) => { onChange({ decimal, ...(decimal === draft.thousands && { thousands: 'none' }) }); }} />
      </span>
      <span className="cl-line">
        <span className="small cl-label">Thousands</span>
        <Select label="Thousands separator" value={draft.thousands} options={THOUSANDS.filter((o) => o.value !== draft.decimal)} onChange={(thousands) => { onChange({ thousands }); }} />
      </span>
      <span className="cl-line" role="group" aria-label="Strip">
        <span className="small cl-label">Strip</span>
        {STRIPS.map(({ value, label }) => (
          <label key={value} className="cl-strip">
            <input
              type="checkbox"
              checked={draft.strip.includes(value)}
              onChange={(event) => { onChange({ strip: event.currentTarget.checked ? [...draft.strip, value] : draft.strip.filter((s) => s !== value) }); }}
            />
            {label}
          </label>
        ))}
      </span>
      <p className="small muted">
        {draft.strip.includes('percent') && '45% reads 45. '}If one value isn’t written this way, no value changes and the block says which.
      </p>
    </>
  );
}

/** Chosen columns as chips, each removable, and a picker to add another. */
function Picks({ label, items, names, options, onChange }: { label: string; items: string[]; names: string[]; options: { value: string; label: string }[]; onChange: (items: string[]) => void }) {
  return (
    <span className="cl-line">
      <span className="small cl-label">{label}</span>
      {items.map((item) => (
        <span key={item} className="chip">
          <span className="nm" title={item}>
            <Cut name={item} among={names} />
          </span>
          <IconButton icon="x" size="sm" label={`Remove ${item}`} onClick={() => { onChange(items.filter((i) => i !== item)); }} />
        </span>
      ))}
      {options.length > 0 && <Select label={`Add a column to ${label.toLowerCase()}`} value={null} placeholder="Add column" options={options} onChange={(column) => { onChange([...items, column]); }} />}
    </span>
  );
}

/** The codes that stand for missing, as chips read as the chosen columns read them, and a field to type another (Enter adds it). */
function Codes({ codes, numbers, onChange }: { codes: string[]; numbers: boolean[]; onChange: (codes: string[]) => void }) {
  const [text, setText] = useState('');
  const add = () => {
    const code = text.trim();
    if (code && !codes.includes(code)) onChange([...codes, code]);
    setText('');
  };
  return (
    <span className="cl-line">
      <span className="small cl-label">Codes</span>
      {codes.map((code) => (
        <span key={code} className="chip tn">
          {readCode(code, numbers).map(shown).join(' or ')}
          <IconButton icon="x" size="sm" label={`Remove ${code}`} onClick={() => { onChange(codes.filter((c) => c !== code)); }} />
        </span>
      ))}
      <input
        className="field-input cl-value"
        aria-label="Add a code that stands for missing"
        placeholder="−99, None… then Enter"
        value={text}
        onChange={(event) => { setText(event.target.value); }}
        onKeyDown={(event) => {
          if (!isEnter(event)) return;
          event.preventDefault();
          add();
        }}
        onBlur={add}
      />
    </span>
  );
}
