// Robustness (5.8): the locked main result, which never changes (rule 2), with its alternatives as rows under it. When
// it first opens on a locked model the app fills in the standard rows and the rows without each debatable control; the
// user adds runs from History. Every row comes in through actions.promote, which logs its look, so it shows at once.
import type { Dataset, ModelSpec, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { frameOf, groupedBy, panelNow, panelOf, sameValue, unitOf } from '@ceteris/project';
import { useEffect, useId, useRef, useState } from 'react';
import { actions, engine, onProjectClosed, plainMessage, useSession } from '../../../state';
import { Button } from '../../../ui/buttons';
import { Card, Notice, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { focusPart } from '../../../ui/focus';
import { InfoLink } from '../../../ui/help';
import { formatCount } from '../../../ui/format';
import { Icon } from '../../../ui/icons';
import { Cut, Sentence, isolated } from '../../../ui/name';
import { Menu, MenuItem, MenuSeparator, SubMenu } from '../../../ui/menu';
import { ExpandView } from '../../../ui/overlays';
import { Table, Td, Th } from '../../../ui/table';
import { FewClustersCell, FewClustersNote, NoSeMark, against, asTable, formats, judgedIn, listed, namesOf, noSeReasons, robustnessSummary, seCell, seIn, rowName, unread, type Judged, type Precision, type Read, type RobustnessSummary, type RowGroups, type ShownCoef } from '../shared';
import { unmatchedGrouping } from '../check';
import { LockedBar, NoLockedModel, focusIn, seOf } from '../result/locked';
import { askPanel, automaticRows, leftOut, leftOutLines, panelUnread, rowInputs, rowsLeftOut, stillRefused, type Alternative, type PanelAnswer } from './alternatives';
import './robustness.css';

export function Robustness({ threadId }: { threadId: string }) {
  const session = useSession();
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const dataset = project?.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame against the new state: draw nothing then.
  if (!project || !thread || !dataset) return null;
  const locked = project.runs.find((r) => r.id === thread.lockedRunId);
  if (!locked) return <NoLockedModel threadId={thread.id} />;
  return <RobustnessStep key={`${locked.id}:${String(thread.smallSample)}`} project={project} thread={thread} dataset={dataset} locked={locked} />;
}

type Props = { project: Project; thread: Thread; dataset: Dataset; locked: Run };
/** What the bridge and the engine answered of a run; judged: null until its look; failed: no answer came, and judged says why. */
type Answer = { view?: RunView | undefined; judged: Judged | null; failed?: true };
const shown = (answer: Answer | undefined) => answer?.view?.visibility === 'revealed' && !answer.failed;
type Row = { run: Run; label: string; groups: RowGroups; judged: Judged | null; view: RunView | undefined };
type Found<T> = { state: 'finding' } | ({ state: 'found' } & T) | { state: 'failed'; message: string };

/** The rows still being filled in, by locked run, and the work that ends with the last of them. */
const filling = new Map<string, { rows: Alternative[]; work: Promise<void> }>();
/** The rows that couldn't be added, by locked run, with the reason: kept while the project is open, so none is retried unasked. */
const refused = new Map<string, Refusal[]>();
/** run: the one the user picked from History, which Retry adds; none for a row the app fills in. */
type Refusal = { spec: ModelSpec; reason: string; run?: Run };
/** The last run from History still being added, by locked run, so a remount waits on it: the store adds them in turn. */
const picking = new Map<string, Promise<void>>();
/** Counts the projects closed, so what was asked for before then goes no further. */
let closes = 0;
/** The user's Stops, oldest first: what was asked for once there were n of them is ended by stops[n] (section 8). */
const stops: EngineError[] = [];
let lastTurn: Promise<unknown> = Promise.resolve();
onProjectClosed(() => {
  closes++;
  lastTurn = Promise.resolve();
  filling.clear();
  refused.clear();
  picking.clear();
});

/**
 * Everything the step asks the engine for, one at a time, since what stops the engine fails every request beside it
 * (5.8, section 8); not asked for once the user has pressed Stop since stopsBefore of them or closed the project.
 */
function inTurn<T>(stopsBefore: number, job: () => Promise<T>): Promise<T> {
  const opened = closes;
  const turn = lastTurn.then(async () => {
    if (opened !== closes) throw new Error('The project was closed.');
    if (stops[stopsBefore]) throw stops[stopsBefore];
    try {
      return await job();
    } catch (error) {
      if (error instanceof EngineError && error.failure.kind === 'cancelled') stops[stopsBefore] = error;
      throw error;
    }
  });
  lastTurn = turn.catch(() => undefined);
  return turn;
}

/** Keeps the refusal in place of an earlier one of the same row. */
function refuse(lockedId: string, refusal: Refusal): void {
  const others = (refused.get(lockedId) ?? []).filter((r) => r.run?.id !== refusal.run?.id || !sameValue(r.spec, refusal.spec));
  refused.set(lockedId, [...others, refusal]);
}

/**
 * Estimates and promotes each row in turn; one that fails is kept with its reason and left out, with no look. Asked for
 * more while rows are being filled in (a remount, a card answered), it adds those not among them after them.
 */
function fill(threadId: string, lockedId: string, rows: Alternative[], stopsBefore: number): Promise<void> {
  const opened = closes;
  const under = filling.get(lockedId);
  if (under) {
    under.rows.push(...rows.filter((row) => !under.rows.some((r) => sameValue(r.spec, row.spec))));
    return under.work;
  }
  const left = [...rows];
  const work = (async () => {
    for (let row = left[0]; row; row = left[0]) {
      const { spec, standard } = row;
      try {
        await inTurn(stopsBefore, async () => {
          const run = await actions.estimateAlternative(threadId, lockedId, spec, standard || undefined);
          if (run) await actions.promote(threadId, lockedId, run.id, standard || undefined);
        });
      } catch (error) {
        if (opened === closes) {
          const reason = plainMessage(error);
          refuse(lockedId, { spec, reason });
          await actions.refuseRow(threadId, lockedId, spec, reason).catch((unlogged: unknown) => {
            if (opened === closes) actions.fail(unlogged);
          });
        }
      }
      if (opened !== closes) return;
      left.shift();
    }
    filling.delete(lockedId);
  })();
  filling.set(lockedId, { rows: left, work });
  return work;
}

/** Adds the run picked from History; one that fails is kept with its reason, also once the user has left the step. */
function pick(threadId: string, lockedId: string, run: Run): Promise<void> {
  const opened = closes;
  refused.set(lockedId, (refused.get(lockedId) ?? []).filter((r) => r.run?.id !== run.id));
  const work = inTurn(stops.length, () => actions.promote(threadId, lockedId, run.id))
    .catch((error: unknown) => {
      if (opened === closes) refuse(lockedId, { spec: run.spec, run, reason: plainMessage(error) });
    })
    .finally(() => {
      if (picking.get(lockedId) === work) picking.delete(lockedId);
    });
  picking.set(lockedId, work);
  return work;
}

function RobustnessStep({ project, thread, dataset, locked }: Props) {
  const [answers, setAnswers] = useState<Record<string, Answer>>({});
  const [pending, setPending] = useState(0);
  const [influence, setInfluence] = useState<Found<{ rows: number[] }>>({ state: 'finding' });
  const [panel, setPanel] = useState<Found<{ answer: PanelAnswer | undefined }>>({ state: 'finding' });
  const [retries, setRetries] = useState(0);
  const [asks, setAsks] = useState(0);
  const [expanded, setExpanded] = useState(false);
  // The Stops before what the step is asked for now: a Stop ends all of it, until the user asks for something again.
  const stopsBefore = useRef(stops.length);
  const askAgain = () => {
    stopsBefore.current = stops.length;
  };
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  // The locked model's own rows: those added under another locked model stay with it (5.8).
  const rowIds = (thread.robustness[locked.id] ?? []).map((row) => row.runId);
  const rowRuns = rowIds.flatMap((id) => runs.filter((r) => r.id === id));

  const adding = (work: Promise<unknown>) => {
    setPending((n) => n + 1);
    return work.finally(() => {
      setPending((n) => n - 1);
    });
  };

  useEffect(() => {
    for (const left of [picking.get(locked.id), filling.get(locked.id)?.work]) if (left) void adding(left);
  }, [locked.id]);

  /** The rows' reads still in line, none for a step the user has left. */
  const reading = useRef(new Set<string>());
  useEffect(() => () => {
    reading.current.clear();
  }, []);
  const lookOf = (r: Run) => `${r.id}:${r.lookedAt ?? ''}`;
  const looked = [locked, ...rowRuns].map(lookOf).join();
  useEffect(() => {
    // All in line at once, so the rows there show before another is added, and each once, since one can stop the engine.
    for (const run of [locked, ...rowRuns].filter((r) => !shown(answers[r.id]) && !answers[r.id]?.failed && !reading.current.has(lookOf(r)))) {
      reading.current.add(lookOf(run));
      let view: RunView | undefined;
      void inTurn(stopsBefore.current, async (): Promise<Answer> => {
        if (!reading.current.has(lookOf(run))) throw new Error('The user has left the step.');
        view = await actions.runView(run.id);
        return { view, judged: await judgedIn(project, dataset, run, focusIn(project, thread, dataset, run), view) };
      })
        .catch((error: unknown): Answer => ({ view, judged: unread(run, plainMessage(error)), failed: true }))
        .then((answer) => {
          reading.current.delete(lookOf(run));
          setAnswers((current) => ({ ...current, [run.id]: answer }));
        });
    }
  }, [looked, asks]);

  const key = { dataset: dataset.meta.hash, pipeline: locked.pipelineHash, recipes: locked.recipeHash };
  const frame = frameOf(project, dataset, locked);

  const rowOf = (run: Run, label: string): Row => ({ run, label, groups: groupedBy(project, run), judged: answers[run.id]?.judged ?? null, view: answers[run.id]?.view });
  const names = namesOf(project);
  const main = rowOf(locked, 'Main result (locked)');
  const rows = rowRuns.map((run) => rowOf(run, rowName(project, run, locked)));
  const ready = main.judged !== null && rows.every((row) => row.judged !== null);
  const focus = focusIn(project, thread, dataset, locked) ?? '';
  const coef = main.view?.coefs.find((c): c is ShownCoef => c.term === focus && c.state === 'shown') ?? null;
  const summary = main.judged && ready ? robustnessSummary(main.judged, rows.flatMap(({ judged }) => judged ?? [])) : null;
  const answer = panel.state === 'found' ? panel.answer : undefined;
  const inputs = { ...rowInputs(project, thread, dataset, locked, focus, coef), panel: answer };
  const { debatable, grouping } = inputs;
  const standsOn = panelOf(frame, locked.spec);
  const cannotExist = answer && standsOn ? leftOutLines(rowsLeftOut(inputs), standsOn) : [];
  // On a panel the unit is the grouping, and no card asks for a column.
  const unmatched = standsOn ? null : unmatchedGrouping(thread.cards, locked.spec.estimator.kind);

  const quiet = ready && pending === 0;
  // What the panel lets the estimator rows hold (P2.2); read once, again only on Retry.
  useEffect(() => {
    if (!quiet || panel.state !== 'finding') return;
    // A turn for each request, so a model with no such row to ask about has nothing a Stop could end.
    const request: typeof engine.request = (type, payload) => inTurn(stopsBefore.current, () => engine.request(type, payload));
    askPanel({ request }, key, locked.spec, panelNow(frame)).then(
      (answer) => {
        setPanel({ state: 'found', answer });
      },
      (error: unknown) => {
        setPanel({ state: 'failed', message: plainMessage(error) });
      },
    );
  }, [quiet, panel.state]);

  // The influential points of the locked model's own frame, named by the engine (5.6); read once, again only on Retry.
  useEffect(() => {
    if (!quiet || influence.state !== 'finding') return;
    inTurn(stopsBefore.current, () => engine.request('diagnose', { key, spec: locked.spec })).then(
      (diagnosed) => {
        setInfluence({ state: 'found', rows: diagnosed.influential?.rows ?? [] });
      },
      (error: unknown) => {
        setInfluence({ state: 'failed', message: plainMessage(error) });
      },
    );
  }, [quiet, influence.state]);

  // The standard rows and the debatable controls' rows, filled in once the rows there are have their answers, so none is
  // fitted beside another (5.8).
  useEffect(() => {
    if (!coef || !ready || influence.state === 'finding' || panel.state === 'finding') return;
    const influential = influence.state === 'found' ? influence.rows : [];
    const taken = [...[locked, ...rowRuns].map((r) => r.spec), ...(refused.get(locked.id) ?? []).map((r) => r.spec)];
    const rows = automaticRows({ ...inputs, influential }, taken);
    // Without the panel's answer, which terms another panel estimator can hold isn't known.
    const todo = panel.state === 'failed' ? rows.filter(({ spec }) => unitOf(spec) === null || spec.estimator.kind === locked.spec.estimator.kind) : rows;
    if (todo.length > 0) void adding(fill(thread.id, locked.id, todo, stopsBefore.current));
  }, [locked.id, coef !== null, ready, influence.state, panel.state, grouping, JSON.stringify(debatable), retries]);
  const added = rowRuns.map((r) => r.spec);
  const refusals = (refused.get(locked.id) ?? []).filter((r) => (r.run ? !rowIds.includes(r.run.id) : stillRefused(inputs, [r], added).length > 0)).map((refusal) => ({ ...refusal, label: rowName(project, refusal.run ?? { ...locked, id: '', spec: refusal.spec }, locked) }));

  const earlier = runs.filter((r) => r.id !== locked.id && !rowIds.includes(r.id)).reverse();
  const marked = debatable.filter((terms) => terms.some((term) => locked.spec.regressors.includes(term)));
  const kept = marked.filter((terms) => leftOut(inputs, terms) === null).map((terms) => terms.join(', '));

  const menu = (
    <Menu
      label="Add a robustness row"
      align="end"
      trigger={
        <Button variant="quiet" icon="plus" disabled={!coef}>
          Add row
        </Button>
      }
    >
      <MenuItem
        icon="pin"
        disabled={locked.spec.estimator.kind === '2sls'}
        hint={
          marked.length === 0
            ? locked.spec.estimator.kind === '2sls'
              ? '2SLS has no Bad controls card: mark one on Check while the model is OLS'
              : 'Mark one in the Bad controls card on Check'
            : `Marked in the Bad controls card: ${listed(marked.map((terms) => terms.join(', ')))}${kept.length > 0 ? `. ${listed(kept)} stays in: a term built from ${focus} uses it` : ''}`
        }
        onClick={() => {
          actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'check' });
        }}
      >
        With and without a debatable control
      </MenuItem>
      {earlier.length > 0 && (
        <>
          <MenuSeparator />
          <SubMenu icon="history" label="A run from History">
            {earlier.map((run) => (
              <MenuItem
                key={run.id}
                hint={run.lookedAt ? 'Seen' : 'Counts as a look at it'}
                onClick={() => {
                  askAgain();
                  void adding(pick(thread.id, locked.id, run));
                }}
              >
                Run {runs.indexOf(run) + 1}: <Sentence text={rowName(project, run, locked)} names={namesOf(project)} />
              </MenuItem>
            ))}
          </SubMenu>
        </>
      )}
    </Menu>
  );

  return (
    <>
      <div className="conclude-step">
        <StepBody className="conclude">
          <Card
            className="rob-card"
            title={`Estimate on ${focus}, other choices`}
            actions={menu}
            onExpand={
              ready
                ? () => {
                    setExpanded(true);
                  }
                : undefined
            }
          >
            {summary && (
              <p className="rob-summary">
                <b>{summary.lead}</b> {summary.rest}
              </p>
            )}
            <div className="rob-scroll" role="group" aria-label="Robustness table">
              <RowsTable main={main} rows={rows} holds={summary?.holds} adding={pending > 0} names={names} />
            </div>
            {influence.state === 'failed' && (
              <Notice
                actions={
                  <Button
                    variant="quiet"
                    onClick={(event) => {
                      focusPart(event.currentTarget);
                      askAgain();
                      setInfluence({ state: 'finding' });
                    }}
                  >
                    Retry
                  </Button>
                }
              >
                Couldn’t find the influential points, so the row without them is missing. {influence.message}
              </Notice>
            )}
            {panel.state === 'failed' && (
              <Notice
                actions={
                  <Button
                    variant="quiet"
                    onClick={(event) => {
                      focusPart(event.currentTarget);
                      askAgain();
                      setPanel({ state: 'finding' });
                    }}
                  >
                    Retry
                  </Button>
                }
              >
                {panelUnread} <Sentence text={panel.message} names={names} />
              </Notice>
            )}
            {cannotExist.map((line) => (
              <p key={line} className="rob-refused small muted">
                <Sentence text={line} names={names} />
              </p>
            ))}
            <div className="rob-refusals" aria-live="polite">
              {unmatched && <p className="rob-refused small muted">{unmatched}</p>}
              {ready && Object.values(answers).some(({ failed }) => failed) && (
                <p className="rob-refused small muted">
                  Some rows got no answer.{' '}
                  <Button
                    variant="quiet"
                    aria-label="Retry the rows that got no answer"
                    onClick={(event) => {
                      focusPart(event.currentTarget);
                      askAgain();
                      setAnswers((current) => Object.fromEntries(Object.entries(current).filter(([, { failed }]) => !failed)));
                      setAsks((n) => n + 1);
                    }}
                  >
                    Retry
                  </Button>
                </p>
              )}
              {refusals.map(({ spec, run, reason, label }) => (
                <p key={run?.id ?? label} className="rob-refused small muted">
                  Couldn’t add <Sentence text={label} names={names} />: <Sentence text={reason} names={names} />{' '}
                  <Button
                    variant="quiet"
                    aria-label={`Retry ${isolated(label, names)}`}
                    // Rows still being added were asked for before the refusal, so they wouldn't include it.
                    disabled={pending > 0}
                    onClick={(event) => {
                      focusPart(event.currentTarget);
                      askAgain();
                      if (run) {
                        void adding(pick(thread.id, locked.id, run));
                        return;
                      }
                      refused.set(locked.id, (refused.get(locked.id) ?? []).filter((r) => r.spec !== spec));
                      setRetries((n) => n + 1);
                    }}
                  >
                    Retry
                  </Button>
                </p>
              ))}
            </div>
            <p className="rob-foot small muted">
              The standard rows are filled in for every locked model; the others are your own choices. Every row is reported and counts as seen.{' '}
              <InfoLink entry="kept" />
            </p>
          </Card>
        </StepBody>
        <Margin>
          <Teach title="The first line">
            It counts the alternatives that keep the main result’s sign and stay significant at 5 percent, or stay not significant, so you see at once whether
            the result held up or hung on one choice. Each row is read as the main result is: with a square or an interaction, that is the effect at the mean of the row’s own
            observations, or at 0 and at 1 of a 0/1 variable, with its own SE and p. A row under another SE type is judged by its own p. The standard rows are the same for every model and the others are your own choices, so the line is no
            search for significance.
          </Teach>
          <Teach title="The main result stays">
            A row never replaces the model you locked, and never changes it: each is estimated on the locked model’s data under its standard-error rule.
            Leaving out influential points is shown beside it, never done to it.
          </Teach>
        </Margin>
      </div>
      <LockedBar thread={thread}>
        <Button
          onClick={() => {
            actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'result' });
          }}
        >
          Back
        </Button>
        <Button
          variant="primary"
          trailingIcon="arrowr"
          onClick={() => {
            attempt(actions.reach({ screen: 'estimand', threadId: thread.id, step: 'report' }));
          }}
        >
          Next: Report
        </Button>
      </LockedBar>
      <ExpandView
        open={expanded}
        onOpenChange={(open) => {
          if (!open) setExpanded(false);
        }}
        title={`Estimate on ${focus}, other choices`}
      >
        {summary && (
          <p className="rob-summary">
            <b>{summary.lead}</b> {summary.rest}
          </p>
        )}
        <div className="rob-x">
          <RowsTable main={main} rows={rows} holds={summary?.holds} adding={false} names={names} precision="full" />
        </div>
      </ExpandView>
    </>
  );
}

