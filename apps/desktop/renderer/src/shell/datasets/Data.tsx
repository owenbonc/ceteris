// Data (5.1): the loaded dataset, its source line, each column's type and description, its row overlap with the
// project's other datasets, whether its rows are a panel (P2.2), and the rows as loaded. Types come from the project, never from the engine's re-inference.
import type { ColumnKind, ColumnMeta, Dataset } from '@ceteris/contracts';
import { columnName, sameValue } from '@ceteris/project';
import { useId, useState } from 'react';
import { actions, useLoadingDataset, useSession } from '../../state';
import { Button, IconButton } from '../../ui/buttons';
import { Card, Chip, DecisionBar, Notice, Skeleton, StepBody } from '../../ui/card';
import { Teach } from '../../ui/explain';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { formatCount, formatPercent } from '../../ui/format';
import { oneTabStop } from '../../ui/grid';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { Table, Td, Th } from '../../ui/table';
import { isNumberKind, overlapLines, pastTarget, typeOptions, type OverlapLine } from './logic';
import { useAsLoaded, usePipeline, useRequest } from './requests';
import { BUILT_KINDS, draftOf, inputCount, recipeOf, type BuiltDraft } from './builtFrom';
import { FirstDataRow, ReadingNotes } from './FileReading';
import { RowsAre } from './RowsAre';
import { RowsGrid } from './RowsGrid';
import { TryAgain } from './TryAgain';
import { EngineWait } from '../EngineWait';
import { datasetLabel } from '../tree';
import './datasets.css';

const NONE: never[] = [];

export function Data({ dataset: hash }: { dataset: string }) {
  const session = useSession();
  const dataset = session?.project.datasets.find((d) => d.meta.hash === hash);
  const loaded = useAsLoaded(dataset?.meta);
  const cleaned = usePipeline(dataset?.meta, dataset?.clean ?? NONE, NONE);
  const missing = useRequest(
    'summarize',
    loaded.data && { key: loaded.data.key, columns: loaded.data.meta.columns.map(({ name }) => ({ name, kind: 'text' as const })), correlate: [], scatter: [] },
  );
  if (!session || !dataset) return null;
  const counts = new Map(missing.data?.columns.map((c) => [c.name, c.missing]));
  const cleanedKinds = new Map(cleaned.data?.meta.columns.map((c) => [c.name, c.kind]));
  const heldKinds = new Map(
    loaded.data?.meta.columns.map((c) => {
      const after = cleanedKinds.get(columnName(c.name, dataset.clean));
      return [c.name, after ? [c.kind, after] : [c.kind]];
    }),
  );
  const { meta } = dataset;
  const overlaps = overlapLines(session.project, hash);
  const error = loaded.error ?? missing.error;
  return (
    <>
      <StepBody className="ds-fit">
        <Teach title="Data. ">
          Check that each column has the right type, since the type decides how a column can enter a model. A log column records what it is the log of, so the
          readings can say “a 1 percent rise”. Saying where the data came from puts that line beside its row count in every report.
        </Teach>
        {pastTarget(meta) && (
          <Notice>
            This file is past the target size of 100,000 rows by 50 columns ({formatCount(meta.rows)} by {formatCount(meta.columns.length)}), so each step may be
            slow.
          </Notice>
        )}
        {error && <Notice actions={<TryAgain failure={error} />}>{error.message}</Notice>}
        <Card
          className="ds-card ds-vars"
          title={
            <>
              <span className="nm" title={datasetLabel(meta)}>
                {datasetLabel(meta)}
              </span>
              <span className="sub tn">
                {formatCount(meta.rows)} rows × {formatCount(meta.columns.length)} columns
              </span>
            </>
          }
          actions={overlaps.length === 1 && <Overlaps lines={overlaps} />}
        >
          {/* Beside the title while there is one comparison; under it once several would crowd the header. */}
          {overlaps.length > 1 && (
            <div className="sec">
              <Overlaps lines={overlaps} />
            </div>
          )}
          <SourceLine hash={hash} source={meta.source ?? ''} />
          <FirstDataRow project={session.project} dataset={dataset} />
          <RowsAre key={hash} dataset={dataset} />
          <Variables dataset={dataset} counts={counts} heldKinds={loaded.data ? heldKinds : null} />
        </Card>
        <Card
          className="ds-card ds-preview"
          title={
            <>
              Preview<span className="sub">as loaded</span>
            </>
          }
        >
          {loaded.data ? (
            <RowsGrid frame={loaded.data.key} columns={loaded.data.meta.columns.map((c) => c.name)} total={loaded.data.meta.rows} label={`Rows of ${datasetLabel(meta)} as loaded`} />
          ) : (
            <GridSkeleton />
          )}
        </Card>
      </StepBody>
      <DecisionBar>
        <Button variant="primary" trailingIcon="arrowr" onClick={() => { attempt(actions.reach({ screen: 'dataset', dataset: hash, step: 'clean' })); }}>
          Next: Clean
        </Button>
      </DecisionBar>
    </>
  );
}

