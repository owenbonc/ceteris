// The report (5.10), drawn from what loadReport read, in one column: the project's context, then each estimand's
// question, reported model with its label, result, a 2SLS model's other two regressions and reasons, robustness, open
// cards, sample changes, columns released and every model estimated. Nothing prints twice: the reported model's table
// and tests are under its result only. Every number comes from a masked view through the shared pieces, so a run not
// looked at shows none of its hidden numbers (rule 5).
import type { Dataset, LogEntry, ModelSpec, Thread } from '@ceteris/contracts';
import { chanceLines, columnName, countLine, estimandMarking, frameOf, groupedBy, lastLock, modelLabel, panelOf, refusedRows, renameLine, runName, sampleChanges, unitOf, variableName } from '@ceteris/project';
import { useId, type ReactNode } from 'react';
import { Teach } from '../../ui/explain';
import { dateAndTime, formatCount, formatPercent } from '../../ui/format';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { Name, Sentence } from '../../ui/name';
import { Table, Td, Th } from '../../ui/table';
import { INSTRUMENT_QUESTIONS, answersFor, cardName, ivModel, unmatchedGrouping } from '../../workflows/regression/check';
import { leftOutLines, panelUnread, rowInputs, rowsLeftOut, stillRefused } from '../../workflows/regression/robustness/alternatives';
import { CoefTable, Division, FewClustersCell, FewClustersNote, FirstStage, Helpers, NoSeMark, Num, ReducedForm, ResultsTable, TestList, Weak, equationLine, estimatorLabel, formats, asTable, judgingHc3, namesOf, noSeReasons, readsIn, robustnessSummary, rowName, saidOf, seCell, seChoiceLabel, seIn, seName, stageTitle, type Precision, type Read, type ShownCoef } from '../../workflows/regression/shared';
import { focusName } from '../history/runs';
import { CopyTableButton } from './copy';
import { SIGNS, blockLine, labelLine, markingLine, roleOf, testName } from './lines';
import { type EstimandData, type PanelData, type ReportData, type RunData } from './load';

const PanelLine = ({ panel }: { panel: PanelData | undefined }) =>
  panel && (
    <>
      <br />
      Panel: {panel.unit}
      {panel.time === null ? ', no time column' : ` over ${panel.time}`} · {panel.shape}
    </>
  );

export function Context({ data }: { data: ReportData }) {
  const { project, log } = data;
  const chance = chanceLines(log, data.reported);
  const name = (hash: string) => project.datasets.find((d) => d.meta.hash === hash)?.meta.name ?? hash;
  return (
    <section className="rep-sec">
      <h3>Project</h3>
      <p>
        <b>{countLine(log)}</b> <InfoLink entry="lockrule" />
      </p>
      <Teach>An estimand whose question, outcome or variable of interest was set after another estimand&rsquo;s result was seen is exploratory: the result may have prompted it.</Teach>
      <ul className="rep-list small">
        {project.datasets.map((d) => (
          <li key={d.meta.hash}>
            <b>
              <Name>{d.meta.name}</Name>
            </b>{' '}
            · {formatCount(d.meta.rows)} rows
            {d.overlap.map((o) => (
              <span key={o.with}>
                {' · '}
                {o.share === null ? 'its rows couldn’t be compared with' : `shares ${formatPercent(o.share)} of its rows with`} <Name>{name(o.with)}</Name>
              </span>
            ))}
            <br />
            <span className="muted">{d.meta.source ?? (d.meta.format === 'sample' ? 'Bundled sample (Wooldridge)' : `${d.meta.format.toUpperCase()} file`)}</span>
            <PanelLine panel={data.panels[d.meta.hash]} />
            <span className="rep-hash muted">SHA-256 {d.meta.hash}</span>
          </li>
        ))}
      </ul>
      {chance.map((c) => (
        <p key={`${c.outcome}:${c.focus}`} className="small">
          <Sentence text={`Exploratory estimands of ${c.focus} on ${c.outcome}: ${c.line}`} names={[c.focus, c.outcome]} />
        </p>
      ))}
    </section>
  );
}

const nameIn = (dataset: Dataset | undefined, ref: Parameters<typeof variableName>[0] | null) =>
  (ref && dataset && variableName(ref, dataset.clean, dataset.terms)) ?? (ref && 'column' in ref ? ref.column : null) ?? 'not chosen';

