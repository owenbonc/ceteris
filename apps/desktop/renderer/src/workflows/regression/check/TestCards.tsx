// The testable cards' bodies (MLR.1, MLR.3, MLR.5, MLR.6) and the influential points, from the run's masked view, its
// diagnostics and the engine's diagnose result. Each leads with its reading; numbers follow, at 4 significant figures or
// at full precision in the expanded view.
import type { DiagnoseResult, RunView, TestKind, TestView } from '@ceteris/contracts';
import { Skeleton } from '../../../ui/card';
import { formatCount, formatValue } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Table, Td, Th } from '../../../ui/table';
import { formats, seName, type Precision } from '../shared';
import { Bar, Scatter } from './plots';

export type Tests = Partial<Record<TestKind, TestView>>;
export type Evidence = { view: RunView | null; tests: Tests; diagnose: DiagnoseResult | null; focus: string; outcome: string };

const NAMES: Partial<Record<TestKind, string>> = { reset: 'RESET', breuschPagan: 'Breusch-Pagan', white: 'White (special form)', jarqueBera: 'Jarque-Bera' };

/** The statistic as it is written: F with its degrees of freedom for RESET, chi-squared for the LM tests and Jarque-Bera. */
function written(view: Extract<TestView, { state: 'shown' }>, statistic: number, value: (x: number) => string): string {
  const df = (view.df ?? []).map((d) => formatCount(d)).join(', ');
  const name = view.test === 'reset' ? 'F' : 'χ²';
  return `${name}${df ? `(${df})` : ''} = ${value(statistic)}`;
}

function Waiting() {
  return (
    <div className="stack" aria-busy="true" aria-label="Running the checks">
      <Skeleton width="70%" height={16} />
      <Skeleton width="100%" height={120} />
    </div>
  );
}

/**
 * A diagnostic's reading, then its statistic under the model's SEs, the classical one beside it and HC3 when it applies.
 * figures: numbers the test is built from, each a row of its own under it.
 */
function TestTable({ kinds, tests, view, precision, figures = [] }: { kinds: TestKind[]; tests: Tests; view: RunView; precision: Precision; figures?: [name: string, value: number][] }) {
  const f = formats(precision);
  // Only RESET depends on the SE type; the LM tests and Jarque-Bera need no SEs column.
  const variants = kinds.includes('reset');
  const shown = kinds.flatMap((kind) => {
    const test = tests[kind];
    return test?.state === 'shown' ? [test] : [];
  });
  return (
    <>
      {shown.map((t) => (
        <p key={t.test} className="read">
          {t.reading}
        </p>
      ))}
      <section className="check-sec">
        <h4 className="check-lab">{kinds.length > 1 ? 'Tests' : 'Test'}</h4>
        <Table>
          <thead>
            <tr>
              <Th>Test</Th>
              {variants && <Th>SEs</Th>}
              <Th num>Statistic</Th>
              <Th num>p</Th>
            </tr>
          </thead>
          <tbody>
            {shown.map((t) => {
              const rows = [
                { ses: t.test === 'reset' ? seName(view.seType) : '', statistic: t.statistic, p: t.p },
                ...(t.classical ? [{ ses: 'classical', ...t.classical }] : []),
                ...(t.hc3 ? [{ ses: 'HC3', ...t.hc3 }] : []),
              ];
              return rows.map((v, i) => (
                <tr key={`${t.test}-${v.ses}`}>
                  <Td>{i === 0 ? NAMES[t.test] : ''}</Td>
                  {variants && <Td>{v.ses}</Td>}
                  <Td num>{written(t, v.statistic, f.value)}</Td>
                  <Td num>{f.p(v.p)}</Td>
                </tr>
              ));
            })}
            {figures.map(([name, value]) => (
              <tr key={name}>
                <Td>{name}</Td>
                {variants && <Td />}
                <Td num>{f.value(value)}</Td>
                <Td num />
              </tr>
            ))}
          </tbody>
        </Table>
      </section>
    </>
  );
}

