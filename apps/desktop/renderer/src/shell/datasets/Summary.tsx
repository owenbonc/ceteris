// Summary (5.3): statistics per column, a histogram or frequency table per column, a correlation table for chosen
// columns and a scatter plot for any pair. Once an estimand names its outcome and variable of interest, their scatter and
// raw correlation lead and show before any look: a simple correlation is not the model's result, though with one
// regressor it gives it (rule 5). Every number is the engine's.
import type { ColumnSummary, SummaryResult } from '@ceteris/contracts';
import { panelNow } from '@ceteris/project';
import { Menu as Base } from '@base-ui/react/menu';
import { useState, type ReactNode } from 'react';
import { actions, useSession } from '../../state';
import { Button, IconButton } from '../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../ui/card';
import { Teach } from '../../ui/explain';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { columnFormats, formatCount, formatFull, formatValue } from '../../ui/format';
import { Icon } from '../../ui/icons';
import { Name } from '../../ui/name';
import { ExpandView } from '../../ui/overlays';
import { useDraft, usePlaceKey } from '../../ui/place';
import { Table, Td, Th } from '../../ui/table';
import { Histogram, Scatter, type Axis } from './charts';
import { frameKinds, isNumberKind, leadingPair } from './logic';
import { usePipeline, useRequest } from './requests';
import { TryAgain } from './TryAgain';
import './datasets.css';

type Format = (x: number) => string;
const MANY = 50;

export function Summary({ dataset: hash }: { dataset: string }) {
  const session = useSession();
  const dataset = session?.project.datasets.find((d) => d.meta.hash === hash);
  const place = usePlaceKey();
  const frame = usePipeline(dataset?.meta, dataset?.clean ?? [], dataset?.terms ?? []);
  const kinds = dataset && frame.data ? frameKinds(dataset.meta.columns, frame.data.meta.columns, dataset.clean) : null;
  const numbers = kinds?.filter((c) => isNumberKind(c.kind)).map((c) => c.name) ?? [];
  const lead = session ? leadingPair(session.project, hash) : null;
  // The user's picks hold while the estimand's pair is the one they were made under; a newly named pair leads again (5.3).
  const under = lead && `${lead.y}\n${lead.x}`;
  const [picks, setPicks] = useDraft<{ under: string | null; correlate: string[] | null; pair: { y: string; x: string } | null }>(place, 'picks', { under, correlate: null, pair: null });
  const held = picks.under === under ? picks : { under, correlate: null, pair: null };
  const [chosen, pair] = [held.correlate, held.pair];
  const setChosen = (correlate: string[]) => { setPicks({ ...held, correlate }); };
  const setPair = (next: { y: string; x: string } | null) => { setPicks({ ...held, pair: next }); };
  // Until the user chooses, an empty choice included, six the chooser offers: the estimand's pair, then its order (5.3).
  const offered = (c: string | undefined): c is string => c !== undefined && numbers.includes(c);
  const correlate = chosen ? chosen.filter(offered) : [...new Set([lead?.y, lead?.x, ...numbers])].filter(offered).slice(0, 6);
  const shownPair = pair ?? lead;
  const unit = dataset && panelNow(dataset)?.unit;
  const stats = useRequest('summarize', frame.data && kinds && { key: frame.data.key, columns: kinds, correlate: [], scatter: [], ...(unit !== undefined && { unit }) });
  const table = useRequest('summarize', frame.data && correlate.length > 0 ? { key: frame.data.key, columns: [], correlate, scatter: [] } : null);
  const scatter = useRequest(
    'summarize',
    frame.data && shownPair && numbers.includes(shownPair.x) && numbers.includes(shownPair.y) ? { key: frame.data.key, columns: [], correlate: [shownPair.y, shownPair.x], scatter: [[shownPair.x, shownPair.y]] } : null,
  );
  if (!session || !dataset) return null;
  const errors = [frame, stats, table, scatter].flatMap((asked) => asked.error ?? []);
  const error = errors.find((e) => e.unanswered) ?? errors[0];
  const firstEstimand = session.project.threads.find((t) => t.dataset === hash);
  const summaryOf = (name: string) => stats.data?.columns.find((c) => c.name === name);
  return (
    <>
      <StepBody className="ds-fit">
        <Teach title="Summary. ">
          Look at each column before modelling it: its spread, its skew and any odd values. A correlation is measured with nothing held fixed, so it is not the
          effect a regression estimates.
        </Teach>
        {error && <p className="grid-error" role="alert">{error.message} <TryAgain failure={error} /></p>}
        <div className={shownPair ? 'su-grid su-paired' : 'su-grid'}>
          {shownPair && (
            <PairCard
              pair={shownPair}
              options={numbers}
              led={pair === null}
              result={scatter.data}
              ranges={[summaryOf(shownPair.x), summaryOf(shownPair.y)]}
              onChange={setPair}
              onClose={lead ? undefined : () => { setPair(null); }}
            />
          )}
          <StatsCard columns={stats.data?.columns ?? null} unit={unit} />
          <DistributionCard columns={stats.data?.columns ?? null} preferred={lead?.y ?? numbers[0] ?? null} />
          <CorrelationCard
            ready={kinds !== null}
            options={numbers}
            chosen={correlate}
            onChoose={setChosen}
            result={table.data?.correlations ?? null}
            onScatter={shownPair ? undefined : () => { const [y, x] = numbers; if (x && y) setPair({ y, x }); }}
          />
        </div>
      </StepBody>
      <DecisionBar back={<Button onClick={() => { actions.navigate({ screen: 'dataset', dataset: hash, step: 'clean' }); }}>Back</Button>}>
        <Button
          variant="primary"
          trailingIcon="arrowr"
          onClick={() => {
            attempt(firstEstimand ? actions.reach({ screen: 'estimand', threadId: firstEstimand.id, step: 'estimand' }) : actions.newEstimand('', hash));
          }}
        >
          Next: Estimand
        </Button>
      </DecisionBar>
    </>
  );
}

