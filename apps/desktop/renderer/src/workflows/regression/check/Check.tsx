// Check (5.6): the assumption cards as rows, each opening in the side peek, and the decision bar with the model's
// precision beside Lock and see result, the app's one reveal path from a step (rule 5). Nothing here reads a hidden
// number: the run's view carries none before the lock, and only actions.lock reveals.
import type { CleanBlock, Dataset, DiagnoseResult, LogEntry, Project, Run, RunView, TermRecipe, TestKind, TestRequest, Thread } from '@ceteris/contracts';
import { builtFrom, columnName, columnRecipes, datasetColumns, frameOf, groupedBy, hausmanOf, lastLock, panelNow, readAs, refOf, sameRef, startingModel, variableName } from '@ceteris/project';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { actions, engine, failureKind, plainMessage, useReadyRun, useSession, useSettings, useShownRun } from '../../../state';
import { Button, cx, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, EmptyState, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { clock, formatCount } from '../../../ui/format';
import { attempt } from '../../../ui/failure';
import { focusPart } from '../../../ui/focus';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Sentence, isolated } from '../../../ui/name';
import { ExpandView, SidePeek } from '../../../ui/overlays';
import { draftLeft, leaveDraft, placeKey, useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, StatusLegend, StatusSymbol, type Status } from '../../../ui/status';
import { screenKey } from '../../../shell/tree';
import type { InstrumentDraft } from '../model/InstrumentRow';
import type { Grows } from '../model/Model';
import { periodSet } from '../model/panel';
import { CardNote, DataChanged, RunName, decidingP, formats, mdeNames, mdeReading, pText, seName, useHidden, type MdeNames, type Precision, type RowGroups } from '../shared';
import {
  asksWhySwitch,
  cardOf,
  cardStatus,
  cardWithoutNumbers,
  readsResult,
  DIAGNOSTICS,
  firstLook,
  GROUPS,
  hausmanVerdict,
  IV_CARDS,
  IV_GROUPS,
  ivCardStatus,
  ivTests,
  labelIfLocked,
  openCards,
  openIvCards,
  openPanelCards,
  PANEL_CARDS,
  PANEL_GROUPS,
  PANEL_REASONING,
  PANEL_TABS,
  PANEL_TESTS,
  panelCardStatus,
  REASONING,
  reasonedLine,
  reasonedStatus,
  verdictsOf,
  type AnyCardId,
  type Diagnosed,
  type Failed,
  type IvCardId,
  type IvReasoningId,
  type PanelCardId,
  type PanelReasoningId,
  type ReasoningId,
  type Tests,
} from './cards';
import { ivModel, type IvModel } from './answers';
import { ErrorSpread, Endogeneity, endogeneityFinding, Exclusion, exclusionFinding, Relevance, relevanceFinding, savedInstruments, spreadFinding } from './InstrumentCards';
import { controlRows, pairReason, type ControlRow } from './controls';
import { LockDialog, type OpenCard } from './LockDialog';
import { cardNotes, ivNotes, LIST_NOTES, panelNotes } from './notes';
import { HandledBySes, handledFinding, Hausman, hausmanRow, StrictExogeneity, UntestedShape, useLeftOut, type LeftOut, type PanelModel } from './PanelCards';
import { BadControls, MarkReasoned, Measurement, Omitted, Proxy, Selection, Unmatched, savedCard, type Columns } from './Reasoning';
import { Influence, Mlr1, Mlr3, Mlr5, Mlr6, readings, sesOf, type Evidence } from './TestCards';
import './check.css';

type Tab = ReasoningId | PanelReasoningId;
const isPanelCard = (card: AnyCardId): card is PanelCardId => card in PANEL_CARDS;
const isIvCard = (card: AnyCardId): card is IvCardId => card in IV_CARDS;
/** A card's reasoning tabs, if it has any. */
const tabsOf = (card: AnyCardId): { id: Tab; name: string }[] =>
  card === 'mlr4' ? REASONING : card === 'fe4' || card === 're4' ? PANEL_REASONING[card].map((id) => ({ id, name: PANEL_TABS[id] ?? '' })) : [];
/** The reasoning a card's Mark as reasoned through marks: the open tab's or the card's own; null on a card the data checks. */
const reasoningOf = (card: AnyCardId, tab: Tab): 'mlr2' | Tab | IvReasoningId | null =>
  tabsOf(card).length > 0 ? tab : card === 'mlr2' || card === 'fe1' || card === 'fe2' || card === 'iv1' || card === 'iv2' || card === 'iv4' ? card : null;

