// Robustness (5.8): the locked main result, which never changes (rule 2), with its alternatives as rows under it. When
// it first opens on a locked model the app fills in the standard rows and the rows without each debatable control; the
// user adds runs from History. Every row comes in through actions.promote, which logs its look, so it shows at once.
import type { Dataset, ModelSpec, Project, Run, RunView, Thread, VariableRef } from '@ceteris/contracts';
import { builtFrom, frameLogs, runName, termNames, variableName } from '@ceteris/project';
import { useEffect, useState } from 'react';
import { actions, engine, onProjectClosed, plainMessage, useSession } from '../../../state';
import { Button } from '../../../ui/buttons';
import { Card, Notice, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { InfoLink } from '../../../ui/help';
import { formatCount } from '../../../ui/format';
import { Icon } from '../../../ui/icons';
import { Menu, MenuItem, MenuSeparator, SubMenu } from '../../../ui/menu';
import { ExpandView } from '../../../ui/overlays';
import { Table, Td, Th } from '../../../ui/table';
import { formats, listed, robustnessSummary, type Precision, type ShownCoef } from '../shared';
import { LockedBar, NoLockedModel, focusIn, frameOf, seOf } from '../result/locked';
import { automaticRows, leftOut, type Alternative } from './alternatives';
import { debatableControls, groupingColumn } from './answers';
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
  return <RobustnessStep key={locked.id} project={project} thread={thread} dataset={dataset} locked={locked} />;
}

type Props = { project: Project; thread: Thread; dataset: Dataset; locked: Run };
type Row = { run: Run; label: string; coef: ShownCoef | null; view: RunView | undefined };
type Influence = { state: 'finding' } | { state: 'found'; rows: number[] } | { state: 'failed'; message: string };

const filling = new Map<string, Promise<void>>();
/** The rows the engine refused, by locked run, with its reason: kept while the project is open, so none is retried unasked. */
const refused = new Map<string, { spec: ModelSpec; reason: string }[]>();
onProjectClosed(() => {
  refused.clear();
});

/**
 * Estimates and promotes each row in turn; one the engine refuses is kept with its reason and left out, with no run
 * and no look. The same rows asked for again while they are being filled in (a remount) wait on the same work.
 */
function fill(threadId: string, lockedId: string, rows: Alternative[]): Promise<void> {
  const key = JSON.stringify([threadId, lockedId, rows]);
  const running =
    filling.get(key) ??
    (async () => {
      for (const { spec, standard } of rows) {
        const run = await actions.estimateAlternative(threadId, spec, standard || undefined).catch((error: unknown) => {
          refused.set(lockedId, [...(refused.get(lockedId) ?? []), { spec, reason: plainMessage(error) }]);
        });
        if (run) await actions.promote(threadId, run.id, standard || undefined).catch(actions.fail);
      }
    })().finally(() => filling.delete(key));
  filling.set(key, running);
  return running;
}

/** A debatable control's terms in the run's frame: the variable, or every dummy of a set. */
function controlTerms(ref: VariableRef, clean: Dataset['clean'], recipes: Dataset['terms']): string[] {
  const name = variableName(ref, clean, recipes);
  if (name !== null) return [name];
  const recipe = 'term' in ref ? recipes.find((r) => r.id === ref.term) : undefined;
  return recipe ? termNames(recipe) : [];
}

