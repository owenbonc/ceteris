// Model (5.5): build the equation from the tray, estimate it, and test what belongs in it. Results come only as masked
// views (rule 5): before the look the variable of interest and its built terms show only their standard errors, and R² and
// F are not in the page.
import { DndContext, DragOverlay, PointerSensor, useSensor, useSensors, type DragEndEvent, type DragOverEvent, type DragStartEvent } from '@dnd-kit/core';
import type { Dataset, LogEntry, ModelSpec, Project, Run, Thread, VariableRef } from '@ceteris/contracts';
import { EngineError, isRefusal, type EngineFailure } from '@ceteris/engine-bridge';
import { DraftRefusedError, builtFrom, changedSince, columnName, columnRecipes, datasetColumns, draftOf, estimatorName, findRunNow, frameOf, groupedBy, lastLock, panelNow, refOf, rowMade, sameRef, sameValue, seStart, specNow, specToEstimate, specVariables, startingModel, unitOf, variableName, type ModelDraft } from '@ceteris/project';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type Ref } from 'react';
import { actions, askedFor, engine, lockOf, useEstimating, useSession, useShownRun, type Estimating } from '../../../state';
import { Button, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../../ui/card';
import { Hint, Margin, Teach, useHintDone } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { clock } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Cut, Name, Sentence } from '../../../ui/name';
import { ExpandView } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { showRepeats } from '../../../shell/datasets/RowsAre';
import { Compare } from '../../../shell/history/Compare';
import { History } from '../../../shell/history/History';
import { reopenedWords } from '../../../shell/history/runs';
import { focusIn } from '../result/locked';
import {
  ASKS,
  answeredAt,
  askedAt,
  atDummyValues,
  CardNote,
  EstimatorChip,
  FirstStageCard,
  Helpers,
  NoAnswer,
  ResultsTable,
  Retry,
  RunName,
  SeChip,
  TestBuilder,
  TestList,
  helperRequests,
  isRestrictionTest,
  levelOf,
  listed,
  namesOf,
  seChoiceLabel,
  seName,
  termsOf,
  testsUnderWideTable,
  useHidden,
  useRunTests,
  useRunView,
  type Ask,
  type ClusterColumns,
  type PanelChoice,
  type HelperItem,
  type SeChoice,
} from '../shared';
import { arrange, move } from './line';
import { Equation } from './Equation';
import { InstrumentRow, instrumentsNow, type InstrumentDraft } from './InstrumentRow';
import { marksOf, Refusal, refusalNow, type Refused, type RefusedInstrument } from './Refusal';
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

const askedUnderNone = ({ estimator }: ModelSpec) => `Off: this run was asked for under no panel. ${estimator.kind === '2sls' ? 'Choose Pooled OLS, then name its instruments again.' : 'Estimate it with an estimator first.'}`;

/** What the next estimate is of, beside its outcome. */
type Next = Pick<ModelDraft, 'regressors' | 'estimator' | 'se'>;

type Kind = Exclude<Next['estimator'], object>;
/**
 * What the next model grows from beside its equation. from: the run the equation was started from, null for the one on
 * screen; chosen: the estimator the user chose for it, null until they do (P2.2). An estimate that lands goes by the object
 * itself, so each move away from what is being estimated makes a new one; before: what it was until the instruments row
 * changed the estimator meanwhile; replaces: the lock there was when the estimator was chosen, which goes once a model comes of it (4.3).
 */
