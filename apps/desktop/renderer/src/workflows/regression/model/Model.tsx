// Model (5.5): build the equation from the tray, estimate it, and test what belongs in it. Results come only as masked
// views (rule 5): before the look the variable of interest's row, its built terms' rows, R² and F are not in the page.
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { Dataset, ModelSpec, Project, Run, RunView, TestRequest, Thread, VariableRef } from '@ceteris/contracts';
import { EngineError, type EngineFailure } from '@ceteris/engine-bridge';
import { builtFrom, columnName, frameLogs, logColumns, runName, termNames, variableName } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { actions, useSession } from '../../../state';
import { Button, IconButton, Tip, cx } from '../../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../../ui/card';
import { Hint, Margin, Teach, useHintDone } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { ExpandView } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import {
  ASKS,
  Helpers,
  ResultsTable,
  SeChip,
  TestBuilder,
  TestList,
  helperRequests,
  isRestrictionTest,
  seChoiceLabel,
  seName,
  termsOf,
  type Ask,
  type ClusterColumns,
  type HelperItem,
  type SeChoice,
  type TestItem,
} from '../shared';
import { arrange, move } from './line';
import { Equation } from './Equation';
import { TermBuilder, VariableDetails } from './terms';
import { Tray, type DetailsHandlers, type TrayItem } from './Tray';
import './model.css';

export function Model({ threadId }: { threadId: string }) {
  const session = useSession();
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const dataset = project?.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame against the new state: draw nothing then.
  if (!project || !thread || !dataset || !thread.estimand.outcome || !thread.estimand.focus) return null;
  const outcome = variableName(thread.estimand.outcome, dataset.clean, dataset.terms);
  const focus = variableName(thread.estimand.focus, dataset.clean, dataset.terms);
  if (!outcome || !focus) return null;
  return <ModelStep key={thread.id} project={project} thread={thread} dataset={dataset} outcome={outcome} focus={focus} />;
}