const questionOf = (thread: Thread | undefined) => thread?.estimand.text || 'No question yet';

function Question({ data, estimand }: { data: ReportData; estimand: EstimandData }) {
  const { project, log } = data;
  const { thread } = estimand;
  const { estimand: e } = thread;
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const question = (id: string) => questionOf(project.threads.find((t) => t.id === id));
  return (
    <section className="rep-sec">
      <h3>Estimand</h3>
      <p>{questionOf(thread)}</p>
      <p className="small muted">
        Asked on {dataset?.meta.name ?? 'no dataset yet'} · outcome {nameIn(dataset, e.outcome)} · variable of interest {nameIn(dataset, e.focus)}
        {e.unit && ` · unit ${e.unit}`}
        {e.reading && ` · ${e.reading === 'causal' ? 'causal' : 'association'} reading`}
        {e.expected && ` · expected sign ${SIGNS[e.expected.sign]}${e.expected.why ? ` (“${e.expected.why}”)` : ''}, set ${dateAndTime(e.expected.at)}`}
      </p>
      <p className="small">{markingLine(estimandMarking(log, thread.id), question)}</p>
      {e.reading === 'association' && <Teach>A descriptive association: the report claims no effect of holding other things fixed.</Teach>}
    </section>
  );
}

/** An estimator's name in this estimand's report: OLS is pooled only where a panel's estimators are open to it (P2.3). */
function estimatorIn(data: ReportData, { thread, runs }: EstimandData): (spec: ModelSpec) => string {
  const panel = data.project.datasets.some((d) => d.meta.hash === thread.dataset && d.panel) || runs.some((r) => unitOf(r.run.spec) !== null);
  return ({ estimator: { kind } }) => estimatorLabel(kind, panel ? kind : '2sls');
}

function Reported({ data, estimand }: { data: ReportData; estimand: EstimandData }) {
  const { thread, runs } = estimand;
  const label = modelLabel(data.log, thread.id);
  const locked = runs.find((r) => r.run.id === thread.lockedRunId);
  const lockEntry = lastLock(thread, thread.lockedRunId);
  if (!label || !locked || !lockEntry)
    return (
      <section className="rep-sec">
        <h3>Reported model</h3>
        <p className="small">No model is locked yet: the report shows one once it is locked on Check.</p>
      </section>
    );
  return (
    <section className="rep-sec">
      <h3>Reported model</h3>
      <p>
        <b>
          Run {locked.number}: {labelLine(label)}
        </b>{' '}
        <InfoLink entry="label" />
      </p>
      <p className="small">{[equationLine(locked.run.spec), estimatorIn(data, estimand)(locked.run.spec), runSe(locked)].join(' · ')}</p>
      <p className="small">
        Locked at {dateAndTime(lockEntry.at)}.
        {label.kind === 'chosen-after' &&
          ` ${String(label.looked)} of the ${String(label.of)} runs made before that lock had been looked at; the ${String(label.of)} include this model.`}
      </p>
      {label.kind === 'chosen-after' && (
        <p className="small">
          <b>Why switch to this model:</b> {lockEntry.reason ? `“${lockEntry.reason}”` : 'no reason given'}
        </p>
      )}
      <p className="small muted">The label covers this project only. Work done elsewhere on the same data can&rsquo;t be counted.</p>
    </section>
  );
}

const runSe = (data: RunData) => (data.run.spec.se === 'cluster' ? seChoiceLabel(data.run.spec) : data.run.spec.se);