export type Grows = { from: string | null; chosen: Kind; before?: Grows; replaces?: Estimating['replaces'] };
const FROM_SCREEN: Grows = { from: null, chosen: null };
/** An estimator without its instruments, which the row under the equation holds. */
const withoutInstruments = (estimator: Next['estimator']): Kind => (typeof estimator === 'object' && estimator !== null ? 'ols' : estimator);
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
  // One dummy alone goes by its own name, so its details are its own too.
  const lone = periods?.dummies.length === 1 ? refOf(periods.name, dataset.meta.columns, dataset.clean, dataset.terms) : null;
  if (periods && time)
    items.push({
      key: 'periods',
      name: periods.name,
      section: periods.dummies.every((d) => d.inFile) ? 'binary' : 'built',
      terms: periods.dummies.map((d) => d.name),
      ref: lone ?? (periods.recipe === null ? { column: time } : { term: periods.recipe }),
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
  // The instruments row, 'none' while it is closed (P2.3): as the shown run has it until the user changes it here.
  const rowOf = (spec: Pick<ModelSpec, 'estimator'> | null): InstrumentDraft | 'none' => {
    const named = (name: string) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
    const endogenous = spec?.estimator.kind === '2sls' ? named(spec.estimator.endogenous) : null;
    return spec?.estimator.kind === '2sls' && endogenous ? { endogenous, instruments: spec.estimator.instruments.flatMap((name) => named(name) ?? []) } : 'none';
  };
  const [row, setRow] = useDraft<InstrumentDraft | 'none'>(key, 'instruments', lineOfRun && current(lineOfRun) ? rowOf(runNow) : 'none');
  const [line, setLine] = useDraft<VariableRef[]>(key, 'terms', fresh);
  const terms = line.flatMap((ref) => variableName(ref, dataset.clean, dataset.terms) ?? []);
  const setTerms = (names: string[]) => {
    setLine(names.flatMap((name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms) ?? []));
  };
  const [grows, setGrows] = useDraft<Grows>(key, 'grows', FROM_SCREEN);
  // grows as the last model was asked for, which its Retry goes by.
  const [askedAs, setAskedAs] = useDraft<Grows>(key, 'askedAs', FROM_SCREEN);
  const grown = runs.find((r) => r.id === grows.from) ?? run;
  // Pooled OLS is chosen where the model a row was made under chose it: the row's own panel is no such choice (P2.2).
  const parent = grown && rowMade(log, grown.id) ? { ...grown, panel: runs.find((r) => r.id === grown.parentId)?.panel ?? null } : grown;
  const start = startingModel(project, dataset, parent);
  const panel = panelNow(dataset);
  const base = panel ? (grows.chosen ?? withoutInstruments(start.estimator)) : 'ols';
  const pooledWith = (names: string[], held: InstrumentDraft | 'none'): Exclude<Next['estimator'], null> => {
    const now = instrumentsNow(held, names, dataset);
    return now && now.instruments.length > 0 ? { kind: '2sls', ...now } : 'ols';
  };
  /** The model's estimator with these terms and this row: 2SLS while the row holds an instrument, and only on a pooled model (P2.3). */
  const estimatorWith = (names: string[], held: InstrumentDraft | 'none'): Next['estimator'] => (base === 'ols' ? pooledWith(names, held) : base);
  const iv = base === 'ols' ? instrumentsNow(row, terms, dataset) : null;
  const estimator = estimatorWith(terms, row);
  /** The SEs a model starts with: those of the run it grows from under its own estimator, a new model's under another (P2.2). */
  const startSe = (choice: Next['estimator'], of = parent): SeChoice => (choice === null || !of || kindOf(choice) === of.spec.estimator.kind ? startingModel(project, dataset, of).se : seStart(dataset));
  const se = startSe(estimator);
  if (!current(line) && !sameValue(line, fresh)) {
    setLine(fresh);
    setRow('none');
    setGrows(FROM_SCREEN);
  }
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const [compared, setCompared] = useDraft<string[] | null>(key, 'compare', null);
  const [reopened, setReopened] = useState<string | null>(null);
  const [helpers, setHelpers] = useState<HelperItem[]>([]);
  const asked = useEstimating(thread.id);
  // While what a panel estimator can't take is being asked, so its line is the first the user reads of it.
  const [explaining, setExplaining] = useState(false);
  const busy = explaining || (asked !== null && asked.error === null);
  const failure = explaining ? undefined : asked?.error?.failure;
  const refusedByEngine = isRefusal(asked?.error);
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
  const [toInstruments, , openedRow] = useDraft(key, 'toInstruments', false);
  // Whether Enter in the tray adds to the instruments: once focus has been in their row, until it is in the equation.
  const [toRow, setToRow] = useState(toInstruments);
  // The variables the engine is judging as instruments for a regressor, each after the one before it has landed.
  const [judging, setJudging] = useState<{ key: string; name: string; endogenous: string }[]>([]);
  const drops = useRef(0);
  const judged = useRef(Promise.resolve());
  const here = useRef(true);
  const card = useRef<HTMLElement>(null);
  const top = useRef<number | null>(null);
  // The terms as last set, read by a drop that lands after a keyboard change in the same moment.
  const latestTerms = useRef(terms);
  latestTerms.current = terms;
  const latestRow = useRef(row);
  latestRow.current = row;
  const search = useRef<HTMLInputElement>(null);
  const rowCard = useRef<HTMLDivElement>(null);
  const drop = useRef<number | undefined>(undefined);
  const dragged = useHintDone('model-drag');
  const built = useHintDone('model-build');
  const sensors = useSensors(useSensor(PointerSensor, LIFT));

  const focusTerms = builtFrom(focus, dataset.terms, datasetColumns(dataset, dataset.clean));
  // The run's results, tests and helpers name its variables as its own frame does, so they are matched by those names.
  const frame = run && frameOf(project, dataset, run);
  const runFocus = (run && focusIn(project, thread, dataset, run)) ?? focus;
  const levelName = (name: string) => (frame ? levelOf(name, frame.terms, columnRecipes(frame.meta.columns, frame.clean)) : name);
  const { view: shown, failed: unread, retry: readAgain, take } = useRunView(run);
  const runFocusTerms = useHidden(run, frame ? builtFrom(runFocus, frame.terms, datasetColumns(dataset, frame.clean)) : focusTerms, shown);
  const [tests, runTest] = useRunTests(run);
  const logged = new Set([...Object.entries(columnRecipes(dataset.meta.columns, dataset.clean)).flatMap(([name, r]) => (r.kind === 'log' ? [name] : [])), ...dataset.terms.filter((r) => r.kind === 'log').map((r) => r.name)]);
  const { periods, focusNeverChanges } = usePanelFacts(dataset, focus);
  const dummies = periodSet(dataset, periods);
  const items = trayItems(dataset, outcome, dummies).filter((item) => !item.terms.every((t) => terms.includes(t) || iv?.instruments.includes(t)));
  const lineHasRecipeOf = (variable: VariableRef) => line.some((ref) => ('term' in ref && 'term' in variable ? ref.term === variable.term : sameRef(ref, variable)));

  /** Whether a lock to be replaced is still the one there: one made since stays (5.5). */
  const stillLocked = (lock: Grows['replaces']) => lock != null && sameValue(lock, lockOf(thread));
  /** The unit of a fixed or random effects model that is no longer the panel's, else null. */
  const unitGone = (spec: ModelSpec) => (unitOf(spec) === panel?.unit ? null : unitOf(spec));
  const variableIn = (name: string, { meta, clean, terms }: Dataset) => refOf(name, meta.columns, clean, terms);
  /** Why the model an estimate was asked for can't be asked for again (5.5, P2.2), or null when it can. */
  const noRetry = ({ spec, of }: Estimating) => {
    const gone = namesIn(spec).find((name) => variableIn(name, dataset) === null);
    if (gone !== undefined) return `It has no Retry, since ${gone} is no longer a variable’s name.`;
    const other = of && namesIn(spec).find((name) => !sameRef(variableIn(name, of.dataset), variableIn(name, dataset)));
    if (other) return `It has no Retry, since ${other} is another variable’s name now.`;
    if (spec.outcome !== outcome || !spec.regressors.includes(focus)) return 'It has no Retry, since the question has changed.';
    const unit = unitGone(spec);
    if (unit !== null) return `It has no Retry, since ${unit} is no longer the panel’s unit.`;
    return panel && !of?.dataset.panel ? `It has no Retry, since it was asked for under no panel.${estimator === null ? ' Choose an estimator first.' : ''}` : null;
  };
  const estimated = runs.length > 0 && run !== null;
  const next: Next = { regressors: terms, estimator, se };
  /**
   * A draft that makes no model is another equation than any run's. Until an estimator is chosen on a panel declared since
   * the run on screen, the draft is still OLS or 2SLS by its own row, under r's SEs, since the next model starts from the panel's (P2.2).
   */
  const changedFrom = (r: Run, to: Next) => {
    const asRun = to.estimator === null && { estimator: pooledWith(to.regressors, row), se: draftOf(specNow(project, dataset, r)).se };
    const made = specToEstimate(dataset, { outcome, ...to, ...asRun }, 0);
    if ('spec' in made) return changedSince(project, dataset, r, made.spec);
    return { equation: true, data: changedSince(project, dataset, r, specNow(project, dataset, r)).data };
  };
  // A run asked for under no panel chose no estimator on the one declared since, so one chosen now waits for Estimate (P2.2).
  const unchosen = run !== null && startingModel(project, dataset, run).estimator === null;
  const nowChosen = unchosen && estimator !== null;
  const from = run && changedFrom(run, next);
  const since = from && { ...from, equation: from.equation || nowChosen };
  const stale = !since || since.equation || since.data;
  const seChip = useRef<HTMLButtonElement>(null);
  const estimatorChip = useRef<HTMLButtonElement>(null);
  // Set by a chip's change: the new run's card mounts new chips, and focus, dropped to the page meanwhile, goes back to its own.
  const chipBack = useRef<typeof seChip | null>(null);
  const refusal = useRef<HTMLDivElement>(null);
  const resultsCard = useRef<HTMLElement>(null);
  // Set as a run lands: Estimate goes with it, and focus, dropped to the page meanwhile, goes to the results (section 10).
  const toResults = useRef(false);
  const estimateButton = useRef<HTMLButtonElement>(null);
  // Set by a refusal and by its buttons: focus goes to the line while a reason stands, then to Estimate, or to the chip
  // when the draft is the shown run again, with nothing to estimate (P2.2).
  const toRefusal = useRef(false);
  const binary = new Set(shown?.binary);
  const looked = runs.some((r) => r.lookedAt !== undefined);
  const number = (r: Run) => runs.indexOf(r) + 1;

  // A test is asked on one run, so its builder closes when another comes on screen.
  useEffect(() => {
    setBuilder(null);
  }, [run?.id]);

  // The run's interpretation helpers, read from its own recipe snapshot; again once its look reveals the withheld ones.
  useEffect(() => {
    setHelpers([]);
    if (!run || !frame || !shown) return;
    let live = true;
    const requests = atDummyValues(helperRequests(run.spec, frame.terms, columnRecipes(frame.meta.columns, frame.clean), runFocus, shown.gap), binary);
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

  // A link into the row, as from Check, puts the keyboard in it this once (P2.3).
  useEffect(() => {
    if (!toInstruments) return;
    openedRow();
    toSlot();
  }, []);

  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
      window.clearTimeout(drop.current);
    };
  }, []);

  const announce = (words: string) => {
    // A repeated message is still read out: the region's text changes each time.
    setSaid(said === words ? `${words}\u00a0` : words);
  };

  /** Changing a locked model unlocks it (4.3); reordering keeps the same model, and so does an instruments row that opens or closes empty (P2.3). */
  const changed = (to: Next) => {
    if (sameValue(to.regressors, terms) && sameValue(to.estimator, estimator)) return;
    if (locked && changedFrom(locked, to).equation) attempt(actions.unlock(thread.id));
  };
  const setModel = (regressors: string[]) => {
    latestTerms.current = regressors;
    setTerms(regressors);
    const held = latestRow.current;
    if (held !== 'none' && !instrumentsNow(held, regressors, dataset)) {
      setInstruments('none');
      return;
    }
    setRefused((was) => stillRefused(was));
    actions.equationChanged(thread.id);
    changed({ ...next, regressors });
  };
  // A drop's refusal goes with the next change, which a variable dropped before the refusal came isn't: drop is its number.
  const stillRefused = (was: Refused | null, drop = Infinity) => (was && 'message' in was && was.dropped !== undefined && drop > was.dropped ? null : was);

  /** The row as it becomes. A model that gains its first instrument, or loses its last, starts from a new model's SEs. */
  const setInstruments = (held: InstrumentDraft | 'none', drop?: number) => {
    latestRow.current = held;
    setRow(held);
    setRefused((was) => stillRefused(was, drop));
    actions.equationChanged(thread.id);
    if (held === 'none') setToRow(false);
    const to = nextWith(held);
    // Another estimator than the one being estimated: what lands leaves this one as it is, until the row is as it was.
    if (busy && kindOf(to.estimator) !== kindOf(estimator)) setGrows(grows !== askedAs && grows.before ? grows.before : { ...grows, from: parent?.id ?? null, before: grows });
    changed(to);
  };
  const nextWith = (held: InstrumentDraft | 'none'): Next => {
    const to = estimatorWith(latestTerms.current, held);
    return { regressors: latestTerms.current, estimator: to, se: kindOf(to) === kindOf(estimator) ? se : startSe(to) };
  };
  const toSlot = () => rowCard.current?.querySelector<HTMLElement>('.iv-slot')?.focus();
  const openRow = (name: string) => {
    const endogenous = refOf(name, dataset.meta.columns, dataset.clean, dataset.terms);
    if (!endogenous) return;
    setInstruments({ endogenous, instruments: [] });
    setToRow(true);
    announce(`Instruments for ${name}: Enter on a variable adds it here.`);
    // Once the details card has closed and given its focus back.
    requestAnimationFrame(() => requestAnimationFrame(toSlot));
  };
  /** The row with the item's terms in it that it and the equation lack, or null when there is nothing to add or no row. */
  const rowWith = (item: TrayItem) => {
    const held = latestRow.current;
    const now = instrumentsNow(held, latestTerms.current, dataset);
    if (held === 'none' || !now) return null;
    const fresh = item.terms.filter((t) => !now.instruments.includes(t) && !latestTerms.current.includes(t));
    if (fresh.length === 0) return null;
    return { fresh, endogenous: now.endogenous, row: { ...held, instruments: [...held.instruments, ...fresh.flatMap((t) => refOf(t, dataset.meta.columns, dataset.clean, dataset.terms) ?? [])] } };
  };
  /** The model with the item among its instruments and the data it stands on; null when there is none to judge. */
  const modelWith = (item: TrayItem) => {
    const to = rowWith(item);
    const made = to && specToEstimate(dataset, { outcome, ...nextWith(to.row) }, 0);
    return made && 'spec' in made ? { spec: made.spec, fresh: to.fresh, clean: dataset.clean, terms: dataset.terms } : null;
  };
  /** Why the item can't be an instrument (P2.3), or null: it can, or the engine couldn't say and Estimate will. */
  const judge = async (item: TrayItem, model: ReturnType<typeof modelWith>): Promise<RefusedInstrument | null> => {
    if (!model) return null;
    const { spec, fresh } = model;
    const columns = datasetColumns(dataset, dataset.clean).map(({ name, inputs }) => ({ name, inputs: [...inputs] }));
    const recorded = findRunNow(project, dataset, thread.id, spec)?.lookedAt === undefined ? columns : null;
    try {
      const { key } = await currentFrame(dataset);
      for (const instrument of fresh) await engine.request('judgeInstrument', { key, spec, instrument, recipes: columnRecipes(dataset.meta.columns, dataset.clean), recorded });
    } catch (error) {
      if (!(error instanceof EngineError)) return null;
      const { failure } = error;
      if (failure.kind === 'bad-instrument' || failure.kind === 'collinear') return { message: failure.message, terms: item.terms, dropped: drops.current };
      // It can be another variable of the model that the engine can't use, so the item isn't marked.
      if (failure.kind === 'bad-request') return { message: failure.message, terms: [], dropped: drops.current };
    }
    return null;
  };
  /** endogenous: whose instruments it was dropped among; a row opened since for another regressor doesn't get it. */
  const land = (item: TrayItem, endogenous: string, drop: number, why: RefusedInstrument | null) => {
    const to = rowWith(item);
    if (to?.endogenous !== endogenous) return;
    if (why) {
      setRefused(why);
      announce(why.message);
      return;
    }
    setInstruments(to.row, drop);
    dragged();
    announce(`Added ${item.name} to the instruments for ${to.endogenous}.`);
  };
  // As last drawn, since the model can change while the engine judges.
  const latest = useRef({ modelWith, judge, land });
  latest.current = { modelWith, judge, land };
  const addInstruments = (item: TrayItem) => {
    const to = rowWith(item);
    const mine = (i: { key: string; endogenous: string }) => i.key === item.key && i.endogenous === to?.endogenous;
    if (!to || judging.some(mine)) return;
    const drop = ++drops.current;
    setJudging((items) => [...items, { key: item.key, name: item.name, endogenous: to.endogenous }]);
    announce(`Checking ${item.name}.`);
    judged.current = judged.current.then(async () => {
      let model, why;
      do {
        model = latest.current.modelWith(item);
        why = await latest.current.judge(item, model);
        if (!here.current) return;
      } while (!sameValue(model, latest.current.modelWith(item)));
      setJudging((items) => items.filter((i) => !mine(i)));
      latest.current.land(item, to.endogenous, drop, why);
    });
  };
  const removeInstrument = (name: string) => {
    const held = latestRow.current;
    if (held === 'none') return;
    setInstruments({ ...held, instruments: held.instruments.filter((ref) => variableName(ref, dataset.clean, dataset.terms) !== name) });
    announce(`Took ${name} out of the instruments.`);
  };
  const stopInstruments = () => {
    setInstruments('none');
    announce(`Stopped using instruments. The model is ${panel ? 'pooled OLS' : 'OLS'}.`);
  };

  const add = (item: TrayItem, at?: number) => {
    const current = latestTerms.current;
    const instruments = (base === 'ols' && instrumentsNow(latestRow.current, current, dataset)?.instruments) || [];
    const fresh = item.terms.filter((t) => !current.includes(t) && !instruments.includes(t));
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
    if (error instanceof EngineError && kindOf(to.estimator) === '2sls' && (error.failure.kind === 'bad-instrument' || error.failure.kind === 'collinear')) {
      // The constant can be in a collinear set, but nobody can take it out.
      return { message: error.failure.message, terms: error.failure.terms.filter((t) => t !== 'const') };
    }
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
   * Estimates the model; its triggers wait while it runs. True when it succeeded. changes: it changes the locked model
   * (4.3), which another equation then unlocks too, not only changed data (5.5).
   */
  const estimate = async (to: Next, changes = false, started = grows): Promise<boolean> => {
    if (busy) return false;
    const first = runs.length === 0;
    if (first && card.current) top.current = card.current.getBoundingClientRect().top;
    setAskedAs(started);
    const heldRow = latestRow.current;
    try {
      const result = await actions.estimate(thread.id, { outcome, ...to }, { parentId: run?.id, changes });
      setReopened(result.reopened ? result.run.id : null);
      take(result.run, result.view);
      setWarnings(result.warnings);
      setRefused(null);
      // The next model grows from this run, unless the user has moved on since or another estimator waits for Estimate.
      if (kindOf(to.estimator) === kindOf(estimator)) setGrows((now) => (now === started ? FROM_SCREEN : now));
      if (latestRow.current === heldRow) setToRow(false);
      setCompared(null);
      if (first) setEntering(true);
      toResults.current = true;
      // History, which an only run doesn't have, says a reopened run itself.
      const landed = !result.reopened ? [`Estimated Run ${String(result.number)}.`] : runs.length < 2 ? [reopenedWords(result.number)] : [];
      announce([...landed, ...result.warnings].join(' '));
      return true;
    } catch (error) {
      top.current = null;
      const stayed = here.current;
      setExplaining(true);
      const why = stayed ? await refusedBy(error, to) : null;
      setExplaining(false);
      setRefused(why);
      // Only from the control that asked: the user may be typing elsewhere by now. Retry leaves its focus on the card.
      toRefusal.current = why !== null && [document.body, card.current, refusal.current, estimateButton.current, estimatorChip.current, seChip.current].some((el) => el === document.activeElement);
      // An estimator chosen for the run on screen stays chosen, so the reason and the next estimate are of it.
      if (panel && (unchosen || kindOf(to.estimator) !== runNow?.estimator.kind)) {
        const asChosen = { ...started, chosen: withoutInstruments(to.estimator), replaces: changes ? lockOf(thread) : null };
        setGrows((now) => (now === started ? asChosen : now));
        setAskedAs(asChosen);
      }
      // Model says what the engine answered while the user was on it, and the store what it answered once they had left.
      const said = here.current ? why !== null || error instanceof EngineError : !stayed && error instanceof EngineError;
      if (!said) actions.fail(error);
      return false;
    }
  };

  /**
   * History's "start from this run": its model comes back into the equation, shown, and the next estimate grows from it.
   * A row the app made comes back as its equation alone, beside the locked model it was made under, and never shows
   * itself, so it never becomes the main model (5.6, 5.8).
   */
  const startFrom = (from: Run) => {
    const shown = rowMade(log, from.id) ? from.parentId : from.id;
    if (shown !== undefined) actions.showRun(thread.id, shown);
    setReopened(null);
    const spec = specNow(project, dataset, from);
    setTerms(spec.regressors);
    setRow(rowOf(spec));
    setGrows({ from: from.id, chosen: null });
    setWarnings([]);
    actions.equationChanged(thread.id);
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
   * Another estimator, from the SEs a new model starts with, or the shown run's own with its SEs: it waits for Estimate
   * before the first run and while the equation has changed since the shown one; otherwise it estimates that run's
   * equation at once, as an SE type does, and waits only if refused. Chosen by name, it closes the instruments row (P2.3).
   */
  const changeEstimator = async (kind: PanelChoice) => {
    const to = startSe(kind, run);
    setRow('none');
    setToRow(false);
    if (!runNow || since?.equation) {
      setGrows({ from: null, chosen: kind, replaces: lockOf(thread) });
      actions.equationChanged(thread.id);
      return;
    }
    setGrows(FROM_SCREEN);
    chipBack.current = estimatorChip;
    if (!(await estimate({ regressors: runNow.regressors, estimator: kind, se: to }, true, FROM_SCREEN))) chipBack.current = null;
  };

  useEffect(() => {
    // Not at the new run's first drawing: unlocking the model it replaces draws the card once more.
    if (!shown || !toResults.current) return;
    const chip = chipBack.current?.current;
    const results = resultsCard.current;
    chipBack.current = null;
    toResults.current = false;
    if (document.activeElement !== document.body) return;
    if (chip) chip.focus();
    else if (results) {
      results.focus({ preventScroll: true });
      // Only its title has to be in view: scrolled to whole, the card would push the equation out.
      results.querySelector('.card-head')?.scrollIntoView({ block: 'nearest' });
    }
  }, [shown]);

  // The line shows while what was refused is still what the next estimate would ask for.
  const why = refusalNow(refused, kindOf(estimator), terms, iv && iv.instruments);
  const marked = marksOf(why, focus);
  useEffect(() => {
    if (!toRefusal.current) return;
    toRefusal.current = false;
    (refusal.current ?? estimateButton.current ?? estimatorChip.current)?.focus();
  });

  // A refused Retry left its focus on the card, and on nothing once the line is drawn again after its reasons were asked for.
  useEffect(() => {
    if (failure && refusedByEngine && [document.body, card.current].some((el) => el === document.activeElement)) refusal.current?.focus();
  }, [failure, refusedByEngine]);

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
    // An instrument leaves its row for the tray; the equation has no place for it.
    if (id.startsWith('iv:')) return;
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
      if (from.startsWith('iv:')) {
        if (to === 'tray') removeInstrument(from.slice(3));
        return;
      }
      if (to === 'iv-row' && from.startsWith('eq:')) {
        const message = `${from.slice(3)} can’t be an instrument. It is already in the equation.`;
        setRefused({ message, terms: [from.slice(3)], dropped: drops.current });
        announce(message);
        return;
      }
      if (from.startsWith('tray:')) {
        const item = items.find((i) => `tray:${i.key}` === from);
        if (item && to === 'iv-row') {
          addInstruments(item);
          return;
        }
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
  // Never the outcome, a regressor or a log, nor the unit, which has its own line: grouping columns first (5.6, P2.2).
  const clusterable = dataset.meta.columns
    .filter((c) => c.kind !== 'log')
    .map((c) => ({ kind: c.kind, name: columnName(c.name, dataset.clean) }))
    .filter((c) => c.name !== outcome && !(runNow?.regressors ?? terms).includes(c.name) && !(runNow && c.name === unitOf(runNow)));
  const grouping = new Set(['categorical', 'text', 'binary']);
  const clusterColumns: ClusterColumns = {
    grouping: clusterable.filter((c) => grouping.has(c.kind)).map((c) => c.name),
    other: clusterable.filter((c) => !grouping.has(c.kind)).map((c) => c.name),
  };
  const change = runNow && describeChange(next, runNow, panel !== null, nowChosen);
  const chipFor = (shown: ReturnType<typeof kindOf>, onPanel: boolean) =>
    panel && (
      <EstimatorChip
        ref={estimatorChip}
        shown={shown && estimatorName(shown, onPanel)}
        chosen={kindOf(estimator)}
        unit={panel.unit}
        neverChanges={focusNeverChanges ? focus : null}
        endogenous={typeof estimator === 'object' && estimator ? estimator.endogenous : null}
        busy={busy}
        onChange={(kind) => void changeEstimator(kind)}
      />
    );

  const gone = runNow && unitGone(runNow);
  const seOff = runNow && (unchosen ? askedUnderNone(runNow) : gone === null ? null : `Off: ${gone} is no longer the panel’s unit. Estimate the equation again first.`);

  // The unit the shown model's SEs could be clustered by: its own, or the declared panel's.
  const unit = (runNow && unitOf(runNow)) ?? panel?.unit;

  // Which it will be, beside Estimate; a panel's chip says 2SLS itself.
  const willBe = iv && (iv.instruments.length === 0 ? `${panel ? 'Pooled OLS' : 'OLS'} until the row holds an instrument` : !panel && '2SLS');
  const estimateAction = (
    <>
      {willBe && <span className="small muted">{willBe}</span>}
      {/* Keyed, or React would turn it, still focused, into the Next: Check that takes its place. */}
      <Button key="estimate" ref={estimateButton} variant="primary" icon="play" aria-disabled={busy || judging.length > 0} onClick={judging.length > 0 ? undefined : () => void estimate(next, stillLocked(grows.replaces))}>
        {busy ? 'Estimating…' : 'Estimate'}
      </Button>
    </>
  );

  const detailsName = details.shown && variableName(details.shown.variable, dataset.clean, dataset.terms);

  const equationCard = (
    <section ref={card} className="card eq-card" aria-label="Equation">
      {why && (
        <Refusal
          ref={refusal}
          refused={why}
          unit={panel?.unit ?? ''}
          time={panel?.time ?? null}
          focus={focus}
          periods={dummies}
          instruments={iv?.instruments ?? []}
          onWithoutInstruments={() => {
            toRefusal.current = true;
            stopInstruments();
          }}
          onLeaveOut={(out, name) => {
            toRefusal.current = true;
            if (iv?.instruments.includes(name)) {
              removeInstrument(name);
              return;
            }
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
      {failure && refusedByEngine && !why && <RefusedNotice ref={refusal} failure={failure} terms={terms} focus={focus} onRemove={remove} />}
      <div
        className="eq-line"
        onFocus={(e) => {
          if (!rowCard.current?.contains(e.target)) setToRow(false);
        }}
      >
        <Equation
          periods={dummies}
          refused={marked}
          refusedBy={iv ? 'refused beside instruments' : 'refused by fixed effects'}
          outcome={outcome}
          focus={focus}
          terms={terms}
          recipes={dataset.terms}
          focusTerms={focusTerms}
          refOf={(name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms)}
          onRemove={remove}
          slot={slot}
          onStep={(term, step) => {
            // The period dummies are one group on the line, which a term from outside it steps past whole.
            const inSet = (t: string | undefined) => dummies?.dummies.some((d) => d.name === t && !focusTerms.has(d.name)) ?? false;
            let to = terms.indexOf(term) + step;
            while (!inSet(term) && inSet(terms[to]) && inSet(terms[to + step])) to += step;
            place(term, to);
          }}
          details={detailsHandlers}
        />
        {terms.length === 1 && !iv && <Hint id="model-drag">Drag a variable in</Hint>}
        {iv && (
          <InstrumentRow
            ref={rowCard}
            {...iv}
            focusTerms={focusTerms}
            terms={terms}
            recipes={dataset.terms}
            periods={dummies}
            refused={marked}
            judging={judging.filter((i) => i.endogenous === iv.endogenous)}
            open={toRow || (dragging?.startsWith('tray:') ?? false)}
            refOf={(name) => refOf(name, dataset.meta.columns, dataset.clean, dataset.terms)}
            onRemove={removeInstrument}
            onFocus={() => {
              setToRow(true);
            }}
            onSearch={() => search.current?.focus()}
            details={detailsHandlers}
          />
        )}
        {asked && failure && !refusedByEngine && (
          <UnansweredNotice
            failure={failure}
            spec={asked.spec}
            why={noRetry(asked)}
            onRetry={noRetry(asked) === null ? () => void estimate(draftOf(asked.spec), stillLocked(asked.replaces), askedAs) : undefined}
          />
        )}
      </div>
      <Tray
        items={items}
        target={iv && toRow ? `the instruments for ${iv.endogenous}` : 'the equation'}
        refused={why && 'message' in why && why.dropped !== undefined ? why.terms : []}
        search={search}
        onAdd={iv && toRow ? addInstruments : add}
        onBuild={() => {
          setBuilding(true);
        }}
        details={detailsHandlers}
      />
      {!estimated && (
        <div className="eq-act">
          {chipFor(kindOf(estimator), true)}
          {estimator !== null && estimateAction}
        </div>
      )}
    </section>
  );

  let notice: ReactNode = null;
  if (since && stale)
    notice = (
      <CardNote>
        {since.equation && change ? `${change.what}${since.data ? ' and data' : ''}` : 'Data'} changed since Run {number(run)}
        {since.equation && change?.how && <> (<Sentence text={change.how} names={namesOf(project)} />)</>}. Showing Run {number(run)}.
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

  const modelChips = run && runNow && (
    <>
      {chipFor(estimator === null && stale ? null : runNow.estimator.kind, run.panel !== null)}
      {!panel && runNow.estimator.kind === '2sls' && <span className="chip">2SLS</span>}
      <SeChip ref={seChip} value={draftOf(runNow).se} columns={clusterColumns} unit={unitOf(runNow)} instruments={runNow.estimator.kind === '2sls'} off={seOff} busy={busy} onChange={(to) => void changeSe(to)} />
    </>
  );
  const results = run && runNow && (
    <Card
      ref={resultsCard}
      className="res-card"
      name="Results"
      aria-label="Results"
      tabIndex={-1}
      title={
        <>
          Results{' '}
          <RunName project={project} run={run} />
          {run.lookedAt && (
            <span className="res-looked muted tn">
              <Icon name="eye" small /> {clock(run.lookedAt)}
            </span>
          )}
        </>
      }
      actions={
        shown && runNow.se !== 'classical' && (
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
          groups={[groupedBy(run)]}
          classical={classical}
          controls={modelChips}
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
      ) : unread !== null ? (
        <>
          <p className="res-sample small">{modelChips}</p>
          <NoAnswer reason={unread} onRetry={readAgain} />
        </>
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
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} binary={binary} groups={groupedBy(run)} />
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
                {shown && run.spec.estimator.kind === '2sls' && (
                  <FirstStageCard run={shown} endogenous={run.spec.estimator.endogenous} instruments={run.spec.estimator.instruments} classical={classical} brief />
                )}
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
          {iv && (
            <Teach title="Instruments">
              If something the equation leaves out drives both {iv.endogenous} and {outcome}, OLS gives {iv.endogenous} the credit for it. An instrument moves {iv.endogenous} but reaches{' '}
              {outcome} only through it. The first stage explains {iv.endogenous} by the instruments and the other regressors, and 2SLS then uses only the part of {iv.endogenous} they move.{' '}
              <InfoLink entry="instruments" />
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
              {unitOf(runNow) === null && runNow.estimator.kind !== '2sls' && runNow.se !== 'cluster' && runNow.se !== 'HC3' && 'Under 250 rows an HC3 column joins, the more cautious one. '}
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
                <Icon name="lock" small /> {locked.id === run.id ? 'Locked' : `Run ${String(number(locked))} locked`} {clock(lastLock(thread, locked.id)?.at ?? locked.lookedAt)}
              </span>
            )
          }
        >
          {stale ? (
            estimator !== null && estimateAction
          ) : (
            <Button
              variant="primary"
              trailingIcon="arrowr"
              aria-disabled={judging.length > 0}
              onClick={() => {
                if (judging.length > 0) return;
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
        >
          {terms.includes(detailsName ?? '') && detailsName && (
            <InstrumentsFor
              name={detailsName}
              outcome={outcome}
              own={iv?.endogenous === detailsName}
              off={
                base !== 'ols'
                  ? 'Choose Pooled OLS as the estimator first. Instruments with fixed or random effects come later.'
                  : iv
                    ? `${iv.endogenous} has the instruments, and only one regressor can.`
                    : null
              }
              onUse={() => {
                details.close();
                openRow(detailsName);
              }}
              onStop={() => {
                details.close();
                stopInstruments();
              }}
            />
          )}
        </VariableDetails>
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
          <ResultsTable runs={[shown]} focus={[runFocus]} units={[unitOf(run.spec)]} groups={[groupedBy(run)]} classical={classical} precision="full" footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} gap={shown.gap} level={levelName} precision="full" />} />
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
          <TestList tests={shownTests} seLabel={seName(run.spec.se)} binary={binary} groups={groupedBy(run)} precision="full" />
        </ExpandView>
      )}
    </>
  );
}

/** "+ nonwhite; without tenure; estimator: 2SLS; + instruments: motheduc": how the next model differs from the run shown, its SE type named only where nothing else does. nowChosen: its estimator is a choice the run didn't make. */
function describeChange({ regressors, estimator, se }: Next, before: ModelSpec, onPanel: boolean, nowChosen: boolean): { what: 'Equation' | 'Estimator' | 'SE type'; how: string } {
  const kind = kindOf(estimator);
  const then = before.estimator;
  const [now, was] = [typeof estimator === 'object' && estimator ? estimator : null, then.kind === '2sls' ? then : null];
  const gained = (now?.instruments ?? []).filter((t) => !was?.instruments.includes(t));
  const lost = now && was ? was.instruments.filter((t) => !now.instruments.includes(t)) : [];
  const added = regressors.filter((t) => !before.regressors.includes(t));
  const removed = before.regressors.filter((t) => !regressors.includes(t));
  const instruments = (names: string[]) => `${names.length === 1 ? 'instrument' : 'instruments'}: ${names.join(', ')}`;
  const other = kind && (nowChosen || kind !== then.kind) && estimatorName(kind, onPanel);
  const parts = [
    added.length > 0 && `+ ${added.join(', ')}`,
    removed.length > 0 && `without ${removed.join(', ')}`,
    other && `estimator: ${other}`,
    now && was && now.endogenous !== was.endogenous && `instruments for ${now.endogenous}`,
    gained.length > 0 && `+ ${instruments(gained)}`,
    lost.length > 0 && `without ${instruments(lost)}`,
  ].filter(Boolean);
  if (kind && parts.length === 0 && !sameValue(se, draftOf(before).se)) return { what: 'SE type', how: seChoiceLabel(se) };
  return other && parts.length === 1 ? { what: 'Estimator', how: other } : { what: 'Equation', how: parts.join('; ') };
}

/** The end of a regressor's details card (P2.3): instruments for it, or why it can't have them now. */
function InstrumentsFor({ name, outcome, own, off, onUse, onStop }: { name: string; outcome: string; own: boolean; off: string | null; onUse: () => void; onStop: () => void }) {
  if (own)
    return (
      <div className="vcard-actions vcard-apart">
        <Button onClick={onStop}>Stop using instruments</Button>
      </div>
    );
  return (
    <div className="vcard-iv">
      <p className="small muted">
        If something you can’t hold fixed drives both <Name>{name}</Name> and <Name>{outcome}</Name>:
      </p>
      <Tip label={`Use instruments for ${name}`}>
        <Button aria-disabled={off !== null} aria-describedby={off === null ? undefined : 'vcard-iv-off'} aria-label={`Use instruments for ${name}`} onClick={off === null ? onUse : undefined}>
          Use instruments for <Cut className="nm" name={name} among={[name]} />
        </Button>
      </Tip>
      {off !== null && (
        <p id="vcard-iv-off" className="small muted">
          {off}
        </p>
      )}
    </div>
  );
}

const dragLabel = (id: string, items: TrayItem[]) => (id.startsWith('tray:') ? (items.find((i) => `tray:${i.key}` === id)?.name ?? '') : id.slice(3));

/** Every variable a model names. */
const namesIn = (spec: ModelSpec) => [...specVariables(spec), unitOf(spec), spec.se === 'cluster' ? spec.clusterBy : null].filter((name) => name !== null);

/** The model an estimate gave no answer for, and why (5.5). why: the reason it has no Retry, when it has none. */
function UnansweredNotice({ failure, spec, why, onRetry }: { failure: EngineFailure; spec: ModelSpec; why: string | null; onRetry?: () => void }) {
  return (
    <CardNote tone="warn" actions={onRetry && <Retry onRetry={onRetry} />}>
      <Sentence text={[`${askedFor(spec)}: ${failure.message}`, why].filter(Boolean).join(' ')} names={namesIn(spec)} />
    </CardNote>
  );
}

/**
 * Why estimation stopped, in the engine's plain words, with its fixes under them: collinear terms (MLR.3), and those that
 * never change within a unit (P2.2), can each be left out here; a term one row determines names its three fixes (5.5).
 */
function RefusedNotice({ ref, failure, terms, focus, onRemove }: { ref: Ref<HTMLDivElement>; failure: EngineFailure; terms: string[]; focus: string; onRemove: (term: string) => void }) {
  const named = failure.kind === 'collinear' || failure.kind === 'never-changes';
  const removable = named ? failure.terms.filter((t) => t !== focus && terms.includes(t)) : [];
  return (
    <CardNote
      ref={ref}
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
      <Sentence text={failure.message} names={terms} />
    </CardNote>
  );
}