function RowsTable({ main: mainRow, rows: rowsUnder, holds, adding, names, precision }: { main: Row; rows: Row[]; holds: RobustnessSummary['holds']; adding: boolean; names: string[]; precision?: Precision }) {
  const f = formats(precision);
  const { models, whereOf } = asTable([mainRow, ...rowsUnder].map((row) => row.judged));
  const table = [mainRow, ...rowsUnder].map((row, i) => ({ ...row, judged: models[i] ?? null }));
  const mains = table[0]?.judged?.reads ?? [];
  const nameOf = ({ label, judged }: Row, read: Read | undefined) => (read && judged && judged.reads.length > 1 ? `${label}, ${read.where}` : label);
  const { reasons, whyOf } = noSeReasons(
    useId(),
    table.flatMap((row) => [
      ...(row.judged?.why ? [{ name: row.label, ses: [{ unavailable: row.judged.why }] }] : []),
      ...(row.judged?.reads ?? []).map((read) => ({ name: nameOf(row, read), ses: [seIn(read.effect), read.effect.hc3 && seIn(read.effect.hc3)] })),
    ]),
    names,
  );
  const effects = table.flatMap((row) => (row.judged?.reads ?? []).map(({ effect }) => effect));
  const intervals = effects.flatMap((effect) => ('unavailable' in effect ? [] : [effect.ci]));
  // The main estimate's line is drawn even when its own interval can't be given.
  const ends = [...intervals.flat(), ...mains.map(({ effect }) => effect.estimate)];
  const domain: [number, number] = [Math.min(...ends), Math.max(...ends)];
  const hc3 = effects.some((effect) => effect.hc3 !== undefined);
  const columns = hc3 ? 12 : 10;
  const labels = table.map((row) => isolated(row.label, names));
  const line = (row: Row, isMain: boolean, read: Read | undefined, at: number, kept: boolean | null | undefined) => {
    const { view, judged } = row;
    const label = isolated(row.label, names);
    const effect = read?.effect;
    const own = effect && !('unavailable' in effect) ? effect : null;
    const small = effect?.hc3 && !('unavailable' in effect.hc3) ? effect.hc3 : null;
    const where = read ? whereOf(read) : '';
    const why = judged?.why === undefined ? undefined : { unavailable: judged.why };
    return (
      <tr key={`${row.run.id}:${String(at)}`} className={isMain ? 'rob-main' : undefined}>
        <th scope="row" aria-label={where ? `${label}, ${isolated(where, names)}` : label}>
          {at === 0 && (
            <span className="rob-what">
              {isMain && <Icon name="lock" small />}
              <span className="nm" title={label}>
                <Cut name={label} among={labels} />
              </span>
            </span>
          )}
          {where && (
            <span className="rob-where small muted" title={isolated(where, names)}>
              <Sentence text={where} names={names} />
            </span>
          )}
        </th>
        <Td>
          <span className="rob-se">{seOf(row.run.spec)}</span>
          {view && <FewClustersCell run={view} groups={row.groups} />}
        </Td>
        <Td num aria-describedby={whyOf(why)}>{why ? <NoSeMark /> : effect && f.value(effect.estimate)}</Td>
        <Td num aria-describedby={whyOf(effect ? seIn(effect) : undefined)}>{effect && seCell(seIn(effect), f.value)}</Td>
        <Td num>{own && f.p(own.p)}</Td>
        <Td num>{own && f.value(own.ci[0])}</Td>
        <Td num>{own && f.value(own.ci[1])}</Td>
        {hc3 && (
          <>
            <Td num aria-describedby={whyOf(effect?.hc3 && seIn(effect.hc3))}>{effect?.hc3 && seCell(seIn(effect.hc3), f.value)}</Td>
            <Td num>{small && f.p(small.p)}</Td>
          </>
        )}
        <Td num>{view && judged && formatCount(view.n)}</Td>
        <Td className="rob-holds">
          {kept === null && <span className="res-waits muted">can’t be tested</span>}
          {typeof kept === 'boolean' && (
            <span className={kept ? 'rob-yes' : 'rob-no'}>
              <Icon name={kept ? 'check' : 'x'} small />
              <span className="rob-sr">{kept ? 'Holds' : 'Doesn’t hold'}</span>
            </span>
          )}
        </Td>
        <Td className="rob-plot">{own && read && <Interval estimate={own.estimate} ci={own.ci} mains={against(mains, read).map(({ effect: of }) => of.estimate)} domain={domain} />}</Td>
      </tr>
    );
  };
  // One the engine refused, or not answered yet, still has its line.
  const linesOf = (row: Row, i: number) => {
    const reads = row.judged?.reads ?? [];
    return (reads.length > 0 ? reads : [undefined]).map((read, at) => line(row, i === 0, read, at, i === 0 ? undefined : holds?.[i - 1]?.[at]));
  };
  return (
    <>
      <Table className="rob-table">
        <thead>
          <tr>
            <Th scope="col">What differs</Th>
            <Th scope="col">SE type</Th>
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
            {hc3 && (
              <>
                <Th scope="col" num>
                  HC3 SE
                </Th>
                <Th scope="col" num>
                  HC3 p
                </Th>
              </>
            )}
            <Th scope="col" num>
              n
            </Th>
            <Th scope="col">Holds</Th>
            <Th scope="col" className="rob-plot">
              Estimate and 95% interval
              {intervals.length > 0 && (
                <span className="rob-ticks tn">
                  <span>{f.value(domain[0])}</span>
                  <span>{f.value(domain[1])}</span>
                </span>
              )}
            </Th>
          </tr>
        </thead>
        <tbody>
          {table.map(linesOf)}
          {adding && (
            <tr aria-label="Adding a row">
              <td colSpan={columns}>
                <Skeleton width="60%" height={14} />
              </td>
            </tr>
          )}
          {rowsUnder.length === 0 && !adding && (
            <tr>
              <td colSpan={columns} className="rob-empty small muted">
                No alternatives yet. Add row adds a run from History.
              </td>
            </tr>
          )}
        </tbody>
      </Table>
      <FewClustersNote rows={table.map(({ view, groups }) => ({ run: view, groups }))} />
      {reasons}
    </>
  );
}

function Interval({ estimate, ci, mains, domain }: { estimate: number; ci: [number, number]; mains: number[]; domain: [number, number] }) {
  const [lo, hi] = domain;
  const x = (v: number) => 4 + ((v - lo) / (hi - lo || 1)) * 112;
  return (
    <svg className="rob-interval" viewBox="0 0 120 16" aria-hidden="true">
      {mains.map((main, i) => (
        <line key={i} className="rob-ref" x1={x(main)} x2={x(main)} y1={1} y2={15} />
      ))}
      <line className="rob-ci" x1={x(ci[0])} x2={x(ci[1])} y1={8} y2={8} />
      <circle className="rob-dot" cx={x(estimate)} cy={8} r={3} />
    </svg>
  );
}
