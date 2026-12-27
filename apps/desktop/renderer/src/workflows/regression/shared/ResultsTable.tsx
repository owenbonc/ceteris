// The regression table (5.5) for one to four runs, from their masked views: a hidden number has no field, so its cell
// stays empty, with no placeholder (rule 5, section 10); after an SE-type-only change the estimate and R² show while t,
// p, the interval and F wait (rule 10). A standard error the data can't give is marked in its cell, with its t, p and
// interval empty and the reason under the rows (section 8). Stata's layout: the interval as two columns, the fit as a
// labelled block, several runs as etable's estimate over its SE. No stars.
import type { CoefView, Effect, RunView } from '@ceteris/contracts';
import { useId, type ReactNode } from 'react';
import { Teach } from '../../../ui/explain';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut, Name, Sentence, isolated } from '../../../ui/name';
import { formatAverage, formatCount, formatExact, formatFull, formatP, formatPercentageValue, formatR2, formatStat, formatValue } from '../../../ui/format';
import { Table, Td, Th } from '../../../ui/table';
import { estimatorLabel } from './EstimatorChip';
import { oncePerSe, seName } from './hypothesis';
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
const FocusName = ({ name, among }: { name: string; among: string[] }) => <Cut className="res-focus-name" name={name} among={among} />;

/** What clustered SEs group a run's rows by, as a word: the panel's units, or clusters of another column. */
export type RowGroups = 'units' | 'clusters';

export type ResultsTableProps = {
  /** One to four runs, side by side when several. */
  runs: RunView[];
  /**
   * Each run's variable of interest under its name in that run's frame, in the runs' order: its row is pinned under the
   * headings. null for a run whose snapshots name none, which pins no row.
   */
  focus: (string | null)[];
  /** Each run's unit column in its own frame for a fixed or random effects model, null for OLS (P2.2); left out when every run is OLS. */
  units?: (string | null)[];
  /** What each run's clustered SEs group its rows by, which the fit and the warning that they are few name (P2.2). */
  groups: RowGroups[];
  /** Several runs: whether each was asked for on a panel, where OLS is pooled OLS (P2.2). */
  pooled?: boolean[];
  /** Several runs: what tells the variable a run calls by a name from every other, so each has one row whatever a Rename made of its name (5.10). */
  variables?: ((term: string) => string)[];
  /** Several runs: each 2SLS run's instruments and what they are for (P2.3). */
  instruments?: ReactNode[];
  /** Column headings for runs side by side, such as "Run 2" with its looked-at mark: with them, one run is a column too. */
  titles?: ReactNode[];
  /** One run: the classical SEs for comparison. */
  classical?: boolean;
  precision?: Precision;
  /** One run: beside the rows-lost line, such as the SE type chip. */
  controls?: ReactNode;
  /** One run: under the fit in the pinned footer, such as the interpretation helpers. */
  footer?: ReactNode;
};

/** Whether the run carries the small-sample HC3 column beside its own SEs: never beside a clustered or an HC3 run (rule 10). */
const hc3Column = (run: RunView) => run.seType !== 'HC3' && run.coefs.some((c) => c.hc3 !== undefined);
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
export function SeWarningsCell({ run, groups }: { run: RunView; groups: RowGroups }) {
  const few = fewClusters(run);
  return (
    <>
      {few !== null && (
        <span className="res-few">
          <Icon name="alert" small /> only {few} {groups}
        </span>
      )}
      {run.firstStage?.weak && (
        <span className="res-few">
          <Icon name="alert" small /> weak instruments
        </span>
      )}
    </>
  );
}