const choiceOf = (spec: ModelSpec): SeChoice => (spec.se === 'cluster' ? { se: 'cluster', clusterBy: spec.clusterBy } : { se: spec.se });
const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
const matches = (terms: string[], se: SeChoice, run: Run) => sameSet(terms, run.spec.regressors) && seChoiceLabel(se) === seChoiceLabel(choiceOf(run.spec));
const clock = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// A drag starts after 4px, so a click still opens the details card. Stable, so dnd-kit keeps one sensor per drag.
const LIFT = { activationConstraint: { distance: 4 } };
// Moves are announced in the step's own words (5.5), not dnd-kit's ids.
const QUIET = {
  announcements: {
    onDragStart: () => undefined,
    onDragOver: () => undefined,
    onDragEnd: () => undefined,
    onDragCancel: () => undefined,
  },
  screenReaderInstructions: { draggable: '' },
};
const listed = (names: string[]) => (names.length < 2 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1) ?? ''}`);
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** The tray's variables: columns by type, then the built terms, a dummy set as one variable. */
function trayItems(dataset: Dataset, outcome: string): TrayItem[] {
  const columns = dataset.meta.columns.flatMap((c): TrayItem[] => {
    const name = columnName(c.name, dataset.clean);
    const section = c.kind === 'numeric' || c.kind === 'log' ? 'numeric' : c.kind === 'binary' ? 'binary' : c.kind === 'categorical' ? 'categorical' : null;
    if (!section || name === outcome) return [];
    return [
      {
        key: `c:${c.name}`,
        name,
        section,
        terms: [name],
        ref: { column: c.name },
      },
    ];
  });
  const built = dataset.terms.map((r): TrayItem => ({
    key: `t:${r.id}`,
    name: r.name,
    section: 'built',
    terms: termNames(r),
    ref: { term: r.id },
  }));
  return [...columns, ...built];
}

type Props = {
  project: Project;
  thread: Thread;
  dataset: Dataset;
  outcome: string;
  focus: string;
};

function ModelStep({ project, thread, dataset, outcome, focus }: Props) {
  const key = usePlaceKey();
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  const locked = runs.find((r) => r.id === thread.lockedRunId) ?? null;
  const start = locked ?? runs.at(-1) ?? null;
  const fresh = start ? start.spec.regressors : [focus];
  const [runId, setRunId] = useDraft<string | null>(key, 'run', start?.id ?? null);
  const run = runs.find((r) => r.id === runId) ?? null;
  const [terms, setTerms] = useDraft(key, 'terms', fresh);
  const [se, setSe] = useDraft<SeChoice>(key, 'se', start ? choiceOf(start.spec) : { se: 'HC1' });
  const variables = new Set(trayItems(dataset, outcome).flatMap((item) => item.terms));
  // A draft from before the estimand's outcome or variable of interest changed, or naming a variable since deleted, starts again.
  const outdated = terms[0] !== focus || terms.some((t) => t === outcome || (t !== focus && !variables.has(t)));
  if (outdated && terms.join('\u0000') !== fresh.join('\u0000')) {
    setTerms(fresh);
    setSe(start ? choiceOf(start.spec) : { se: 'HC1' });
    setRunId(start?.id ?? null);
  }
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const [view, setView] = useState<RunView | null>(null);
  const [tests, setTests] = useState<TestItem[]>([]);
  const [helpers, setHelpers] = useState<HelperItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<EngineFailure | null>(null);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [builder, setBuilder] = useState<Ask | null>(null);
  const [building, setBuilding] = useState(false);
  const [expanded, setExpanded] = useState<'results' | 'tests' | null>(null);
  const [details, setDetails] = useState<{
    ref: VariableRef;
    anchor: Element;
  } | null>(null);
  const [dragging, setDragging] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  const [entering, setEntering] = useState(false);
  const card = useRef<HTMLElement>(null);
  const top = useRef<number | null>(null);
  const hover = useRef<number | undefined>(undefined);
  // The terms as last set, read by a drop that lands after a keyboard change in the same moment.
  const latestTerms = useRef(terms);
  latestTerms.current = terms;
  const drop = useRef<number | undefined>(undefined);
  const ticket = useRef(0);
  const dragged = useHintDone('model-drag');
  const built = useHintDone('model-build');
  const sensors = useSensors(useSensor(PointerSensor, LIFT));

  const focusTerms = builtFrom(focus, dataset.terms, frameLogs(dataset, dataset.clean));
  const logged = new Set([...logColumns(dataset.meta.columns, dataset.clean).map((l) => l.name), ...dataset.terms.filter((r) => r.kind === 'log').map((r) => r.name)]);
  const items = trayItems(dataset, outcome).filter((item) => !item.terms.every((t) => terms.includes(t)));
  const refs = new Map<string, VariableRef>();
  for (const item of trayItems(dataset, outcome)) for (const t of item.terms) refs.set(t, item.ref);
  for (const r of dataset.terms) if (r.kind === 'dummies') for (const d of r.params.dummies) refs.set(d.name, { term: r.id, dummy: d.id });
  refs.set(outcome, thread.estimand.outcome ?? { column: outcome });
  refs.set(focus, thread.estimand.focus ?? { column: focus });

  const estimated = runs.length > 0 && run !== null;
  const stale = run === null || !matches(terms, se, run);
  const shown = view?.runId === runId ? view : null;
  const looked = runs.some((r) => r.lookedAt !== undefined);
  const number = (r: Run) => runs.indexOf(r) + 1;

  useEffect(() => {
    if (runId === null) return;
    let live = true;
    actions.runView(runId).then((next) => {
      if (live) setView(next);
    }, actions.fail);
    return () => {
      live = false;
    };
  }, [runId]);

  // The specification tests already run on the shown run: the bridge answers each from what it holds.
  useEffect(() => {
    setTests([]);
    if (!run) return;
    let live = true;
    const asked = run.tests.filter(isRestrictionTest).filter((t) => !termsOf(t).some((term) => focusTerms.has(term)));
    Promise.all(
      asked.map(async (request) => ({
        request,
        view: await actions.runTest(run.id, request),
      })),
    ).then((done) => {
      if (live) setTests(done);
    }, actions.fail);
    return () => {
      live = false;
    };
    // The run's own tests are fixed when it is shown; a test added here joins the list as it runs.
  }, [run?.id]);

  // The run's interpretation helpers, read from its own recipe snapshot; again once its look reveals the withheld ones.
  useEffect(() => {
    setHelpers([]);
    if (!run || !shown) return;
    let live = true;
    const clean = project.pipelines[run.pipelineHash] ?? dataset.clean;
    const recipes = project.recipes[run.recipeHash] ?? dataset.terms;
    const runFocus = (thread.estimand.focus && variableName(thread.estimand.focus, clean, recipes)) ?? focus;
    const requests = helperRequests(run.spec, recipes, logColumns(dataset.meta.columns, clean), runFocus);
    void Promise.allSettled(
      requests.map(async (request) => ({
        request,
        view: await actions.runHelper(run.id, request),
      })),
    ).then((settled) => {
      if (!live) return;
      setHelpers(settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])));
      for (const s of settled) if (s.status === 'rejected') actions.fail(s.reason);
    });
    return () => {
      live = false;
    };
  }, [run?.id, shown?.visibility]);

  // The first estimate slides the equation from the middle to the top (about 300 ms, easing out; instant under reduced motion).
  useLayoutEffect(() => {
    const node = card.current;
    if (top.current === null || !node || !estimated) return;
    const delta = top.current - node.getBoundingClientRect().top;
    top.current = null;
    if (delta === 0 || reduced()) return;
    const tokens = getComputedStyle(document.documentElement);
    node.animate([{ transform: `translateY(${String(delta)}px)` }, { transform: 'none' }], {
      duration: parseFloat(tokens.getPropertyValue('--dur-drawer')),
      easing: tokens.getPropertyValue('--ease-out'),
    });
  }, [estimated]);

  useEffect(
    () => () => {
      window.clearTimeout(drop.current);
    },
    [],
  );

  const announce = (words: string) => {
    // A repeated message is still read out: the region's text changes each time.
    setSaid(said === words ? `${words}\u00a0` : words);
  };

  /** Changing a locked model unlocks it (4.3); reordering keeps the same model. Estimating never unlocks. */
  const changed = (nextTerms: string[], nextSe: SeChoice) => {
    if (locked && !matches(nextTerms, nextSe, locked)) attempt(actions.unlock(thread.id));
  };
  const setModel = (next: string[]) => {
    latestTerms.current = next;
    setTerms(next);
    changed(next, se);
  };

  const add = (item: TrayItem, at?: number) => {
    const current = latestTerms.current;
    const fresh = item.terms.filter((t) => !current.includes(t));
    if (fresh.length === 0) return;
    const where = at ?? current.length;
    setModel(arrange([...current.slice(0, where), ...fresh, ...current.slice(where)], focusTerms));
    dragged();
    announce(`Added ${item.name} to the equation.`);
  };
  const remove = (term: string) => {
    if (term === focus) return;
    setModel(latestTerms.current.filter((t) => t !== term));
    announce(`Removed ${term} from the equation.`);
  };
  const place = (term: string, to: number) => {
    const current = latestTerms.current;
    // The variable of interest stays first, and the terms built from it before the rest.
    const next = arrange(move(current, current.indexOf(term), Math.max(1, to)), focusTerms);
    if (next.join() === current.join()) return;
    latestTerms.current = next;
    setTerms(next);
    announce(`Moved ${term} to place ${String(next.indexOf(term) + 1)} of ${String(next.length)}.`);
  };

  /** Estimates the model; only the latest request's answer is taken. True when it succeeded. */
  const estimate = async (regressors: string[], choice: SeChoice): Promise<boolean> => {
    const mine = ++ticket.current;
    const first = runs.length === 0;
    if (first && card.current) top.current = card.current.getBoundingClientRect().top;
    setBusy(true);
    try {
      const spec: ModelSpec = { outcome, regressors, ...choice };
      const result = await actions.estimate(thread.id, spec, run?.id);
      if (mine !== ticket.current) return false;
      setRunId(result.run.id);
      setView(result.view);
      setWarnings(result.warnings);
      setFailure(null);
      setSe(choice);
      if (first) setEntering(true);
      return true;
    } catch (error) {
      if (mine !== ticket.current) return false;
      top.current = null;
      if (error instanceof EngineError) setFailure(error.failure);
      else actions.fail(error);
      return false;
    } finally {
      if (mine === ticket.current) setBusy(false);
    }
  };

  /** A new SE type for the model on screen; a failure leaves the chip and the card on the run shown. */
  const changeSe = async (next: SeChoice) => {
    if (!run) return;
    if (await estimate(run.spec.regressors, next)) changed(run.spec.regressors, next);
  };

  const runTest = async (test: TestRequest) => {
    if (!run) return;
    const result = await actions.runTest(run.id, test);
    setTests((current) => [...current.filter((t) => JSON.stringify(t.request) !== JSON.stringify(test)), { request: test, view: result }]);
  };

  const detailsHandlers: DetailsHandlers = {
    open(ref, anchor) {
      window.clearTimeout(hover.current);
      setDetails({ ref, anchor });
    },
    hover(ref, anchor) {
      window.clearTimeout(hover.current);
      if (dragging) return;
      hover.current = window.setTimeout(() => {
        setDetails({ ref, anchor });
      }, 500);
    },
    leave() {
      window.clearTimeout(hover.current);
    },
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    window.clearTimeout(hover.current);
    setDragging(String(active.id));
  };
  const onDragOver = ({ active, over }: DragOverEvent) => {
    const to = over ? String(over.id) : null;
    const at = to?.startsWith('eq:') ? terms.indexOf(to.slice(3)) : to === 'eq-line' ? terms.length : null;
    const id = String(active.id);
    const built = id.startsWith('eq:') ? focusTerms.has(id.slice(3)) : (items.find((i) => `tray:${i.key}` === id)?.terms.some((t) => focusTerms.has(t)) ?? false);
    // A term lands after those built from the variable of interest unless it is one of them.
    const pinned = terms.filter((t) => focusTerms.has(t)).length;
    setSlot(at === null ? null : built ? Math.min(Math.max(1, at), pinned) : Math.max(pinned, at));
  };
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    setDragging(null);
    setSlot(null);
    if (!over) return;
    const from = String(active.id);
    const to = String(over.id);
    const target = (current: string[]) => (to.startsWith('eq:') ? current.indexOf(to.slice(3)) : to === 'eq-line' ? current.length : null);
    // shortcut: dnd-kit 6.3.1 blocks clicks on the document until 50 ms after a drop, and unmounting the dragged chip
    // before then leaves the blocker for good, losing every later click; applied after it, the drop lands 100 ms late.
    // Upgrade when dnd-kit removes its blocker on unmount.
    window.clearTimeout(drop.current);
    drop.current = window.setTimeout(() => {
      if (from.startsWith('tray:')) {
        const item = items.find((i) => `tray:${i.key}` === from);
        const at = target(latestTerms.current);
        if (item && at !== null) add(item, Math.max(1, at));
        return;
      }
      const term = from.slice(3);
      const at = target(latestTerms.current);
      if (to === 'tray') remove(term);
      else if (at !== null && to !== from) place(term, at);
    }, 100);
  };

  const specTerms = (run?.spec.regressors ?? terms).filter((t) => !focusTerms.has(t));
  // Never the outcome, a regressor or a log: grouping columns first, then the rest (5.6).
  const clusterable = dataset.meta.columns
    .filter((c) => c.kind !== 'log')
    .map((c) => ({ kind: c.kind, name: columnName(c.name, dataset.clean) }))
    .filter((c) => c.name !== outcome && !(run?.spec.regressors ?? terms).includes(c.name));
  const grouping = new Set(['categorical', 'text', 'binary']);
  const clusterColumns: ClusterColumns = {
    grouping: clusterable.filter((c) => grouping.has(c.kind)).map((c) => c.name),
    other: clusterable.filter((c) => !grouping.has(c.kind)).map((c) => c.name),
  };
  const change = run ? describeChange(terms, run.spec.regressors) : '';

  const equationCard = (
    <section ref={card} className="card eq-card" aria-label="Equation">
      <div className="eq-line">
        <Equation
          outcome={outcome}
          focus={focus}
          terms={terms}
          recipes={dataset.terms}
          focusTerms={focusTerms}
          refOf={(name) => refs.get(name) ?? null}
          onRemove={remove}
          slot={slot}
          onStep={(term, step) => {
            place(term, terms.indexOf(term) + step);
          }}
          details={detailsHandlers}
        />
        {terms.length === 1 && <Hint id="model-drag">Drag a variable in</Hint>}
        {failure && <EngineFailureNotice failure={failure} terms={terms} focus={focus} onRemove={remove} />}
      </div>
      <Tray
        items={items}
        onAdd={add}
        onBuild={() => {
          setBuilding(true);
        }}
        details={detailsHandlers}
      />
      {!estimated && (
        <div className="eq-act">
          <Button variant="primary" icon="play" disabled={busy} onClick={() => void estimate(terms, se)}>
            {busy ? 'Estimating…' : 'Estimate'}
          </Button>
        </div>
      )}
    </section>
  );

  let notice: ReactNode = null;
  if (run && stale)
    notice = (
      <CardNote>
        Equation changed since Run {number(run)}
        {change && ` (${change})`}. Showing Run {number(run)}.
      </CardNote>
    );
  else if (shown?.visibility === 'estimate')
    notice = (
      <CardNote actions={<InfoLink entry="se" />}>
        Only the SE type differs from a model you have seen: its estimate and R² stay; its t, p, CI and F wait for the lock.
      </CardNote>
    );
  else if (shown?.visibility === 'hidden' && looked)
    notice = (
      <CardNote actions={<InfoLink entry="lockrule" />}>
        New model: its result for {focus} waits for the lock.
      </CardNote>
    );

  const results = run && (
    <Card
      className="res-card"
      title={
        <>
          Results{' '}
          <span className="res-run muted nm">
            Run {number(run)}: {runName(project, run)}
          </span>
        </>
      }
      actions={
        <>
          <Button
            variant="quiet"
            icon="sigma"
            aria-haspopup="dialog"
            onClick={() => {
              setBuilder('joint');
            }}
          >
            Test
          </Button>
          <IconButton
            icon="cols"
            label={classical ? 'Hide classical SEs' : 'Show classical SEs for comparison'}
            aria-pressed={classical}
            onClick={() => {
              setClassical(!classical);
            }}
          />
        </>
      }
      onExpand={
        shown
          ? () => {
              setExpanded('results');
            }
          : undefined
      }
    >
      {notice}
      {warnings.map((w) => (
        <CardNote key={w}>{w}</CardNote>
      ))}
      {shown ? (
        <ResultsTable
          runs={[shown]}
          focus={[focus]}
          classical={classical}
          controls={<SeChip value={choiceOf(run.spec)} columns={clusterColumns} disabled={busy} onChange={(next) => void changeSe(next)} />}
          footer={
            <>
              <Helpers
                helpers={helpers}
                onAt={(request, at) => {
                  const next = {
                    kind: request.kind,
                    term: request.term,
                    by: request.by,
                    interaction: request.interaction,
                    ...(at !== undefined && { at: [at] }),
                  };
                  attempt(
                    actions.runHelper(run.id, next).then((result) => {
                      setHelpers((current) => current.map((h) => (h.request === request ? { request: next, view: result } : h)));
                    }),
                  );
                }}
              />
              {run.lookedAt && (
                <span className="muted">
                  <Icon name="eye" small /> {clock(run.lookedAt)}
                </span>
              )}
            </>
          }
        />
      ) : (
        <div className="res-loading" aria-label="Loading results">
          {[70, 90, 80, 60].map((w) => (
            <Skeleton key={w} width={`${String(w)}%`} height={14} />
          ))}
        </div>
      )}
      {builder && (
        <TestBuilder
          terms={specTerms}
          ask={builder}
          seLabel={seName(run.spec.se)}
          note={
            <>
              Tests with {focus} or a term built from it are on Result, once the model is locked <InfoLink entry="lockrule" />
            </>
          }
          onRun={runTest}
          onClose={() => {
            setBuilder(null);
          }}
        />
      )}
    </Card>
  );

  const shownTests = tests.filter((t) => t.view.state === 'shown');
  const testsCard = run && (
    <Card
      className="spec-card"
      title="Specification tests"
      actions={
        <IconButton
          icon="plus"
          label="New test"
          aria-haspopup="dialog"
          onClick={() => {
            setBuilder('joint');
          }}
        />
      }
      onExpand={
        shownTests.length > 0
          ? () => {
              setExpanded('tests');
            }
          : undefined
      }
    >
      {shownTests.length > 0 ? (
        <div className="spec-scroll">
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} />
        </div>
      ) : (
        <ul className="spec-asks">
          <li className="small muted spec-none">No tests run yet. Ask one:</li>
          {ASKS.map((a) => (
            <li key={a.ask}>
              <button
                type="button"
                className="spec-ask"
                aria-haspopup="dialog"
                onClick={() => {
                  setBuilder(a.ask);
                }}
              >
                <span>
                  {a.question}
                  <span className="small muted">{a.test}</span>
                </span>
                <Icon name="chev" small />
              </button>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );

  return (
    <>
      <div className="model">
        <StepBody className={estimated ? 'model-body model-est' : 'model-body'}>
          <DndContext
            sensors={sensors}
            accessibility={QUIET}
            onDragStart={onDragStart}
            onDragOver={onDragOver}
            onDragEnd={onDragEnd}
            onDragCancel={() => {
              setDragging(null);
              setSlot(null);
            }}
          >
            {equationCard}
            <DragOverlay dropAnimation={null}>{dragging && <span className="chip term var-overlay">{dragLabel(dragging, items)}</span>}</DragOverlay>
          </DndContext>
          {estimated && (
            <div
              className={entering ? 'model-results model-enter' : 'model-results'}
              onAnimationEnd={() => {
                setEntering(false);
              }}
            >
              {results}
              <div className="model-side">{testsCard}</div>
            </div>
          )}
        </StepBody>
        <Margin>
          <Teach title="The equation in words">
            {outcome} is explained by {focus}
            {terms.length > 1 && <>, holding {listed(terms.filter((t) => t !== focus))} fixed</>}, plus an error for everything the equation leaves out.
            The coefficient on {focus} is its effect with the others held fixed.
          </Teach>
          {!estimated && (
            <Teach title="Build the equation">
              Drag in the variables you need to hold fixed, then estimate it. Every model you estimate is kept in the history.
            </Teach>
          )}
          {terms.some((t) => dataset.terms.some((r) => r.kind === 'power' && r.name === t)) && (
            <Teach title="Squares">
              With a square, the effect of a variable changes as it grows, so one coefficient no longer tells the whole story. The helper under the table
              reads the effect at the mean and where it turns.
            </Teach>
          )}
          {(logged.has(outcome) || terms.some((t) => logged.has(t))) && (
            <Teach title="Logs">
              With a logged outcome, a coefficient times 100 is roughly the percent change for one more unit; with a logged variable too, it is the percent
              change for a 1 percent change. The helper gives the exact figure.
            </Teach>
          )}
          {run && (
            <Teach title="Standard errors">
              {run.spec.se === 'cluster'
                ? `Clustered by ${run.spec.clusterBy}: the errors of rows in one group may move together, and these standard errors allow for it.`
                : run.spec.se === 'classical'
                  ? 'Classical standard errors assume the errors spread the same in every row. Robust ones don’t, which is why HC1 is the default.'
                  : `${run.spec.se} standard errors stay valid when the errors spread more in some rows than others; HC1 matches Stata’s , robust.`}{' '}
              {run.spec.se !== 'cluster' && 'Under 250 rows an HC3 column joins, the more cautious one. '}
              <InfoLink entry="se" />
            </Teach>
          )}
          {!locked?.lookedAt && (
            <Teach title={`Why ${focus} isn’t in the table yet`}>
              Its estimate, and the R² and F that would give it away, wait until you lock the model on Check. Deciding the model before seeing the answer
              keeps the choice honest. Its standard error shows on Check, beside Lock and see result.
            </Teach>
          )}
          {run && (
            <Teach title="Specification tests">
              Test whether a control belongs, for example whether a square is needed. For a causal question, a confounder belongs in the model whatever its
              significance, and R² can’t tell you which controls belong.
            </Teach>
          )}
        </Margin>
      </div>
      {estimated && (
        <DecisionBar
          back={
            locked && (
              <Button
                icon="unlock"
                onClick={() => {
                  attempt(actions.unlock(thread.id));
                }}
              >
                Unlock
              </Button>
            )
          }
          note={
            locked?.lookedAt && (
              <span className="muted">
                <Icon name="lock" small /> Locked {clock(thread.lockLog.findLast((e) => e.runId === locked.id)?.at ?? locked.lookedAt)}
              </span>
            )
          }
        >
          {stale ? (
            <Button variant="primary" icon="play" disabled={busy} onClick={() => void estimate(terms, se)}>
              {busy ? 'Estimating…' : 'Estimate'}
            </Button>
          ) : (
            <Button
              variant="primary"
              trailingIcon="arrowr"
              onClick={() => {
                attempt(
                  actions.reach({
                    screen: 'estimand',
                    threadId: thread.id,
                    step: 'check',
                  }),
                );
              }}
            >
              Next: Check
            </Button>
          )}
        </DecisionBar>
      )}
      <p className="model-said" aria-live="polite">
        {said}
      </p>
      {details && (
        <VariableDetails
          dataset={dataset.meta.hash}
          variable={details.ref}
          anchor={details.anchor}
          onClose={() => {
            setDetails(null);
          }}
        />
      )}
      {building && (
        <TermBuilder
          dataset={dataset.meta.hash}
          onDone={() => {
            built();
            setBuilding(false);
          }}
          onClose={() => {
            setBuilding(false);
          }}
        />
      )}
      {shown && run && (
        <ExpandView
          open={expanded === 'results'}
          onOpenChange={(open) => {
            if (!open) setExpanded(null);
          }}
          title={`Results · Run ${String(number(run))}`}
        >
          <ResultsTable runs={[shown]} focus={[focus]} classical={classical} precision="full" footer={<Helpers helpers={helpers} precision="full" />} />
        </ExpandView>
      )}
      {run && (
        <ExpandView
          open={expanded === 'tests'}
          onOpenChange={(open) => {
            if (!open) setExpanded(null);
          }}
          title="Specification tests"
        >
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} precision="full" />
        </ExpandView>
      )}
    </>
  );
}

/** "+ nonwhite; without tenure": how the equation differs from the run shown. */
function describeChange(terms: string[], before: string[]): string {
  const added = terms.filter((t) => !before.includes(t));
  const removed = before.filter((t) => !terms.includes(t));
  return [added.length > 0 && `+ ${added.join(', ')}`, removed.length > 0 && `without ${removed.join(', ')}`].filter(Boolean).join('; ');
}

const dragLabel = (id: string, items: TrayItem[]) => (id.startsWith('tray:') ? (items.find((i) => `tray:${i.key}` === id)?.name ?? '') : id.slice(3));

/** What the user should know about a card's content, as a line at its top: a divider and space, not a box in the box. */
function CardNote({ tone = 'info', actions, children }: { tone?: 'warn' | 'info'; actions?: ReactNode; children: ReactNode }) {
  return (
    <div className={cx('card-note', tone === 'warn' && 'card-note-warn')} role={tone === 'warn' ? 'alert' : 'status'}>
      <Icon name={tone === 'warn' ? 'alert' : 'info'} small />
      <span className="card-note-text">{children}</span>
      {actions && <span className="card-note-actions">{actions}</span>}
    </div>
  );
}

/**
 * Why estimation stopped, in the engine's plain words, with its fixes under them: collinear terms can each be left out
 * here (MLR.3); a term one row determines names its three fixes (5.5).
 */
function EngineFailureNotice({
  failure,
  terms,
  focus,
  onRemove,
}: {
  failure: EngineFailure;
  terms: string[];
  focus: string;
  onRemove: (term: string) => void;
}) {
  const removable = failure.kind === 'collinear' ? failure.terms.filter((t) => t !== focus && terms.includes(t)) : [];
  return (
    <CardNote
      tone="warn"
      actions={
        failure.kind === 'collinear' && (
          <>
            {removable.map((term) => (
              <Tip key={term} label={`Leave ${term} out`}>
                <Button
                  variant="quiet"
                  onClick={() => {
                    onRemove(term);
                  }}
                >
                  Leave <span className="nm card-note-name">{term}</span> out
                </Button>
              </Tip>
            ))}
            <InfoLink entry="collinear" />
          </>
        )
      }
    >
      {failure.message}
    </CardNote>
  );
}
