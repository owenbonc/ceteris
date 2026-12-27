// The testable cards' bodies (MLR.1, MLR.3, MLR.5, MLR.6) and the influential points, from the run's masked view, its
// diagnostics and the engine's diagnose result. Each leads with a short line in words; numbers follow, in section 10's
// formats or to 8 significant digits in the expanded view. A long table scrolls inside itself under its pinned headings,
// in whole rows.
import type { CoefView, DiagnoseResult, RunView, TestView } from '@ceteris/contracts';
import { Fragment, useId, useLayoutEffect, useRef, type ReactNode } from 'react';
import { Skeleton } from '../../../ui/card';
import { Teach } from '../../../ui/explain';
import { formatCount, formatP, formatStat, formatValue } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Name } from '../../../ui/name';
import { Table, Td, Th } from '../../../ui/table';
import { FewClusters, NoSeMark, TEST_NAMES, decidingP, formats, noSeReasons, oncePerSe, pText, seCell, seIn, seName, termLabel, type Precision, type RowGroups } from '../shared';
import { CARDS, verdictsOf, withoutDiagnose, withoutNumbers, withoutResult, type CardId, type Diagnosed, type Diagnostic, type Failed, type NoNumbers, type Tests } from './cards';
import { testLead, type Ses } from './notes';
import { Bar, Scatter } from './plots';

type Answered = Extract<TestView, { statistic: number }>;
/** A test's view when it holds numbers. */
export const answered = (test: Tests[Diagnostic]): Answered[] => (test?.state === 'shown' && !('unavailable' in test) ? [test] : []);

export type Evidence = {
  view: RunView | null;
  /** Why the run's result never came. */
  viewFailed: Failed | null;
  tests: Tests;
  diagnose: Diagnosed;
  focus: string;
  outcome: string;
  /** Why two terms move together, from the recipes that build one from the other; '' when none does. */
  related: (a: string, b: string) => string;
};

/** What the run's inference rests on. */
export const sesOf = (view: RunView): Ses => (view.seType !== 'classical' ? 'robust' : view.coefs.some((c) => c.hc3 !== undefined) ? 'hc3' : 'classical');

/** What the SEs make of the error's spread, in the row of a card no test here checks. */
export const spreadFinding = ({ seType, clusterBy }: RunView) =>
  seType === 'classical' ? 'Classical SEs assume it' : seType === 'cluster' ? `Handled by the SEs clustered by ${clusterBy ?? ''}` : 'Handled by robust SEs';

/** The p a test's verdict follows, as a row gives it; '' while it has none. */
export function pIn(test: Tests[Diagnostic], precision: Precision): string {
  const [shown] = answered(test);
  return shown ? `p ${pText(formats(precision).p(decidingP(shown)))}` : '';
}

/** The engine's full sentences for a card's tests: teaching text, so Detailed only. */
export function readings(card: CardId, tests: Tests): string[] {
  return CARDS[card].tests.flatMap((kind) => answered(tests[kind]).map((test) => test.reading));
}

/** A testable card's short lead in words, bold, with the consequence after it. */
function Lead({ card, tests, view }: { card: 'mlr1' | 'mlr5' | 'mlr6'; tests: Tests; view: RunView }) {
  const [reset] = answered(tests.reset);
  // Non-breaking spaces, so "p < 0.001" and "n = 517" never part across lines.
  const strength = reset ? `p ${pText(formatP(decidingP(reset)))}, n = ${formatCount(view.n)}`.replace(/ (?=[<=\d])|(?<=[<=]) /g, '\u00a0') : '';
  const lead = testLead(card, verdictsOf(tests), sesOf(view), view.n, strength);
  if (!lead) return null;
  return (
    <p className="read">
      <b>{lead.verdict}</b>
      {lead.then && ` ${lead.then}`}
    </p>
  );
}

/** In the expanded view, Detailed's readings sit under the lead and scroll inside their own area. */
function ExpandedReadings({ card, tests }: { card: CardId; tests: Tests }) {
  return (
    <div className="check-x-notes">
      {readings(card, tests).map((text) => (
        <Teach key={text}>{text}</Teach>
      ))}
    </div>
  );
}

