// Model (5.5): build the equation from the tray, estimate it, and test what belongs in it. Results come only as masked
// views (rule 5): before the look the variable of interest and its built terms show only their standard errors, and R² and
// F are not in the page.
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { Dataset, LogEntry, ModelSpec, Project, Run, RunView, Thread, VariableRef } from '@ceteris/contracts';
import { EngineError, isRefusal } from '@ceteris/engine-bridge';
import { appMade, builtFrom, changedSince, columnName, columnRecipes, datasetColumns, frameOf, lastLock, refOf, runName, sameRef, sameValue, specNow, variableName } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { actions, askedFor, useEstimating, useSession, useShownRun } from '../../../state';
import { Button, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../../ui/card';
import { Hint, Margin, Teach, useHintDone } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { focusPart } from '../../../ui/focus';
import { clock } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut, Sentence, isolated } from '../../../ui/name';
import { ExpandView } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { Compare } from '../../../shell/history/Compare';
import { History } from '../../../shell/history/History';
import { focusIn } from '../result/locked';
import {
  ASKS,
  answeredAt,
  askedAt,
  atDummyValues,
  CardNote,
  Helpers,
  ResultsTable,
  SeChip,
  TestBuilder,
  TestList,
  helperRequests,
  isRestrictionTest,
  levelOf,
  listed,
  namesOf,
  seName,
  termsOf,
  testsUnderWideTable,
  useHidden,
  useRunTests,
  type Ask,
  type ClusterColumns,
  type HelperItem,
  type SeChoice,
} from '../shared';
import { arrange, move } from './line';
import { Equation } from './Equation';
import { TermBuilder, VariableDetails, useVariableDetails } from './terms';
import { variablesOf, type Variable } from './terms/recipes';
import { Tray, type DetailsHandlers, type Section, type TrayItem } from './Tray';
import './model.css';

export function Model({ threadId }: { threadId: string }) {
  const session = useSession();
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const dataset = project?.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame against the new state: draw nothing then.
  if (!session || !project || !thread || !dataset || !thread.estimand.outcome || !thread.estimand.focus) return null;
  const outcome = variableName(thread.estimand.outcome, dataset.clean, dataset.terms);
  const focus = variableName(thread.estimand.focus, dataset.clean, dataset.terms);
  if (!outcome || !focus) return null;
  return <ModelStep key={thread.id} project={project} log={session.log} thread={thread} dataset={dataset} outcome={outcome} focus={focus} />;
}

const choiceOf = (spec: ModelSpec): SeChoice => (spec.se === 'cluster' ? { se: 'cluster', clusterBy: spec.clusterBy } : { se: spec.se });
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
const reduced = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

const SECTION: Partial<Record<Variable['kind'], Section>> = { numeric: 'numeric', log: 'numeric', binary: 'binary', categorical: 'categorical', built: 'built' };

/** The tray's variables but the outcome: the dataset's variables by type, a dummy set as one variable. */
function trayItems(dataset: Dataset, outcome: string): TrayItem[] {
  const items: TrayItem[] = [];
  for (const v of variablesOf(dataset)) {
    const section = SECTION[v.kind];
    if (!section || v.name === outcome) continue;
    const set = v.recipe?.kind === 'dummies' ? items.find((item) => 'term' in item.ref && item.ref.term === v.recipe?.id) : undefined;
    if (set) set.terms.push(v.name);
    else if (v.recipe?.kind === 'dummies') items.push({ key: `t:${v.recipe.id}`, name: v.recipe.name, section, terms: [v.name], ref: { term: v.recipe.id } });
    else items.push({ key: 'column' in v.ref ? `c:${v.ref.column}` : `t:${v.ref.term}`, name: v.name, section, terms: [v.name], ref: v.ref });
  }
  return items;
}

type Props = {
  project: Project;
  log: LogEntry[];
  thread: Thread;
  dataset: Dataset;
  outcome: string;
  focus: string;
};