export function Check({ threadId }: { threadId: string }) {
  const session = useSession();
  const run = useShownRun(threadId);
  const thread = session?.project.threads.find((t) => t.id === threadId);
  const dataset = session?.project.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame with its thread gone: draw nothing.
  if (!session || !thread || !dataset) return null;
  const clean = run && (session.project.pipelines[run.pipelineHash] ?? dataset.clean);
  const recipes = run && (session.project.recipes[run.recipeHash] ?? dataset.terms);
  const focus = clean && recipes && thread.estimand.focus && variableName(thread.estimand.focus, clean, recipes);
  if (!run || !clean || !recipes || !focus)
    return (
      <StepBody>
        <EmptyState
          icon="eqn"
          title={run ? 'The variable of interest can’t be found' : 'Estimate a model first'}
          action={
            <Button
              onClick={() => {
                actions.navigate({ screen: 'estimand', threadId, step: 'model' });
              }}
            >
              Go to Model
            </Button>
          }
        >
          {run && 'The built variable it names no longer exists.'}
        </EmptyState>
      </StepBody>
    );
  return (
    <CheckStep
      key={run.id}
      project={session.project}
      log={session.log}
      thread={thread}
      dataset={dataset}
      run={run}
      clean={clean}
      recipes={recipes}
      focus={focus}
    />
  );
}

/**
 * The minimum detectable effect (5.5) as two labelled rows: its reading in the result's units, and the SE it was made
 * from under its SE type. In the bar each row keeps one line, its full text in the tooltip; the expanded view wraps.
 */
function MdeRows({ precision, names, digits }: { precision: { mde: RunView['mde']; label: string; weak: boolean }; names: MdeNames; digits: Precision }) {
  const { mde } = precision;
  const named = [names.outcome, names.focus, names.outcomeLevel, names.focusLevel, ...('at' in mde ? Object.keys(mde.at ?? {}) : []), ...(names.gap ? [names.gap.of, names.gap.at] : [])];
  const say = (text: string) => <Sentence text={text} names={named} />;
  // [label, what of it may end in an ellipsis, value, the tooltip's value]: the SE type after a long name always shows.
  const rows: [string, string, string, string?][] =
    'unavailable' in mde
      ? [
          // The bar's one line would cut the engine's reason: it shows in the expanded view and the tooltip.
          ['Smallest detectable effect', '', digits === 'full' ? mde.unavailable : 'can’t be given', mde.unavailable],
          // The SE of the focus's own coefficient may be there: with terms built from it, this one is of their combination.
          ['The SE it needs', ` (${precision.label})`, 'can’t be given'],
        ]
      : [
          ['Smallest detectable effect', '', mdeReading(mde, names, digits)],
          [`SE of ${names.focus}${mde.at ? '’s effect' : ''}`, ` (${precision.label})`, formats(digits).value(mde.se)],
        ];
  return (
    <div className="check-mde-all">
      <dl className="tn check-mde-rows">
        {rows.map(([label, kept, value, full = value]) => (
          <div key={label} className="check-mde-row" title={isolated(`${label}${kept}: ${full}`, named)}>
            <dt className="muted">
              <span>{say(label)}</span>
              {kept}
            </dt>
            <dd>{say(value)}</dd>
          </div>
        ))}
      </dl>
      {precision.weak && (
        <p className="small check-mde-weak">
          <Icon name="alert" small /> Weak instruments: built on a standard error that can’t be trusted <InfoLink entry="weak" />
        </p>
      )}
    </div>
  );
}

type DiagnosePayload = Parameters<typeof engine.request<'diagnose'>>[1];
let lastDiagnose: { asked: string; answer: Promise<DiagnoseResult> } | null = null;

/**
 * The run's plots and tables, asked once while Check keeps showing that run: a request is keyed by its content (section
 * 8), so coming back from another step gets the answer already here instead of the wait again. One that failed is
 * asked again.
 */
function diagnoseOnce(payload: DiagnosePayload): Promise<DiagnoseResult> {
  const asked = JSON.stringify(payload);
  if (lastDiagnose?.asked !== asked) {
    const answer = engine.request('diagnose', payload);
    lastDiagnose = { asked, answer };
    answer.catch(() => {
      if (lastDiagnose?.answer === answer) lastDiagnose = null;
    });
  }
  return lastDiagnose.answer;
}

