// Model (5.5): build the equation from the tray, estimate it, and test what belongs in it. Results come only as masked
// views (rule 5): before the look the variable of interest and its built terms show only their standard errors, and R² and
// F are not in the page.
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { Dataset, LogEntry, ModelSpec, Project, Run, RunView, TestRequest, Thread, VariableRef } from '@ceteris/contracts';
import { EngineError, type EngineFailure } from '@ceteris/engine-bridge';
import { DraftRefusedError, appMade, builtFrom, changedSince, columnName, columnRecipes, datasetColumns, draftOf, estimatorName, frameOf, lastLock, panelNow, refOf, runName, sameRef, sameValue, seStart, specNow, specToEstimate, startingModel, unitOf, variableName, type ModelDraft } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { actions, engine, useSession, useShownRun } from '../../../state';
import { Button, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../../ui/card';
import { Hint, Margin, Teach, useHintDone } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { clock } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut } from '../../../ui/name';
import { ExpandView } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { showRepeats } from '../../../shell/datasets/RowsAre';
import { Compare } from '../../../shell/history/Compare';
import { History } from '../../../shell/history/History';
import { focusIn } from '../result/locked';
import {
  ASKS,
  atDummyValues,
  CardNote,
  EstimatorChip,
  Helpers,
  ResultsTable,
  SeChip,
  TestBuilder,
  TestList,
  helperRequests,
  isRestrictionTest,
  levelOf,
  listed,
  seName,
  termsOf,
  testsUnderWideTable,
  useHidden,
  useRunTests,
  type Ask,
  type ClusterColumns,
  type PanelChoice,
  type HelperItem,
  type SeChoice,
} from '../shared';
import { arrange, move } from './line';
import { Equation } from './Equation';
import { markedTerms, Refusal, standing, type Refused } from './Refusal';
import { periodSet, usePanelFacts, type PeriodSet } from './panel';
import { TermBuilder, VariableDetails, useVariableDetails } from './terms';
import { frameOf as currentFrame } from './terms/frame';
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

/** What the next estimate is of, beside its outcome. */
type Next = Pick<ModelDraft, 'regressors' | 'estimator' | 'se'>;

const kindOf = (estimator: Next['estimator']) => (typeof estimator === 'object' ? (estimator?.kind ?? null) : estimator);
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

