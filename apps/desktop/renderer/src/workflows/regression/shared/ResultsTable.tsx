// The regression table (5.5) for one to four runs, from their masked views: a hidden number has no field, so it has no
// cell and no placeholder (rule 5); after an SE-type-only change the estimate and R² show while t, p, CI and F wait
// (rule 10). No significance stars.
import type { CoefView, RunView } from '@ceteris/contracts';
import type { ReactNode } from 'react';
import { InfoLink } from '../../../ui/help';
import { formatCount, formatFull, formatP, formatValue } from '../../../ui/format';
import { seName } from './hypothesis';
import './shared.css';

export type Precision = 'display' | 'full';

/** The number formats a card uses: 4 significant figures, or every digit in its expanded view (section 10). */
export const formats = (precision: Precision = 'display') => (precision === 'full' ? { value: formatFull, p: formatFull } : { value: formatValue, p: formatP });

export type ResultsTableProps = {
  /** One to four runs, side by side when several. */
  runs: RunView[];
  /** The variable of interest under its name in the runs' frames: its row is pinned under the headings. */
  focus: string;
  /** Column headings for several runs, such as "Run 2". */
  titles?: string[];
  /** The classical SEs for comparison (one run). */
  classical?: boolean;
  precision?: Precision;
  /** Beside the rows-lost line, such as the SE type chip (one run). */
  controls?: ReactNode;
  /** More of the pinned footer, such as the interpretation helpers. */
  footer?: ReactNode;
};

const hasHc3 = (run: RunView) => run.coefs.some((c) => c.hc3 !== undefined);
const label = (term: string) => (term === 'const' ? 'constant' : term);
const seHead = (run: RunView) => `SE (${seName(run.seType)})`;

/** Why the run has its SE type and columns, in a few words (rule 10). */
export function seReason(run: RunView): string {
  const why = run.seType === 'cluster' ? `clustered by ${run.clusterBy ?? ''}` : run.seType === 'HC1' ? 'default' : 'your choice';
  return hasHc3(run) ? `${why} · + HC3, under 250 rows` : why;
}

export function rowsLostLine(run: RunView): string {
  const lost = Object.entries(run.rowsLost).filter(([, n]) => n > 0);
  if (lost.length === 0) return '0 rows lost to missing values';
  return `Rows lost to missing values: ${lost.map(([name, n]) => `${name} ${formatCount(n)}`).join(', ')}`;
}

export function ResultsTable(props: ResultsTableProps) {
  const [only, ...others] = props.runs;
  if (!only) return null;
  return others.length === 0 ? <OneRun run={only} {...props} /> : <Compared {...props} />;
}