function Result({ data, estimand, precision }: { data: ReportData; estimand: EstimandData; precision: Precision }) {
  const { thread, runs, helpers, refused, binary, level } = estimand;
  const locked = runs.find((r) => r.run.id === thread.lockedRunId);
  if (!locked?.view) return null;
  const focus = focusName(data.project, thread, locked.run);
  const coef = locked.view.coefs.find((c) => c.term === focus);
  const reads = coef?.state === 'shown' ? readsIn(coef, estimand) : [];
  const names = namesOf(data.project);
  const expected = thread.estimand.expected;
  return (
    <section className="rep-sec" data-copy>
      <div className="rep-head">
        <h3>Result</h3>
        <CopyTableButton />
      </div>
      {reads.length > 0 && expected && (
        <p className="small">
          Expected {SIGNS[expected.sign]}, found <Sentence text={saidOf(reads, ({ effect: { estimate } }) => (estimate > 0 ? 'positive' : estimate < 0 ? 'negative' : 'zero'))} names={names} />
        </p>
      )}
      <div className="rep-table">
        <ResultsTable runs={[locked.view]} focus={[focus]} units={[unitOf(locked.run.spec)]} groups={[groupedBy(data.project, locked.run)]} precision={precision} footer={<Helpers helpers={helpers} seType={locked.view.seType} binary={binary} gap={locked.view.gap} level={level} precision={precision} />} />
      </div>
      {reads.some(({ where }) => where !== '') && (
        <div className="rep-table">
          <CoefTable run={locked.view} focus={focus} only={reads} precision={precision} />
        </div>
      )}
      {refused.map(({ term, why }, i) => (
        <p key={i} className="small muted">
          Couldn’t give a reading of {term}: {why}
        </p>
      ))}
      {locked.tests.length > 0 && (
        <>
          <h4>Tests on this model</h4>
          <TestList tests={locked.tests} seLabel={seName(locked.run.spec.se)} binary={binary} groups={groupedBy(data.project, locked.run)} precision={precision} />
        </>
      )}
    </section>
  );
}

const ANSWERS = { yes: 'Yes', no: 'No', unsure: 'Unsure' };

/** A 2SLS model's first stage and reduced form as Result shows them, then 2SLS.4's answers in the user's own words (P2.3). */
function Stages({ data: { project }, estimand: { thread, runs }, precision }: { data: ReportData; estimand: EstimandData; precision: Precision }) {
  const locked = runs.find((r) => r.run.id === thread.lockedRunId);
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const model = locked && dataset && ivModel(locked.run, frameOf(project, dataset, locked.run));
  if (!model || !locked.view) return null;
  const { run, view } = locked;
  const { firstStage: first, reducedForm: reduced } = view;
  const endogenous = model.endogenous.name;
  const instruments = model.instruments.map((i) => i.name);
  return (
    <>
      {first && (
        <section className="rep-sec" data-copy>
          <div className="rep-head">
            <h3>{stageTitle('First stage', first, precision)}</h3>
            <CopyTableButton />
          </div>
          {first.weak && (
            <p className="small">
              <Weak />
            </p>
          )}
          <FirstStage run={view} endogenous={endogenous} instruments={instruments} precision={precision} />
        </section>
      )}
      {reduced && (
        <section className="rep-sec" data-copy>
          <div className="rep-head">
            <h3>{stageTitle('Reduced form', reduced, precision)}</h3>
            <CopyTableButton />
          </div>
          <ReducedForm run={view} instruments={instruments} precision={precision} />
          <Division run={view} endogenous={endogenous} instruments={instruments} precision={precision} />
        </section>
      )}
      <section className="rep-sec">
        <h3>Reasoning for the instruments (2SLS.4)</h3>
        <p className="small muted">As the 2SLS.4 card stands now. It can change after the lock.</p>
        <ul className="rep-list small">
          {answersFor(thread.cards, model).map((answer, i) => {
            const name = instruments[i] ?? '';
            return (
              <li key={name}>
                <b>
                  <Name>{name}</Name>
                </b>
                {(['only', 'unrelated'] as const).map((about) => {
                  const [said, why] = [answer[about], answer[`${about}Why`]];
                  return (
                    <p key={about}>
                      <Sentence text={INSTRUMENT_QUESTIONS[about](name, run.spec.outcome, endogenous)} names={[name, run.spec.outcome, endogenous]} /> <b>{said ? ANSWERS[said] : 'Not answered'}</b>
                      {why && (
                        <>
                          {' '}
                          · “<bdi className="rep-why">{why}</bdi>”
                        </>
                      )}
                    </p>
                  );
                })}
              </li>
            );
          })}
        </ul>
      </section>
    </>
  );
}