/** The tray's variables but the outcome: the dataset's variables by type, a dummy set as one variable, and so a panel's period dummies (P2.2). */
function trayItems(dataset: Dataset, outcome: string, periods: PeriodSet | null): TrayItem[] {
  const items: TrayItem[] = [];
  const own = new Set(periods?.dummies.map((d) => d.name));
  for (const v of variablesOf(dataset)) {
    const section = SECTION[v.kind];
    if (!section || v.name === outcome || own.has(v.name)) continue;
    const set = v.recipe?.kind === 'dummies' ? items.find((item) => 'term' in item.ref && item.ref.term === v.recipe?.id) : undefined;
    if (set) set.terms.push(v.name);
    else if (v.recipe?.kind === 'dummies') items.push({ key: `t:${v.recipe.id}`, name: v.recipe.name, section, terms: [v.name], ref: { term: v.recipe.id } });
    else items.push({ key: 'column' in v.ref ? `c:${v.ref.column}` : `t:${v.ref.term}`, name: v.name, section, terms: [v.name], ref: v.ref });
  }
  const time = dataset.panel?.time;
  if (periods && time)
    items.push({
      key: 'periods',
      name: periods.name,
      section: periods.dummies.every((d) => d.inFile) ? 'binary' : 'built',
      terms: periods.dummies.map((d) => d.name),
      ref: periods.recipe === null ? { column: time } : { term: periods.recipe },
    });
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
  const lineOfRun = run?.spec.regressors.flatMap(
    (t) => refOf(t, dataset.meta.columns, project.pipelines[run.pipelineHash] ?? dataset.clean, project.recipes[run.recipeHash] ?? dataset.terms) ?? [],
  );
  const fresh = lineOfRun && current(lineOfRun) ? lineOfRun : focusRef ? [focusRef] : [];
  const [line, setLine] = useDraft<VariableRef[]>(key, 'terms', fresh);
  const terms = line.flatMap((ref) => variableName(ref, dataset.clean, dataset.terms) ?? []);
  const setTerms = (names: string[]) => {
    setLine(names.flatMap((name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms) ?? []));
  };
  // The draft names its cluster column as loaded, so a Rename since leaves it on the same column.
  const loaded = (choice: SeChoice): SeChoice =>
    choice.se === 'cluster' ? { se: 'cluster', clusterBy: dataset.meta.columns.find((c) => columnName(c.name, dataset.clean) === choice.clusterBy)?.name ?? choice.clusterBy } : choice;
  const start = startingModel(project, log, dataset, run);
  // Only a robustness row the user starts from brings SEs of its own; null: those the next model starts with.
  const [draftSe, setDraftSe] = useDraft<SeChoice | null>(key, 'se', null);
  // The estimator the user chose for the next model; until they do on this place, the shown run's (P2.2).
  const [chosen, setChosen] = useDraft<Next['estimator']>(key, 'estimator', null);
  const panel = panelNow(dataset);
  const estimator = panel ? (chosen ?? start.estimator) : start.estimator;
  /** The SEs a model starts with: the shown run's under its own estimator, a new model's under another (P2.2). */
  const startSe = (choice: Next['estimator']): SeChoice => (choice === null || !runNow || kindOf(choice) === runNow.estimator.kind ? start.se : seStart(dataset));
  const named = draftSe?.se === 'cluster' ? { se: draftSe.se, clusterBy: columnName(draftSe.clusterBy, dataset.clean) } : (draftSe ?? startSe(estimator));
  // Fixed and random effects take classical SEs or SEs clustered by the unit, which is what a panel starts with.
  const se: SeChoice = (estimator === 'fe' || estimator === 're') && named.se !== 'classical' ? seStart(dataset) : named;
  if (!current(line) && !sameValue(line, fresh)) {
    setLine(fresh);
    setDraftSe(null);
    setChosen(null);
  }
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const [compared, setCompared] = useDraft<string[] | null>(key, 'compare', null);
  const [reopened, setReopened] = useState<string | null>(null);
  const [view, setView] = useState<RunView | null>(null);
  const [helpers, setHelpers] = useState<HelperItem[]>([]);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<EngineFailure | null>(null);
  const [refused, setRefused] = useState<Refused | null>(null);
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
  const [tests, setTests] = useRunTests(run);
  const logged = new Set([...Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, r]) => (r.kind === 'log' ? [name] : [])), ...dataset.terms.filter((r) => r.kind === 'log').map((r) => r.name)]);
  const { periods, focusNeverChanges } = usePanelFacts(dataset, focus);
  const dummies = periodSet(dataset, periods);
  const items = trayItems(dataset, outcome, dummies).filter((item) => !item.terms.every((t) => terms.includes(t)));
  const lineHasRecipeOf = (variable: VariableRef) => line.some((ref) => ('term' in ref && 'term' in variable ? ref.term === variable.term : sameRef(ref, variable)));

  const estimated = runs.length > 0 && run !== null;
  const next: Next = { regressors: terms, estimator, se };
  /** A pooled model whose SEs were clustered by the panel's unit has the same equation under another declared unit, on other data. */
  const followsUnit = (r: Run, spec: ModelSpec): ModelSpec | null => {
    const own = specNow(project, dataset, r);
    const from = startingModel(project, log, dataset, r);
    const followed = own.estimator.kind === 'ols' && spec.estimator.kind === 'ols' && from.estimator === 'ols' && !sameValue(from.se, draftOf(own).se) && sameValue(from.se, draftOf(spec).se);
    return followed && own.se === 'cluster' && spec.se === 'cluster' ? { ...spec, clusterBy: own.clusterBy } : null;
  };
  /**
   * A draft that makes no model is another equation than any run's. Until an estimator is chosen on a panel declared since
   * the run on screen, the draft is still that run's pooled OLS, with its SEs while the panel's start is all that differs (P2.2).
   */
  const changedFrom = (r: Run, to: Next) => {
    const earlier = to.estimator === null ? runNow : null;
    const draft = { outcome, ...to };
    const made = specToEstimate(dataset, earlier ? { ...draft, estimator: 'ols', se: sameValue(to.se, start.se) ? draftOf(earlier).se : to.se } : draft, 0);
    if ('spec' in made) {
      const under = followsUnit(r, made.spec);
      return under ? { equation: changedSince(project, dataset, r, under).equation, data: true } : changedSince(project, dataset, r, made.spec);
    }
    return { equation: true, data: changedSince(project, dataset, r, specNow(project, dataset, r)).data };
  };
  const since = run && changedFrom(run, next);
  const stale = !since || since.equation || since.data;
  const shown = view?.runId === run?.id ? view : null;
  const seChip = useRef<HTMLButtonElement>(null);
  const estimatorChip = useRef<HTMLButtonElement>(null);
  // Set by a chip's change: the new run's card mounts new chips, and focus, dropped to the page meanwhile, goes back to its own.
  const chipBack = useRef<typeof seChip | null>(null);
  const refusal = useRef<HTMLDivElement>(null);
  const estimateButton = useRef<HTMLButtonElement>(null);
  // Set by a refusal and by its buttons: focus goes to the line while a reason stands, then to Estimate, or to the chip
  // when the draft is the shown run again, with nothing to estimate (P2.2).
  const toRefusal = useRef(false);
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
  const changed = (to: Next) => {
    if (locked && changedFrom(locked, to).equation) attempt(actions.unlock(thread.id));
  };
  const setModel = (regressors: string[]) => {
    latestTerms.current = regressors;
    setTerms(regressors);
    changed({ ...next, regressors });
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

  /** What the refusal line says of a failed estimate (P2.2), or null when a panel estimator's own limits aren't why. */
  const refusedBy = async (error: unknown, to: Next): Promise<Refused | null> => {
    if (error instanceof DraftRefusedError && error.refusal.refused === 'repeated-periods') return { repeats: error.refusal.rows };
    if (!(error instanceof EngineError) || to.estimator !== 'fe' || (error.failure.kind !== 'never-changes' && error.failure.kind !== 'collinear')) return null;
    const made = specToEstimate(dataset, { outcome, ...to }, 0);
    if (!('spec' in made)) return null;
    try {
      // The failure names the first reason; this names them all.
      const { key } = await currentFrame(dataset);
      const all = await engine.request('fixedEffectsTerms', { key, spec: made.spec, time: panel?.time ?? null });
      return all.neverChange.length + all.collinear.length > 0 ? all : null;
    } catch {
      return null;
    }
  };

  /**
   * Estimates the model; its triggers wait while it runs. True when it succeeded. A locked model whose data changed, or
   * that this estimate itself changes (the SE chip, 4.3), unlocks once the estimate succeeds, so a failed one keeps the
   * lock (5.5), and the new run stays on screen.
   */
  const estimate = async (to: Next, changes = false): Promise<boolean> => {
    if (busy) return false;
    const first = runs.length === 0;
    if (first && card.current) top.current = card.current.getBoundingClientRect().top;
    setBusy(true);
    try {
      const result = await actions.estimate(thread.id, { outcome, ...to }, run?.id);
      const moved = locked && changedFrom(locked, to);
      if (moved && (moved.data || (changes && moved.equation))) {
        await actions.unlock(thread.id);
        actions.showRun(thread.id, result.run.id);
      }
      setReopened(result.reopened ? result.run.id : null);
      setView(result.view);
      setWarnings(result.warnings);
      setFailure(null);
      setRefused(null);
      setDraftSe(null);
      setChosen(panel && to.estimator);
      if (first) setEntering(true);
      return true;
    } catch (error) {
      top.current = null;
      const why = await refusedBy(error, to);
      setRefused(why);
      setFailure(!why && error instanceof EngineError ? error.failure : null);
      toRefusal.current = why !== null;
      // An estimator chosen for the run on screen stays chosen, so the reason and the next estimate are of it.
      if (kindOf(to.estimator) !== runNow?.estimator.kind) setChosen(panel && to.estimator);
      if (!why && !(error instanceof EngineError)) actions.fail(error);
      return false;
    } finally {
      setBusy(false);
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
    const from_ = startingModel(project, log, dataset, from);
    setTerms(specNow(project, dataset, from).regressors);
    setDraftSe(shown === from.id ? null : loaded(from_.se));
    setChosen(panel && from_.estimator);
    setWarnings([]);
    setFailure(null);
    setRefused(null);
    setCompared(null);
  };

  /** A new SE type for the model on screen; a failure leaves the chip and the card on the run shown. */
  const changeSe = async (to: SeChoice) => {
    if (!runNow) return;
    chipBack.current = seChip;
    if (!(await estimate({ regressors: runNow.regressors, estimator: draftOf(runNow).estimator, se: to }, true))) chipBack.current = null;
  };

  /**
   * Another estimator, from the SEs a new model starts with, or the shown run's own with its SEs: it waits for Estimate before the first run and while the
   * equation has changed since the shown one; otherwise it estimates that run's equation at once, as an SE type does,
   * and waits only if refused.
   */
  const changeEstimator = async (kind: PanelChoice) => {
    const to = startSe(kind);
    setDraftSe(null);
    if (!runNow || since?.equation) {
      setChosen(kind);
      changed({ regressors: terms, estimator: kind, se: to });
      return;
    }
    chipBack.current = estimatorChip;
    if (!(await estimate({ regressors: runNow.regressors, estimator: kind, se: to }, true))) chipBack.current = null;
  };

  useEffect(() => {
    if (!shown || !chipBack.current) return;
    const back = chipBack.current;
    chipBack.current = null;
    if (document.activeElement === document.body) back.current?.focus();
  }, [shown]);

  // The line shows while what was refused is still what the next estimate would ask for.
  const refusedNow = !refused || (estimator !== 'fe' && !('repeats' in refused && estimator === 're')) ? null : 'repeats' in refused ? refused : standing(refused, terms);
  const why = refusedNow && ('repeats' in refusedNow || refusedNow.neverChange.length + refusedNow.collinear.length > 0) ? refusedNow : null;
  const marked = new Set(why && !('repeats' in why) ? markedTerms(why) : []);
  useEffect(() => {
    if (!toRefusal.current) return;
    toRefusal.current = false;
    (refusal.current ?? estimateButton.current ?? estimatorChip.current)?.focus();
  });

  const runTest = async (test: TestRequest) => {
    if (!run) return;
    const result = await actions.runTest(run.id, test);
    setTests((current) => [...current.filter((t) => JSON.stringify(t.request) !== JSON.stringify(test)), { request: test, view: result }]);
  };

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
  const change = runNow ? describeChange(terms, runNow.regressors, kindOf(estimator) !== runNow.estimator.kind ? kindOf(estimator) : null) : '';
  const chipFor = (shown: ReturnType<typeof kindOf>) =>
    panel && (
      <EstimatorChip
        ref={estimatorChip}
        shown={shown}
        chosen={kindOf(estimator)}
        unit={panel.unit}
        neverChanges={focusNeverChanges ? focus : null}
        busy={busy}
        onChange={(kind) => void changeEstimator(kind)}
      />
    );

  // The unit the shown model's SEs could be clustered by: its own, or the declared panel's.
  const unit = (runNow && unitOf(runNow)) ?? panel?.unit;

  const equationCard = (
    <section ref={card} className="card eq-card" aria-label="Equation">
      {why && panel && (
        <Refusal
          ref={refusal}
          refused={why}
          unit={panel.unit}
          time={panel.time}
          focus={focus}
          periods={dummies}
          onLeaveOut={(out, name) => {
            toRefusal.current = true;
            setModel(latestTerms.current.filter((t) => !out.includes(t)));
            announce(`Removed ${name} from the equation.`);
          }}
          onRandomEffects={() => {
            toRefusal.current = true;
            void changeEstimator('re');
          }}
          onSeeRepeats={() => {
            showRepeats(dataset.meta.hash);
          }}
        />
      )}
      {failure && <EngineFailureNotice failure={failure} terms={terms} focus={focus} onRemove={remove} />}
      <div className="eq-line">
        <Equation
          periods={dummies}
          refused={marked}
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
          {chipFor(kindOf(estimator))}
          {estimator !== null && (
            <Button ref={estimateButton} variant="primary" icon="play" aria-disabled={busy} onClick={() => void estimate(next)}>
              {busy ? 'Estimating…' : 'Estimate'}
            </Button>
          )}
        </div>
      )}
    </section>
  );

  let notice: ReactNode = null;
  if (since && stale)
    notice = (
      <CardNote>
        {since.equation && since.data ? 'Equation and data' : since.data ? 'Data' : 'Equation'} changed since Run {number(run)}
        {since.equation && change && ` (${change})`}. Showing Run {number(run)}.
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
      title={
        <>
          Results{' '}
          <span className="res-run muted nm" title={`Run ${String(number(run))}: ${runName(project, run)}`}>
            Run {number(run)}: {runName(project, run)}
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
          units={[unitOf(run.spec)]}
          classical={classical}
          controls={
            <>
              {chipFor(estimator === null && stale ? null : runNow.estimator.kind)}
              <SeChip ref={seChip} value={draftOf(runNow).se} columns={clusterColumns} unit={unitOf(runNow)} busy={busy} onChange={(to) => void changeSe(to)} />
            </>
          }
          footer={
            <Helpers
              helpers={helpers}
              seType={shown.seType}
              binary={binary}
              level={levelName}
              onAt={(request, next) => {
                attempt(
                  actions.runHelper(run.id, next).then((result) => {
                    setHelpers((current) => current.map((h) => (h.request === request ? { request: next, view: result } : h)));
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
  const shownTests = tests.filter((t) => t.view.state === 'shown' && !(isRestrictionTest(t.request) && termsOf(t.request).some((term) => runFocusTerms.has(term))));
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
          {panel && (
            <Teach title="The estimator">
              The same {panel.unit} appears in several rows. Fixed effects compares each {panel.unit} with itself, so nothing fixed about it can bias the result; random effects and pooled OLS
              rest on what is fixed being unrelated to your regressors.{thread.estimand.reading === 'causal' && ' For a causal question fixed effects is the safer choice.'} <InfoLink entry="estimator" />
            </Teach>
          )}
          {runNow && (
            <Teach title="Standard errors">
              {runNow.se === 'cluster'
                ? `Clustered by ${runNow.clusterBy}: the errors of rows in one group may move together, and these standard errors allow for it.`
                : runNow.se === 'classical'
                  ? unit
                    ? `Classical standard errors assume the errors spread the same in every row and that those of one ${unit} are unrelated. SEs clustered by ${unit} allow for both.`
                    : 'Classical standard errors assume the errors spread the same in every row. Robust ones don’t, which is why HC1 is the default.'
                  : `${runNow.se} standard errors stay valid when the errors spread more in some rows than others; HC1 matches Stata’s , robust.`}{' '}
              {unitOf(runNow) === null && runNow.se !== 'cluster' && runNow.se !== 'HC3' && 'Under 250 rows an HC3 column joins, the more cautious one. '}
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
            estimator !== null && (
              <Button ref={estimateButton} variant="primary" icon="play" aria-disabled={busy} onClick={() => void estimate(next)}>
                {busy ? 'Estimating…' : 'Estimate'}
              </Button>
            )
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
          <ResultsTable runs={[shown]} focus={[runFocus]} units={[unitOf(run.spec)]} classical={classical} precision="full" footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} level={levelName} precision="full" />} />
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

/** "+ nonwhite; without tenure; estimator: fixed effects": how the next model differs from the run shown. */
function describeChange(terms: string[], before: string[], estimator: ReturnType<typeof kindOf>): string {
  const added = terms.filter((t) => !before.includes(t));
  const removed = before.filter((t) => !terms.includes(t));
  return [added.length > 0 && `+ ${added.join(', ')}`, removed.length > 0 && `without ${removed.join(', ')}`, estimator && `estimator: ${estimatorName(estimator, estimator)}`].filter(Boolean).join('; ');
}

const dragLabel = (id: string, items: TrayItem[]) => (id.startsWith('tray:') ? (items.find((i) => `tray:${i.key}` === id)?.name ?? '') : id.slice(3));

/**
 * Why estimation stopped, in the engine's plain words, with its fixes under them: collinear terms (MLR.3), and those that
 * never change within a unit (P2.2), can each be left out here; a term one row determines names its three fixes (5.5).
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
  const named = failure.kind === 'collinear' || failure.kind === 'never-changes';
  const removable = named ? failure.terms.filter((t) => t !== focus && terms.includes(t)) : [];
  return (
    <CardNote
      tone="warn"
      actions={
        named && (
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
            {failure.kind === 'collinear' && <InfoLink entry="collinear" />}
          </>
        )
      }
    >
      {failure.message}
    </CardNote>
  );
}