/** "Shares 94% of its rows with WAGE1", or that the rows couldn't be compared (5.4). */
function Overlaps({ lines }: { lines: OverlapLine[] }) {
  if (lines.length === 0) return null;
  return (
    <p className="ds-overlap small" role="status">
      {lines.map((line) => (
        <span key={line.name}>
          {line.share === null ? (
            <>
              <b>Couldn’t compare its rows with {line.name}</b>
              {line.shared === 0 ? ' · they share no columns' : ` · the ${formatCount(line.shared)} column${line.shared === 1 ? '' : 's'} they share can’t tell rows apart`}
            </>
          ) : (
            <>
              <b>
                Shares {formatPercent(line.share)} of its rows with {line.name}
              </b>
              {` · compared on the ${formatCount(line.shared)} column${line.shared === 1 ? '' : 's'} they share`}
            </>
          )}
        </span>
      ))}
      <InfoLink entry="label" />
    </p>
  );
}

/** The optional line saying where the data came from, saved when the field is left (5.1). */
function SourceLine({ hash, source }: { hash: string; source: string }) {
  // Leaving the field saves it, so nothing typed waits unsubmitted when the step is left.
  const [text, setText] = useState(source);
  const save = () => {
    if (text.trim() !== source) attempt(actions.setSource(hash, text));
  };
  return (
    <div className="ds-source sec">
      <label htmlFor="ds-source">
        <b>Where is this data from?</b> <span className="muted">(optional)</span>
      </label>
      <input
        id="ds-source"
        className="field-input"
        value={text}
        placeholder="Source, years and sample: for example, CPS March 1976, workers aged 18 to 64"
        onChange={(event) => { setText(event.target.value); }}
        onBlur={save}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
          // The key is spent committing, so it can't also press whatever takes focus next.
          event.preventDefault();
          event.currentTarget.blur();
        }}
      />
    </div>
  );
}