/** The statistic as it is written: F with its degrees of freedom for RESET, the robust Hausman test and the endogeneity test, chi-squared for the LM tests and Jarque-Bera. */
export function written(test: Answered['test'], { statistic, df: dfs = [] }: { statistic: number; df?: number[] | undefined }, value: (x: number) => string): string {
  const df = dfs.map((d) => formatCount(d)).join(', ');
  const name = ['reset', 'hausman', 'endogeneity'].includes(test) ? 'F' : 'χ²';
  return `${name}${df ? `(${df})` : ''} = ${value(statistic)}`;
}

/** A name that may break after each underscore, so a long one wraps between its words, never inside one. */
const breakable = (name: string) =>
  name.split(/(?<=_)/).map((part, i) => (
    <Fragment key={i}>
      {i > 0 && <wbr />}
      {part}
    </Fragment>
  ));

export function Waiting() {
  return (
    <div className="stack" aria-busy="true" aria-label="Running the checks">
      <Skeleton width="70%" height={16} />
      <Skeleton width="100%" height={120} />
    </div>
  );
}

export const Said = ({ items }: { items: NoNumbers[] }) =>
  items.map(({ lead, why }) => (
    <p key={lead} className="read check-said">
      <b>{lead}.</b> {why}
    </p>
  ));

/** In place of what a card reads from the run's result while there is none. */
export const NoView = ({ evidence: { viewFailed } }: { evidence: Evidence }) => (viewFailed ? <Said items={[withoutResult(viewFailed)]} /> : <Waiting />);

export function WithoutView({ kinds, tests, rest }: { kinds: Diagnostic[]; tests: Tests; rest: NoNumbers[] }) {
  const failed = withoutNumbers(kinds, tests);
  return failed.length > 0 ? <Said items={[...failed, ...rest]} /> : <Waiting />;
}

/**
 * A diagnostic's statistic under the model's SEs, the classical one beside it and HC3 when it applies; its card says
 * above it why a test has no numbers.
 * figures: numbers the test is built from, each a row of its own under it.
 */