function RobustnessStep({ project, thread, dataset, locked }: Props) {
  const [views, setViews] = useState<Record<string, RunView>>({});
  const [pending, setPending] = useState(0);
  const [influence, setInfluence] = useState<Influence>({ state: 'finding' });
  const [tries, setTries] = useState(0);
  const [retries, setRetries] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  // The locked model's own rows: those added under another locked model stay with it (5.8).
  const rowIds = (thread.robustness[locked.id] ?? []).map((row) => row.runId);
  const rowRuns = rowIds.flatMap((id) => runs.filter((r) => r.id === id));

  /** Reads views, never letting a masked one read before a reveal replace a revealed one. */
  const read = (ids: string[]) =>
    Promise.all(ids.map((id) => actions.runView(id))).then((read) => {
      setViews((current) => {
        const next = { ...current };
        for (const view of read) if (current[view.runId]?.visibility !== 'revealed') next[view.runId] = view;
        return next;
      });
    }, actions.fail);
  const adding = (work: Promise<unknown>) => {
    setPending((n) => n + 1);
    return work.finally(() => {
      setPending((n) => n - 1);
    });
  };

  // A run's lookedAt is set once the bridge shows it, so a row promoted anywhere is read again revealed.
  const looked = [locked, ...rowRuns].map((r) => `${r.id}:${r.lookedAt ?? ''}`).join();
  useEffect(() => {
    void read([locked.id, ...rowIds]);
  }, [looked]);

  // The influential points of the locked model's own frame, named by the engine (5.6); read once, again only on Retry.
  useEffect(() => {
    let live = true;
    engine.request('diagnose', { key: { dataset: dataset.meta.hash, pipeline: locked.pipelineHash, recipes: locked.recipeHash }, spec: locked.spec }).then(
      (diagnosed) => {
        if (live) setInfluence({ state: 'found', rows: diagnosed.influential.rows });
      },
      (error: unknown) => {
        if (live) setInfluence({ state: 'failed', message: plainMessage(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [locked.id, tries]);

  const rowOf = (run: Run, label: string): Row => {
    const view = views[run.id];
    const focus = focusIn(project, thread, dataset, run);
    const coef = view?.coefs.find((c): c is ShownCoef => c.term === focus && c.state === 'shown') ?? null;
    return { run, label, coef, view };
  };
  const main = rowOf(locked, 'Main result (locked)');
  // Labelled by what differs from the main model (5.8).
  const rows = rowRuns.map((run) => rowOf(run, runName(project, { ...run, parentId: locked.id })));
  const ready = main.coef !== null && rows.every((row) => row.coef !== null);
  const summary = main.coef && ready ? robustnessSummary(main.coef, rows.flatMap((row) => (row.coef ? [row.coef] : []))) : null;

  const focus = focusIn(project, thread, dataset, locked) ?? '';
  const { clean, recipes } = frameOf(project, dataset, locked);
  const logs = frameLogs(dataset, clean);
  const model = { main: locked.spec, focusTerms: builtFrom(focus, recipes, logs), builtFrom: (term: string) => builtFrom(term, recipes, logs) };
  const debatable = debatableControls(thread.cards).map((ref) => controlTerms(ref, clean, recipes));
  // An emptied answer names no column.
  const grouping = groupingColumn(thread.cards) || null;

  // The standard rows and the debatable controls' rows, filled in once the main result shows (5.8).
  useEffect(() => {
    if (!main.coef || influence.state === 'finding') return;
    const hc3Shown = main.coef.hc3 !== undefined;
    const influential = influence.state === 'found' ? influence.rows : [];
    const taken = [...[locked, ...rowRuns].map((r) => r.spec), ...(refused.get(locked.id) ?? []).map((r) => r.spec)];
    const todo = automaticRows({ ...model, hc3Shown, grouping, influential, debatable }, taken);
    if (todo.length > 0) void adding(fill(thread.id, locked.id, todo));
  }, [locked.id, main.coef !== null, influence.state, grouping, JSON.stringify(debatable), retries]);
  const refusals = (refused.get(locked.id) ?? []).map(({ spec, reason }) => ({ spec, reason, label: runName(project, { ...locked, id: '', spec, parentId: locked.id }) }));

  const earlier = runs.filter((r) => r.id !== locked.id && !rowIds.includes(r.id)).reverse();
  const marked = debatable.filter((terms) => terms.some((term) => locked.spec.regressors.includes(term)));
  const kept = marked.filter((terms) => leftOut(model, terms) === null).map((terms) => terms.join(', '));

  const menu = (
    <Menu
      label="Add a robustness row"
      align="end"
      trigger={
        <Button variant="quiet" icon="plus" disabled={!main.coef}>
          Add row
        </Button>
      }
    >
      <MenuItem
        icon="pin"
        hint={
          marked.length === 0
            ? 'Mark one in the Bad controls card on Check'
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
                  attempt(adding(actions.promote(thread.id, run.id)));
                }}
              >
                Run {runs.indexOf(run) + 1}: {runName(project, { ...run, parentId: locked.id })}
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
            <div className="rob-scroll">
              <RowsTable main={main} rows={rows} holds={summary?.holds} adding={pending > 0} />
            </div>
            {influence.state === 'failed' && (
              <Notice
                actions={
                  <Button
                    variant="quiet"
                    onClick={() => {
                      setInfluence({ state: 'finding' });
                      setTries((n) => n + 1);
                    }}
                  >
                    Retry
                  </Button>
                }
              >
                Couldn’t find the influential points, so the row without them is missing. {influence.message}
              </Notice>
            )}
            {refusals.map(({ spec, reason, label }) => (
              <p key={label} className="rob-refused small muted">
                Couldn’t estimate {label}: {reason}{' '}
                <Button
                  variant="quiet"
                  aria-label={`Retry ${label}`}
                  onClick={() => {
                    refused.set(
                      locked.id,
                      (refused.get(locked.id) ?? []).filter((r) => r.spec !== spec),
                    );
                    setRetries((n) => n + 1);
                  }}
                >
                  Retry
                </Button>
              </p>
            ))}
            <p className="rob-foot small muted">
              The standard rows are filled in for every locked model; the others are your own choices. Every row is reported and counts as seen.{' '}
              <InfoLink entry="kept" />
            </p>
          </Card>
        </StepBody>
        <Margin>
          <Teach title="The first line">
            It counts the alternatives that keep the main result’s sign and stay significant at 5 percent, or stay not significant, so you see at once whether
            the result held up or hung on one choice. The standard rows are the same for every model and the others are your own choices, so the line is no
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
        <RowsTable main={main} rows={rows} holds={summary?.holds} adding={false} precision="full" />
      </ExpandView>
    </>
  );
}

/**
 * The main result first, then each row: what differs, its SE type, then the estimate, SE, p and interval under that
 * type, and HC3's SE and p in their own columns wherever rule 10 puts them.
 */
function RowsTable({ main, rows, holds, adding, precision }: { main: Row; rows: Row[]; holds: boolean[] | undefined; adding: boolean; precision?: Precision }) {
  const f = formats(precision);
  const coefs = [main, ...rows].flatMap((row) => (row.coef ? [row.coef] : []));
  const domain: [number, number] = [Math.min(...coefs.map((c) => c.ci[0])), Math.max(...coefs.map((c) => c.ci[1]))];
  const hc3 = coefs.some((c) => c.hc3 !== undefined);
  const columns = hc3 ? 11 : 9;
  const line = (row: Row, kept: boolean | undefined) => {
    const isMain = row === main;
    const { coef, view } = row;
    return (
      <tr key={row.run.id} className={isMain ? 'rob-main' : undefined}>
        <th scope="row">
          <span className="rob-what">
            {isMain && <Icon name="lock" small />}
            <span className="nm" title={row.label}>
              {row.label}
            </span>
          </span>
        </th>
        <Td>{seOf(row.run.spec)}</Td>
        <Td num>{coef && f.value(coef.estimate)}</Td>
        <Td num>{coef && f.value(coef.se)}</Td>
        <Td num>{coef && f.p(coef.p)}</Td>
        <Td num>{coef && `${f.value(coef.ci[0])} to ${f.value(coef.ci[1])}`}</Td>
        {hc3 && (
          <>
            <Td num>{coef?.hc3 && f.value(coef.hc3.se)}</Td>
            <Td num>{coef?.hc3 && f.p(coef.hc3.p)}</Td>
          </>
        )}
        <Td num>{view && coef && formatCount(view.n)}</Td>
        <Td className="rob-holds">
          {kept !== undefined && (
            <span className={kept ? 'rob-yes' : 'rob-no'}>
              <Icon name={kept ? 'check' : 'x'} small />
              <span className="rob-sr">{kept ? 'Holds' : 'Doesn’t hold'}</span>
            </span>
          )}
        </Td>
        <Td className="rob-plot">{coef && main.coef && <Interval coef={coef} main={main.coef} domain={domain} />}</Td>
      </tr>
    );
  };
  return (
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
          <Th scope="col" num>
            95% CI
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
          <Th scope="col">{coefs.length > 0 && <span className="tn">{`${f.value(domain[0])} to ${f.value(domain[1])}`}</span>}</Th>
        </tr>
      </thead>
      <tbody>
        {line(main, undefined)}
        {rows.map((row, i) => line(row, holds?.[i]))}
        {adding && (
          <tr aria-label="Adding a row">
            <td colSpan={columns}>
              <Skeleton width="60%" height={14} />
            </td>
          </tr>
        )}
        {rows.length === 0 && !adding && (
          <tr>
            <td colSpan={columns} className="rob-empty small muted">
              No alternatives yet. Add row adds a run from History.
            </td>
          </tr>
        )}
      </tbody>
    </Table>
  );
}

/** Each row's interval against the main estimate's dashed line, on one scale; the numbers are in the row's cells. */
function Interval({ coef, main, domain }: { coef: ShownCoef; main: ShownCoef; domain: [number, number] }) {
  const [lo, hi] = domain;
  const { ci } = coef;
  const x = (v: number) => 4 + ((v - lo) / (hi - lo || 1)) * 112;
  return (
    <svg className="rob-interval" viewBox="0 0 120 16" aria-hidden="true">
      <line className="rob-ref" x1={x(main.estimate)} x2={x(main.estimate)} y1={1} y2={15} />
      <line className="rob-ci" x1={x(ci[0])} x2={x(ci[1])} y1={8} y2={8} />
      <circle className="rob-dot" cx={x(coef.estimate)} cy={8} r={3} />
    </svg>
  );
}
