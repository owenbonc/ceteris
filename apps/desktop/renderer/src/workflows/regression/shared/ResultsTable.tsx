// The regression table (5.5) for one to four runs, every number from their masked views: a hidden one has no field, so its
// cell stays empty, with no placeholder (rule 5, section 10); after an SE-type-only change the estimate and R² show while t,
// p, the interval and F wait (rule 10). A standard error the data can't give is marked in its cell, with its t, p and
// interval empty and the reason under the rows (section 8). Stata's layout: the interval as two columns, the fit as a
// labelled block, several runs as etable's estimate over its SE. No stars.
import { ESTIMATORS, type CoefView, type Effect, type Run, type RunView } from '@ceteris/contracts';
import { groupedBy, instrumentsOf, specNames, unitOf } from '@ceteris/project';
import { useId, type ReactNode } from 'react';
import { Teach } from '../../../ui/explain';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut, Name, Sentence, isolated } from '../../../ui/name';
import { formatAverage, formatCount, formatExact, formatFull, formatP, formatPercentageValue, formatR2, formatStat, formatValue } from '../../../ui/format';
import { Table, Td, Th } from '../../../ui/table';
import { estimatorOf } from './EstimatorChip';
import { inSeOrder, oncePerSe, seName } from './hypothesis';
import { noSeReasons, seCell, seIn, termLabel } from './noSe';
import type { Read } from './verdict';
import './shared.css';

/** On screen, the expanded view, or the exported report's Full precision. */
export type Precision = 'display' | 'full' | 'exact';

const FORMATS = {
  display: { value: formatValue, percent: formatPercentageValue, stat: formatStat, p: formatP, r2: formatR2 },
  full: { value: formatFull, percent: formatFull, stat: formatFull, p: formatFull, r2: formatFull },
  exact: { value: formatExact, percent: formatExact, stat: formatExact, p: formatExact, r2: formatExact },
};

/** The number formats a card uses (section 10): fixed decimals by kind, 8 significant digits expanded, or every digit. */
export const formats = (precision: Precision = 'display') => FORMATS[precision];

/** A shown number as the card draws it, carrying every digit for a copied table (section 10); a hidden one never gets here. */
export function Num({ x, format }: { x: number; format: (x: number) => string }) {
  return <span data-exact={formatExact(x)}>{format(x)}</span>;
}

/** The variable of interest's name, in its gradient (DESIGN.md, the No-Text Rule's exception). */
export const FocusName = ({ name, among }: { name: string; among: string[] }) => <Cut className="res-focus-name" name={name} among={among} />;

/** What clustered SEs group a run's rows by, as a word: the panel's units, or clusters of another column. */
export type RowGroups = 'units' | 'clusters';

/** What a run was asked for; its type leaves out whether the run was looked at, which only the view may answer (rule 5). */
export type Asked = Pick<Run, 'spec' | 'panel'>;

export type Column = {
  run: Asked;
  view: RunView;
  /** The run's variable of interest under its name in that run's frame, its row pinned under the headings; null when its snapshots name none. */
  focus: string | null;
  /** The heading beside other runs, such as "Run 2" with its looked-at mark: with one, a run alone is drawn as a column too. */
  title?: ReactNode;
  /** What tells the variable the run calls by a name from every other, so each has one row whatever a Rename made of its name (5.10); the name itself when left out. */
  variable?: (term: string) => string;
};

export type ResultsTableProps = {
  /** One to four runs, side by side when several. */
  columns: Column[];
  /** One run: the classical SEs for comparison. */
  classical?: boolean;
  precision?: Precision;
  /** One run: beside the rows-lost line, such as the SE type chip. */
  controls?: ReactNode;
  /** One run: under the fit in the pinned footer, such as the interpretation helpers. */
  footer?: ReactNode;
};

/** Whether the run carries the small-sample HC3 column beside its own SEs: never beside a clustered or an HC3 run (rule 10). */
export const hc3Column = (run: RunView) => run.seType !== 'HC3' && run.coefs.some((c) => c.hc3 !== undefined);
const seHead = (run: RunView) => `SE (${seName(run.seType)})`;