/** heldKinds: each column's kind as loaded and after Clean, by its loaded name. */
function Variables({ dataset, counts, heldKinds }: { dataset: Dataset; counts: Map<string, number>; heldKinds: Map<string, ColumnKind[]> | null }) {
  const [search, setSearch] = useState<string | null>(null);
  const missing = useId();
  const columns = dataset.meta.columns.filter((c) => search === null || c.name.toLowerCase().includes(search.toLowerCase()));
  return (
    <div className="ds-scroll">
      <ReadingNotes dataset={dataset} />
      <Table className="ds-vartable" role="grid" aria-label="Variables">
        <colgroup>
          <col className="ds-col-var" />
          <col className="ds-col-type" />
          <col />
          <col className="ds-col-missing" />
        </colgroup>
        <thead>
          <tr>
            <Th>
              <span className="ds-varhead">
                Variable
                {search === null ? (
                  <IconButton icon="search" size="sm" label="Search columns" onClick={() => { setSearch(''); }} />
                ) : (
                  <input
                    className="field-input ds-search"
                    aria-label="Search columns"
                    autoFocus
                    value={search}
                    onChange={(event) => { setSearch(event.target.value); }}
                    onBlur={() => { if (search === '') setSearch(null); }}
                    onKeyDown={(event) => { if (event.key === 'Escape') setSearch(null); }}
                  />
                )}
              </span>
            </Th>
            <Th>Type</Th>
            <Th>Description</Th>
            <Th num id={missing}>Missing</Th>
          </tr>
        </thead>
        <tbody ref={oneTabStop}>
          {columns.map((column, i) => (
            <tr key={column.name}>
              <Td className="ds-name">
                <span className="nm" title={column.name}>
                  {column.name}
                </span>
              </Td>
              <Td>
                <span className="ds-typecell">
                  <TypePicker dataset={dataset} column={column} heldKinds={heldKinds?.get(column.name) ?? null} />
                  {column.kind !== 'log' && <BuiltFrom key={JSON.stringify(column.recipe ?? null)} dataset={dataset} column={column} />}
                </span>
              </Td>
              <Td>
                <Description hash={dataset.meta.hash} column={column} describedBy={`${missing} ${missing}-${String(i)}`} />
              </Td>
              <Td num id={`${missing}-${String(i)}`}>{counts.has(column.name) ? formatCount(counts.get(column.name) ?? 0) : <Skeleton width={24} className="ds-inline-sk" />}</Td>
            </tr>
          ))}
        </tbody>
      </Table>
      {columns.length === 0 && <p className="pad muted small">No column matches “{search}”.</p>}
    </div>
  );
}

const OTHER = '\u0000other';

// The closing list hands focus back once this field is drawn, which would blur it empty and so close it.
const focusAfterList = (field: HTMLInputElement | null) => {
  setTimeout(() => field?.focus());
};

/**
 * The column's type; Log asks which variable it is the log of, from the dataset's columns under their loaded-file names,
 * with free text only for a variable the file doesn't hold (5.1). Only a complete choice is saved.
 */
function TypePicker({ dataset, column, heldKinds }: { dataset: Dataset; column: ColumnMeta; heldKinds: ColumnKind[] | null }) {
  const [choosingLog, setChoosingLog] = useState(false);
  const [typing, setTyping] = useState<string | null>(null);
  const hash = dataset.meta.hash;
  const kind = choosingLog ? 'log' : column.kind;
  const logOf = column.kind === 'log' ? column.recipe.inputs[0] : null;
  const others = dataset.meta.columns.filter((c) => c.name !== column.name);
  const inFile = logOf !== null && others.some((c) => c.name === logOf);
  const options = typeOptions(column.kind, ...(heldKinds ?? [])).map((value) => ({ value, label: value }));
  const setLog = (of: string) => {
    setChoosingLog(false);
    setTyping(null);
    attempt(actions.setColumnType(hash, column.name, { kind: 'log', of }));
  };
  return (
    <span className="ds-type">
      {heldKinds === null ? (
        <Skeleton width={84} height={28} />
      ) : (
        <Select
          label={`Type of ${column.name}`}
          value={kind}
          options={options}
          onChange={(next) => {
            if (next === 'log') {
              if (column.kind !== 'log') setChoosingLog(true);
              return;
            }
            setChoosingLog(false);
            if (next !== column.kind) attempt(actions.setColumnType(hash, column.name, { kind: next }));
          }}
        />
      )}
      {kind === 'log' && typing === null && (
        <>
          <span className="muted small">of</span>
          <Select
            label={`${column.name} is the log of`}
            value={logOf === null ? null : inFile ? logOf : OTHER}
            placeholder="Which variable?"
            options={[
              ...others.map((c) => {
                const now = columnName(c.name, dataset.clean);
                return { value: c.name, label: c.name, ...(now !== c.name && { hint: `now ${now}` }) };
              }),
              { value: OTHER, label: logOf !== null && !inFile ? logOf : 'Not in this file…', hint: 'type its name' },
            ]}
            onChange={(of) => {
              if (of === OTHER) setTyping(logOf !== null && !inFile ? logOf : '');
              else setLog(of);
            }}
          />
          {choosingLog && <IconButton icon="x" size="sm" label="Keep the type it had" onClick={() => { setChoosingLog(false); }} />}
        </>
      )}
      {kind === 'log' && typing !== null && (
        <input
          className="field-input ds-logof"
          aria-label={`${column.name} is the log of`}
          placeholder="Variable it is the log of"
          ref={focusAfterList}
          value={typing}
          onChange={(event) => { setTyping(event.target.value); }}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return;
            if (event.key === 'Enter' && typing.trim()) {
              event.preventDefault();
              setLog(typing.trim());
            }
            if (event.key === 'Escape') setTyping(null);
          }}
          onBlur={() => {
            if (typing.trim()) setLog(typing.trim());
            else setTyping(null);
          }}
        />
      )}
    </span>
  );
}