function ModelStep({ project, log, thread, dataset, outcome, focus }: Props) {
  const key = usePlaceKey();
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  const locked = runs.find((r) => r.id === thread.lockedRunId) ?? null;
  const run = useShownRun(thread.id);
  // The run on screen under today's names, for what is estimated next from it.
  const runNow = run && specNow(project, dataset, run);
  const { outcome: outcomeRef, focus: focusRef } = thread.estimand;
  // A line from before the estimand's outcome or variable of interest changed starts again.
  const current = (line: VariableRef[]) => sameRef(line[0] ?? null, focusRef) && !line.some((ref) => sameRef(ref, outcomeRef));
  const named = run?.spec.regressors.flatMap(
    (t) => refOf(t, dataset.meta.columns, project.pipelines[run.pipelineHash] ?? dataset.clean, project.recipes[run.recipeHash] ?? dataset.terms) ?? [],
  );
  const fresh = named && current(named) ? named : focusRef ? [focusRef] : [];
  const [line, setLine] = useDraft<VariableRef[]>(key, 'terms', fresh);
  const terms = line.flatMap((ref) => variableName(ref, dataset.clean, dataset.terms) ?? []);
  const setTerms = (names: string[]) => {
    setLine(names.flatMap((name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms) ?? []));
  };
  // The draft names its cluster column as loaded, so a Rename since leaves it on the same column.
  const loaded = (choice: SeChoice): SeChoice =>
    choice.se === 'cluster' ? { se: 'cluster', clusterBy: dataset.meta.columns.find((c) => columnName(c.name, dataset.clean) === choice.clusterBy)?.name ?? choice.clusterBy } : choice;
  // The SE type of the run the equation was started from; null: that of the run on screen.
  const [startedSe, setStartedSe] = useDraft<SeChoice | null>(key, 'se', null);
  // startedSe as the last model was asked for, which its Retry goes by.
  const [askedSe, setAskedSe] = useDraft<SeChoice | null>(key, 'askedSe', null);
  const se: SeChoice =
    startedSe?.se === 'cluster' ? { se: 'cluster', clusterBy: columnName(startedSe.clusterBy, dataset.clean) } : (startedSe ?? (runNow ? choiceOf(runNow) : { se: 'HC1' }));
  if (!current(line) && !sameValue(line, fresh)) setLine(fresh);
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const [compared, setCompared] = useDraft<string[] | null>(key, 'compare', null);
  const [reopened, setReopened] = useState<string | null>(null);
  const [view, setView] = useState<RunView | null>(null);
  const [helpers, setHelpers] = useState<HelperItem[]>([]);
  const asked = useEstimating(thread.id);
  const busy = asked !== null && asked.error === null;
  const [warnings, setWarnings] = useState<string[]>([]);
  const [builder, setBuilder] = useState<Ask | null>(null);
  const [building, setBuilding] = useState(false);
  const [expanded, setExpanded] = useState<'results' | 'tests' | null>(null);
  const details = useVariableDetails();
  const [dragging, setDragging] = useState<string | null>(null);
  const [slot, setSlot] = useState<number | null>(null);
  const [said, setSaid] = useState('');
  const [entering, setEntering] = useState(false);
  const card = useRef<HTMLElement>(null);
  const top = useRef<number | null>(null);
  // The terms as last set, read by a drop that lands after a keyboard change in the same moment.
  const latestTerms = useRef(terms);
  latestTerms.current = terms;
  const drop = useRef<number | undefined>(undefined);
  const dragged = useHintDone('model-drag');
  const built = useHintDone('model-build');
  const sensors = useSensors(useSensor(PointerSensor, LIFT));

  const focusTerms = builtFrom(focus, dataset.terms, datasetColumns(dataset, dataset.clean));
  // The run's results, tests and helpers name its variables as its own frame does, so they are matched by those names.
  const frame = run && frameOf(project, dataset, run);
  const runFocus = (run && focusIn(project, thread, dataset, run)) ?? focus;
  const levelName = (name: string) => (frame ? levelOf(name, frame.terms, columnRecipes(dataset.meta.columns, frame.clean)) : name);
  const runFocusTerms = useHidden(run, frame ? builtFrom(runFocus, frame.terms, datasetColumns(dataset, frame.clean)) : focusTerms);
  const [tests, runTest] = useRunTests(run);
  const logged = new Set([...Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, r]) => (r.kind === 'log' ? [name] : [])), ...dataset.terms.filter((r) => r.kind === 'log').map((r) => r.name)]);
  const items = trayItems(dataset, outcome).filter((item) => !item.terms.every((t) => terms.includes(t)));
  const lineHasRecipeOf = (variable: VariableRef) => line.some((ref) => ('term' in ref && 'term' in variable ? ref.term === variable.term : sameRef(ref, variable)));

  const stillNamed = (spec: ModelSpec) =>
    spec.outcome === outcome &&
    spec.regressors.includes(focus) &&
    [...spec.regressors, ...(spec.se === 'cluster' ? [spec.clusterBy] : [])].every((t) => refOf(t, dataset.meta.columns, dataset.clean, dataset.terms));
  const estimated = runs.length > 0 && run !== null;
  const specOf = (regressors: string[], choice: SeChoice): ModelSpec => ({ outcome, regressors, ...choice });
  const since = run && changedSince(project, dataset, run, specOf(terms, se));
  const stale = !since || since.equation || since.data;
  const shown = view?.runId === run?.id ? view : null;
  const chip = useRef<HTMLButtonElement>(null);
  // Set by an SE change: the new run's card mounts a new chip, and focus, dropped to the page meanwhile, goes back to it.
  const chipBack = useRef(false);
  const binary = new Set(shown?.binary);
  const looked = runs.some((r) => r.lookedAt !== undefined);
  const number = (r: Run) => runs.indexOf(r) + 1;

  useEffect(() => {
    if (!run) return;
    let live = true;
    actions.runView(run.id).then((next) => {
      if (live) setView(next);
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
    return () => {
      live = false;
    };
  }, [run?.id]);

  // The run's interpretation helpers, read from its own recipe snapshot; again once its look reveals the withheld ones.
  useEffect(() => {
    setHelpers([]);
    if (!run || !frame || !shown) return;
    let live = true;
    const requests = atDummyValues(helperRequests(run.spec, frame.terms, columnRecipes(dataset.meta.columns, frame.clean), runFocus, shown.gap), binary);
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

  /** Changing a locked model unlocks it (4.3); reordering keeps the same model. */
  const changed = (nextTerms: string[], nextSe: SeChoice) => {
    if (locked && changedSince(project, dataset, locked, specOf(nextTerms, nextSe)).equation) attempt(actions.unlock(thread.id));
  };
  const setModel = (next: string[]) => {
    latestTerms.current = next;
    setTerms(next);
    actions.equationChanged(thread.id);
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

  /**
   * Estimates the model; its triggers wait while it runs. True when it succeeded. A locked model whose data changed, or
   * that this estimate itself changes (the SE chip, 4.3), unlocks once the estimate succeeds, so a failed one keeps the
   * lock (5.5), and the new run stays on screen.
   */
  const estimate = async (regressors: string[], choice: SeChoice, changes = false, started = startedSe): Promise<boolean> => {
    if (busy) return false;
    const first = runs.length === 0;
    if (first && card.current) top.current = card.current.getBoundingClientRect().top;
    setAskedSe(started);
    try {
      const spec = specOf(regressors, choice);
      const result = await actions.estimate(thread.id, spec, run?.id);
      const moved = locked && changedSince(project, dataset, locked, spec);
      if (moved && (moved.data || (changes && moved.equation))) {
        // The estimate stands and shows even when the unlock can't be saved.
        await actions.unlock(thread.id, lastLock(thread, locked.id)?.at).catch(actions.fail);
        actions.showRun(thread.id, result.run.id);
      }
      setReopened(result.reopened ? result.run.id : null);
      setView(result.view);
      setWarnings(result.warnings);
      // The run on screen has this SE type now; one the user has started from since stays.
      setStartedSe((now) => (now === started ? null : now));
      if (first) setEntering(true);
      return true;
    } catch (error) {
      top.current = null;
      if (!(error instanceof EngineError)) actions.fail(error);
      return false;
    }
  };

  /**
   * History's "start from this run": its model comes back into the equation, shown, and the next estimate grows from it.
   * A row the app made comes back as its equation alone, beside the locked model it was made under, and never shows
   * itself, so it never becomes the main model (5.6, 5.8).
   */
  const startFrom = (from: Run) => {
    const shown = appMade(log, from.id) ? from.parentId : from.id;
    if (shown !== undefined) actions.showRun(thread.id, shown);
    setReopened(null);
    const now = specNow(project, dataset, from);
    setTerms(now.regressors);
    setStartedSe(loaded(choiceOf(now)));
    setWarnings([]);
    actions.equationChanged(thread.id);
    setCompared(null);
  };

  /** A new SE type for the model on screen; a failure leaves the chip and the card on the run shown. */
  const changeSe = async (next: SeChoice) => {
    if (!runNow) return;
    chipBack.current = true;
    if (!(await estimate(runNow.regressors, next, true))) chipBack.current = false;
  };

  useEffect(() => {
    if (!shown || !chipBack.current) return;
    chipBack.current = false;
    if (document.activeElement === document.body) chip.current?.focus();
  }, [shown]);

  const detailsHandlers: DetailsHandlers = {
    open: details.open,
    hover(ref, event) {
      if (!dragging) details.hover(ref, event);
    },
    press: details.press,
    leave: details.leave,
  };

  const onDragStart = ({ active }: DragStartEvent) => {
    details.close();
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

  const specTerms = run?.spec.regressors.filter((t) => !runFocusTerms.has(t)) ?? [];
  // Never the outcome, a regressor or a log: grouping columns first, then the rest (5.6).
  const clusterable = dataset.meta.columns
    .filter((c) => c.kind !== 'log')
    .map((c) => ({ kind: c.kind, name: columnName(c.name, dataset.clean) }))
    .filter((c) => c.name !== outcome && !(runNow?.regressors ?? terms).includes(c.name));
  const grouping = new Set(['categorical', 'text', 'binary']);
  const clusterColumns: ClusterColumns = {
    grouping: clusterable.filter((c) => grouping.has(c.kind)).map((c) => c.name),
    other: clusterable.filter((c) => !grouping.has(c.kind)).map((c) => c.name),
  };
  const change = runNow ? describeChange(terms, runNow.regressors) : '';

  const equationCard = (
    <section ref={card} className="card eq-card" aria-label="Equation">
      <div className="eq-line">
        <Equation
          outcome={outcome}
          focus={focus}
          terms={terms}
          recipes={dataset.terms}
          focusTerms={focusTerms}
          refOf={(name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms)}
          onRemove={remove}
          slot={slot}
          onStep={(term, step) => {
            place(term, terms.indexOf(term) + step);
          }}
          details={detailsHandlers}
        />
        {terms.length === 1 && <Hint id="model-drag">Drag a variable in</Hint>}
        {asked?.error && (
          <EstimateNotice
            error={asked.error}
            spec={asked.spec}
            terms={terms}
            focus={focus}
            onRemove={remove}
            onRetry={stillNamed(asked.spec) ? () => void estimate(asked.spec.regressors, choiceOf(asked.spec), true, askedSe) : undefined}
          />
        )}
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
          <Button variant="primary" icon="play" aria-disabled={busy} onClick={() => void estimate(terms, se)}>
            {busy ? 'Estimating…' : 'Estimate'}
          </Button>
        </div>
      )}
    </section>
  );

  let notice: ReactNode = null;
  if (since && stale)
    notice = (
      <CardNote>
        {since.equation && since.data ? 'Equation and data' : since.data ? 'Data' : 'Equation'} changed since Run {number(run)}
        {since.equation && change && <> (<Sentence text={change} names={namesOf(project)} />)</>}. Showing Run {number(run)}.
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

  const results = run && runNow && (
    <Card
      className="res-card"
      name="Results"
      title={
        <>
          Results{' '}
          <span className="res-run muted nm" title={isolated(`Run ${String(number(run))}: ${runName(project, run)}`, namesOf(project))}>
            Run {number(run)}: <Sentence text={runName(project, run)} names={namesOf(project)} />
          </span>
          {run.lookedAt && (
            <span className="res-looked muted tn">
              <Icon name="eye" small /> {clock(run.lookedAt)}
            </span>
          )}
        </>
      }
      actions={
        runNow.se !== 'classical' && (
          <IconButton
            icon="cols"
            label={classical ? 'Hide classical SEs' : 'Show classical SEs for comparison'}
            aria-pressed={classical}
            onClick={() => {
              setClassical(!classical);
            }}
          />
        )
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
          focus={[runFocus]}
          classical={classical}
          controls={<SeChip ref={chip} value={choiceOf(runNow)} columns={clusterColumns} busy={busy} onChange={(next) => void changeSe(next)} />}
          footer={
            <Helpers
              helpers={helpers}
              seType={shown.seType}
              binary={binary}
              gap={shown.gap}
              level={levelName}
              onAt={(request, next) => {
                setHelpers((current) => askedAt(current, request, next));
                attempt(
                  actions.runHelper(run.id, next).then((result) => {
                    setHelpers((current) => answeredAt(current, next, result));
                  }),
                );
              }}
            />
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
          binary={binary}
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

  // Tests with the variable of interest or a term built from it are Result's (5.7).
  const shownTests = tests.filter((t) => t.view?.state !== 'withheld' && !(isRestrictionTest(t.request) && termsOf(t.request).some((term) => runFocusTerms.has(term))));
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
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} binary={binary} />
        </div>
      ) : (
        <ul className="spec-asks">
          <li className="small muted spec-none">No tests yet.</li>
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
              ref={testsUnderWideTable}
              className={entering ? 'model-results model-enter' : 'model-results'}
              onAnimationEnd={() => {
                setEntering(false);
              }}
            >
              {compared ? (
                <Compare
                  threadId={thread.id}
                  runIds={compared}
                  onClose={() => {
                    setCompared(null);
                  }}
                />
              ) : (
                results
              )}
              <div className="model-side">
                <History threadId={thread.id} current={run.id} reopened={reopened === run.id} compared={compared} onCompare={setCompared} onStart={startFrom} />
                {testsCard}
              </div>
            </div>
          )}
        </StepBody>
        <Margin>
          <Teach title="The equation in words">
            {outcome} is explained by {focus}
            {terms.length > 1 && <>, holding <Sentence text={listed(terms.filter((t) => t !== focus))} names={terms} /> fixed</>}, plus an error for everything the equation leaves out.
            The coefficient on {focus} is its effect with the others held fixed.
          </Teach>
          {!estimated && (
            <Teach title="Build the equation">
              Drag in the variables you need to hold fixed, then estimate it. Every model you estimate is kept in the history.
            </Teach>
          )}
          {terms.some((t) => dataset.terms.some((r) => r.kind === 'power' && r.name === t)) && (
            <Teach title="Squares">
              With a square, the effect of a variable changes as it grows, so one coefficient no longer tells the whole story.
              {helperRequests({ outcome, regressors: terms }, dataset.terms, columnRecipes(dataset.meta.columns, dataset.clean), focus).some((r) => r.kind === 'quadratic') &&
                ' The helper under the table reads the effect at the mean and where it turns.'}
            </Teach>
          )}
          {(logged.has(outcome) || terms.some((t) => logged.has(t))) && (
            <Teach title="Logs">
              With a logged outcome, a coefficient times 100 is roughly the percent change for one more unit; with a logged variable too, it is the percent
              change for a 1 percent change. The helper gives the exact figure.
            </Teach>
          )}
          {runNow && (
            <Teach title="Standard errors">
              {runNow.se === 'cluster'
                ? `Clustered by ${runNow.clusterBy}: the errors of rows in one group may move together, and these standard errors allow for it.`
                : runNow.se === 'classical'
                  ? 'Classical standard errors assume the errors spread the same in every row. Robust ones don’t, which is why HC1 is the default.'
                  : `${runNow.se} standard errors stay valid when the errors spread more in some rows than others; HC1 matches Stata’s , robust.`}{' '}
              {runNow.se !== 'cluster' && runNow.se !== 'HC3' && 'Under 250 rows an HC3 column joins, the more cautious one. '}
              <InfoLink entry="se" />
            </Teach>
          )}
          {shown && shown.visibility !== 'revealed' && (
            <Teach title={`Why ${focus}’s estimate isn’t in the table yet`}>
              Its row shows the standard error now. Its estimate, t, p and confidence interval, and the R² and F that would give it away, fill in when
              you lock the model. Deciding the model before seeing the answer keeps the choice honest.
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
                <Icon name="lock" small /> Locked {clock(lastLock(thread, locked.id)?.at ?? locked.lookedAt)}
              </span>
            )
          }
        >
          {stale ? (
            <Button variant="primary" icon="play" aria-disabled={busy} onClick={() => void estimate(terms, se)}>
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
      {details.shown && (
        <VariableDetails
          dataset={dataset.meta.hash}
          variable={details.shown.variable}
          anchor={details.shown.anchor}
          inEquation={lineHasRecipeOf(details.shown.variable)}
          onClose={details.close}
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
          <ResultsTable runs={[shown]} focus={[runFocus]} classical={classical} precision="full" footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} gap={shown.gap} level={levelName} precision="full" />} />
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
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} binary={binary} precision="full" />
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

/**
 * Why estimation stopped, in the engine's plain words, with its fixes under them: collinear terms can each be left out
 * here (MLR.3); a term one row determines names its three fixes (5.5). onRetry: none once a name it had is gone.
 */
function EstimateNotice({
  error,
  spec,
  terms,
  focus,
  onRemove,
  onRetry,
}: {
  error: EngineError;
  spec: ModelSpec;
  terms: string[];
  focus: string;
  onRemove: (term: string) => void;
  onRetry?: () => void;
}) {
  const { failure } = error;
  if (!isRefusal(error))
    return (
      <CardNote
        tone="warn"
        actions={
          onRetry && (
            <Button
              variant="quiet"
              onClick={(event) => {
                focusPart(event.currentTarget);
                onRetry();
              }}
            >
              Retry
            </Button>
          )
        }
      >
        <Sentence text={`${askedFor(spec)}: ${failure.message}`} names={[spec.outcome, ...spec.regressors]} />
      </CardNote>
    );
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
                  aria-label={`Leave ${term} out`}
                  onClick={() => {
                    onRemove(term);
                  }}
                >
                  Leave <Cut className="nm card-note-name" name={term} among={failure.terms} /> out
                </Button>
              </Tip>
            ))}
            <InfoLink entry="collinear" />
          </>
        )
      }
    >
      <Sentence text={failure.message} names={terms} />
    </CardNote>
  );
}