/** Under this many units or clusters a model's clustered SEs tend to be too small (rule 10). */
const FEW_CLUSTERS = 40;
/** How many units or clusters the run's rows fall in, when that is too few for its clustered SEs; null otherwise. */
export const fewClusters = ({ clusters }: RunView) => (clusters !== undefined && clusters < FEW_CLUSTERS ? clusters : null);

/** The warning beside a run whose clustered SEs rest on few units or clusters; nothing for another. */
export function FewClusters({ run, groups }: { run: RunView; groups: RowGroups }) {
  const few = fewClusters(run);
  return (
    few !== null && (
      <span className="res-few">
        <Icon name="alert" small />
        <span>
          Only {few} {groups}: clustered SEs tend to be too small with under {FEW_CLUSTERS}.
        </span>
      </span>
    )
  );
}

/** What a first-stage F under 10 means for the estimate and its SE (2SLS.3). */
export const Weak = () => (
  <>
    <b>Weak instruments by the rule of thumb of 10:</b> the estimate leans toward OLS’s and its standard error can’t be trusted.
  </>
);

/** Why a run's SEs can mislead, under its SE type in a table of several: few units, or weak instruments under those SEs. SeWarningsNote explains each once under the table. */
export function SeWarningsCell({ run, view }: { run: Asked; view: RunView }) {
  const few = fewClusters(view);
  return (
    <>
      {few !== null && (
        <span className="res-few">
          <Icon name="alert" small /> only {few} {groupedBy(run)}
        </span>
      )}
      {view.firstStage?.weak && (
        <span className="res-few">
          <Icon name="alert" small /> weak instruments
        </span>
      )}
    </>
  );
}

export function SeWarningsNote({ rows }: { rows: { run: Asked; view?: RunView | undefined }[] }) {
  const few = [...new Set(rows.filter(({ view }) => view && fewClusters(view) !== null).map(({ run }) => groupedBy(run)))];
  return (
    <>
      {few.length > 0 && (
        <p className="small">
          Clustered SEs tend to be too small with under {FEW_CLUSTERS} {few.join(' or ')}.
        </p>
      )}
      {rows.some(({ view }) => view?.firstStage?.weak) && (
        <p className="small">
          <Weak />
        </p>
      )}
    </>
  );
}

/** Why the run has its SE type and columns, in a few words (rule 10). */
export function seReason(run: RunView): string {
  const why = run.seType === 'cluster' ? `clustered by ${run.clusterBy ?? ''}` : run.seType === 'HC1' ? 'default' : 'your choice';
  return hc3Column(run) ? `${why} · + HC3, under 250 rows` : why;
}

/** "exper 2, tenure 1": the rows each variable's missing values cost, or empty when none. */
const lostBy = (run: RunView) =>
  Object.entries(run.rowsLost)
    .filter(([, n]) => n > 0)
    .map(([name, n]) => `${name} ${formatCount(n)}`)
    .join(', ');

export function rowsLostLine(run: RunView): string {
  const lost = lostBy(run);
  return lost ? `Rows lost to missing values: ${lost}` : '0 rows lost to missing values';
}

/** "= 0.03" or "< 0.0001", so a p value reads as a sentence. */
export const pText = (formatted: string) => (formatted.startsWith('<') ? formatted : `= ${formatted}`);

export function ResultsTable({ columns, precision, ...one }: ResultsTableProps) {
  const [only, ...others] = columns;
  if (!only) return null;
  return others.length === 0 && !only.title ? <OneRun {...only} precision={precision} {...one} /> : <Compared columns={columns} precision={precision} />;
}

/** The terms in the textbook's order: the model's own, the constant last. */
export const constLast = <T,>(items: T[], term: (item: T) => string) => [...items.filter((x) => term(x) !== 'const'), ...items.filter((x) => term(x) === 'const')];