/**
 * What the column is built from (5.1): the recipe inferred or named, as a quiet choice beside its type; a column with
 * none offers a hover or focus plus. The kind comes first, then its columns; a complete choice is saved at once, and
 * changes no data and no run.
 */
function BuiltFrom({ dataset, column }: { dataset: Dataset; column: ColumnMeta }) {
  const hash = dataset.meta.hash;
  const { recipe } = column;
  const [draft, setDraft] = useState<BuiltDraft | null>(recipe ? draftOf(recipe) : null);
  const [naming, setNaming] = useState(false);
  const [factor, setFactor] = useState(draft?.factor ?? '');
  const columns = dataset.meta.columns
    .filter((c) => c.name !== column.name)
    .map((c) => {
      const now = columnName(c.name, dataset.clean);
      return { value: c.name, label: c.name, ...(now !== c.name && { hint: `now ${now}` }) };
    });
  const numbers = (input: string) => isNumberKind(dataset.meta.columns.find((c) => c.name === input)?.kind ?? 'text');
  const change = (next: BuiltDraft) => {
    setDraft(next);
    const named = recipeOf(next, numbers);
    if (named && !sameValue(named, recipe)) attempt(actions.setColumnRecipe(hash, column.name, named));
    else if (!next.inputs.length && recipe) attempt(actions.setColumnRecipe(hash, column.name, null));
  };
  const clear = () => {
    setNaming(false);
    setDraft(null);
    if (recipe) attempt(actions.setColumnRecipe(hash, column.name, null));
  };
  const remove = <IconButton icon="x" size="sm" label={`${column.name} isn’t built from other columns`} onClick={clear} />;

  if (!recipe && !naming) {
    return <IconButton className="ds-built-add" icon="plus" size="sm" label={`Name what ${column.name} is built from`} onClick={() => { setNaming(true); }} />;
  }
  const count = draft ? inputCount(draft.kind) : 1;
  const inputs = draft?.inputs ?? [];
  const at = (i: number, input: string) => {
    if (draft) change({ ...draft, inputs: Object.assign([...inputs], { [i]: input }) });
  };
  return (
    <span className="ds-built">
      <Select
        label={`What ${column.name} is built from`}
        value={draft?.kind ?? null}
        placeholder="Built from…"
        options={BUILT_KINDS}
        onChange={(kind) => {
          const kept = inputCount(kind) ?? inputs.length;
          change({ kind, inputs: inputs.slice(0, kept), factor, values: (draft?.values ?? []).slice(0, kept) });
        }}
      />
      {draft && count !== null &&
        Array.from({ length: count }, (_, i) => (
          <Select key={i} label={`${column.name} is built from, column ${String(i + 1)}`} value={inputs[i] ?? null} placeholder="Which column?" options={columns} onChange={(input) => { at(i, input); }} />
        ))}
      {draft && count === null && (
        <>
          {inputs.map((input, i) => (
            <Chip key={input} size="xs" className="ds-built-input">
              <span className="nm" title={input}>
                {input}
              </span>
              {draft.kind === 'dummy' && (
                <>
                  =
                  <input
                    className="field-input ds-factor"
                    aria-label={`${column.name} is 1 where ${input} is`}
                    placeholder="value"
                    value={draft.values[i] ?? ''}
                    onChange={(event) => { setDraft({ ...draft, values: Object.assign([...draft.values], { [i]: event.target.value }) }); }}
                    onBlur={() => { change(draft); }}
                    onKeyDown={(event) => {
                      if (event.key !== 'Enter' || event.nativeEvent.isComposing) return;
                      event.preventDefault();
                      change(draft);
                    }}
                  />
                </>
              )}
              <IconButton
                icon="x"
                size="sm"
                label={`Not built from ${input}`}
                onClick={() => { change({ ...draft, inputs: inputs.filter((_, j) => j !== i), values: draft.values.filter((_, j) => j !== i) }); }}
              />
            </Chip>
          ))}
          <Select
            label={`Add a column ${column.name} is built from`}
            value={null}
            placeholder={inputs.length ? 'And…' : 'Which columns?'}
            options={columns.filter((c) => !inputs.includes(c.value))}
            onChange={(input) => { change({ ...draft, inputs: [...inputs, input] }); }}
          />
        </>
      )}
      {draft?.kind === 'multiple' && (
        <input
          className="field-input ds-factor"
          aria-label={`${column.name} is how many times ${inputs[0] ?? 'the column'}`}
          placeholder="times"
          inputMode="decimal"
          value={factor}
          onChange={(event) => { setFactor(event.target.value); }}
          onBlur={() => { change({ ...draft, factor }); }}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
              event.preventDefault();
              change({ ...draft, factor });
            }
          }}
        />
      )}
      {remove}
    </span>
  );
}