function OneRun({ run, focus, classical = false, precision, controls, footer }: ResultsTableProps & { run: RunView }) {
  const f = formats(precision);
  // An HC3 model's own SEs are the HC3 ones: no second column.
  const small = hasHc3(run) && run.seType !== 'HC3';
  const showClassical = classical && run.seType !== 'classical';
  const ci = (lo: number, hi: number) => `${f.value(lo)} to ${f.value(hi)}`;
  const heads = [
    'Estimate',
    seHead(run),
    ...(small ? ['SE (HC3)'] : []),
    ...(showClassical ? ['SE (classical)'] : []),
    ...(small ? [`p (${seName(run.seType)})`, 'p (HC3)', '95% CI (HC3)'] : ['t', 'p', '95% CI']),
  ];
  const row = (coef: CoefView) => {
    // Before the look, a hidden row is simply not there; its SE shows beside Lock and see result on Check (section 10).
    if (coef.state === 'hidden') return null;
    const errors = [f.value(coef.se), ...(small ? [coef.hc3 ? f.value(coef.hc3.se) : ''] : []), ...(showClassical ? [f.value(coef.classicalSe)] : [])];
    const tests =
      coef.state === 'estimate'
        ? heads.slice(errors.length + 1).map(() => '')
        : small
          ? [f.p(coef.p), coef.hc3 ? f.p(coef.hc3.p) : '', coef.hc3 ? ci(...coef.hc3.ci) : '']
          : [f.value(coef.t), f.p(coef.p), ci(...coef.ci)];
    return (
      <tr key={coef.term} className={coef.term === focus ? 'res-focus' : undefined}>
        <th scope="row" className="nm" title={label(coef.term)}>
          {label(coef.term)}
        </th>
        {[f.value(coef.estimate), ...errors, ...tests].map((cell, i) => (
          <td key={heads[i]} className="num">
            {cell}
          </td>
        ))}
      </tr>
    );
  };
  const focusCoef = run.coefs.find((c) => c.term === focus);
  return (
    <div className="res">
      <p className="res-sample small">
        <span className="tn">{rowsLostLine(run)}</span>
        {controls}
        <span className="muted">{seReason(run)}</span>
        <InfoLink entry="se" />
      </p>
      <div className="res-scroll">
        <table className="tbl res-table">
          <thead>
            <tr>
              <th scope="col">Term</th>
              {heads.map((head) => (
                <th key={head} scope="col" className="num">
                  {head}
                </th>
              ))}
            </tr>
            {focusCoef && row(focusCoef)}
          </thead>
          <tbody>
            {/* The controls in the model's order, the constant last, as the textbook prints it. */}
            {[...run.coefs.filter((c) => c.term !== focus && c.term !== 'const'), ...run.coefs.filter((c) => c.term === 'const')].map(row)}
          </tbody>
        </table>
      </div>
      <p className="res-foot small tn">
        <span>n = {formatCount(run.n)}</span>
        <span>df = {formatCount(run.df)}</span>
        {footer}
        {run.fit.state !== 'hidden' && (
          <>
            <span>R² = {f.value(run.fit.r2)}</span>
            <span>adjusted R² = {f.value(run.fit.adjR2)}</span>
          </>
        )}
        {run.fit.state === 'shown' && (
          <span>
            F({run.fit.f.df.map(formatCount).join(', ')}) = {f.value(run.fit.f.stat)}, p {pText(f.p(run.fit.f.p))}
            {run.fit.f.hc3 && ` · HC3 F = ${f.value(run.fit.f.hc3.statistic)}, p ${pText(f.p(run.fit.f.hc3.p))}`}
            {run.fit.f.classical && <span className="muted"> · classical F = {f.value(run.fit.f.classical.statistic)}</span>}
          </span>
        )}
      </p>
    </div>
  );
}

/** "= 0.03" or "< 0.0001", so a p value reads as a sentence. */
export const pText = (formatted: string) => (formatted.startsWith('<') ? formatted : `= ${formatted}`);

function Compared({ runs, focus, titles, precision }: ResultsTableProps) {
  const f = formats(precision);
  const terms = [...new Set(runs.flatMap((r) => r.coefs.map((c) => c.term)))];
  const ordered = [...terms.filter((t) => t === focus), ...terms.filter((t) => t !== focus && t !== 'const'), ...terms.filter((t) => t === 'const')];
  const cell = (coef: CoefView | undefined) =>
    coef && (
      <>
        {coef.state !== 'hidden' && <span className="res-est">{f.value(coef.estimate)}</span>}
        <span className="muted">({f.value(coef.se)})</span>
      </>
    );
  const fitRow = (name: string, value: (run: RunView) => string) => (
    <tr>
      <th scope="row">{name}</th>
      {runs.map((run) => (
        <td key={run.runId} className="num">
          {value(run)}
        </td>
      ))}
    </tr>
  );
  return (
    <div className="res">
      <div className="res-scroll">
        <table className="tbl res-table res-compare">
          <thead>
            <tr>
              <th scope="col">Term</th>
              {runs.map((run, i) => (
                <th key={run.runId} scope="col" className="num">
                  {titles?.[i] ?? `Run ${String(i + 1)}`}
                  <span className="res-se muted">{seName(run.seType)}</span>
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {ordered.map((term) => (
              <tr key={term} className={term === focus ? 'res-focus' : undefined}>
                <th scope="row" className="nm" title={label(term)}>
                  {label(term)}
                </th>
                {runs.map((run) => (
                  <td key={run.runId} className="num">
                    {cell(run.coefs.find((c) => c.term === term))}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
          <tfoot>
            {fitRow('R²', (run) => (run.fit.state === 'hidden' ? '' : f.value(run.fit.r2)))}
            {fitRow('n', (run) => formatCount(run.n))}
            {fitRow('df', (run) => formatCount(run.df))}
          </tfoot>
        </table>
      </div>
      <p className="res-foot small">Estimate (SE). A model not yet looked at shows only the SE of the variable of interest, and no R².</p>
    </div>
  );
}