function Sample({ run, view, controls }: Pick<Column, 'run' | 'view'> & { controls?: ReactNode }) {
  return (
    <p className="res-sample small">
      <span className="tn">
        <Sentence text={rowsLostLine(view)} names={Object.keys(view.rowsLost)} />
      </span>
      {controls}
      <span className="res-why">
        <span className="muted">{seReason(view)}</span>
        <InfoLink entry="se" />
      </span>
      <FewClusters run={view} groups={groupedBy(run)} />
    </p>
  );
}

type Pair = [string, ReactNode];

/** The fit's numbers that no SE type changes: the rows a model stands on, and its R-squareds once rule 5 shows them. */
export function fitPairs({ run, view, precision }: Pick<Column, 'run' | 'view'> & { precision?: Precision }): { sample: Pair[]; fit: Pair[] } {
  const f = formats(precision);
  const r2Of = (x: number) => <Num x={x} format={f.r2} />;
  const { panel } = view;
  const [fewest, average, most] = panel?.rowsPerUnit ?? [];
  const sample: Pair[] = [
    ['Number of obs', formatCount(view.n)],
    ...(panel && fewest !== undefined && average !== undefined && most !== undefined
      ? ([
          [`Units (${unitOf(run.spec) ?? ''})`, formatCount(panel.units)],
          ['Rows per unit: fewest', formatCount(fewest)],
          ['average', <Num key="average" x={average} format={formatAverage} />],
          ['most', formatCount(most)],
          ...(panel.belowMost > 0 ? ([[`units with fewer than ${formatCount(most)}`, formatCount(panel.belowMost)]] satisfies Pair[]) : []),
        ] satisfies Pair[])
      : []),
  ];
  const fit: Pair[] = [];
  if (view.fit.state !== 'hidden') {
    const three = view.fit.panel?.r2;
    if (three) for (const [name, r2] of Object.entries(three)) fit.push([`R-squared (${name})`, r2Of(r2)]);
    else if (view.fit.r2 !== undefined) fit.push([view.estimator === 'fe' ? 'R-squared (within)' : 'R-squared', r2Of(view.fit.r2)]);
    if (view.fit.adjR2 !== undefined) fit.push(['Adj R-squared', r2Of(view.fit.adjR2)]);
    if (view.fit.panel?.unitShare !== undefined) fit.push(['Error variance from units', r2Of(view.fit.panel.unitShare)]);
  }
  return { sample, fit };
}

type OverallF = { se: string; statistic: number; df: number[]; p: number };

/** The overall F by SE type of the runs looked at, and why the data can't give one, named by its SE type where there are several. */
export function overallF(runs: { se: string; view: RunView }[]): { fs: OverallF[]; noF: string[] } {
  const shown = runs.flatMap(({ se, view: { fit, panel } }) => (fit.state === 'shown' ? [{ se, f: fit.f, panel }] : []));
  const own = shown.flatMap(({ se, f }) => ('stat' in f ? [{ se, statistic: f.stat, df: f.df, p: f.p }] : []));
  // A fixed or random effects model's F is the model's own SE type's alone (P2.2).
  const others = shown.flatMap(({ f, panel }) => ('stat' in f && !panel ? [{ se: 'HC3', f: f.hc3 }, { se: 'classical', f: f.classical }] : []));
  const beside = others.flatMap(({ se, f }) => (f && 'statistic' in f ? [{ se, ...f }] : []));
  const noF = [...shown, ...others].flatMap(({ se, f }) => (f && 'unavailable' in f ? [`${runs.length > 1 ? `${se}: ` : ''}${f.unavailable}`] : []));
  return { fs: inSeOrder([...own, ...oncePerSe(beside).filter(({ se }) => !shown.some((run) => run.se === se))]), noF: [...new Set(noF)] };
}

const dfOf = (df: number[]) => df.map(formatCount).join(', ');
const ownDfs = (fs: OverallF[]) => new Set(fs.map((x) => dfOf(x.df))).size > 1;
const fHead = (fs: OverallF[]) => (ownDfs(fs) ? 'F' : `F(${dfOf(fs[0]?.df ?? [])})`);