/** clean, recipes: the run's snapshots, the ones focus was named from. */
function CheckStep({
  project,
  log,
  thread,
  dataset,
  run,
  clean,
  recipes,
  focus,
}: {
  project: Project;
  log: LogEntry[];
  thread: Thread;
  dataset: Dataset;
  run: Run;
  clean: CleanBlock[];
  recipes: TermRecipe[];
  focus: string;
}) {
  const outcome = run.spec.outcome;
  const { estimator } = run.spec;
  const snapshot = frameOf(project, dataset, run);
  const panel: PanelModel | null = run.panel && 'unit' in estimator ? { ...run.panel, kind: estimator.kind } : null;
  // An OLS or 2SLS run's rows come in the groups declared now.
  const unit = (panel ?? panelNow(snapshot))?.unit ?? null;
  const iv = ivModel(run, snapshot);
  const groups: { name: string; cards: AnyCardId[] }[] = panel ? PANEL_GROUPS[panel.kind] : iv ? IV_GROUPS : GROUPS;
  const kinds = panel ? PANEL_TESTS[panel.kind] : iv ? ivTests(iv.instruments.length) : DIAGNOSTICS;
  const order = groups.flatMap((group) => group.cards);
  const [view, setView] = useState<RunView | null>(null);
  const [viewFailed, setViewFailed] = useState<Failed | null>(null);
  const [answers, setAnswers] = useState<Tests>({});
  const [diagnosed, setDiagnosed] = useState<Diagnosed>(null);
  const tests: Tests = viewFailed ? Object.fromEntries(kinds.map((kind) => [kind, viewFailed])) : answers;
  const diagnose = viewFailed ?? diagnosed;
  const [cleaned, setCleaned] = useState<number | null>(null);
  const [open, setOpen] = useState<AnyCardId | null>(null);
  const [lastTab, setTab] = useDraft<Tab>(usePlaceKey(), panel ? 'fe4-tab' : 'mlr4-tab', panel ? 'fe4-omitted' : 'mlr4-omitted');
  // Random effects' last tab isn't one of fixed effects'.
  const tab: Tab = panel?.kind === 'fe' && lastTab === 're4-unit' ? 'fe4-omitted' : lastTab;
  const [expanded, setExpanded] = useState<'list' | 'card' | 'mde' | null>(null);
  const [locking, setLocking] = useState(false);
  const [busy, setBusy] = useState(false);
  // A second press can land before React re-renders, when `busy` still reads false (rules 2 and 5: one lock, one look).
  const inFlight = useRef(false);
  const rows = useRef(new Map<AnyCardId, HTMLButtonElement>());
  const back = useRef<HTMLElement | null>(null);
  // Where focus lands in the peek: Done on a testable card; on a reasoning card, which has no Done, the card's content,
  // never the mark (a stray Enter would press it) nor the title's status (its tooltip would take the first Escape).
  const landing = useRef<HTMLElement | null>(null);
  const land = (node: HTMLElement | null) => {
    landing.current = node;
  };
  const { explanations } = useSettings();

  useEffect(() => {
    let live = true;
    setView(null);
    setViewFailed(null);
    setAnswers({});
    const key = { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash };
    // The view first, so the bridge holds the run before the tests ask for it.
    void actions
      .runView(run.id)
      .then(async (next) => {
        if (!live) return;
        setView(next);
        await Promise.all(
          kinds.map(async (kind) => {
            const request: TestRequest = kind === 'hausman' ? hausmanOf(run) : { kind };
            const test = await actions.runTest(run.id, request).catch((error: unknown) => ({
              state: 'failed' as const,
              message: plainMessage(error),
              kind: failureKind(error),
            }));
            if (live) setAnswers((done) => ({ ...done, [kind]: test }));
          }),
        );
      })
      .catch((error: unknown) => {
        // Once the user has left, the next step has nothing to do with this failure.
        if (!live) return;
        setViewFailed({ state: 'failed', message: plainMessage(error) });
        actions.fail(error);
      });
    diagnoseOnce({ key, spec: run.spec }).then(
      (next) => {
        if (live) setDiagnosed({ state: 'shown', ...next });
      },
      (error: unknown) => {
        if (live) setDiagnosed({ state: 'failed', message: plainMessage(error) });
      },
    );
    engine.request('applyPipeline', { ...readAs(dataset.meta), clean, terms: recipes }).then(
      (next) => {
        if (live) setCleaned(next.meta.rows);
      },
      (error: unknown) => {
        if (live) actions.fail(error);
      },
    );
    return () => {
      live = false;
    };
    // A run's spec and snapshots never change, and the step remounts for another run. The small-sample rule changes the
    // readings, so none from before it stays, but an open card or lock dialog does (5.6).
  }, [thread.smallSample]);

  const verdicts = verdictsOf(tests);
  const ses = view && sesOf(view);
  const context = { cards: thread.cards, verdicts, diagnose, estimated: view !== null };
  const panelContext = panel && { estimator: panel.kind, cards: thread.cards, se: run.spec.se, n: view?.n ?? 0, estimated: view !== null, diagnose, jarqueBera: verdicts.jarqueBera, hausman: hausmanVerdict(tests.hausman) };
  const savedIv = iv && savedInstruments(thread.id, thread.cards, iv);
  const ivContext = savedIv && {
    cards: thread.cards,
    se: run.spec.se,
    estimated: view !== null,
    weak: view?.firstStage?.weak,
    reasoned: savedIv.each.map((i) => i.answer.reasoned),
    overid: verdicts.overid,
    endogeneity: verdicts.endogeneity,
  };
  const status = (card: AnyCardId): Status | null =>
    isPanelCard(card) ? panelContext && panelCardStatus(card, panelContext) : isIvCard(card) ? ivContext && ivCardStatus(card, ivContext) : cardStatus(card, context);
  const locked = thread.lockedRunId === run.id;
  const columns = dataset.meta.columns.map((c) => ({ value: c.name, label: columnName(c.name, clean) }));
  const loaded = columnRecipes(snapshot.meta.columns, clean);
  const binary = view?.binary ?? [];
  const evidence: Evidence = { view, viewFailed, tests, diagnose, focus, outcome, related: (a, b) => pairReason(a, b, recipes, loaded) };
  // A column the data show is built from the variable of interest is no control either (5.1).
  const built = useHidden(run, builtFrom(focus, recipes, datasetColumns(dataset, clean)), view);
  const controls = controlRows(
    run.spec.regressors.filter((r) => !built.has(r)),
    { columns: dataset.meta.columns, clean, recipes, loaded },
  );
  const reasoned = (card: AnyCardId) => reasonedLine(card === 'iv4' && ivContext ? ivContext.reasoned : tabsOf(card).map((t) => reasonedStatus(thread.cards, t.id) === 'reasoned'));
  const left = useLeftOut(run.spec, { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash }, panel, tests, new Set(periodSet(snapshot, [], panel?.time)?.dummies.map((d) => d.name)));

  function finding(card: AnyCardId, precision: Precision): string {
    const f = formats(precision);
    const p = (kind: TestKind) => {
      const test = tests[kind];
      return test?.state === 'shown' && !('unavailable' in test) ? `p ${pText(f.p(decidingP(test)))}` : '';
    };
    const missing = cardWithoutNumbers(card, tests, diagnose, viewFailed);
    if (missing && status(card) !== 'violated') return missing.lead;
    switch (card) {
      case 'mlr1':
        return tests.reset ? `RESET ${p('reset')}` : '';
      case 'mlr3':
      case 'fe3':
      case 're3': {
        const highest = diagnose?.state === 'shown' && diagnose.vif.reduce((top, v) => (v.value > top ? v.value : top), 0);
        return highest ? `No exact combination · highest VIF ${f.stat(highest)}` : '';
      }
      case 'mlr2':
      case 'iv2':
      case 'fe2': {
        if (status(card) === 'reasoned') return 'Reasoned through';
        if (!view) return '';
        const lost = Object.entries(view.rowsLost).filter(([, n]) => n > 0);
        return lost.length === 0 ? 'No rows lost to missing values' : `Rows lost to missing ${lost.map(([v]) => v).join(', ')}`;
      }
      case 'mlr4':
      case 'fe4':
      case 're4':
        return reasoned(card);
      case 'fe1':
        return status(card) === 'reasoned' ? 'Reasoned through' : 'No test for these estimators';
      case 'iv1':
        return status(card) === 'reasoned' ? 'Reasoned through' : 'No test for this estimator';
      case 'iv3':
        return relevanceFinding(view?.firstStage, precision);
      case 'iv4':
        return ivContext ? exclusionFinding(status(card) === 'violated', ivContext.reasoned) : '';
      case 'iv5':
        return view ? spreadFinding(view) : '';
      case 'endogeneity':
        return verdicts.endogeneity === undefined ? '' : `${endogeneityFinding(verdicts.endogeneity === true)}${precision === 'full' ? ` · ${p('endogeneity')}` : ''}`;
      case 'fe5':
      case 're5':
      case 'fe6':
        return view ? handledFinding(view) : '';
      case 'hausman':
        return panel ? hausmanRow(evidence, panel.kind, precision) : '';
      case 'mlr5':
        if (status('mlr5') === 'violated') return ses === 'classical' ? 'Classical SEs assume equal spread' : `Handled by ${ses === 'hc3' ? 'HC3' : 'robust'} SEs`;
        return status('mlr5') === 'looks-fine' ? 'No evidence against equal spread' : '';
      case 'fe7':
        if (view && verdicts.jarqueBera === true && status(card) === 'looks-fine') return `Not needed: ${view.seType === 'cluster' ? `SEs clustered by ${view.clusterBy ?? ''}` : `${formatCount(view.n)} rows`}`;
        return tests.jarqueBera ? `Jarque-Bera ${p('jarqueBera')}` : '';
      case 'mlr6':
        if (view && ses && verdicts.jarqueBera) return `Not needed: ${{ robust: 'robust SEs, ', hc3: 'HC3 SEs, ', classical: '' }[ses]}${formatCount(view.n)} rows`;
        return status('mlr6') === 'looks-fine' ? `Jarque-Bera ${p('jarqueBera')}` : '';
      case 'influence': {
        if (diagnose?.state !== 'shown' || !diagnose.influential) return '';
        const n = diagnose.influential.rows.length;
        return n === 0 ? 'None above the cut-off' : `${String(n)} above the cut-off`;
      }
    }
  }

  const go = (step: number) => {
    if (open === null) return;
    setOpen(order[(order.indexOf(open) + step + order.length) % order.length] ?? open);
  };
  // Kept after closing, so the peek's close finds the row of the card it showed last.
  if (open !== null) back.current = rows.current.get(open) ?? null;

  // Moving to another card can unmount what had focus; focus stays in the peek, so Escape and the keys keep working.
  useEffect(() => {
    const popup = document.querySelector<HTMLElement>('.peek');
    if (open !== null && popup && !popup.contains(document.activeElement)) landing.current?.focus();
  }, [open]);

  // Up and down move between cards without closing, unless a control that uses those keys has focus, or a part that scrolls.
  useEffect(() => {
    if (open === null) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.altKey || event.metaKey || event.ctrlKey || expanded !== null) return;
      const target = event.target as HTMLElement | null;
      if (!target || scrolls(target) || target.closest('input, textarea, select, [role="radio"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="combobox"]')) return;
      event.preventDefault();
      go(event.key === 'ArrowDown' ? 1 : -1);
    };
    // Capture: the dialog keeps its own key events from bubbling to the document.
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
    };
  });

  const toModel = { screen: 'estimand', threadId: thread.id, step: 'model' } as const;
  const model = placeKey(true, screenKey(toModel));
  const [grows] = useDraft<Grows | null>(model, 'grows', null);
  // A run asked for under no panel takes instruments on one declared since once Pooled OLS is chosen for it (P2.2).
  const unchosen = startingModel(project, dataset, run).estimator === null;
  const instrumentsOff = unchosen && grows?.chosen !== 'ols';

  const fixInModel = () => {
    actions.navigate(toModel);
  };

  const useInstrument = () => {
    const held = draftLeft(model, 'instruments') as InstrumentDraft | 'none' | undefined;
    const endogenous = refOf(focus, dataset.meta.columns, clean, recipes) ?? { column: focus };
    // Instruments already chosen for it, but not estimated yet, stay.
    if (!held || held === 'none' || !sameRef(held.endogenous, endogenous)) leaveDraft(model, 'instruments', { endogenous, instruments: [] } satisfies InstrumentDraft);
    leaveDraft(model, 'toInstruments', true);
    // Only a pooled model takes instruments, and one asked for since can be another by the time Model opens.
    leaveDraft(model, 'grows', { ...(unchosen && grows), from: run.id, chosen: unchosen ? 'ols' : null } satisfies Grows);
    // A run that became ready since stays off the screen, or its equation would meet this one's SEs.
    actions.showRun(thread.id, run.id);
    actions.navigate(toModel);
  };

  const stillOpen: AnyCardId[] = panelContext ? openPanelCards(panelContext) : ivContext ? openIvCards(ivContext) : openCards(context);
  const openList: OpenCard[] = stillOpen.map((card) => {
    const s = status(card) ?? 'not-checked';
    const missing = cardWithoutNumbers(card, tests, diagnose, viewFailed);
    const found = missing?.lead ?? (readsResult(card) ? finding(card, 'display') : '');
    return { id: card, name: cardOf(card).name, status: s, detail: tabsOf(card).length > 0 || (card === 'iv4' && !missing) ? reasoned(card) : found || (s === 'cant-test' ? 'no reasoning yet' : 'still checking') };
  });
  const whySwitch = asksWhySwitch(log, thread.id, run.id);
  const runs = project.runs.filter((r) => r.threadId === thread.id);
  const runLabel = (id: string) => `Run ${String(runs.findIndex((r) => r.id === id) + 1)}`;
  const lastLook = log.findLast((entry): entry is Extract<LogEntry, { type: 'look' }> => entry.type === 'look' && entry.threadId === thread.id);
  const first = firstLook(log, thread.id);

  const ready = useReadyRun(thread.id);
  const showReady = (next: Run) => {
    flushSync(() => {
      actions.showRun(thread.id, next.id);
    });
    // Another run mounts the step afresh, so focus goes to its list, not to the top of the window.
    const list = document.querySelector<HTMLElement>('.check-list');
    if (list) focusPart(list);
  };

  const lock = async (reason?: string): Promise<boolean> => {
    if (inFlight.current) return false;
    inFlight.current = true;
    setBusy(true);
    try {
      await actions.lock(thread.id, run.id, stillOpen, reason);
      return true;
    } catch (error) {
      actions.fail(error);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const reasoning = open && reasoningOf(open, tab);
  // On fixed effects the Hausman test can't show the choice failed, so its card says nothing of failing.
  const fails = open && !(open === 'hausman' && panel?.kind === 'fe') && cardOf(open).fails;
  const fixable =
    open !== null &&
    (open === 'mlr1' || open === 'mlr5' || (open === 'hausman' && panel?.kind === 're') || (open === 'fe7' && status(open) === 'violated') || (['fe5', 're5', 'fe6', 'iv5'].includes(open) && run.spec.se === 'classical') || ((open === 'iv3' || open === 'iv4') && status(open) === 'violated'));

  const focusCoef = view?.coefs.find((c) => c.term === focus);
  const precision = focusCoef && view && { label: focusCoef.hc3 ? 'HC3' : seName(view.seType), mde: view.mde, weak: view.firstStage?.weak === true };
  const lockedAt = lastLock(thread, run.id)?.at;

  return (
    <>
      <div className="check-row">
        <StepBody>
          <Card
            name="Assumptions"
            title={
              <>
                Assumptions <RunName project={project} run={run} />
              </>
            }
            className="check-list"
            onExpand={() => {
              setExpanded('list');
            }}
          >
            {ready && (
              <CardNote
                actions={
                  <Button
                    variant="quiet"
                    onClick={() => {
                      showReady(ready);
                    }}
                  >
                    Show {runLabel(ready.id)}
                  </Button>
                }
              >
                {runLabel(ready.id)} is ready. Showing {runLabel(run.id)}.
              </CardNote>
            )}
            <DataChanged project={project} dataset={dataset} run={run} />
            <div className="check-legend">
              <StatusLegend handled={estimator.kind !== 'ols'} />
              <InfoLink entry="status" />
            </div>
            {groups.map((group) => (
              <section key={group.name} className="check-group" aria-labelledby={`check-${group.name}`}>
                <h4 className="check-group-name" id={`check-${group.name}`}>
                  {group.name}
                </h4>
                {group.cards.map((card) => {
                  const s = status(card);
                  const found = finding(card, 'display');
                  return (
                    <button
                      key={card}
                      type="button"
                      className="check-item"
                      aria-haspopup="dialog"
                      ref={(node) => {
                        if (node) rows.current.set(card, node);
                        else rows.current.delete(card);
                      }}
                      onClick={() => {
                        setOpen(card);
                      }}
                    >
                      {s ? (
                        <Tip label={STATUS[s].label}>
                          <span className={`status status-${s}`} role="img" aria-label={STATUS[s].label}>
                            <Icon name={STATUS[s].icon} />
                          </span>
                        </Tip>
                      ) : (
                        <span className="status" aria-hidden="true">
                          <Icon name="pin" />
                        </span>
                      )}
                      <span className="check-name">
                        {cardOf(card).name}
                        {cardOf(card).subtitle && <span className="check-sub">{cardOf(card).subtitle}</span>}
                      </span>
                      <span className="check-found tn">{found ? <Sentence text={found} names={Object.keys(view?.rowsLost ?? {})} /> : (view ?? viewFailed ? '' : <Skeleton width={120} />)}</span>
                      <Icon name="chev" small />
                    </button>
                  );
                })}
              </section>
            ))}
          </Card>
        </StepBody>
        <Margin>
          {LIST_NOTES.map(([title, text]) => (
            <Teach key={title} title={title}>
              {text}
            </Teach>
          ))}
        </Margin>
      </div>

      {locked ? (
        <DecisionBar
          back={
            <>
              <Tip label="Unlock to change this model. The result you saw stays in History.">
                <Button icon="unlock" onClick={() => { attempt(actions.unlock(thread.id)); }}>
                  Unlock
                </Button>
              </Tip>
              {lockedAt && (
                <span className="small muted check-locked">
                  <Icon name="lock" small /> Locked {clock(lockedAt)}
                </span>
              )}
            </>
          }
        >
          <Button onClick={fixInModel}>Fix in Model</Button>
          <Button
            variant="primary"
            trailingIcon="arrowr"
            onClick={() => {
              actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'result' });
            }}
          >
            Next: Result
          </Button>
        </DecisionBar>
      ) : (
        <DecisionBar
          note={
            precision ? (
              <span className="check-mde">
                <MdeRows precision={precision} names={mdeNames(run.spec, focus, recipes, loaded, binary, view.gap)} digits="display" />
                <InfoLink entry="mde" />
                <IconButton
                  icon="expand"
                  size="sm"
                  label="Expand the minimum detectable effect"
                  onClick={() => {
                    setExpanded('mde');
                  }}
                />
              </span>
            ) : (
              !viewFailed && <Skeleton width={420} />
            )
          }
        >
          <Button onClick={fixInModel}>Fix in Model</Button>
          <InfoLink entry="lockrule" />
          <Button
            variant="primary"
            icon="lock"
            aria-haspopup="dialog"
            aria-disabled={busy}
            onClick={() => {
              // lock() guards the lock itself; this keeps the dialog from opening again while one is in flight.
              if (busy) return;
              if (stillOpen.length === 0 && !whySwitch && !first) void lock();
              else setLocking(true);
            }}
          >
            Lock and see result
          </Button>
        </DecisionBar>
      )}

      <SidePeek
        className="check-peek"
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        initialFocus={landing}
        finalFocus={back}
        title={
          open && (
            <span className="peek-name">
              {status(open) ? <StatusSymbol status={status(open) as Status} /> : <Icon name="pin" />}
              {cardOf(open).name}
              {cardOf(open).subtitle && <span className="check-sub">{cardOf(open).subtitle}</span>}
              {status(open) && <InfoLink entry="status" />}
            </span>
          )
        }
        actions={
          <>
            {open && ['mlr1', 'mlr3', 'mlr5', 'mlr6', 'influence', 'fe3', 're3', 'fe7', 'hausman', 'iv3', 'iv4', 'endogeneity'].includes(open) && (
              <IconButton
                icon="expand"
                label={`Expand ${cardOf(open).name}`}
                onClick={() => {
                  setExpanded('card');
                }}
              />
            )}
            <IconButton icon="chevu" label="Previous card (up arrow)" onClick={() => { go(-1); }} />
            <IconButton icon="chevd" label="Next card (down arrow)" onClick={() => { go(1); }} />
          </>
        }
        footer={
          open && (
            <>
              <span className="small check-fails">
                {fails && (
                  <>
                    <b>If it fails</b> · {tabsOf(open).length > 0 ? `the estimate on ${focus} is biased, and more data doesn't fix it` : fails}
                  </>
                )}
              </span>
              {fixable && <Button onClick={fixInModel}>Fix in Model</Button>}
              {reasoning ? (
                <MarkReasoned saved={reasoning === 'iv4' && savedIv ? savedIv : savedCard(thread.id, thread.cards, reasoning)} />
              ) : (
                <Button
                  ref={land}
                  variant="primary"
                  onClick={() => {
                    setOpen(null);
                  }}
                >
                  Done
                </Button>
              )}
            </>
          )
        }
      >
        {open && (
          <div
            ref={reasoning ? land : undefined}
            tabIndex={-1}
            className={cx('peek-wrap', explanations === 'detailed' && 'peek-cols')}
          >
            <div className="peek-main">
              {tabsOf(open).length > 0 && <Tabs tabs={tabsOf(open)} value={tab} onChange={setTab} />}
              <CardBody
                card={open}
                tab={tab}
                evidence={evidence}
                precision="display"
                thread={thread}
                loaded={dataset.meta.rows}
                cleaned={cleaned}
                columns={columns}
                controls={controls}
                unit={unit}
                groups={groupedBy(run)}
                panel={panel}
                left={left}
                iv={iv}
                fixInModel={fixInModel}
                useInstrument={thread.estimand.reading === 'causal' ? useInstrument : undefined}
                instrumentsOff={instrumentsOff}
              />
            </div>
            {explanations === 'detailed' && (
              <aside className="peek-notes" aria-label="Notes">
                <h2 className="margin-head">
                  <Icon name="book" small />
                  In detail
                </h2>
                {readings(open, tests).map((text) => (
                  <Teach key={text}>{text}</Teach>
                ))}
                {(isIvCard(open) ? ivNotes(open, { focus, outcome, endogenous: iv?.endogenous.name ?? '' }) : isPanelCard(open) ? panelNotes(open, tab as PanelReasoningId, { focus, outcome, unit: panel?.unit ?? '', kind: panel?.kind ?? 'fe', clusterBy: run.spec.se === 'cluster' ? run.spec.clusterBy : null }) : cardNotes(open, tab as ReasoningId, { focus, outcome })).map(([title, text]) => (
                  <Teach key={title} title={title}>
                    {text}
                  </Teach>
                ))}
              </aside>
            )}
          </div>
        )}
      </SidePeek>

      <ExpandView
        className={cx('check-x', expanded === 'card' && open && ['mlr3', 'fe3', 're3'].includes(open) && 'check-x-wide')}
        open={expanded !== null}
        onOpenChange={(next) => {
          if (!next) setExpanded(null);
        }}
        title={expanded === 'list' ? 'Assumptions' : expanded === 'mde' ? 'Minimum detectable effect' : open ? cardOf(open).name : ''}
      >
        {expanded === 'list' && (
          <ul className="check-full pad">
            {order.map((card) => (
              <li key={card}>
                <b>{cardOf(card).name}</b> <span className="tn"><Sentence text={finding(card, 'full')} names={Object.keys(view?.rowsLost ?? {})} /></span>
              </li>
            ))}
          </ul>
        )}
        {expanded === 'mde' && (
          <div className="pad check-mde-full">
            {precision ? <MdeRows precision={precision} names={mdeNames(run.spec, focus, recipes, loaded, binary, view.gap)} digits="full" /> : (viewFailed?.message ?? <Skeleton width={420} />)}
          </div>
        )}
        {expanded === 'card' && open && (
          <div className="pad stack check-x-body">
            <CardBody
              card={open}
              tab={tab}
              evidence={evidence}
              precision="full"
              thread={thread}
              loaded={dataset.meta.rows}
              cleaned={cleaned}
              columns={columns}
              controls={controls}
              unit={unit}
              groups={groupedBy(run)}
              panel={panel}
              left={left}
              iv={iv}
              fixInModel={fixInModel}
              useInstrument={thread.estimand.reading === 'causal' ? useInstrument : undefined}
              instrumentsOff={instrumentsOff}
            />
          </div>
        )}
      </ExpandView>

      <LockDialog
        open={locking}
        onOpenChange={setLocking}
        run={<RunName project={project} run={run} />}
        cards={openList}
        focus={focus}
        firstLook={first}
        whySwitch={whySwitch}
        label={labelIfLocked(log, thread.id, run.id)}
        seen={lastLook ? { run: runLabel(lastLook.runId), at: clock(lastLook.at) } : null}
        current={runLabel(run.id)}
        onLock={lock}
      />
    </>
  );
}