/** The column's plain-English description, saved when the field is left (5.1). */
function Description({ hash, column, describedBy }: { hash: string; column: ColumnMeta; describedBy: string }) {
  const saved = column.description ?? '';
  return (
    <textarea
      className="ds-desc"
      rows={1}
      aria-label={`Description of ${column.name}`}
      aria-describedby={describedBy}
      placeholder="Add a description"
      defaultValue={saved}
      onBlur={(event) => {
        // Pasted lines are one paragraph.
        const text = event.currentTarget.value.replace(/\s*\n\s*/g, ' ');
        event.currentTarget.value = text;
        if (text.trim() !== saved) attempt(actions.describeColumn(hash, column.name, text));
      }}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing || (event.key !== 'Enter' && event.key !== 'Escape')) return;
        // The key is spent leaving the field, so it can't also press whatever takes focus next.
        event.preventDefault();
        if (event.key === 'Escape') event.currentTarget.value = saved;
        event.currentTarget.blur();
        event.currentTarget.closest('tr')?.querySelector('button')?.focus();
      }}
    />
  );
}

/** The grid's shape while the engine reads the rows. */
function GridSkeleton() {
  return (
    <div className="ds-skgrid" aria-hidden="true">
      {Array.from({ length: 96 }, (_, i) => (
        <Skeleton key={i} height={i < 8 ? 30 : 14} />
      ))}
    </div>
  );
}

/**
 * The Data step's shape while the engine reads a dataset (5.1), over the main area: the start screen or step behind
 * stays mounted, so its own error line still shows if the file can't be read.
 */
export function DatasetLoading() {
  const loading = useLoadingDataset();
  if (!loading) return null;
  const big = loading.bytes !== null && loading.bytes > 40_000_000;
  return (
    <div className="ds-loading" aria-busy="true">
      <header className="top">
        <h1 className="top-title">Data</h1>
        {/* Not .crumb: the step itself takes that once the dataset lands. */}
        <span className="ds-crumb nm">Datasets · {loading.name}</span>
      </header>
      <div className="step-body ds-fit">
        {big && <Notice>This file is large, so it may load slowly and each step may be slow.</Notice>}
        <EngineWait />
        <Card
          className="ds-card ds-preview"
          title={
            <span className="ds-skhead">
              <Skeleton width={220} height={22} />
              <Skeleton width={120} height={22} />
            </span>
          }
          actions={
            <span className="muted small" role="status">
              <Icon name="file" small /> Reading {loading.name}
              {loading.format === 'xlsx' && ' · XLSX files load more slowly'}
            </span>
          }
        >
          <GridSkeleton />
        </Card>
      </div>
    </div>
  );
}
