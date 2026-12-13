// Robustness (5.8): the locked main result, which never changes (rule 2), with the user's alternatives as rows under it.
// The summary line counts the rows that keep its sign and significance. Every row comes in through actions.promote,
// which logs its look, so a row shows its result at once.
import type { Dataset, ModelSpec, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { builtFrom, frameLogs, runName } from '@ceteris/project';
import { useEffect, useState } from 'react';
import { actions, engine, useSession } from '../../../state';
import { Button } from '../../../ui/buttons';
import { Card, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { InfoLink } from '../../../ui/help';
import { formatCount } from '../../../ui/format';
import { Icon } from '../../../ui/icons';
import { Menu, MenuItem, MenuSeparator, SubMenu } from '../../../ui/menu';
import { ExpandView } from '../../../ui/overlays';
import { Table, Td, Th } from '../../../ui/table';
import { formats, seChoiceLabel, type Precision } from '../shared';
import { LockedBar, NoLockedModel, focusIn, frameOf } from '../result/locked';
import { conclusionOf, type ShownCoef } from '../result/reading';
import { influential, seAlternatives, withoutControls, withoutRows, type Alternative } from './alternatives';
import { holds, summaryOf } from './summary';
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

const seOf = (spec: ModelSpec) => seChoiceLabel(spec.se === 'cluster' ? { se: 'cluster', clusterBy: spec.clusterBy } : { se: spec.se });

function RobustnessStep({ project, thread, dataset, locked }: Props) {
  const [views, setViews] = useState<Record<string, RunView>>({});
  const [adding, setAdding] = useState(false);
  const [influence, setInfluence] = useState<number[] | null>(null);
  const [expanded, setExpanded] = useState(false);
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  const rowRuns = thread.robustness.flatMap((id) => runs.filter((r) => r.id === id));

  /** Reads views, never letting a masked one replace a revealed one read after a promotion. */
  const read = (ids: string[]) =>
    Promise.all(ids.map((id) => actions.runView(id))).then((read) => {
      setViews((current) => {
        const next = { ...current };
        for (const view of read) if (current[view.runId]?.visibility !== 'revealed') next[view.runId] = view;
        return next;
      });
    }, actions.fail);

  useEffect(() => {
    void read([locked.id, ...thread.robustness]);
  }, [locked.id, thread.robustness.join()]);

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
  const summary =
    main.coef && ready
      ? summaryOf(
          main.coef,
          rows.flatMap((row) => (row.coef ? [row.coef] : [])),
        )
      : null;

  const focus = focusIn(project, thread, dataset, locked) ?? '';
  const { clean, recipes } = frameOf(project, dataset, locked);
  const logs = frameLogs(dataset, clean);
  const taken = [locked, ...rowRuns].map((r) => r.spec);
  const named = [...new Set(runs.flatMap((r) => (r.spec.se === 'cluster' ? [r.spec.clusterBy] : [])))];
  const seRows = seAlternatives(locked.spec, main.view?.coefs.some((c) => c.hc3 !== undefined) ?? false, named, taken);
  const controlRows = withoutControls(locked.spec, builtFrom(focus, recipes, logs), (control) => builtFrom(control, recipes, logs), taken);
  const pointsRow = influence && withoutRows(locked.spec, influence, taken);
  // Found and already a row: the menu doesn't offer it again.
  const pointsTaken = influence !== null && influence.length > 0 && pointsRow === null;
  const earlier = runs.filter((r) => r.id !== locked.id && !thread.robustness.includes(r.id)).reverse();

  /** Adds the run as a row: the promotion logs its look, then its view is read revealed. */
  const promote = async (runId: string) => {
    setAdding(true);
    try {
      await actions.promote(thread.id, runId);
      await read([runId]);
    } finally {
      setAdding(false);
    }
  };
  const add = async (alternative: Alternative) => {
    setAdding(true);
    try {
      const { run } = await actions.estimate(thread.id, alternative.spec, locked.id);
      await promote(run.id);
    } finally {
      setAdding(false);
    }
  };
  // Leverage and Cook's distance come from the engine; they are read when the menu first opens.
  const findInfluence = (open: boolean) => {
    if (!open || influence) return;
    engine
      .request('diagnose', { key: { dataset: dataset.meta.hash, pipeline: locked.pipelineHash, recipes: locked.recipeHash }, spec: locked.spec })
      .then((diagnosed) => {
        setInfluence(influential(diagnosed));
      }, actions.fail);
  };

  const menu = (
    <Menu
      label="Add a robustness row"
      align="end"
      onOpenChange={findInfluence}
      trigger={
        <Button variant="quiet" icon="plus" disabled={adding || !main.coef}>
          {adding ? 'Adding…' : 'Add row'}
        </Button>
      }
    >
      {seRows.length > 0 && (
        <SubMenu icon="sigma" label="Another SE type">
          {seRows.map((alternative) => (
            <MenuItem
              key={alternative.label}
              onClick={() => {
                attempt(add(alternative));
              }}
            >
              {alternative.label}
            </MenuItem>
          ))}
        </SubMenu>
      )}
      {!pointsTaken && (
        <MenuItem
          icon="scatter"
          disabled={!pointsRow}
          hint={influence === null ? 'Finding influential points…' : (pointsRow?.hint ?? 'No row passes Cook’s distance 4/n')}
          onClick={() => {
            if (pointsRow) attempt(add(pointsRow));
          }}
        >
          Without influential points
        </MenuItem>
      )}
      {controlRows.length > 0 && (
        <SubMenu icon="pin" label="Without a debatable control">
          {controlRows.map((alternative) => (
            <MenuItem
              key={alternative.label}
              hint={alternative.hint}
              onClick={() => {
                attempt(add(alternative));
              }}
            >
              {alternative.label}
            </MenuItem>
          ))}
        </SubMenu>
      )}
      {earlier.length > 0 && (
        <>
          <MenuSeparator />
          <SubMenu icon="history" label="A run from History">
            {earlier.map((run) => (
              <MenuItem
                key={run.id}
                hint={run.lookedAt ? 'Seen' : 'Counts as a look at it'}
                onClick={() => {
                  attempt(promote(run.id));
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
              <RowsTable main={main} rows={rows} adding={adding} />
            </div>
            <p className="rob-foot small muted">
              Every row is your own choice, is reported, and counts as seen. <InfoLink entry="kept" />
            </p>
          </Card>
        </StepBody>
        <Margin>
          <Teach title="The first line">
            It counts the alternatives that keep the main result’s sign and stay significant at 5 percent, or stay not significant, so you see at once whether
            the result held up or hung on one choice. The rows are your own choices, so the line is no search for significance.
          </Teach>
          <Teach title="The main result stays">
            A row never replaces the model you locked. Leaving out influential points is shown beside it, never done to it.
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
        <RowsTable main={main} rows={rows} adding={false} precision="full" />
      </ExpandView>
    </>
  );
}

/** The main result first, then each row: what differs, its SE type, the estimate, SE, p and interval the conclusion follows. */
function RowsTable({ main, rows, adding, precision }: { main: Row; rows: Row[]; adding: boolean; precision?: Precision }) {
  const f = formats(precision);
  const coefs = [main, ...rows].flatMap((row) => (row.coef ? [row.coef] : []));
  const ciOf = (coef: ShownCoef) => coef.hc3?.ci ?? coef.ci;
  const domain: [number, number] = [Math.min(...coefs.map((c) => ciOf(c)[0])), Math.max(...coefs.map((c) => ciOf(c)[1]))];
  const line = (row: Row, isMain: boolean) => {
    const { coef, view } = row;
    const kept = main.coef && coef && !isMain ? holds(main.coef, coef) : null;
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
        <Td>
          {seOf(row.run.spec)}
          {coef?.hc3 && <span className="muted"> · HC3</span>}
        </Td>
        <Td num>{coef && f.value(coef.estimate)}</Td>
        <Td num>{coef && f.value(coef.hc3?.se ?? coef.se)}</Td>
        <Td num>{coef && f.p(conclusionOf(coef).p)}</Td>
        <Td num>{coef && `${f.value(ciOf(coef)[0])} to ${f.value(ciOf(coef)[1])}`}</Td>
        <Td num>{view && coef && formatCount(view.n)}</Td>
        <Td className="rob-holds">
          {kept !== null && (
            <span className={kept ? 'rob-yes' : 'rob-no'}>
              <Icon name={kept ? 'check' : 'x'} small />
              <span className="rob-sr">{kept ? 'Holds' : 'Doesn’t hold'}</span>
            </span>
          )}
        </Td>
        <Td className="rob-plot">{coef && main.coef && <Interval coef={coef} main={main.coef} domain={domain} ci={ciOf(coef)} />}</Td>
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
          <Th scope="col" num>
            n
          </Th>
          <Th scope="col">Holds</Th>
          <Th scope="col">{coefs.length > 0 && <span className="tn">{`${f.value(domain[0])} to ${f.value(domain[1])}`}</span>}</Th>
        </tr>
      </thead>
      <tbody>
        {line(main, true)}
        {rows.map((row) => line(row, false))}
        {adding && (
          <tr aria-label="Adding a row">
            <td colSpan={9}>
              <Skeleton width="60%" height={14} />
            </td>
          </tr>
        )}
        {rows.length === 0 && !adding && (
          <tr>
            <td colSpan={9} className="rob-empty small muted">
              No alternatives yet. Add row adds one: another SE type, without influential points, without a debatable control, or a run from History.
            </td>
          </tr>
        )}
      </tbody>
    </Table>
  );
}

/** Each row's interval against the main estimate's dashed line, on one scale; the numbers are in the row's cells. */
function Interval({ coef, main, domain, ci }: { coef: ShownCoef; main: ShownCoef; domain: [number, number]; ci: [number, number] }) {
  const [lo, hi] = domain;
  const x = (v: number) => 4 + ((v - lo) / (hi - lo || 1)) * 112;
  return (
    <svg className="rob-interval" viewBox="0 0 120 16" aria-hidden="true">
      <line className="rob-ref" x1={x(main.estimate)} x2={x(main.estimate)} y1={1} y2={15} />
      <line className="rob-ci" x1={x(ci[0])} x2={x(ci[1])} y1={8} y2={8} />
      <circle className="rob-dot" cx={x(coef.estimate)} cy={8} r={3} />
    </svg>
  );
}