function ResidualPlot({ diagnose, label }: { diagnose: DiagnoseResult | null; label: string }) {
  if (!diagnose) return <Skeleton width="100%" height={200} />;
  return (
    <section className="check-sec">
      <h4 className="check-lab">Residuals against fitted values</h4>
      <Scatter label={label} x={diagnose.fitted} y={diagnose.residuals} xLabel="fitted values" yLabel="residuals" lines={[{ kind: 'zero' }]} />
    </section>
  );
}

export function Mlr1({ evidence: { view, tests, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!view || !tests.reset) return <Waiting />;
  return (
    <>
      <TestTable kinds={['reset']} tests={tests} view={view} precision={precision} />
      {precision === 'display' && (
        <>
          <ResidualPlot diagnose={diagnose} label="Scatter of the residuals against the fitted values, with a dashed line at zero." />
        </>
      )}
    </>
  );
}

export function Mlr3({ evidence: { view, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!view || !diagnose) return <Waiting />;
  const f = formats(precision);
  const highest = diagnose.vif.reduce<DiagnoseResult['vif'][number] | null>((top, v) => (top === null || v.value > top.value ? v : top), null);
  const scale = Math.max(15, highest?.value ?? 0);
  return (
    <>
      <p className="read">
        <b>No exact combination: the model estimated.</b>
      </p>
      {highest && (
        <p className="tn">
          Highest VIF {f.value(highest.value)} · {highest.term} · a precision cost, not a violation <InfoLink entry="collinear" />
        </p>
      )}
      <section className="check-sec">
        <h4 className="check-lab">Variance inflation, by term</h4>
        <Table className="vif">
          <thead>
            <tr>
              <Th>Term</Th>
              <Th num>VIF</Th>
              <Th num>
                <abbr title="The square root of the VIF: how many times wider the standard error is than with unrelated regressors">SE ×</abbr>
              </Th>
              {precision === 'display' && <Th>{`0 to ${f.value(scale)}`}</Th>}
            </tr>
          </thead>
          <tbody>
            {diagnose.vif.map((v) => (
              <tr key={v.term}>
                <Td>{v.term}</Td>
                <Td num>{f.value(v.value)}</Td>
                <Td num>{f.value(v.seFactor)}</Td>
                {precision === 'display' && (
                  <Td>
                    <Bar value={v.value} max={scale} />
                  </Td>
                )}
              </tr>
            ))}
          </tbody>
        </Table>
      </section>
      {diagnose.pairs.length > 0 && (
        <section className="check-sec">
          <h4 className="check-lab">Closest pairs</h4>
          <Table>
            <thead>
              <tr>
                <Th>Pair</Th>
                <Th num>Correlation</Th>
              </tr>
            </thead>
            <tbody>
              {diagnose.pairs.map(({ terms, correlation }) => (
                <tr key={terms.join()}>
                  <Td>{terms.join(', ')}</Td>
                  <Td num>{f.value(correlation)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}
    </>
  );
}

export function Mlr5({ evidence: { view, tests, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!view || !tests.breuschPagan || !tests.white) return <Waiting />;
  const f = formats(precision);
  const hc3 = view.coefs.some((c) => c.hc3 !== undefined);
  return (
    <>
      <TestTable kinds={['breuschPagan', 'white']} tests={tests} view={view} precision={precision} />
      <p className="small">
        No test picks the SE type <InfoLink entry="se" />
      </p>
      <section className="check-sec">
        <h4 className="check-lab">Standard errors</h4>
        <Table>
          <thead>
            <tr>
              <Th>Term</Th>
              <Th num>Classical</Th>
              <Th num>{seName(view.seType)}</Th>
              {hc3 && <Th num>HC3</Th>}
            </tr>
          </thead>
          <tbody>
            {view.coefs.map((c) => (
              <tr key={c.term}>
                <Td>{c.term}</Td>
                <Td num>{f.value(c.classicalSe)}</Td>
                <Td num>{f.value(c.se)}</Td>
                {hc3 && <Td num>{c.hc3 ? f.value(c.hc3.se) : ''}</Td>}
              </tr>
            ))}
          </tbody>
        </Table>
      </section>
      {precision === 'display' && (
        <>
          <ResidualPlot diagnose={diagnose} label="Scatter of the residuals against the fitted values, with a dashed line at zero. A fan that opens to the right means the spread grows with the fitted value." />
        </>
      )}
    </>
  );
}

export function Mlr6({ evidence: { view, tests, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!view || !tests.jarqueBera) return <Waiting />;
  return (
    <>
      <TestTable
        kinds={['jarqueBera']}
        tests={tests}
        view={view}
        precision={precision}
        figures={diagnose ? [['Skewness of the residuals', diagnose.skewness], ['Kurtosis of the residuals', diagnose.kurtosis]] : []}
      />
      {precision === 'display' &&
        (diagnose ? (
          <section className="check-sec">
            <h4 className="check-lab">Q-Q plot of the residuals</h4>
            <Scatter
              label="Q-Q plot: the studentized residuals' quantiles against a normal distribution's, with a dashed 45-degree line. Points on the line mean the residuals look normal."
              x={diagnose.qq.theoretical}
              y={diagnose.qq.sample}
              xLabel="normal quantiles"
              yLabel="residual quantiles"
              lines={[{ kind: 'diagonal' }]}
            />
          </section>
        ) : (
          <Skeleton width="100%" height={200} />
        ))}
    </>
  );
}


const MOST_FLAGGED = 10;

/** The rows the engine names above its cut-off, as positions in its arrays, largest Cook's distance first. */
function flagged(diagnose: DiagnoseResult): number[] {
  const at = new Map(diagnose.rows.map((row, i) => [row, i]));
  return diagnose.influential.rows.flatMap((row) => at.get(row) ?? []).sort((a, b) => (diagnose.cooks[b] ?? 0) - (diagnose.cooks[a] ?? 0));
}

/** A row's place in the original file, counted from 1 as a spreadsheet does. */
const rowLabel = (diagnose: DiagnoseResult, i: number) => `row ${formatCount((diagnose.rows[i] ?? 0) + 1)}`;

export function Influence({ evidence: { diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!diagnose) return <Waiting />;
  const f = formats(precision);
  const rows = flagged(diagnose);
  const { cutoff } = diagnose.influential;
  return (
    <>
      <p className="read">
        <b>
          {rows.length === 0 ? 'No point above the cut-off.' : `${formatCount(rows.length)} ${rows.length === 1 ? 'point' : 'points'} above the cut-off.`}
        </b>{' '}
        Never dropped from the main model <InfoLink entry="sample" />
      </p>
      {precision === 'display' && (
        <section className="check-sec">
          <h4 className="check-lab">Cook's distance against leverage</h4>
          <Scatter
            label={`Scatter of each row's Cook's distance against its leverage, with a dashed cut-off at 4 divided by the number of rows. ${String(rows.length)} rows lie above it.`}
            x={diagnose.leverage}
            y={diagnose.cooks}
            xLabel="leverage"
            yLabel="Cook's distance"
            lines={[{ kind: 'level', at: cutoff, label: `4 / n = ${formatValue(cutoff)}` }]}
            marked={rows.slice(0, 3).map((i) => ({ index: i, label: rowLabel(diagnose, i) }))}
          />
        </section>
      )}
      {rows.length > 0 && (
        <section className="check-sec">
          <h4 className="check-lab">{rows.length > MOST_FLAGGED ? `The ${String(MOST_FLAGGED)} largest` : 'Above the cut-off'}</h4>
          <Table>
            <thead>
              <tr>
                <Th>Row</Th>
                <Th num>Leverage</Th>
                <Th num>Cook's distance</Th>
                <Th num>Studentized residual</Th>
              </tr>
            </thead>
            <tbody>
              {rows.slice(0, MOST_FLAGGED).map((i) => (
                <tr key={i}>
                  <Td>{rowLabel(diagnose, i)}</Td>
                  <Td num>{f.value(diagnose.leverage[i] ?? NaN)}</Td>
                  <Td num>{f.value(diagnose.cooks[i] ?? NaN)}</Td>
                  <Td num>{f.value(diagnose.studentized[i] ?? NaN)}</Td>
                </tr>
              ))}
            </tbody>
          </Table>
        </section>
      )}
      <p className="small muted">Once the model is locked, Robustness can show the estimate without these points beside the main result. They stay in the main model.</p>
    </>
  );
}