/** The outcome against the variable of interest, or any pair the user picks, with their raw correlation. */
function PairCard({
  pair,
  options,
  led,
  result,
  ranges: [xs, ys],
  onChange,
  onClose,
}: {
  pair: { y: string; x: string };
  options: string[];
  led: boolean;
  result: SummaryResult | null;
  ranges: [ColumnSummary | undefined, ColumnSummary | undefined];
  onChange: (pair: { y: string; x: string }) => void;
  onClose: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  const r = result?.correlations.matrix[0]?.[1] ?? null;
  const points = result?.scatter[0];
  const axis = (c: ColumnSummary | undefined): Axis | null => (c?.kind === 'numeric' && c.min !== null && c.max !== null ? { range: [c.min, c.max], format: columnFormats(c, formatValue).value } : null);
  const xAxis = axis(xs);
  const yAxis = axis(ys);
  const unplotted = [ys, xs].find((c) => c?.kind === 'numeric' && axis(c) === null);
  const choose = options.map((value) => ({ value, label: value }));
  const reading = (format: Format) =>
    unplotted ? null : r === null ? (result ? 'Raw correlation undefined: a column never varies' : null) : (
      <>
        Raw correlation <b className="tn">{format(r)}</b>
      </>
    );
  return (
    <Card
      className="ds-card su-pair"
      name={`${pair.y} against ${pair.x}`}
      aria-label={led ? 'The outcome against the variable of interest' : 'Scatter plot'}
      title={
        <span className="su-pairhead">
          <Select label="Vertical axis" value={pair.y} options={choose} onChange={(y) => { onChange({ ...pair, y }); }} />
          <span className="sub">against</span>
          <Select label="Horizontal axis" value={pair.x} options={choose} onChange={(x) => { onChange({ ...pair, x }); }} />
        </span>
      }
      actions={onClose && <IconButton icon="x" label="Close the scatter plot" onClick={onClose} />}
      onExpand={() => { setOpen(true); }}
    >
      <div className="su-plot">
        {unplotted ? (
          <p className="pad muted small">
            <Name>{unplotted.name}</Name>
            {unplotted.count === 0 ? ' has no values to plot.' : ' holds an infinite value. Mark it as missing in Clean to plot it.'}
          </p>
        ) : points && xAxis && yAxis ? <Scatter x={pair.x} y={pair.y} xs={points.xs} ys={points.ys} xAxis={xAxis} yAxis={yAxis} /> : <Skeleton height={140} />}
      </div>
      <p className="su-foot small">
        <span>{reading(formatValue)}</span>
        <span className="muted">nothing held fixed</span>
      </p>
      <ExpandView open={open} onOpenChange={setOpen} title={`${pair.y} against ${pair.x}`}>
        <p>{reading(formatFull)}</p>
        <p className="muted small">nothing held fixed · {points ? formatCount(points.xs.length) : ''} rows with both values</p>
      </ExpandView>
    </Card>
  );
}

type Numeric = Extract<ColumnSummary, { kind: 'numeric' }>;

const STAT_HEADS = ['Mean', 'SD', 'Min', '25%', 'Median', '75%', 'Max'];

/** unit: the declared panel's, within which a column may never change (P2.2). */
function StatsTable({ columns, unit, format }: { columns: ColumnSummary[]; unit: string | undefined; format: Format }) {
  const numbersOf = (c: Numeric) => {
    const { value, mean } = columnFormats(c, format);
    return [
      { x: c.mean, format: mean, whole: false },
      { x: c.sd, format, whole: false },
      // The card's table keeps the decimals' place under a whole number, so the points line up.
      ...[c.min, c.q1, c.median, c.q3, c.max].map((x) => ({ x, format: value, whole: format === formatValue && x !== null && !value(x).includes('.') })),
    ];
  };
  return (
    <Table>
      <thead>
        <tr>
          <Th>Column</Th>
          <Th num>Count</Th>
          <Th num>Missing</Th>
          {STAT_HEADS.map((head) => (
            <Th key={head} num>
              {head}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {columns.map((c) => (
          <tr key={c.name}>
            <Td>
              <span className="nm su-name" title={c.name}>
                {c.name}
              </span>
              {c.unitConstant && c.name !== unit && (
                <span className="small muted su-within" title={`never changes within ${unit ?? ''}`}>
                  never changes within {unit}
                </span>
              )}
            </Td>
            <Td num>{formatCount(c.count)}</Td>
            <Td num>{formatCount(c.missing)}</Td>
            {c.kind === 'numeric'
              ? numbersOf(c).map(({ x, format, whole }, i) => (
                  <Td key={i} num className={whole ? 'su-whole' : undefined}>
                    {x === null ? '' : format(x)}
                  </Td>
                ))
              : STAT_HEADS.map((head) => <Td key={head} num />)}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function StatsCard({ columns, unit }: { columns: ColumnSummary[] | null; unit: string | undefined }) {
  const [open, setOpen] = useState(false);
  return (
    <Card className="ds-card su-stats" title="Summary statistics" onExpand={columns ? () => { setOpen(true); } : undefined}>
      <div className="ds-scroll" role="group" aria-label="Summary statistics">{columns ? <StatsTable columns={columns} unit={unit} format={formatValue} /> : <TableSkeleton />}</div>
      {columns && (
        <ExpandView open={open} onOpenChange={setOpen} title="Summary statistics">
          <StatsTable columns={columns} unit={unit} format={formatFull} />
        </ExpandView>
      )}
    </Card>
  );
}

/** A histogram for a number column, a frequency table for a categorical one; past 50 categories it asks first. */
function DistributionCard({ columns, preferred }: { columns: ColumnSummary[] | null; preferred: string | null }) {
  const place = usePlaceKey();
  const [picked, setPicked] = useDraft<string | null>(place, 'distribution', null);
  const [allowed, setAllowed] = useDraft<string[]>(place, 'many', []);
  const [open, setOpen] = useState(false);
  const shown = columns?.filter((c) => c.kind !== 'other') ?? [];
  const column = shown.find((c) => c.name === (picked ?? preferred)) ?? shown[0];
  let body: ReactNode = <Skeleton height={140} />;
  if (columns && !column) body = <p className="pad muted small">No column has numbers or categories to show.</p>;
  else if (column?.kind === 'numeric') body = <Histogram column={column.name} format={columnFormats(column, formatValue).value} edges={column.histogram.edges} counts={column.histogram.counts} />;
  else if (column?.kind === 'categorical') {
    body =
      column.frequencies.length > MANY && !allowed.includes(column.name) ? (
        <div className="pad stack su-many">
          <p>
            <Name>{column.name}</Name> has {formatCount(column.frequencies.length)} categories.
          </p>
          <Button onClick={() => { setAllowed([...allowed, column.name]); }}>Show all {formatCount(column.frequencies.length)}</Button>
        </div>
      ) : (
        <div className="ds-scroll" role="group" aria-label={`Values of ${column.name}`}>
          <Table>
            <thead>
              <tr>
                <Th>Value</Th>
                <Th num>Rows</Th>
              </tr>
            </thead>
            <tbody>
              {column.frequencies.map((f) => (
                <tr key={String(f.value)}>
                  <Td className="nm">{String(f.value)}</Td>
                  <Td num>{formatCount(f.count)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </div>
      );
  }
  return (
    <Card
      className="ds-card su-dist"
      name={column ? `Distribution of ${column.name}` : 'Distribution'}
      title={
        <span className="su-pairhead">
          Distribution
          {column && <Select label="Column to show" value={column.name} options={shown.map((c) => ({ value: c.name, label: c.name }))} onChange={setPicked} />}
        </span>
      }
      onExpand={column ? () => { setOpen(true); } : undefined}
    >
      <div className="su-plot">{body}</div>
      {column && (
        <ExpandView open={open} onOpenChange={setOpen} title={
            <>
              Distribution of <Name>{column.name}</Name>
            </>
          }>
          <div className="ds-scroll" role="group" aria-label={`Distribution of ${column.name}`}>
            <DistributionTable column={column} />
          </div>
        </ExpandView>
      )}
    </Card>
  );
}

/** Every bar's bounds or every category, with its rows and share, at full precision. */
function DistributionTable({ column }: { column: Extract<ColumnSummary, { kind: 'numeric' | 'categorical' }> }) {
  const edge = column.kind === 'numeric' ? columnFormats(column, formatFull).value : formatFull;
  const rows =
    column.kind === 'numeric'
      ? column.histogram.counts.map((count, i) => ({
          label: `${edge(column.histogram.edges[i] ?? 0)} to ${edge(column.histogram.edges[i + 1] ?? 0)}`,
          count,
          share: column.histogram.shares[i] ?? 0,
        }))
      : column.frequencies.map((f) => ({ label: String(f.value), count: f.count, share: f.share }));
  return (
    <Table>
      <thead>
        <tr>
          <Th>{column.kind === 'numeric' ? 'Bar' : 'Value'}</Th>
          <Th num>Rows</Th>
          <Th num>Share</Th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row, i) => (
          // Bars too narrow for 8 digits to tell apart share a label.
          <tr key={i}>
            <Td className="nm">{row.label}</Td>
            <Td num>{formatCount(row.count)}</Td>
            <Td num>{formatFull(row.share)}</Td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function CorrelationTable({ result, format }: { result: SummaryResult['correlations']; format: Format }) {
  return (
    <Table>
      <thead>
        <tr>
          <Th aria-label="Column" />
          {result.columns.map((c) => (
            <Th key={c} num>
              <span className="nm su-name" title={c}>
                {c}
              </span>
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        {result.columns.map((row, i) => (
          <tr key={row}>
            <Td>
              <span className="nm su-name" title={row}>
                {row}
              </span>
            </Td>
            {result.columns.map((c, j) => {
              const r = result.matrix[i]?.[j] ?? null;
              return (
                <Td key={c} num>
                  {r === null ? '' : format(r)}
                </Td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function CorrelationCard({
  ready,
  options,
  chosen,
  onChoose,
  result,
  onScatter,
}: {
  /** The dataset's columns are known, so an empty choice is the user's or the data's, not the load's. */
  ready: boolean;
  options: string[];
  chosen: string[];
  onChoose: (columns: string[]) => void;
  result: SummaryResult['correlations'] | null;
  onScatter: (() => void) | undefined;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Card
      className="ds-card su-corr"
      title="Correlations"
      actions={
        <>
          <ColumnPicker options={options} chosen={chosen} onChange={onChoose} />
          {onScatter && <IconButton icon="scatter" label="Scatter plot of any pair" onClick={onScatter} />}
        </>
      }
      onExpand={result ? () => { setOpen(true); } : undefined}
    >
      <div className="ds-scroll" role="group" aria-label="Correlations">
        {ready && chosen.length === 0 ? <p className="pad muted small">Choose columns to correlate.</p> : result ? <CorrelationTable result={result} format={formatValue} /> : <TableSkeleton />}
      </div>
      {result && (
        <ExpandView open={open} onOpenChange={setOpen} title="Correlations">
          <CorrelationTable result={result} format={formatFull} />
        </ExpandView>
      )}
    </Card>
  );
}

/** Which number columns the correlation table holds: a menu of checkboxes that stays open while they are ticked. */
function ColumnPicker({ options, chosen, onChange }: { options: string[]; chosen: string[]; onChange: (columns: string[]) => void }) {
  return (
    <Base.Root>
      <Base.Trigger className="select" aria-label="Columns to correlate">
        <span className="tn">
          {formatCount(chosen.length)} column{chosen.length === 1 ? '' : 's'}
        </span>
        <Icon name="chevd" small />
      </Base.Trigger>
      <Base.Portal>
        <Base.Positioner side="bottom" align="end" sideOffset={6} className="menu-positioner">
          <Base.Popup className="menu su-picker" aria-label="Columns to correlate">
            {options.map((name) => (
              <Base.CheckboxItem
                key={name}
                className="menu-item"
                checked={chosen.includes(name)}
                closeOnClick={false}
                onCheckedChange={(checked) => {
                  onChange(checked ? options.filter((o) => o === name || chosen.includes(o)) : chosen.filter((c) => c !== name));
                }}
              >
                <span className="menu-tick">
                  <Base.CheckboxItemIndicator>
                    <Icon name="check" small />
                  </Base.CheckboxItemIndicator>
                </span>
                <span className="menu-text nm">{name}</span>
              </Base.CheckboxItem>
            ))}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

function TableSkeleton() {
  return (
    <div className="stack su-sk" aria-hidden="true">
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} />
      ))}
    </div>
  );
}
