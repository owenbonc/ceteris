// The regression table (5.5) for one to four runs, from their masked views: a hidden number has no field, so its cell
// stays empty, with no placeholder (rule 5, section 10); after an SE-type-only change the estimate and R² show while t,
// p, the interval and F wait (rule 10). Stata's layout: the interval as two columns, the fit as a labelled block. No stars.
import type { CoefView, RunView } from '@ceteris/contracts';
import { useId, type ReactNode } from 'react';
import { Teach } from '../../../ui/explain';
import { InfoLink } from '../../../ui/help';
import { formatCount, formatExact, formatFull, formatP, formatPercentageValue, formatR2, formatStat, formatValue } from '../../../ui/format';
import { Table, Td, Th } from '../../../ui/table';
import { seName } from './hypothesis';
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

export type ResultsTableProps = {
  /** One to four runs, side by side when several. */
  runs: RunView[];
  /**
   * Each run's variable of interest under its name in that run's frame, in the runs' order: its row is pinned under the
   * headings. null for a run whose snapshots name none, which pins no row.
   */
  focus: (string | null)[];
  /** Column headings for several runs, such as "Run 2" with its looked-at mark. */
  titles?: ReactNode[];
  /** The classical SEs for comparison. */
  classical?: boolean;
  precision?: Precision;
  /** Beside the rows-lost line, such as the SE type chip. */
  controls?: ReactNode;
  /** Under the fit in the pinned footer, such as the interpretation helpers. */
  footer?: ReactNode;
};

/** Whether the run carries the small-sample HC3 column beside its own SEs: never beside a clustered or an HC3 run (rule 10). */
const hc3Column = (run: RunView) => run.seType !== 'HC3' && run.coefs.some((c) => c.hc3 !== undefined);
const label = (term: string) => (term === 'const' ? 'constant' : term);
const seHead = (run: RunView) => `SE (${seName(run.seType)})`;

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

export function ResultsTable(props: ResultsTableProps) {
  const [only, ...others] = props.runs;
  if (!only) return null;
  return others.length === 0 ? <OneRun run={only} {...props} /> : <Compared {...props} />;
}

/** The terms in the textbook's order: the model's own, the constant last. */
const constLast = <T,>(items: T[], term: (item: T) => string) => [...items.filter((x) => term(x) !== 'const'), ...items.filter((x) => term(x) === 'const')];

function Sample({ run, controls }: { run: RunView; controls?: ReactNode }) {
  return (
    <p className="res-sample small">
      <span className="tn">{rowsLostLine(run)}</span>
      {controls}
      <span className="res-why">
        <span className="muted">{seReason(run)}</span>
        <InfoLink entry="se" />
      </span>
    </p>
  );
}

/** The fit as Stata's header block: label and value pairs, with F and Prob > F headed by SE type when there are several. */
function Fit({ run, precision }: { run: RunView; precision?: Precision }) {
  const f = formats(precision);
  const pairs: [string, string][] = [
    ['Number of obs', formatCount(run.n)],
    ['Residual df', formatCount(run.df)],
  ];
  if (run.fit.state !== 'hidden') pairs.push(['R-squared', f.r2(run.fit.r2)], ['Adj R-squared', f.r2(run.fit.adjR2)]);
  const F = run.fit.state === 'shown' ? run.fit.f : null;
  const fs = F
    ? [{ se: seName(run.seType), statistic: F.stat, p: F.p }, ...(F.hc3 ? [{ se: 'HC3', ...F.hc3 }] : []), ...(F.classical ? [{ se: 'classical', ...F.classical }] : [])]
    : [];
  const fHead = F && `F(${F.df.map(formatCount).join(', ')})`;
  if (fHead && fs.length === 1) pairs.push([fHead, f.stat(F.stat)], ['Prob > F', f.p(F.p)]);
  return (
    <div className="res-fit tn">
      <dl className="res-pairs">
        {pairs.map(([name, value]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{value}</dd>
          </div>
        ))}
      </dl>
      {fHead && fs.length > 1 && (
        <Table className="res-ftable">
          <thead>
            <tr>
              <Td />
              {fs.map((x) => (
                <Th key={x.se} scope="col" num>
                  {x.se}
                </Th>
              ))}
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">{fHead}</th>
              {fs.map((x) => (
                <Td key={x.se} num>
                  {f.stat(x.statistic)}
                </Td>
              ))}
            </tr>
            <tr>
              <th scope="row">Prob &gt; F</th>
              {fs.map((x) => (
                <Td key={x.se} num>
                  {f.p(x.p)}
                </Td>
              ))}
            </tr>
          </tbody>
        </Table>
      )}
    </div>
  );
}