export function SeWarningsNote({ rows }: { rows: { run: RunView | undefined; groups: RowGroups }[] }) {
  const few = [...new Set(rows.filter(({ run }) => run && fewClusters(run) !== null).map(({ groups }) => groups))];
  return (
    <>
      {few.length > 0 && (
        <p className="small">
          Clustered SEs tend to be too small with under {FEW_CLUSTERS} {few.join(' or ')}.
        </p>
      )}
      {rows.some(({ run }) => run?.firstStage?.weak) && (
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

export function ResultsTable(props: ResultsTableProps) {
  const [only, ...others] = props.runs;
  if (!only) return null;
  return others.length === 0 && !props.titles ? <OneRun run={only} {...props} /> : <Compared {...props} />;
}

/** The terms in the textbook's order: the model's own, the constant last. */
const constLast = <T,>(items: T[], term: (item: T) => string) => [...items.filter((x) => term(x) !== 'const'), ...items.filter((x) => term(x) === 'const')];

function Sample({ run, groups, controls }: { run: RunView; groups: RowGroups; controls?: ReactNode }) {
  return (
    <p className="res-sample small">
      <span className="tn">
        <Sentence text={rowsLostLine(run)} names={Object.keys(run.rowsLost)} />
      </span>
      {controls}
      <span className="res-why">
        <span className="muted">{seReason(run)}</span>
        <InfoLink entry="se" />
      </span>
      <FewClusters run={run} groups={groups} />
    </p>
  );
}

type Pair = [string, string];

/**
 * The fit as Stata's header block: label and value pairs, with F and Prob > F headed by SE type when there are several. A
 * fixed or random effects model's sits in two named groups, Sample, and Fit once rule 5 shows it (P2.2).
 */
function Fit({ run, unit, groups, precision }: { run: RunView; unit: string | null; groups: RowGroups; precision?: Precision }) {
  const f = formats(precision);
  const { panel } = run;
  const [fewest, average, most] = panel?.rowsPerUnit ?? [];
  const sample: Pair[] = [
    ['Number of obs', formatCount(run.n)],
    ...(panel && fewest !== undefined && average !== undefined && most !== undefined
      ? ([
          [`Units (${unit ?? ''})`, formatCount(panel.units)],
          ['Rows per unit: fewest', formatCount(fewest)],
          ['average', formatAverage(average)],
          ['most', formatCount(most)],
          ...(panel.belowMost > 0 ? ([[`units with fewer than ${formatCount(most)}`, formatCount(panel.belowMost)]] satisfies Pair[]) : []),
        ] satisfies Pair[])
      : []),
    [run.seType === 'cluster' ? (groups === 'units' ? 'Units − 1 (df for t)' : 'Clusters − 1 (df for t)') : run.estimator === 're' ? 'Units − 1 (df for t)' : 'Residual df', formatCount(run.df)],
  ];
  const pairs: Pair[] = [];
  if (run.fit.state !== 'hidden') {
    const three = run.fit.panel?.r2;
    if (three) for (const [name, r2] of Object.entries(three)) pairs.push([`R-squared (${name})`, f.r2(r2)]);
    else if (run.fit.r2 !== undefined) pairs.push([run.estimator === 'fe' ? 'R-squared (within)' : 'R-squared', f.r2(run.fit.r2)]);
    if (run.fit.adjR2 !== undefined) pairs.push(['Adj R-squared', f.r2(run.fit.adjR2)]);
    if (run.fit.panel?.unitShare !== undefined) pairs.push(['Error variance from units', f.r2(run.fit.panel.unitShare)]);
  }
  const F = run.fit.state === 'shown' && 'stat' in run.fit.f ? run.fit.f : null;
  // A fixed or random effects model's F is the model's own SE type's alone (P2.2).
  const others = panel ? [] : [
    { se: 'HC3', f: F?.hc3 },
    { se: 'classical', f: F?.classical },
  ];
  const beside = others.flatMap(({ se, f }) => (f && 'statistic' in f ? [{ se, ...f }] : []));
  const fs = F ? oncePerSe([{ se: seName(run.seType), statistic: F.stat, df: F.df, p: F.p }, ...beside]) : [];
  const noF = run.fit.state === 'shown' ? [run.fit.f, ...others.map((other) => other.f)].flatMap((f) => (f && 'unavailable' in f ? [f.unavailable] : [])) : [];
  const dfOf = (df: number[]) => df.map(formatCount).join(', ');
  const ownDfs = new Set(fs.map((x) => dfOf(x.df))).size > 1;
  const fHead = F && (ownDfs ? 'F' : `F(${dfOf(F.df)})`);
  if (fHead && fs.length === 1) pairs.push([fHead, f.stat(F.stat)], ['Prob > F', f.p(F.p)]);
  return (
    <div className="res-fit tn">
      {panel ? (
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
            {ownDfs && (
              <tr>
                <th scope="row">Degrees of freedom</th>
                {fs.map((x) => (
                  <Td key={x.se} num>
                    {dfOf(x.df)}
                  </Td>
                ))}
              </tr>
            )}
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
    // Before the look a hidden estimate's cell says when it shows, in words only; the variable of interest's carries the rule's info link (5.5).
    const waiting = (
      <span className="res-waits muted">
        shows at the lock
        {isFocus && <InfoLink entry="lockrule" />}
      </span>
    );
    const num = (x: number | undefined, format: (x: number) => string) => (x === undefined ? '' : <Num x={x} format={format} />);
    const ses = sesOf(coef);
    const cells: ReactNode[] = [
      coef.state !== 'hidden' ? num(coef.estimate, f.value) : waiting,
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

function OneRun({ run, focus: [focus = null], units: [unit = null] = [], groups: [groups = 'clusters'], classical = false, precision, controls, footer }: ResultsTableProps & { run: RunView }) {
  return (
    <div className="res">
      <Sample run={run} groups={groups} controls={controls} />
      <div className="res-scroll" role="group" aria-label="Results table">
        <CoefTable run={run} focus={focus} unit={unit} classical={classical} precision={precision} />
      </div>
      <div className="res-foot small">
        <Fit run={run} unit={unit} groups={groups} precision={precision} />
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

function Compared({ runs, focus, groups, pooled = [], variables = [], instruments = [], titles, precision }: ResultsTableProps) {
  // The intercept is no variable, and a column can be called const once no model reads it by that name.
  const variable = (term: string, i: number) => (term === 'const' ? '' : (variables[i]?.(term) ?? term));
  const called = new Map<string, Set<string>>();
  for (const [i, run] of runs.entries())
    for (const { term } of run.coefs) if (term !== focus[i]) called.set(variable(term, i), (called.get(variable(term, i)) ?? new Set()).add(term));
  const labelled = (each: string[]) => isolated(each.join(' / '), each.length > 1 ? each : []);
  const others = constLast([...called].map(([key, terms]) => ({ key, label: labelled([...terms].map(termLabel)) })), ({ key }) => (key === '' ? 'const' : ''));
  const focusLabel = labelled([...new Set(focus.filter((name) => name !== null))]);
  const names = [focusLabel, ...others.map(({ label }) => label)];
  const termRow = (key: string, title: string, coefOf: (run: RunView, i: number) => CoefView | undefined, className?: string) => (
    <tr key={key} className={className}>
      <th scope="row" className="nm" title={title} aria-label={title}>
        {key === 'focus' ? <FocusName name={title} among={names} /> : <Cut name={title} among={names} />}
      </th>
      {runs.map((run, i) => (
        <Td key={run.runId} num>
          <CompareCell coef={coefOf(run, i)} precision={precision} />
        </Td>
      ))}
    </tr>
  );
  const summaryRow = (name: string, value: (run: RunView, i: number) => ReactNode) => (
    <tr>
      <th scope="row">{name}</th>
      {runs.map((run, i) => (
        <Td key={run.runId} num>
          {value(run, i)}
        </Td>
      ))}
    </tr>
  );
  const f = formats(precision);
  /** One of the R-squared rows' cells: 2SLS has neither, and a run has only its own estimator's. */
  const r2 = (run: RunView, own: boolean, x: number | undefined) => (run.estimator === '2sls' ? <span className="muted">none for 2SLS</span> : own && x !== undefined && <Num x={x} format={f.r2} />);
  return (
    <div className="res">
      <div className="res-scroll" role="group" aria-label="Results table">
        <Table className="res-table res-compare">
          <thead>
            <tr>
              <Th scope="col">Term</Th>
              {runs.map((run, i) => (
                <Th key={run.runId} scope="col" num>
                  {titles?.[i] ?? `Run ${String(i + 1)}`}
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
            {others.map(({ key, label }) => termRow(key, label, (run, i) => run.coefs.find((c) => c.term !== focus[i] && variable(c.term, i) === key)))}
          </tbody>
          <tfoot>
            {summaryRow('Observations', (run) => formatCount(run.n))}
            {(runs.some((run) => run.estimator !== 'ols') || new Set(pooled).size > 1) && summaryRow('Estimator', (run, i) => estimatorLabel(run.estimator, pooled[i] ?? false))}
            {instruments.some(Boolean) && summaryRow('Instruments', (_, i) => <span className="res-names">{instruments[i]}</span>)}
            {runs.some((run) => !run.panel && run.estimator !== '2sls') && summaryRow('R-squared', (run) => r2(run, !run.panel, run.fit.state === 'hidden' ? undefined : run.fit.r2))}
            {runs.some((run) => run.panel) &&
              summaryRow('R-squared (within)', (run) => r2(run, run.panel !== undefined, run.fit.state === 'hidden' ? undefined : (run.fit.panel?.r2?.within ?? run.fit.r2)))}
            {summaryRow('SE type', (run, i) => (
              <>
                {run.seType === 'cluster' ? <span className="res-names">clustered by <Name>{run.clusterBy ?? ''}</Name></span> : run.seType}
                <SeWarningsCell run={run} groups={groups[i] ?? 'clusters'} />
              </>
            ))}
          </tfoot>
        </Table>
      </div>
      <div className="res-foot small">
        <SeWarningsNote rows={runs.map((run, i) => ({ run, groups: groups[i] ?? 'clusters' }))} />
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
