// Runs that differ only in SE type, as one block (5.10). Every number comes from a run's masked view, the shared ones from
// a run looked at (rule 5).
import type { CoefView } from '@ceteris/contracts';
import { runName, unitOf } from '@ceteris/project';
import { useId, type ReactNode } from 'react';
import { ChoiceGroup } from '../../ui/fields';
import { formatCount } from '../../ui/format';
import { Cut, Name, Sentence } from '../../ui/name';
import { placeKey, useDraft } from '../../ui/place';
import { Table, Td, Th } from '../../ui/table';
import { FTable, FocusName, NoSeMark, Num, SeWarningsCell, SeWarningsNote, TestResult, Waits, alike, constLast, equationLine, fitPairs, formats, listed, namesOf, noSeReasons, overallF, ownNumbers, rowsLostLine, seChoiceLabel, termLabel, type Precision, type Read, type TestSide } from '../../workflows/regression/shared';
import { focusName } from '../history/runs';
import { anchorOf, cellOf, linesOf, type LineCell, type RunBlock, type SeLine } from './blocks';
import { CopyTableButton } from './copy';
import { testName } from './lines';
import type { EstimandData, ReportData } from './load';
import { stackedWhenWide } from './stack';

type Shows = 'se' | 'p';
const SHOWS: { value: Shows; label: string }[] = [
  { value: 'se', label: 'Standard errors' },
  { value: 'p', label: 'p values' },
];
/** What every block's first table holds in parentheses: kept while the project is open, so an exported report carries it too (5.10). */
const useShows = () => useDraft<Shows>(placeKey(true, 'report'), 'shows', 'se');

const seOf = (cell: LineCell) => cell && ('unavailable' in cell ? cell : cell.se);

/** t, p and the interval, each empty where the view withholds it or the data can't give it. */
function Rest({ cell, df, precision }: { cell: LineCell; df?: number; precision: Precision }) {
  const f = formats(precision);
  const all = cell && 't' in cell ? cell : null;
  return (
    <>
      <Td num>{all && <Num x={all.t} format={f.stat} />}</Td>
      {df !== undefined && <Td num>{formatCount(df)}</Td>}
      <Td num>{all && <Num x={all.p} format={f.p} />}</Td>
      {[0, 1].map((end) => (
        <Td key={end} num>
          {all && <Num x={all.ci[end] ?? NaN} format={f.value} />}
        </Td>
      ))}
    </>
  );
}

/** A table's place in the column. The expanded view stacks every wide table itself (section 10). */
const Place = ({ precision, children }: { precision: Precision; children: ReactNode }) => (
  <div className="rep-table" ref={precision === 'display' ? stackedWhenWide : undefined}>
    {children}
  </div>
);

const INTERVAL = (
  <Th scope="col" colSpan={2} num>
    [95% conf. interval]
  </Th>
);