export type CoefTableProps = {
  run: RunView;
  /** The variable of interest under its name in the run's frame: its row is lit, and pinned under the headings. */
  focus: string | null;
  /** Only the variable of interest's row, under the headings: Result's line under its reading (5.7). */
  only?: boolean;
  classical?: boolean;
  precision?: Precision;
};

/** The coefficients under their headings, the interval as two columns under one heading (section 10). */
export function CoefTable({ run, focus, only = false, classical = false, precision }: CoefTableProps) {
  const f = formats(precision);
  const small = hc3Column(run);
  const showClassical = classical && run.seType !== 'classical';
  const waitsId = useId();
  const heads: { head: string; span?: number }[] = [
    { head: 'Estimate' },
    { head: seHead(run) },
    ...(small ? [{ head: 'SE (HC3)' }] : []),
    ...(showClassical ? [{ head: 'SE (classical)' }] : []),
    ...(small
      ? [{ head: `p (${seName(run.seType)})` }, { head: 'p (HC3)' }, { head: '[95% conf. interval, HC3]', span: 2 }]
      : [{ head: 't' }, { head: 'p' }, { head: '[95% conf. interval]', span: 2 }]),
  ];
  const row = (coef: CoefView) => {
    const shown = coef.state === 'shown' ? coef : null;
    const ci = small ? shown?.hc3?.ci : shown?.ci;
    // Before the look the variable of interest's estimate cell says when it shows, with the rule's info link (5.5).
    const waiting = (
      <span className="res-waits muted">
        shows at the lock
        <InfoLink entry="lockrule" />
      </span>
    );
    const cells: ReactNode[] = [
      coef.state !== 'hidden' ? f.value(coef.estimate) : coef.term === focus ? waiting : '',
      f.value(coef.se),
      ...(small ? [coef.hc3 ? f.value(coef.hc3.se) : ''] : []),
      ...(showClassical ? [f.value(coef.classicalSe)] : []),
      ...(small ? [shown ? f.p(shown.p) : '', shown?.hc3 ? f.p(shown.hc3.p) : ''] : [shown ? f.stat(shown.t) : '', shown ? f.p(shown.p) : '']),
      ci ? f.value(ci[0]) : '',
      ci ? f.value(ci[1]) : '',
    ];
    return (
      <tr key={coef.term} className={coef.term === focus ? 'res-focus' : undefined} aria-describedby={shown ? undefined : waitsId}>
        <th scope="row" className="nm" title={label(coef.term)}>
          {label(coef.term)}
        </th>
        {cells.map((cell, i) => (
          <Td key={i} num>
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
        <tbody>{only ? focusCoef && row(focusCoef) : constLast(run.coefs.filter((c) => c.term !== focus), (c) => c.term).map(row)}</tbody>
      </Table>
    </>
  );
}

function OneRun({ run, focus: [focus = null], classical = false, precision, controls, footer }: ResultsTableProps & { run: RunView }) {
  return (
    <div className="res">
      <Sample run={run} controls={controls} />
      <div className="res-scroll">
        <CoefTable run={run} focus={focus} classical={classical} precision={precision} />
      </div>
      <div className="res-foot small">
        <Fit run={run} precision={precision} />
        {footer}
      </div>
    </div>
  );
}

/** One run's cell for a term: what its view carries, one line each, and nothing for what it withholds. */
function CompareCell({ run, coef, classical, precision }: { run: RunView; coef: CoefView | undefined; classical: boolean; precision?: Precision }) {
  if (!coef) return null;
  const f = formats(precision);
  const small = hc3Column(run);
  const shown = coef.state === 'shown' ? coef : null;
  return (
    <>
      {coef.state !== 'hidden' && <span className="res-est">{f.value(coef.estimate)}</span>}
      <span className="muted">({f.value(coef.se)})</span>
      {small && coef.hc3 && <span className="muted">HC3 ({f.value(coef.hc3.se)})</span>}
      {classical && run.seType !== 'classical' && <span className="muted">classical ({f.value(coef.classicalSe)})</span>}
      {shown && (small && shown.hc3 ? <span>p {pText(f.p(shown.p))} · HC3 p {pText(f.p(shown.hc3.p))}</span> : <span>t = {f.stat(shown.t)} · p {pText(f.p(shown.p))}</span>)}
      {shown && <span className="muted">CI {(small && shown.hc3 ? shown.hc3.ci : shown.ci).map((x) => f.value(x)).join(' to ')}</span>}
    </>
  );
}

function Compared({ runs, focus, titles, classical = false, precision, controls, footer }: ResultsTableProps) {
  const others = constLast([...new Set(runs.flatMap((run, i) => run.coefs.map((c) => c.term).filter((t) => t !== focus[i])))], (t) => t);
  const focusLabel = [...new Set(focus.filter((name) => name !== null))].join(' / ');
  const termRow = (key: string, name: string, coefOf: (run: RunView, i: number) => CoefView | undefined, className?: string) => (
    <tr key={key} className={className}>
      <th scope="row" className="nm" title={name}>
        {name}
      </th>
      {runs.map((run, i) => (
        <Td key={run.runId} num>
          <CompareCell run={run} coef={coefOf(run, i)} classical={classical} precision={precision} />
        </Td>
      ))}
    </tr>
  );
  const fitRow = (name: string, value: (run: RunView) => ReactNode) => (
    <tr>
      <th scope="row">{name}</th>
      {runs.map((run) => (
        <Td key={run.runId} num>
          {value(run)}
        </Td>
      ))}
    </tr>
  );
  const f = formats(precision);
  return (
    <div className="res">
      {controls && <p className="res-sample small">{controls}</p>}
      <div className="res-scroll">
        <Table className="res-table res-compare">
          <thead>
            <tr>
              <Th scope="col">Term</Th>
              {runs.map((run, i) => (
                <Th key={run.runId} scope="col" num>
                  {titles?.[i] ?? `Run ${String(i + 1)}`}
                  <span className="res-se muted">{seName(run.seType)}</span>
                  <span className="res-se muted">{seReason(run)}</span>
                </Th>
              ))}
            </tr>
            {focusLabel &&
              termRow(
                'focus',
                focusLabel,
                (run, i) => run.coefs.find((c) => c.term === focus[i]),
                'res-focus',
              )}
          </thead>
          <tbody>
            {others.map((term) =>
              termRow(term, label(term), (run, i) => (term === focus[i] ? undefined : run.coefs.find((c) => c.term === term))),
            )}
          </tbody>
          <tfoot>
            {fitRow('R²', (run) => run.fit.state !== 'hidden' && f.r2(run.fit.r2))}
            {fitRow('adjusted R²', (run) => run.fit.state !== 'hidden' && f.r2(run.fit.adjR2))}
            {fitRow(
              'F',
              (run) =>
                run.fit.state === 'shown' && (
                  <>
                    F({run.fit.f.df.map(formatCount).join(', ')}) = {f.stat(run.fit.f.stat)}
                    <span className="res-se muted">p {pText(f.p(run.fit.f.p))}</span>
                  </>
                ),
            )}
            {fitRow('n', (run) => formatCount(run.n))}
            {fitRow('df', (run) => formatCount(run.df))}
            {fitRow('rows lost', (run) => lostBy(run) || '0')}
          </tfoot>
        </Table>
      </div>
      <div className="res-foot small">
        <p className="res-stats">
          <span>Each cell: the estimate, then its SE in brackets under the run's SE type.</span>
          <InfoLink entry="se" />
        </p>
        {footer}
      </div>
      <Teach>
        Until a run is looked at, the variable of interest’s row shows its standard errors, and its t, p, confidence interval and F wait; its estimate and
        R² wait too, unless only the SE type changed since a look. Comparing them across runs would give the result away.
      </Teach>
    </div>
  );
}