function Robustness({ data, estimand, precision }: { data: ReportData; estimand: EstimandData; precision: Precision }) {
  const id = useId();
  const { thread, runs, judged } = estimand;
  const locked = runs.find((r) => r.run.id === thread.lockedRunId);
  if (!locked?.view) return null;
  const names = namesOf(data.project);
  const rows = (thread.robustness[locked.run.id] ?? []).flatMap(({ runId }) => runs.filter((r) => r.run.id === runId));
  const main = judged.get(locked.run.id);
  const judgedRows = rows.flatMap((row) => judged.get(row.run.id) ?? []);
  const focus = focusName(data.project, thread, locked.run);
  const coef = locked.view.coefs.find((c): c is ShownCoef => c.state === 'shown' && c.term === focus);
  const dataset = data.project.datasets.find((d) => d.meta.hash === thread.dataset);
  const inputs = dataset && { ...rowInputs(data.project, thread, dataset, locked.run, focus ?? '', coef ?? null), panel: estimand.panel.answer };
  const standsOn = dataset && panelOf(frameOf(data.project, dataset, locked.run), locked.run.spec);
  const cannotExist = inputs?.panel && standsOn ? leftOutLines(rowsLeftOut(inputs), standsOn) : [];
  const refused = inputs ? stillRefused(inputs, refusedRows(data.log, thread.id, locked.run.id), rows.map((row) => row.run.spec)) : [];
  const summary = main && judgedRows.length === rows.length ? robustnessSummary(main, judgedRows) : null;
  // On a panel the unit is the grouping, and no card asks for a column.
  const unmatched = standsOn ? null : unmatchedGrouping(thread.cards, locked.run.spec.estimator.kind);
  const f = formats(precision);
  // The row's own SE type, whose name the SE column gives (5.8).
  const cells = (effect: Read['effect'] | undefined) => {
    if (!effect) return ['', '', '', '', ''];
    const value = (x: number) => <Num x={x} format={f.value} />;
    const rest = 'unavailable' in effect ? ['', '', ''] : [<Num x={effect.p} format={f.p} />, ...effect.ci.map(value)];
    return [value(effect.estimate), seCell(seIn(effect), value), ...rest];
  };
  const named = [{ row: locked, label: 'Main result (locked)' }, ...rows.map((row) => ({ row, label: `Run ${String(row.number)}: ${rowName(data.project, row.run, locked.run)}` }))];
  const { models, whereOf } = asTable(named.map(({ row }) => judged.get(row.run.id) ?? null));
  type Line = { row: RunData; label: string; effect: Read['effect'] | undefined; refused: string | undefined; holds: boolean | null | undefined };
  const labelled = named.flatMap(({ row, label }, i): Line[] => {
    const reads = models[i]?.reads ?? [];
    const holds = i === 0 ? undefined : summary?.holds?.[i - 1];
    if (reads.length === 0) return [{ row, label, effect: undefined, refused: models[i]?.why, holds: holds?.[0] }];
    return reads.map((read, at) => ({ row, label: whereOf(read) ? `${label}, ${whereOf(read)}` : label, effect: read.effect, refused: undefined, holds: holds?.[at] }));
  });
  const hc3Of = ({ row, effect }: Line) => effect && judgingHc3(effect, row.run.spec.se, locked.run.spec.se);
  const withHc3 = labelled.some(hc3Of);
  const { reasons, whyOf } = noSeReasons(
    id,
    labelled.map((line) => {
      const hc3 = hc3Of(line);
      return { name: line.label, ses: [line.effect && seIn(line.effect), hc3 && seIn(hc3), line.refused === undefined ? undefined : { unavailable: line.refused }] };
    }),
    names,
  );
  const draw = (line: Line, i: number) => {
    const { row, label, effect, refused: why, holds } = line;
    const hc3 = hc3Of(line);
    const refusal = why === undefined ? undefined : { unavailable: why };
    return (
      <tr key={i}>
        <th scope="row">
          <Sentence text={label} names={names} />
        </th>
        <Td className="rep-names">
          {runSe(row)}
          {row.view && <FewClustersCell run={row.view} groups={groupedBy(data.project, row.run)} />}
        </Td>
        {cells(effect).map((cell, at) => (
          // The SE follows the estimate.
          <Td key={at} num aria-describedby={at === 0 ? whyOf(refusal) : at === 1 ? whyOf(effect && seIn(effect)) : undefined}>
            {at === 0 && refusal ? <NoSeMark /> : cell}
          </Td>
        ))}
        {withHc3 && (
          <Td num aria-describedby={whyOf(hc3 && seIn(hc3))}>
            {hc3 && ('unavailable' in hc3 ? <NoSeMark /> : <Num x={hc3.p} format={f.p} />)}
          </Td>
        )}
        <Td num>{row.view && formatCount(row.view.n)}</Td>
        <Td>{holds === undefined ? '' : holds === null ? 'Can’t be tested' : holds ? 'Holds' : 'Doesn’t hold'}</Td>
      </tr>
    );
  };
  return (
    <section className="rep-sec" data-copy>
      <div className="rep-head">
        <h3>Robustness</h3>
        {rows.length > 0 && <CopyTableButton />}
      </div>
      {rows.length === 0 ? (
        <p className="small">No robustness rows.</p>
      ) : (
        <>
          {summary && (
            <p>
              <b>{summary.lead}</b> {summary.rest}
            </p>
          )}
          <div className="rep-table rep-robust">
            <Table>
              <thead>
                <tr>
                  <Th scope="col">Row</Th>
                  <Th scope="col">SE</Th>
                  <Th scope="col" num>
                    Estimate
                  </Th>
                  <Th scope="col" num>
                    SE
                  </Th>
                  <Th scope="col" num>
                    p
                  </Th>
                  <Th scope="col" colSpan={2} num>
                    [95% conf. interval]
                  </Th>
                  {withHc3 && (
                    <Th scope="col" num>
                      HC3 p
                    </Th>
                  )}
                  <Th scope="col" num>
                    n
                  </Th>
                  <Th scope="col">Holds</Th>
                </tr>
              </thead>
              <tbody>
                {labelled.map(draw)}
              </tbody>
            </Table>
          </div>
          <FewClustersNote rows={named.map(({ row }) => ({ run: row.view, groups: groupedBy(data.project, row.run) }))} />
          {withHc3 && <p className="small muted">HC3 p judges each line that has one. Every other line is judged by its own p.</p>}
          {reasons}
        </>
      )}
      {estimand.panel.unread !== undefined && (
        <p className="small">
          {panelUnread} <Sentence text={estimand.panel.unread} names={names} />
        </p>
      )}
      {cannotExist.map((line) => (
        <p key={line} className="small">
          <Sentence text={line} names={names} />
        </p>
      ))}
      {unmatched && <p className="small">{unmatched}</p>}
      {refused.map(({ spec, reason }, i) => (
        <p key={i} className="small">
          Couldn’t add <Sentence text={rowName(data.project, { ...locked.run, id: '', spec }, locked.run)} names={names} />: <Sentence text={reason} names={names} />
        </p>
      ))}
    </section>
  );
}

