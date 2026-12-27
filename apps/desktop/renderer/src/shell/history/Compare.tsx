// Compare (5.10): up to four runs side by side in one regression table, each showing only what its view carries, so a
// run not looked at stays masked (rule 5). When one run nests another, Test the difference, a builder floating from the
// card's header, runs the F test on the bigger run's sample (5.5); runs that don't nest say why no F test applies.
import type { Project, Run, RunView, TestView } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { datasetOf, groupedBy, instrumentsOf, nameNow, nestedTest, unitOf } from '@ceteris/project';
import { useEffect, useId, useRef, useState } from 'react';
import { actions, plainMessage, useSession } from '../../state';
import { Button, IconButton } from '../../ui/buttons';
import { Card, Skeleton } from '../../ui/card';
import { attempt } from '../../ui/failure';
import { Select } from '../../ui/fields';
import { focusPart } from '../../ui/focus';
import { formatCount } from '../../ui/format';
import { InfoLink } from '../../ui/help';
import { Icon } from '../../ui/icons';
import { Sentence } from '../../ui/name';
import { ExpandView } from '../../ui/overlays';
import { ResultsTable, TestList, namesOf, noSeReasons, seName, type Precision } from '../../workflows/regression/shared';
import { copyFrom } from '../report/copy';
import { difference, focusName } from './runs';

export function Compare({ threadId, runIds, onClose }: { threadId: string; runIds: string[]; onClose: () => void }) {
  const session = useSession();
  const [views, setViews] = useState<Map<string, RunView>>(new Map());
  /** Why each run without a view got no answer. */
  const [failed, setFailed] = useState<Map<string, string>>(new Map());
  const [asks, setAsks] = useState(0);
  const [asking, setAsking] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [testing, setTesting] = useState(false);
  const reasonsId = useId();
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const all = project?.runs.filter((r) => r.threadId === threadId) ?? [];
  const runs = runIds.flatMap((id) => all.filter((r) => r.id === id));
  const looks = runs.map((r) => `${r.id}:${r.lookedAt ?? ''}`).join();

  useEffect(() => {
    let live = true;
    const ask = async () => {
      const [answered, unanswered] = [new Map<string, RunView>(), new Map<string, string>()];
      let stopped: EngineError | undefined;
      // One at a time, since a run that stops the engine fails every request that waits (section 8).
      for (const run of runs) {
        try {
          if (stopped) throw stopped;
          answered.set(run.id, await actions.runView(run.id));
        } catch (error) {
          if (error instanceof EngineError && error.failure.kind === 'cancelled') stopped = error;
          unanswered.set(run.id, plainMessage(error));
        }
        if (!live) return;
      }
      setViews(answered);
      setFailed(unanswered);
      setAsking(false);
    };
    void ask();
    return () => {
      live = false;
    };
  }, [looks, asks]);

  if (!project || !thread) return null;
  const number = (run: Run) => all.indexOf(run) + 1;
  const shown = runs.flatMap((run) => {
    const view = views.get(run.id);
    return view ? [{ run, view }] : [];
  });
  const ready = runs.every((run) => views.has(run.id) || failed.has(run.id));
  const { reasons } = noSeReasons(
    reasonsId,
    runs.flatMap((run) => {
      const why = failed.get(run.id);
      return why === undefined ? [] : [{ name: `Run ${String(number(run))}`, ses: [{ unavailable: why }] }];
    }),
  );
  const title = (run: Run) => (
    <>
      Run {number(run)}
      {run.id === thread.lockedRunId && <Icon name="lock" small />}
      {run.lookedAt && <Icon name="eye" small />}
    </>
  );
  // Each variable under its name today, which no other has, whatever each run called it.
  const dataset = datasetOf(project, thread.dataset ?? '');
  const table = (precision: Precision) => (
    <ResultsTable
      runs={shown.map((s) => s.view)}
      focus={shown.map((s) => focusName(project, thread, s.run))}
      units={shown.map((s) => unitOf(s.run.spec))}
      groups={shown.map((s) => groupedBy(s.run))}
      pooled={shown.map((s) => s.run.panel !== null)}
      variables={shown.map((s) => nameNow(project, dataset, s.run))}
      instruments={shown.map((s) => instrumentsOf(s.run.spec) && <Sentence text={instrumentsOf(s.run.spec)} names={namesOf(project)} />)}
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
          {ready && shown.length > 1 && (
            <IconButton
              icon="sigma"
              label="Test the difference"
              aria-haspopup="dialog"
              aria-expanded={testing}
              onClick={() => {
                setTesting(!testing);
              }}
            />
          )}
          {ready && shown.length > 0 && (
            <>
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
      <div aria-live="polite">
        {ready && reasons && (
          <div className="cmp-failed">
            {reasons}
            <Button
              variant="quiet"
              aria-label="Retry the runs that got no answer"
              aria-disabled={asking}
              onClick={(event) => {
                if (asking) return;
                focusPart(event.currentTarget);
                setAsking(true);
                setAsks((n) => n + 1);
              }}
            >
              {asking ? 'Asking…' : 'Retry'}
            </Button>
          </div>
        )}
      </div>
      {testing && (
        <Difference
          project={project}
          runs={shown.map((s) => s.run)}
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
  // A run that gets no answer leaves the ones shown, and no other takes its place unpicked.
  const runA = runs.find((r) => r.id === a);
  const runB = runs.find((r) => r.id === b);
  const options = runs.map((run) => ({ value: run.id, label: `Run ${String(number(run))}` }));
  const pair = runA && runB && difference(project, runA, runB);

  let body;
  if (!pair) body = <span className="muted">Pick two of the runs shown.</span>;
  else if ('why' in pair) body = <span className="muted">{pair.why}</span>;
  else {
    const { bigger, smaller } = pair;
    // A look at the bigger run (a promote or a lock) changes what the test may show, so it drops the result held before.
    const key = `${a}:${b}:${bigger.lookedAt ?? ''}`;
    const nBig = views.get(bigger.id)?.n;
    const nSmall = views.get(smaller.id)?.n;
    const test = nestedTest(project, bigger, smaller);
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
        {done?.state === 'shown' && <TestList tests={[{ request: test, view: done }]} seLabel={seName(bigger.spec.se)} binary={new Set(views.get(bigger.id)?.binary)} groups={groupedBy(bigger)} />}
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
          <Select label="The first run to test" value={runA?.id ?? null} onChange={(next) => { if (next === b) setB(a); setA(next); }} options={options} />
          against
          <Select label="The second run to test" value={runB?.id ?? null} onChange={(next) => { if (next === a) setA(b); setB(next); }} options={options} />
        </div>
        {body}
      </div>
    </div>
  );
}