export function Block({ data, estimand, block, heading: title, precision }: { data: ReportData; estimand: EstimandData; block: RunBlock; heading: string; precision: Precision }) {
  const id = useId();
  const [shows, setShows] = useShows();
  const { project } = data;
  const { thread, runs: every, judged } = estimand;
  const { runs, failed } = block;
  const f = formats(precision);
  const names = namesOf(project);
  const lines = linesOf(block, thread.lockedRunId);
  const anchor = anchorOf(block);
  const reported = runs.find(({ run }) => run.id === thread.lockedRunId);
  const focus = focusName(project, thread, anchor.run);
  const coefIn = ({ row }: SeLine, term: string) => row.view.coefs.find((c) => c.term === term);
  const coefs = anchor.view.coefs;
  const labels = coefs.map(({ term }) => termLabel(term));
  const ordered = [...coefs.filter(({ term }) => term === focus), ...constLast(coefs.filter(({ term }) => term !== focus), ({ term }) => term)];

  // The effects each line's reading gives where that is a combination of coefficients (5.7), by where they are read.
  const combined = lines.flatMap((line) => (judged.get(line.row.run.id)?.reads ?? []).flatMap((read) => (read.where === '' ? [] : [{ line, read }])));
  const effects = alike(combined, ({ read }) => read.label);
  const unreadable = lines.flatMap(({ row, beside, se }) => {
    const why = judged.get(row.run.id)?.why;
    return beside || why === undefined ? [] : [{ se, why }];
  });
  const { reasons, whyOf } = noSeReasons(
    id,
    [
      ...ordered.map(({ term }) => ({ name: termLabel(term), ses: lines.map((line) => seOf(cellOf(line, coefIn(line, term)))) })),
      ...effects.map((same) => ({ name: same[0].read.label, ses: same.map(({ line, read }) => seOf(cellOf(line, read.effect))) })),
    ],
    names,
  );

  /** What sets a line apart from another of its SE type, and whether its run has been looked at. */
  const about = ({ row, se, beside }: SeLine, more = ''): ReactNode => {
    const twin = !beside && lines.some((other) => other.row !== row && other.se === se && !other.beside);
    const said = [beside && `beside ${seChoiceLabel(row.run.spec)}`, twin && runName(project, row.run), row.view.visibility !== 'revealed' && 'not looked at', more].filter(Boolean).join(', ');
    return (
      said && (
        <>
          {' '}
          <span className="rep-of muted">
            <Sentence text={said} names={names} />
          </span>
        </>
      )
    );
  };
  const heading = (line: SeLine, more?: string): ReactNode => (
    <>
      <Sentence text={line.se} names={names} />
      {about(line, more)}
    </>
  );
  const seCells = (cell: LineCell): ReactNode => cell && ('unavailable' in cell ? <NoSeMark /> : <Num x={cell.se} format={f.value} />);
  /** A run not looked at has no p in its view, so its cell is empty (rule 5). */
  const inParentheses = (cell: LineCell): ReactNode => {
    if (!cell || 'unavailable' in cell) return seCells(cell);
    if (shows === 'se') return <span>({seCells(cell)})</span>;
    return 'p' in cell && <span>(<Num x={cell.p} format={f.p} />)</span>;
  };
  const { sample, fit } = fitPairs({ ...anchor, precision });
  const estimateRow = (coef: CoefView) => {
    const isFocus = coef.term === focus;
    const name = termLabel(coef.term);
    return (
      <tr key={coef.term} className={isFocus ? 'res-focus' : undefined}>
        <th scope="row" className="nm" title={name} aria-label={name}>
          {isFocus ? <FocusName name={name} among={labels} /> : <Cut name={name} among={labels} />}
        </th>
        <Td num>{coef.state === 'hidden' ? <Waits isFocus={isFocus} /> : <Num x={coef.estimate} format={f.value} />}</Td>
        {lines.map((line, i) => {
          const cell = cellOf(line, coefIn(line, coef.term));
          return (
            <Td key={i} num aria-describedby={whyOf(seOf(cell))}>
              {inParentheses(cell)}
            </Td>
          );
        })}
      </tr>
    );
  };
  const seRow = (line: SeLine, cell: LineCell, key: number, warned = false) => (
    <tr key={key}>
      <th scope="row">
        {heading(line)}
        {!warned && !line.beside && <SeWarningsCell run={line.row.run} view={line.row.view} />}
      </th>
      <Td num aria-describedby={whyOf(seOf(cell))}>
        {seCells(cell)}
      </Td>
      <Rest cell={cell} df={line.row.view.df} precision={precision} />
    </tr>
  );
  const headed = (read: Read) => (
    <tr>
      <th scope="rowgroup" colSpan={7} className="rep-effect">
        <Sentence text={read.label} names={names} />: <Num x={read.effect.estimate} format={f.value} />
      </th>
    </tr>
  );

  const overall = overallF(lines.flatMap(({ se, row, beside }) => (beside ? [] : [{ se, view: row.view }])));
  const others = runs.filter((row) => row !== reported);
  const tests = alike(others.flatMap(({ tests: run }) => run.map(({ request }) => request)), (request) => request).flatMap(([request]) => {
    const sides = lines.flatMap(({ row, se, beside }): TestSide[] => {
      const view = beside ? undefined : row.tests.find((test) => JSON.stringify(test.request) === JSON.stringify(request))?.view;
      return view?.state === 'shown' ? [{ se, run: row.run, view }] : [];
    });
    // An answer the other runs withhold isn't compared with the reported model's, which is printed under the result (rule 5).
    if (sides.every(({ run }) => run === reported?.run)) return [];
    const above = sides.some(({ run }) => run === reported?.run) && alike(sides, ownNumbers).length === 1;
    return [{ request, sides, above }];
  });
  const printedAbove = tests.filter(({ above }) => above).map(({ request }) => testName(request, (runId) => every.flatMap(({ run }) => (run.id === runId ? [equationLine(run.spec)] : [])).join()));

  return (
    <div className="rep-run rep-block">
      <div className="rep-copied" data-copy="all">
        <div className="rep-head">
          <h4>{reported ? 'The reported model’s equation under other SE types' : <Sentence text={title} names={names} />}</h4>
          <CopyTableButton />
        </div>
        <p className="small muted">
          <Sentence text={rowsLostLine(anchor.view)} names={Object.keys(anchor.view.rowsLost)} />
        </p>
        <ChoiceGroup label="In parentheses" value={shows} onChange={setShows} options={SHOWS} />
        {/* Drawn anew for each choice, since a stacked table's cells carry its headings. */}
        <Place key={shows} precision={precision}>
          <Table className="res-table">
            <thead>
              <tr>
                <Th scope="col">Term</Th>
                <Th scope="col" num>
                  Estimate
                </Th>
                {lines.map((line, i) => (
                  <Th key={i} scope="col" num>
                    {shows === 'se' ? 'SE' : 'p'} (<Sentence text={line.se} names={names} />)
                    {about(line)}
                  </Th>
                ))}
              </tr>
            </thead>
            <tbody>
              {ordered.map(estimateRow)}
              {anchor.view.panel?.absorbed !== undefined && (
                <tr>
                  <th scope="row" className="muted res-absorbed">
                    unit effects (<Name>{unitOf(anchor.run.spec) ?? ''}</Name>)
                  </th>
                  <Td num className="muted" colSpan={lines.length + 1}>
                    {formatCount(anchor.view.panel.absorbed)} absorbed, no constant
                  </Td>
                </tr>
              )}
            </tbody>
            <tbody className="rep-fit">
              {[...sample, ...fit].map(([name, value]) => (
                <tr key={name}>
                  <th scope="row">{name}</th>
                  <Td num data-unheaded="">
                    {value}
                  </Td>
                  <Td colSpan={lines.length} />
                </tr>
              ))}
            </tbody>
          </Table>
        </Place>
        <p className="small muted">{shows === 'se' ? 'Standard errors' : 'p values'} in parentheses</p>
        <Place precision={precision}>
          <Table className="rep-by-se">
            <thead>
              <tr>
                <Th scope="col">
                  <span className="rep-title">
                    <FocusName name={focus ?? ''} among={labels} /> by SE type
                  </span>
                </Th>
                {['SE', 't', 'df', 'p'].map((head) => (
                  <Th key={head} scope="col" num>
                    {head}
                  </Th>
                ))}
                {INTERVAL}
              </tr>
            </thead>
            <tbody>
              {lines.map((line, i) => seRow(line, cellOf(line, focus === null ? undefined : coefIn(line, focus)), i))}
              {failed.map(({ run, failed: why }) => (
                <tr key={run.id}>
                  <th scope="row">
                    <Sentence text={seChoiceLabel(run.spec)} names={names} />
                  </th>
                  <Td colSpan={6} className="muted">
                    Couldn’t give this model’s numbers: {why}
                  </Td>
                </tr>
              ))}
            </tbody>
            {effects.map((same) => (
              <tbody key={same[0].read.label}>
                {headed(same[0].read)}
                {same.map(({ line, read }, i) => seRow(line, cellOf(line, read.effect), i, true))}
              </tbody>
            ))}
          </Table>
        </Place>
        {reasons}
        {alike(unreadable, ({ why }) => why).map((same) => (
          <p key={same[0].why} className="small muted">
            <Sentence text={`Couldn’t give a reading of ${focus ?? ''} under ${listed(same.map(({ se }) => se))}`} names={names} />: {same[0].why}
          </p>
        ))}
        <SeWarningsNote rows={runs} />
        <details className="rep-fold">
          <summary>t, p and intervals for every term</summary>
          {lines.map((line, i) => (
            <Place key={i} precision={precision}>
              <Table className="rep-by-se">
                <thead>
                  <tr>
                    <Th scope="col">
                      <span className="rep-title">{heading(line, `df ${formatCount(line.row.view.df)}`)}</span>
                    </Th>
                    <Th scope="col" num>
                      t
                    </Th>
                    <Th scope="col" num>
                      p
                    </Th>
                    {INTERVAL}
                  </tr>
                </thead>
                <tbody>
                  {ordered.flatMap(({ term }) => {
                    const coef = coefIn(line, term);
                    return coef?.state === 'shown' ? (
                      <tr key={term}>
                        <th scope="row">
                          <Name>{termLabel(term)}</Name>
                        </th>
                        <Rest cell={cellOf(line, coef)} precision={precision} />
                      </tr>
                    ) : (
                      []
                    );
                  })}
                </tbody>
              </Table>
            </Place>
          ))}
        </details>
        <p className="rep-fold-closed small muted">The full tables are in the app and in both scripts.</p>
      </div>
      {(overall.fs.length > 0 || overall.noF.length > 0) && (
        <div className="res-fit tn">
          {overall.fs.length > 0 && (
            <Place precision={precision}>
              <FTable fs={overall.fs} precision={precision} />
            </Place>
          )}
          {overall.noF.map((why) => (
            <p key={why} className="small muted">
              <Sentence text={why} names={names} />
            </p>
          ))}
        </div>
      )}
      {tests.some(({ above }) => !above) && (
        <ul className="tl">
          {tests.map(({ request, sides: [side, ...more], above }) => side && !above && <TestResult key={JSON.stringify(request)} request={request} sides={[side, ...more]} binary={new Set(anchor.view.binary)} precision={precision} />)}
        </ul>
      )}
      {printedAbove.length > 0 && (
        <p className="small muted">
          <Sentence text={`The same numbers as the reported model’s, printed under the result: ${printedAbove.join(', ')}.`} names={names} />
        </p>
      )}
      {runs.map(
        ({ run, failed: why }) =>
          why !== undefined && (
            <p key={run.id} className="small muted">
              Couldn’t give every test under <Sentence text={seChoiceLabel(run.spec)} names={names} />: {why}
            </p>
          ),
      )}
    </div>
  );
}