export function FTable({ fs, precision }: { fs: OverallF[]; precision?: Precision }) {
  const f = formats(precision);
  return (
    <Table className="res-ftable">
      <thead>
        <tr>
          <Td />
          {fs.map((x, i) => (
            <Th key={i} scope="col" num>
              {x.se}
            </Th>
          ))}
        </tr>
      </thead>
      <tbody>
        <tr>
          <th scope="row">{fHead(fs)}</th>
          {fs.map((x, i) => (
            <Td key={i} num>
              {f.stat(x.statistic)}
            </Td>
          ))}
        </tr>
        {ownDfs(fs) && (
          <tr>
            <th scope="row">Degrees of freedom</th>
            {fs.map((x, i) => (
              <Td key={i} num>
                {dfOf(x.df)}
              </Td>
            ))}
          </tr>
        )}
        <tr>
          <th scope="row">Prob &gt; F</th>
          {fs.map((x, i) => (
            <Td key={i} num>
              {f.p(x.p)}
            </Td>
          ))}
        </tr>
      </tbody>
    </Table>
  );
}

/**
 * The fit as Stata's header block: label and value pairs, with F and Prob > F headed by SE type when there are several. A
 * fixed or random effects model's sits in two named groups, Sample, and Fit once rule 5 shows it (P2.2).
 */
function Fit({ run, view, precision }: Pick<Column, 'run' | 'view'> & { precision?: Precision }) {
  const f = formats(precision);
  const { sample, fit: pairs } = fitPairs({ run, view, precision });
  sample.push([view.seType === 'cluster' ? (groupedBy(run) === 'units' ? 'Units − 1 (df for t)' : 'Clusters − 1 (df for t)') : view.estimator === 're' ? 'Units − 1 (df for t)' : 'Residual df', formatCount(view.df)]);
  const { fs, noF } = overallF([{ se: seName(view.seType), view }]);
  const [only, ...more] = fs;
  if (only && more.length === 0) pairs.push([fHead(fs), f.stat(only.statistic)], ['Prob > F', f.p(only.p)]);
  return (
    <div className="res-fit tn">
      {view.panel ? (
        <>
          <Group name="Sample" pairs={sample} />
          {pairs.length > 0 && <Group name="Fit" pairs={pairs} />}
        </>
      ) : (
        <Pairs pairs={[...sample, ...pairs]} />
      )}
      {noF.map((why) => (
        <p key={why} className="small muted">
          {why}
        </p>
      ))}
      {more.length > 0 && <FTable fs={fs} precision={precision} />}
    </div>
  );
}

const Pairs = ({ pairs }: { pairs: Pair[] }) => (
  <dl className="res-pairs">
    {pairs.map(([name, value]) => (
      <div key={name}>
        <dt>{name}</dt>
        <dd>{value}</dd>
      </div>
    ))}
  </dl>
);

const Group = ({ name, pairs }: { name: string; pairs: Pair[] }) => (
  <div className="res-group" role="group" aria-label={name}>
    <b>{name}</b>
    <Pairs pairs={pairs} />
  </div>
);

export type CoefTableProps = {
  run: RunView;
  /** The variable of interest under its name in the run's frame: its row is lit, and pinned under the headings. */
  focus: string | null;
  /** The unit column of a fixed or random effects model; the unit effects fixed effects absorbs take the constant's row. */
  unit?: string | null;
  /** Only these rows, under the headings: the effects the result's reading gives (5.7). */
  only?: Read[];
  /** Only the estimates and their SEs, in a card too narrow for every column. */
  brief?: boolean;
  classical?: boolean;
  precision?: Precision;
};

/** Before the look a hidden estimate's cell says when it shows, in words only; the variable of interest's carries the rule's info link (5.5). */
export const Waits = ({ isFocus }: { isFocus: boolean }) => (
  <span className="res-waits muted">
    shows at the lock
    {isFocus && <InfoLink entry="lockrule" />}
  </span>
);

type Drawn = CoefView | ({ state: 'shown'; term: string } & Effect);