function Changes({ data, estimand }: { data: ReportData; estimand: EstimandData }) {
  const { thread } = estimand;
  const changes = sampleChanges(data.log, thread.id);
  const names = namesOf(data.project);
  const releases = data.log.filter((e): e is Extract<LogEntry, { type: 'release' }> => e.type === 'release' && e.threadId === thread.id);
  const nameIn = (hash: string, column: string) => {
    const clean = data.project.datasets.find((d) => d.meta.hash === hash)?.clean;
    return clean ? columnName(column, clean) : column;
  };
  const dataset = data.project.datasets.find((d) => d.meta.hash === thread.dataset);
  const renamed = dataset && renameLine(dataset.clean);
  const open = lastLock(thread, thread.lockedRunId)?.openCards ?? [];
  const list = (items: ReactNode[]) => (items.length === 0 ? <p className="small">None.</p> : <ul className="rep-list small">{items}</ul>);
  return (
    <>
      {thread.lockedRunId && (
        <section className="rep-sec">
          <h3>Assumptions open at lock</h3>
          {list(open.map((card) => <li key={card}>{cardName(card)}</li>))}
        </section>
      )}
      <section className="rep-sec">
        <h3>Sample changes after the first look</h3>
        {list(
          changes.map((c, i) => (
            <li key={i}>
              <Sentence text={blockLine(c.block)} names={names} /> · {c.change} at {dateAndTime(c.at)}
            </li>
          )),
        )}
        <Teach>Clean changes made after the first look can change the sample, so the report lists them (rule 3).</Teach>
        {renamed && <p className="small"><Sentence text={renamed} names={names} /></p>}
      </section>
      {releases.length > 0 && (
        <section className="rep-sec">
          <h3>Columns released before the lock</h3>
          {list(
            releases.map((r, i) => (
              <li key={i}>
                {nameIn(r.dataset, r.column)} {r.released ? 'released' : 'hidden again'}
                {r.cleared && `: the ${r.cleared === 'focus' ? 'variable of interest' : 'dataset'} changed`} at {dateAndTime(r.at)}
              </li>
            )),
          )}
          <Teach>A column found only because it nests inside the variable of interest’s groups can be released on the Estimand page, so its result shows before the lock (5.4).</Teach>
        </section>
      )}
    </>
  );
}