function TestTable({ kinds, tests, view, precision, figures = [] }: { kinds: Diagnostic[]; tests: Tests; view: RunView; precision: Precision; figures?: [name: string, value: number][] }) {
  const f = formats(precision);
  // Only RESET depends on the SE type; the LM tests and Jarque-Bera need no SEs column.
  const variants = kinds.includes('reset');
  const shown = kinds.flatMap((kind) => answered(tests[kind]).map((test) => ({ name: TEST_NAMES[kind], ...test })));
  if (shown.length + figures.length === 0) return null;
  return (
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
          const rows = oncePerSe([
            { se: t.test === 'reset' ? seName(view.seType) : '', statistic: t.statistic, df: t.df, p: t.p },
            ...(t.hc3 ? [{ se: 'HC3', ...t.hc3 }] : []),
            ...(t.classical ? [{ se: 'classical', ...t.classical }] : []),
          ]);
          return rows.map((v, i) => (
            <tr key={`${t.test}-${v.se}`}>
              <Td>{i === 0 ? t.name : ''}</Td>
              {variants && <Td>{v.se}</Td>}
              <Td num>{written(t.test, v, f.stat)}</Td>
              <Td num>{f.p(v.p)}</Td>
            </tr>
          ));
        })}
        {figures.map(([name, value]) => (
          <tr key={name}>
            <Td>{name}</Td>
            {variants && <Td />}
            <Td num>{f.stat(value)}</Td>
            <Td num />
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

const withoutPlot = (diagnose: Diagnosed) => withoutDiagnose('The residual plot', diagnose);

export function ResidualPlot({ diagnose, view, label }: { diagnose: Diagnosed; view: RunView; label: string }) {
  if (!diagnose) return <Skeleton width="100%" height={200} />;
  if (diagnose.state === 'failed') return <Said items={withoutPlot(diagnose)} />;
  return (
    <section className="check-sec">
      <h3 className="check-lab">Residuals against fitted values</h3>
      {/* Ticks only once the result shows: the raw residuals' and fitted values' scales would let the fit, so R², be read before (rule 5). */}
      <Scatter label={label} x={diagnose.fitted} y={diagnose.residuals} xLabel="fitted values" yLabel="residuals" lines={[{ kind: 'zero' }]} ticks={view.visibility !== 'hidden'} />
    </section>
  );
}

export function Mlr1({ evidence: { view, tests, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  if (!view) return <WithoutView kinds={['reset']} tests={tests} rest={precision === 'display' ? withoutPlot(diagnose) : []} />;
  if (!tests.reset) return <Waiting />;
  return (
    <>
      <Lead card="mlr1" tests={tests} view={view} />
      {precision === 'full' && <ExpandedReadings card="mlr1" tests={tests} />}
      <Said items={withoutNumbers(['reset'], tests)} />
      <TestTable kinds={['reset']} tests={tests} view={view} precision={precision} />
      {precision === 'display' && <ResidualPlot diagnose={diagnose} view={view} label="Scatter of the residuals against the fitted values, with a dashed line at zero." />}
    </>
  );
}

export const highestVif = ({ vif }: DiagnoseResult) => vif.reduce<DiagnoseResult['vif'][number] | null>((top, v) => (top === null || v.value > top.value ? v : top), null);

/** unit: a panel model's, whose VIFs are its transformed regressors' (P2.2); varies: fixed effects also needs each to change within it. */
export function Mlr3({ evidence: { view, diagnose, related }, precision, unit, varies = false }: { evidence: Evidence; precision: Precision; unit?: string; varies?: boolean }) {
  if (diagnose?.state === 'failed') return <Said items={withoutDiagnose('VIF', diagnose)} />;
  if (!view || !diagnose) return <Waiting />;
  const f = formats(precision);
  const highest = highestVif(diagnose);
  const scale = Math.max(15, highest?.value ?? 0);
  const vif = (
    <section className="check-sec shrink">
      <h3 className="check-lab">Variance inflation, by term{unit !== undefined && ', on the transformed regressors'}</h3>
      <RowScroll label="Variance inflation, by term">
        <Table className="vif">
          <thead>
            <tr>
              <Th>Term</Th>
              <Th num>VIF</Th>
              <Th num>
                <abbr title="The square root of the VIF: how many times wider the standard error is than with unrelated regressors">SE ×</abbr>
              </Th>
              {/* The bars' axis, read at a glance, so at display precision even in the full view. */}
              <Th>{`0 to ${formatStat(scale)}`}</Th>
            </tr>
          </thead>
          <tbody>
            {diagnose.vif.map((v) => (
              <tr key={v.term}>
                <Td>{breakable(v.term)}</Td>
                <Td num>{f.stat(v.value)}</Td>
                <Td num>{f.stat(v.seFactor)}</Td>
                <Td>
                  <Bar value={v.value} max={scale} />
                </Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </RowScroll>
    </section>
  );
  const reasons = diagnose.pairs.map(({ terms: [a, b] }) => related(a, b));
  const why = reasons.some((reason) => reason !== '');
  const pairs = diagnose.pairs.length > 0 && (
    <section className="check-sec shrink">
      <h3 className="check-lab">Closest pairs</h3>
      <RowScroll label="Closest pairs">
        <Table>
          <thead>
            <tr>
              <Th>Pair</Th>
              <Th num>Correlation</Th>
              {why && <Th>Why</Th>}
            </tr>
          </thead>
          <tbody>
            {diagnose.pairs.map(({ terms: [a, b], correlation }, i) => (
              <tr key={`${a}\u0000${b}`}>
                <Td>
                  <Name>{a}</Name>, <Name>{b}</Name>
                </Td>
                <Td num>{f.value(correlation)}</Td>
                {why && <Td className="muted">{reasons[i]}</Td>}
              </tr>
            ))}
          </tbody>
        </Table>
      </RowScroll>
    </section>
  );
  return (
    <>
      <p className="read">
        <b>{varies ? `Every regressor changes within ${unit ?? ''}, and none is an exact combination: the model estimated.` : 'No exact combination: the model estimated.'}</b>
      </p>
      {highest && (
        <p className="tn">
          Highest VIF {f.stat(highest.value)} · {highest.term} · a precision cost, not a violation <InfoLink entry="collinear" />
        </p>
      )}
      {/* Expanded, the two tables sit side by side, each scrolling inside itself (Owen, December 13). */}
      {precision === 'full' ? (
        <div className="check-two">
          {vif}
          {pairs}
        </div>
      ) : (
        <>
          {vif}
          {pairs}
        </>
      )}
    </>
  );
}

export function Mlr5({ evidence: { view, tests, diagnose }, groups, precision }: { evidence: Evidence; groups: RowGroups; precision: Precision }) {
  const id = useId();
  if (!view) return <WithoutView kinds={['breuschPagan', 'white']} tests={tests} rest={precision === 'display' ? withoutPlot(diagnose) : []} />;
  if (!tests.breuschPagan || !tests.white) return <Waiting />;
  const f = formats(precision);
  const columns = oncePerSe([
    { se: seName(view.seType), of: (c: CoefView) => seIn(c) },
    ...(view.coefs.some((c) => c.hc3) ? [{ se: 'HC3', of: (c: CoefView) => c.hc3 && seIn(c.hc3) }] : []),
    { se: 'classical', of: (c: CoefView) => c.classicalSe },
  ]);
  const { reasons, whyOf } = noSeReasons(id, view.coefs.map((c) => ({ name: termLabel(c.term), ses: columns.map(({ of }) => of(c)) })));
  return (
    <>
      <Lead card="mlr5" tests={tests} view={view} />
      {precision === 'full' && <ExpandedReadings card="mlr5" tests={tests} />}
      {/* A short table takes no focus of its own, so with reasons under it the part that scrolls does. */}
      <div className="check-tables" {...(reasons && { tabIndex: 0, role: 'group', 'aria-label': 'Tests and standard errors' })}>
        {/* Across both columns, so a long reason never runs over what is under the tests. */}
        <Said items={withoutNumbers(['breuschPagan', 'white'], tests)} />
        <div className="duo check-mlr5">
          <div className="stack">
            <TestTable kinds={['breuschPagan', 'white']} tests={tests} view={view} precision={precision} />
            <p className="small">
              No test picks the SE type <InfoLink entry="se" />
              <FewClusters run={view} groups={groups} />
            </p>
          </div>
          <section className="check-sec shrink">
            <h3 className="check-lab">Standard errors</h3>
            <RowScroll label="Standard errors" beside={diagnose}>
              <Table>
                <thead>
                  <tr>
                    <Th>Term</Th>
                    {columns.map(({ se }) => (
                      <Th key={se} num>
                        {se === 'classical' ? 'Classical' : se}
                      </Th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view.coefs.map((c) => (
                    <tr key={c.term}>
                      <Td>{termLabel(c.term)}</Td>
                      {columns.map(({ se, of }) => {
                        const value = of(c);
                        return (
                          <Td key={se} num aria-describedby={whyOf(value)}>
                            {value !== undefined && seCell(value, f.value)}
                          </Td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </RowScroll>
          </section>
        </div>
        {/* Under both columns, so a long reason never takes the table's room. */}
        {reasons}
      </div>
      {precision === 'display' && (
        <ResidualPlot
          diagnose={diagnose}
          view={view}
          label="Scatter of the residuals against the fitted values, with a dashed line at zero. A fan that opens to the right means the spread grows with the fitted value."
        />
      )}
    </>
  );
}

export function Mlr6({ evidence: { view, tests, diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  const unread = withoutDiagnose('Skewness, kurtosis and the Q-Q plot', diagnose);
  if (!view) return <WithoutView kinds={['jarqueBera']} tests={tests} rest={unread} />;
  if (!tests.jarqueBera) return <Waiting />;
  return (
    <>
      <Lead card="mlr6" tests={tests} view={view} />
      {precision === 'full' && <ExpandedReadings card="mlr6" tests={tests} />}
      <Said items={withoutNumbers(['jarqueBera'], tests)} />
      <TestTable
        kinds={['jarqueBera']}
        tests={tests}
        view={view}
        precision={precision}
        figures={diagnose?.state === 'shown' ? [['Skewness of the residuals', diagnose.skewness], ['Kurtosis of the residuals', diagnose.kurtosis]] : []}
      />
      <Said items={unread} />
      {precision === 'display' &&
        diagnose?.state !== 'failed' &&
        (diagnose ? (
          <section className="check-sec">
            <h3 className="check-lab">Q-Q plot of the residuals</h3>
            <Scatter
              label="Q-Q plot: the studentized residuals' quantiles against a normal distribution's, with a dashed 45-degree line. Points on the line mean the residuals look normal."
              x={diagnose.qq.theoretical}
              y={diagnose.qq.sample}
              xLabel="normal quantiles"
              yLabel="residual quantiles"
              lines={[{ kind: 'diagonal' }]}
              ticks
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
function flagged(rows: number[], influential: number[], cooks: number[]): number[] {
  const at = new Map(rows.map((row, i) => [row, i]));
  return influential.flatMap((row) => at.get(row) ?? []).sort((a, b) => (cooks[b] ?? 0) - (cooks[a] ?? 0));
}

/** A row's place in the original file, counted from 1 as a spreadsheet does. */
const rowLabel = (diagnose: DiagnoseResult, i: number) => `row ${formatCount((diagnose.rows[i] ?? 0) + 1)}`;

export function Influence({ evidence: { diagnose }, precision }: { evidence: Evidence; precision: Precision }) {
  const whyId = useId();
  if (!diagnose) return <Waiting />;
  if (diagnose.state === 'failed') return <Said items={withoutDiagnose("Cook's distance", diagnose)} />;
  const { leverage, cooks, studentized, influential, noStudentized } = diagnose;
  if (!leverage || !cooks || !studentized || !influential) return null;
  const f = formats(precision);
  const rows = flagged(diagnose.rows, influential.rows, cooks);
  const shown = rows.slice(0, MOST_FLAGGED);
  const { cutoff } = influential;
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
          <h3 className="check-lab">Cook's distance against leverage</h3>
          <Scatter
            label={`Scatter of each row's Cook's distance against its leverage, with a dashed cut-off at 4 divided by the number of rows. ${String(rows.length)} rows lie above it.`}
            x={leverage}
            y={cooks}
            xLabel="leverage"
            yLabel="Cook's distance"
            lines={[{ kind: 'level', at: cutoff, label: `4 / n = ${formatValue(cutoff)}` }]}
            marked={rows.slice(0, 3).map((i) => ({ index: i, label: rowLabel(diagnose, i) }))}
            ticks
          />
        </section>
      )}
      {rows.length > 0 && (
        <section className="check-sec shrink">
          <h3 className="check-lab">{rows.length > MOST_FLAGGED ? `The ${String(MOST_FLAGGED)} largest` : 'Above the cut-off'}</h3>
          <RowScroll label="Points above the cut-off">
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
                {shown.map((i) => {
                  const residual = studentized[i];
                  return (
                    <tr key={i}>
                      <Td>{rowLabel(diagnose, i)}</Td>
                      <Td num>{f.value(leverage[i] ?? NaN)}</Td>
                      <Td num>{f.value(cooks[i] ?? NaN)}</Td>
                      <Td num aria-describedby={residual === null ? whyId : undefined}>
                        {residual === null ? <NoSeMark /> : f.value(residual ?? NaN)}
                      </Td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          </RowScroll>
          {shown.some((i) => studentized[i] === null) && <p id={whyId} className="small muted">{noStudentized}</p>}
        </section>
      )}
      <p className="small muted">Once the model is locked, Robustness can show the estimate without these points beside the main result. They stay in the main model.</p>
    </>
  );
}

/** As laid out, not as drawn: the expanded view opens scaled down, and its boundingClientRect with it. */
const heightOf = (part: Element | null) => (part ? parseFloat(getComputedStyle(part).height) || 0 : 0);

/**
 * A table's scrolling box, cut to its header and the whole rows that fit and snapping to them, so no row shows cut in
 * half (C11). It refits when the panel, the table or what is beside it changes.
 * beside: what shares the panel with the table and can arrive after it, changing the room left.
 */
function RowScroll({ label, beside, children }: { label: string; beside?: unknown; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (!box) return;
    const fit = () => {
      box.style.maxHeight = '';
      const head = heightOf(box.querySelector('thead'));
      let used = head;
      for (const row of box.querySelectorAll('tbody tr')) {
        const height = heightOf(row);
        // clientHeight is rounded, the rows are not: at a fractional display scale a table that fits measures up to 1 px over.
        if (used + height > box.clientHeight + 1) break;
        used += height;
      }
      box.style.scrollPaddingTop = `${String(head)}px`;
      // With no whole row room, or every row in view, the box keeps the height the layout gives it.
      if (used > head && used < box.scrollHeight) box.style.maxHeight = `${String(used)}px`;
    };
    const observer = new ResizeObserver(fit);
    observer.observe(box.closest('.peek-wrap, .xcard') ?? box);
    // Another table in the panel may take or give room.
    if (box.parentElement) observer.observe(box.parentElement);
    const table = box.querySelector('table');
    if (table) observer.observe(table);
    return () => { observer.disconnect(); };
  }, [beside]);
  return (
    <div ref={ref} className="scroll scroll-rows" role="group" aria-label={label}>
      {children}
    </div>
  );
}