const scrolls = (el: HTMLElement) => el.scrollHeight > el.clientHeight && ['auto', 'scroll'].includes(getComputedStyle(el).overflowY);

/** MLR.4's, FE.4's or RE.4's reasoning cards as tabs: left and right move between them, as people expect of tabs. */
function Tabs({ tabs, value, onChange }: { tabs: { id: Tab; name: string }[]; value: Tab; onChange: (tab: Tab) => void }) {
  const move = (event: ReactKeyboardEvent, at: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = tabs[(at + (event.key === 'ArrowRight' ? 1 : -1) + tabs.length) % tabs.length];
    if (!next) return;
    onChange(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };
  return (
    <div className="check-tabs" role="tablist" aria-label="Reasoning cards">
      {tabs.map((r, i) => (
        <button
          key={r.id}
          id={`tab-${r.id}`}
          type="button"
          role="tab"
          className="chip chip-choice"
          aria-selected={r.id === value}
          aria-controls="check-tabpanel"
          data-checked={r.id === value ? '' : undefined}
          tabIndex={r.id === value ? 0 : -1}
          onClick={() => {
            onChange(r.id);
          }}
          onKeyDown={(event) => {
            move(event, i);
          }}
        >
          {r.name}
        </button>
      ))}
    </div>
  );
}

function CardBody({
  card,
  tab,
  evidence,
  precision,
  thread,
  loaded,
  cleaned,
  columns,
  controls,
  unit,
  groups,
  panel,
  left,
  iv,
  fixInModel,
  useInstrument,
  instrumentsOff,
}: {
  card: AnyCardId;
  tab: Tab;
  evidence: Evidence;
  precision: Precision;
  thread: Thread;
  loaded: number;
  cleaned: number | null;
  columns: Columns;
  controls: ControlRow[];
  /** The declared panel's unit, a pooled OLS model's too. */
  unit: string | null;
  /** What the model's clustered SEs group its rows by. */
  groups: RowGroups;
  panel: PanelModel | null;
  left: LeftOut | null;
  iv: IvModel | null;
  fixInModel: () => void;
  /** Absent when the estimand's reading is an association. */
  useInstrument?: () => void;
  /** Model takes no instruments until Pooled OLS is chosen there (P2.2). */
  instrumentsOff: boolean;
}) {
  const saved = savedCard(thread.id, thread.cards, reasoningOf(card, tab) ?? tab);
  const { focus, outcome } = evidence;
  switch (card) {
    case 'mlr1':
      return <Mlr1 evidence={evidence} precision={precision} />;
    case 'mlr3':
      return <Mlr3 evidence={evidence} precision={precision} />;
    case 'mlr5':
      return <Mlr5 evidence={evidence} groups={groups} precision={precision} />;
    case 'fe3':
    case 're3':
      return <Mlr3 evidence={evidence} precision={precision} unit={unit ?? ''} varies={card === 'fe3'} />;
    case 'fe5':
    case 're5':
    case 'fe6':
      return <HandledBySes card={card} evidence={evidence} unit={unit ?? ''} groups={groups} />;
    case 'hausman':
      return panel && <Hausman evidence={evidence} panel={panel} left={left} precision={precision} />;
    case 'fe1':
    case 'iv1':
      return <UntestedShape saved={saved} evidence={evidence} precision={precision} transformed={card === 'fe1'} />;
    case 'iv3':
      return iv && <Relevance evidence={evidence} model={iv} precision={precision} />;
    case 'iv4':
      return iv && <Exclusion evidence={evidence} model={iv} each={savedInstruments(thread.id, thread.cards, iv).each} se={evidence.view?.seType ?? 'HC1'} precision={precision} />;
    case 'iv5':
      return <ErrorSpread evidence={evidence} groups={groups} />;
    case 'endogeneity':
      return iv && <Endogeneity evidence={evidence} model={iv} precision={precision} />;
    case 'fe7':
    case 'mlr6':
      return <Mlr6 evidence={evidence} precision={precision} />;
    case 'influence':
      return <Influence evidence={evidence} precision={precision} />;
    case 'mlr2':
    case 'fe2':
    case 'iv2':
      return <Selection saved={saved} unit={unit} outcome={outcome} view={evidence.view} loaded={loaded} cleaned={cleaned} columns={columns} fixInModel={fixInModel} />;
    case 'mlr4':
    case 'fe4':
    case 're4':
      return (
        <div role="tabpanel" id="check-tabpanel" aria-labelledby={`tab-${tab}`} className="stack check-tabpanel" key={tab}>
          <Unmatched saved={saved} />
          {(tab === 'mlr4-omitted' || tab === 'fe4-omitted') && <Omitted saved={saved} focus={focus} outcome={outcome} over={panel?.unit} onInstrument={tab === 'mlr4-omitted' ? useInstrument : undefined} instrumentsOff={instrumentsOff} />}
          {(tab === 'mlr4-measurement' || tab === 'fe4-measurement') && <Measurement saved={saved} estimand={thread.estimand} focus={focus} outcome={outcome} />}
          {tab === 'mlr4-proxy' && <Proxy saved={saved} focus={focus} outcome={outcome} columns={columns} />}
          {(tab === 'mlr4-bad' || tab === 'fe4-bad') && <BadControls saved={saved} focus={focus} outcome={outcome} controls={controls} />}
          {(tab === 'fe4-feedback' || tab === 'fe4-lagged' || tab === 're4-unit') && <StrictExogeneity saved={saved} id={tab} focus={focus} outcome={outcome} unit={unit ?? ''} />}
        </div>
      );
  }
}