/** The coefficients under their headings, the interval as two columns under one heading (section 10). */
export function CoefTable({ run, focus, unit = null, only, brief = false, classical = false, precision }: CoefTableProps) {
  const f = formats(precision);
  const small = hc3Column(run);
  const showClassical = classical && run.seType !== 'classical';
  const waitsId = useId();
  const sesOf = (coef: Drawn) => [seIn(coef), ...(small ? [coef.hc3 && seIn(coef.hc3)] : []), ...(showClassical && 'classicalSe' in coef ? [coef.classicalSe] : [])];
  // Alone under its reading, a row's reason is the reading's own.
  const { reasons, whyOf } = noSeReasons(useId(), only ? [] : run.coefs.map((c) => ({ name: termLabel(c.term), ses: sesOf(c) })));
  const names = run.coefs.map((c) => termLabel(c.term));
  const heads: { head: string; span?: number }[] = [
    { head: 'Estimate' },
    { head: seHead(run) },
    ...(small ? [{ head: 'SE (HC3)' }] : []),
    ...(showClassical ? [{ head: 'SE (classical)' }] : []),
    ...(brief ? [] : small
      ? [{ head: `p (${seName(run.seType)})` }, { head: 'p (HC3)' }, { head: '[95% conf. interval, HC3]', span: 2 }]
      : [{ head: 't' }, { head: 'p' }, { head: '[95% conf. interval]', span: 2 }]),
  ];
  const row = (coef: Drawn, label?: string) => {
    const shown = coef.state === 'shown' ? coef : null;
    const own = shown && !('unavailable' in shown) ? shown : null;
    const hc3 = shown?.hc3 && !('unavailable' in shown.hc3) ? shown.hc3 : null;
    const ci = small ? hc3?.ci : own?.ci;
    const isFocus = coef.term === focus;
    const num = (x: number | undefined, format: (x: number) => string) => (x === undefined ? '' : <Num x={x} format={format} />);
    const ses = sesOf(coef);
    const cells: ReactNode[] = [
      coef.state !== 'hidden' ? num(coef.estimate, f.value) : <Waits isFocus={isFocus} />,
      ...ses.map((x) => x !== undefined && seCell(x, (n) => num(n, f.value))),
      ...(brief ? [] : [...(small ? [num(own?.p, f.p), num(hc3?.p, f.p)] : [num(own?.t, f.stat), num(own?.p, f.p)]), num(ci?.[0], f.value), num(ci?.[1], f.value)]),
    ];
    const whole = isolated(label ?? termLabel(coef.term), names);
    return (
      <tr key={label ?? coef.term} className={isFocus ? 'res-focus' : undefined} aria-describedby={shown ? undefined : waitsId}>
        <th scope="row" className="nm" title={whole} aria-label={whole}>
          {label !== undefined && label !== coef.term ? (
            <span className="res-focus-name">
              <Sentence text={label} names={names} />
            </span>
          ) : isFocus ? (
            <FocusName name={termLabel(coef.term)} among={names} />
          ) : (
            <Cut name={termLabel(coef.term)} among={names} />
          )}
        </th>
        {cells.map((cell, i) => (
          // The SE columns follow the estimate's.
          <Td key={i} num aria-describedby={whyOf(ses[i - 1])}>
            {cell}
          </Td>
        ))}
      </tr>
    );
  };
  const focusCoef = run.coefs.find((c) => c.term === focus);
  return (
    <>
      {run.coefs.some((c) => c.state !== 'shown') && (
        <span id={waitsId} hidden>
          shown when you lock the model
        </span>
      )}
      <Table className="res-table">
        <thead>
          <tr>
            <Th scope="col">Term</Th>
            {heads.map(({ head, span }) => (
              <Th key={head} scope="col" colSpan={span} num>
                {head}
              </Th>
            ))}
          </tr>
          {!only && focusCoef && row(focusCoef)}
        </thead>
        <tbody>
          {only ? only.map(({ effect, label }) => row({ state: 'shown', term: focus ?? '', ...effect }, label)) : constLast(run.coefs.filter((c) => c.term !== focus), (c) => c.term).map((c) => row(c))}
          {!only && run.panel?.absorbed !== undefined && (
            <tr>
              <th scope="row" className="muted res-absorbed">
                unit effects (<Name>{unit ?? ''}</Name>)
              </th>
              <Td num className="muted" colSpan={heads.reduce((columns, { span = 1 }) => columns + span, 0)}>
                {formatCount(run.panel.absorbed)} absorbed, no constant
              </Td>
            </tr>
          )}
        </tbody>
      </Table>
      {reasons}
    </>
  );
}