function Models({ data, estimand, precision }: { data: ReportData; estimand: EstimandData; precision: Precision }) {
  const { thread, runs } = estimand;
  const number = (runId: string) => runs.find((r) => r.run.id === runId)?.number ?? 0;
  const estimatorOf = estimatorIn(data, estimand);
  const named = runs.some((r) => estimatorOf(r.run.spec) !== 'OLS');
  const names = namesOf(data.project);
  return (
    <section className="rep-sec rep-models" data-copy>
      <div className="rep-head">
        <h3>Every model estimated</h3>
        <CopyTableButton />
      </div>
      <div className="rep-table">
        <Table className="rep-models-table">
          <thead>
            <tr>
              <Th scope="col">Run</Th>
              <Th scope="col">What changed</Th>
              {named && <Th scope="col">Estimator</Th>}
              <Th scope="col">SE</Th>
              <Th scope="col">Tests run</Th>
              <Th scope="col">Looked at</Th>
              <Th scope="col">Role</Th>
            </tr>
          </thead>
          <tbody>
            {runs.map((row) => (
              <tr key={row.run.id}>
                <th scope="row">Run {row.number}</th>
                <Td className="rep-names">
                  <Sentence text={runName(data.project, row.run)} names={names} />
                  {row.run.note && <span className="muted"> · {row.run.note}</span>}
                </Td>
                {named && <Td>{estimatorOf(row.run.spec)}</Td>}
                <Td className="rep-names">{runSe(row)}</Td>
                <Td className="rep-names">
                  <Sentence text={row.run.tests.map((t) => testName(t, number)).join(', ') || 'None'} names={names} />
                </Td>
                <Td className="tn">
                  {row.run.lookedAt ? (
                    <>
                      <Icon name="eye" small /> {dateAndTime(row.run.lookedAt)}
                    </>
                  ) : (
                    'Not looked at'
                  )}
                </Td>
                <Td>{roleOf(row.run.id, thread, number)}</Td>
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
      {runs
        .filter((row) => row.run.id !== thread.lockedRunId)
        .map((row) => (
          <div key={row.run.id} className="rep-run" data-copy>
            <div className="rep-head">
              <h4>
                Run {row.number}: <Sentence text={runName(data.project, row.run)} names={names} />
              </h4>
              {row.view && <CopyTableButton />}
            </div>
            {row.view && <ResultsTable runs={[row.view]} focus={[focusName(data.project, thread, row.run)]} units={[unitOf(row.run.spec)]} groups={[groupedBy(data.project, row.run)]} precision={precision} />}
            {row.tests.length > 0 && <TestList tests={row.tests} seLabel={seName(row.run.spec.se)} binary={new Set(row.view?.binary)} groups={groupedBy(data.project, row.run)} precision={precision} />}
            {row.failed !== undefined && (
              <p className="small muted">
                {row.view ? 'Couldn’t give every test on this model' : 'Couldn’t give this model’s numbers'}: {row.failed}
              </p>
            )}
          </div>
        ))}
    </section>
  );
}

export function EstimandReport({ data, estimand, precision, context }: { data: ReportData; estimand: EstimandData; precision: Precision; context?: ReactNode }) {
  return (
    <div className="rep-col">
      {context}
      <Question data={data} estimand={estimand} />
      <Reported data={data} estimand={estimand} />
      <Result data={data} estimand={estimand} precision={precision} />
      <Stages data={data} estimand={estimand} precision={precision} />
      <Robustness data={data} estimand={estimand} precision={precision} />
      <Changes data={data} estimand={estimand} />
      <Models data={data} estimand={estimand} precision={precision} />
    </div>
  );
}

export function ReportBody({ data, precision }: { data: ReportData; precision: Precision }) {
  const [only, ...more] = data.estimands;
  if (only && more.length === 0) return <EstimandReport data={data} estimand={only} precision={precision} context={<Context data={data} />} />;
  return (
    <>
      <Context data={data} />
      {data.estimands.map((estimand) => (
        <article key={estimand.thread.id} className="rep-estimand">
          <h2>{questionOf(estimand.thread)}</h2>
          <EstimandReport data={data} estimand={estimand} precision={precision} />
        </article>
      ))}
    </>
  );
}
