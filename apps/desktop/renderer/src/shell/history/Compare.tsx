// Compare (5.10): up to four runs side by side in one regression table, each showing only what its view carries, so a
// run not looked at stays masked (rule 5). When one run nests another, Test the difference, a builder floating from the
// card's header, runs the F test on the bigger run's sample (5.5); runs that don't nest say why no F test applies.
import type { Project, Run, RunView, TestView } from '@ceteris/contracts';
import { groupedBy, unitOf } from '@ceteris/project';
import { useEffect, useId, useRef, useState } from 'react';
import { actions, useSession } from '../../state';
import { Button, IconButton } from '../../ui/buttons';
import { Card, Skeleton } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { formatCount } from '../../ui/format';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { ExpandView } from '../../ui/overlays';
import { ResultsTable, TestList, seName, type Precision } from '../../workflows/regression/shared';
import { copyFrom } from '../report/copy';
import { difference, focusName } from './runs';

export function Compare({ threadId, runIds, onClose }: { threadId: string; runIds: string[]; onClose: () => void }) {
  const session = useSession();
  const [views, setViews] = useState<Map<string, RunView>>(new Map());
  const [expanded, setExpanded] = useState(false);
  const [testing, setTesting] = useState(false);
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const all = project?.runs.filter((r) => r.threadId === threadId) ?? [];
  const runs = runIds.flatMap((id) => all.filter((r) => r.id === id));
  const looks = runs.map((r) => `${r.id}:${r.lookedAt ?? ''}`).join();

  useEffect(() => {
    let live = true;
    Promise.all(runs.map(async (run) => [run.id, await actions.runView(run.id)] as const)).then((read) => {
      if (live) setViews(new Map(read));
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
    return () => {
      live = false;
    };
  }, [looks]);

  if (!project || !thread) return null;
  const number = (run: Run) => all.indexOf(run) + 1;
  const shown = runs.flatMap((run) => {
    const view = views.get(run.id);
    return view ? [{ run, view }] : [];
  });
  const ready = shown.length === runs.length;
  const title = (run: Run) => (
    <>
      Run {number(run)}
      {run.id === thread.lockedRunId && <Icon name="lock" small />}
      {run.lookedAt && <Icon name="eye" small />}
    </>
  );
  const table = (precision: Precision) => (
    <ResultsTable
      runs={shown.map((s) => s.view)}
      focus={shown.map((s) => focusName(project, thread, s.run))}
      units={shown.map((s) => unitOf(s.run.spec))}
      groups={shown.map((s) => groupedBy(project, s.run))}
      titles={shown.map((s) => title(s.run))}
      precision={precision}
    />
  );

  return (
    <Card
      className="res-card cmp-card"
      title={
        <>
          <Icon name="cols" /> Compare runs
        </>
      }
      actions={
        <>
          {ready && (
            <>
              <IconButton
                icon="sigma"
                label="Test the difference"
                aria-haspopup="dialog"
                aria-expanded={testing}
                onClick={() => {
                  setTesting(!testing);
                }}
              />
              <IconButton
                icon="copy"
                label="Copy table"
                onClick={(event) => {
                  attempt(copyFrom(event.currentTarget));
                }}
              />
              <IconButton
                icon="expand"
                label="Expand comparison"
                onClick={() => {
                  setExpanded(true);
                }}
              />
            </>
          )}
          <IconButton icon="x" label="Close comparison" onClick={onClose} />
        </>
      }
    >
      {ready ? (
        table('display')
      ) : (
        <div className="res-loading" aria-label="Loading the runs">
          {[70, 90, 80, 60].map((w) => (
            <Skeleton key={w} width={`${String(w)}%`} height={14} />
          ))}
        </div>
      )}
      {testing && (
        <Difference
          project={project}
          runs={runs}
          views={views}
          number={number}
          onClose={() => {
            setTesting(false);
          }}
        />
      )}
      <ExpandView open={expanded} onOpenChange={setExpanded} title="Compare runs">
        {table('full')}
      </ExpandView>
    </Card>
  );
}

/** The floating builder for Test the difference: it takes focus, Escape or Close leaves it, and focus returns to what opened it. */
function Difference({ project, runs, views, number, onClose }: { project: Project; runs: Run[]; views: Map<string, RunView>; number: (run: Run) => number; onClose: () => void }) {
  const titleId = useId();
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    root.current?.querySelector<HTMLElement>('.tb-body button')?.focus();
    return () => opener?.focus();
  }, []);
  const [first, second] = runs;
  const [a, setA] = useState(first?.id ?? '');
  const [b, setB] = useState(second?.id ?? '');
  const [result, setResult] = useState<{ key: string; view: TestView } | null>(null);
  const [busy, setBusy] = useState(false);
  const runA = runs.find((r) => r.id === a) ?? first;
  const runB = runs.find((r) => r.id === b && r.id !== runA?.id) ?? runs.find((r) => r.id !== runA?.id);
  if (!runA || !runB) return null;
  const options = runs.map((run) => ({ value: run.id, label: `Run ${String(number(run))}` }));
  const pair = difference(runA, runB);

  let body;
  if ('why' in pair) body = <span className="muted">{pair.why}</span>;
  else {
    const { bigger, smaller } = pair;
    // A look at the bigger run (a promote or a lock) changes what the test may show, so it drops the result held before.
    const key = `${runA.id}:${runB.id}:${bigger.lookedAt ?? ''}`;
    const nBig = views.get(bigger.id)?.n;
    const nSmall = views.get(smaller.id)?.n;
    const test = {
      kind: 'nested' as const,
      against: { runId: smaller.id, spec: smaller.spec, pipelineHash: smaller.pipelineHash, recipeHash: smaller.recipeHash },
    };
    const done = result?.key === key ? result.view : null;
    body = (
      <>
        <Button
          variant="primary"
          icon="play"
          className="cmp-run"
          aria-disabled={busy}
          onClick={() => {
            if (busy) return;
            setBusy(true);
            actions
              .runTest(bigger.id, test)
              .then((view) => {
                setResult({ key, view });
              }, actions.fail)
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          {busy ? 'Testing…' : `Test Run ${String(number(bigger))}'s extra terms`}
        </Button>
        {nBig !== undefined && nSmall !== undefined && nSmall > nBig && (
          <span className="muted tn">
            Run {number(smaller)} used {formatCount(nSmall - nBig)} more rows: the test uses Run {number(bigger)}&rsquo;s {formatCount(nBig)}, since an F test
            needs one sample.
          </span>
        )}
        {done?.state === 'shown' && <TestList tests={[{ request: test, view: done }]} seLabel={seName(bigger.spec.se)} binary={new Set(views.get(bigger.id)?.binary)} groups={groupedBy(project, bigger)} />}
        {done?.state === 'withheld' && (
          <span className="muted">
            It tests the variable of interest&rsquo;s terms, so it shows once Run {number(bigger)} is looked at <InfoLink entry="lockrule" />
          </span>
        )}
      </>
    );
  }

  return (
    <div
      ref={root}
      className="tb cmp-diff"
      role="dialog"
      aria-labelledby={titleId}
      onKeyDown={(e) => {
        if (e.key === 'Escape') {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <div className="tb-head">
        <b id={titleId}>Test the difference</b>
        <IconButton icon="x" label="Close" onClick={onClose} />
      </div>
      <div className="tb-body small">
        <div className="cmp-pick">
          <Select label="The first run to test" value={runA.id} onChange={setA} options={options} />
          against
          <Select label="The second run to test" value={runB.id} onChange={setB} options={options.filter((o) => o.value !== runA.id)} />
        </div>
        {body}
      </div>
    </div>
  );
}