function OneRun({ run, view, focus, classical, precision, controls, footer }: Column & Omit<ResultsTableProps, 'columns'>) {
  return (
    <div className="res">
      <Sample run={run} view={view} controls={controls} />
      <div className="res-scroll" role="group" aria-label="Results table">
        <CoefTable run={view} focus={focus} unit={unitOf(run.spec)} classical={classical} precision={precision} />
      </div>
      <div className="res-foot small">
        <Fit run={run} view={view} precision={precision} />
        {footer}
      </div>
    </div>
  );
}

/** One run's cell for a term, as etable prints it: the estimate, then its SE in parentheses under it; nothing for what the view withholds. */
function CompareCell({ coef, precision }: { coef: CoefView | undefined; precision?: Precision }) {
  if (!coef) return null;
  const f = formats(precision);
  return (
    <>
      {coef.state !== 'hidden' && (
        <span className="res-est">
          <Num x={coef.estimate} format={f.value} />
        </span>
      )}
      {!('unavailable' in coef) ? (
        <span className="muted">
          (<Num x={coef.se} format={f.value} />)
        </span>
      ) : (
        <span className="muted">(can’t be given)</span>
      )}
    </>
  );
}

function Compared({ columns, precision }: Pick<ResultsTableProps, 'columns' | 'precision'>) {
  // The intercept is no variable, and a column can be called const once no model reads it by that name.
  const variableOf = (term: string, { variable }: Column) => (term === 'const' ? '' : (variable?.(term) ?? term));
  const called = new Map<string, Set<string>>();
  for (const column of columns)
    for (const { term } of column.view.coefs) if (term !== column.focus) called.set(variableOf(term, column), (called.get(variableOf(term, column)) ?? new Set()).add(term));
  const labelled = (each: string[]) => isolated(each.join(' / '), each.length > 1 ? each : []);
  const others = constLast([...called].map(([key, terms]) => ({ key, label: labelled([...terms].map(termLabel)) })), ({ key }) => (key === '' ? 'const' : ''));
  const focusLabel = labelled([...new Set(columns.flatMap(({ focus }) => focus ?? []))]);
  const names = [focusLabel, ...others.map(({ label }) => label)];
  const termRow = (key: string, title: string, coefOf: (column: Column) => CoefView | undefined, isFocus = false) => (
    <tr key={key} className={isFocus ? 'res-focus' : undefined}>
      <th scope="row" className="nm" title={title} aria-label={title}>
        {isFocus ? <FocusName name={title} among={names} /> : <Cut name={title} among={names} />}
      </th>
      {columns.map((column) => (
        <Td key={column.view.runId} num>
          <CompareCell coef={coefOf(column)} precision={precision} />
        </Td>
      ))}
    </tr>
  );
  const summaryRow = (name: string, value: (column: Column) => ReactNode) => (
    <tr>
      <th scope="row">{name}</th>
      {columns.map((column) => (
        <Td key={column.view.runId} num>
          {value(column)}
        </Td>
      ))}
    </tr>
  );
  const f = formats(precision);
  const byUnit = (view: RunView) => ESTIMATORS[view.estimator].byUnit;
  /** One of the R-squared rows' cells: 2SLS has neither, and a run has only its own estimator's. */
  const r2 = (view: RunView, own: boolean, x: number | undefined) => (view.estimator === '2sls' ? <span className="muted">none for 2SLS</span> : own && x !== undefined && <Num x={x} format={f.r2} />);
  return (
    <div className="res">
      <div className="res-scroll" role="group" aria-label="Results table">
        <Table className="res-table res-compare">
          <thead>
            <tr>
              <Th scope="col">Term</Th>
              {columns.map(({ view, title }) => (
                <Th key={view.runId} scope="col" num>
                  {title}
                </Th>
              ))}
            </tr>
            {focusLabel &&
              termRow(
                'focus',
                focusLabel,
                ({ view, focus }) => view.coefs.find((c) => c.term === focus),
                true,
              )}
          </thead>
          <tbody>
            {others.map(({ key, label }) => termRow(key, label, (column) => column.view.coefs.find((c) => c.term !== column.focus && variableOf(c.term, column) === key)))}
          </tbody>
          <tfoot>
            {summaryRow('Observations', ({ view }) => formatCount(view.n))}
            {(columns.some(({ view }) => view.estimator !== 'ols') || new Set(columns.map(({ run }) => run.panel !== null)).size > 1) && summaryRow('Estimator', ({ run }) => estimatorOf(run))}
            {columns.some(({ view }) => view.estimator === '2sls') &&
              summaryRow('Instruments', ({ run: { spec } }) => (
                <span className="res-names">
                  <Sentence text={instrumentsOf(spec)} names={specNames(spec)} />
                </span>
              ))}
            {columns.some(({ view }) => !byUnit(view) && view.estimator !== '2sls') && summaryRow('R-squared', ({ view }) => r2(view, !byUnit(view), view.fit.state === 'hidden' ? undefined : view.fit.r2))}
            {columns.some(({ view }) => byUnit(view)) &&
              summaryRow('R-squared (within)', ({ view }) => r2(view, byUnit(view), view.fit.state === 'hidden' ? undefined : (view.fit.panel?.r2?.within ?? view.fit.r2)))}
            {summaryRow('SE type', ({ run, view }) => (
              <>
                {view.seType === 'cluster' ? <span className="res-names">clustered by <Name>{view.clusterBy ?? ''}</Name></span> : view.seType}
                <SeWarningsCell run={run} view={view} />
              </>
            ))}
          </tfoot>
        </Table>
      </div>
      <div className="res-foot small">
        <SeWarningsNote rows={columns} />
        <p className="res-stats">
          <span>Estimate (SE), the SE under each run&rsquo;s own type. Each run&rsquo;s own table has its t, p and interval.</span>
          <InfoLink entry="se" />
        </p>
      </div>
      <Teach>
        Until a run is looked at, the variable of interest&rsquo;s row shows only its standard error, and R-squared waits; its estimate and R-squared show
        early only when the SE type alone changed since a look. Comparing them across runs would give the result away.
      </Teach>
    </div>
  );
}

/**
 * A ref for the row holding the results table and the tests beside it: the tests go under the table while its columns
 * don't fit beside them, and its card keeps the height it would have beside them (5.7).
 */
export function testsUnderWideTable(row: HTMLElement | null) {
  if (!row) return;
  const step = row.closest('.step-body');
  const fit = () => {
    const scrollers = [step, ...row.querySelectorAll('.panel-body')].filter((scroller) => scroller !== null);
    const scrolled = scrollers.map((scroller) => scroller.scrollTop);
    // Measured side by side: under the table the tests free its whole width, which says nothing of the room beside them.
    delete row.dataset.stacked;
    const table = row.querySelector('.res-scroll');
    if (table && table.scrollWidth > table.clientWidth && getComputedStyle(row).flexDirection !== 'column') {
      row.style.setProperty('--beside', `${String(row.offsetHeight)}px`);
      row.dataset.stacked = '';
    }
    // The side-by-side layout pulled the step's scroll, and a card's own, up while it was measured.
    for (const [i, scroller] of scrollers.entries()) scroller.scrollTop = scrolled[i] ?? 0;
  };
  fit();
  const resized = new ResizeObserver(fit);
  resized.observe(row);
  // Under the table the row is as tall as its cards, so only the step and the cards above say the room changed.
  if (step) for (const sized of [step, ...step.children]) resized.observe(sized);
  const changed = new MutationObserver(fit);
  changed.observe(row, { childList: true, subtree: true, characterData: true });
  return () => {
    resized.disconnect();
    changed.disconnect();
  };
}
