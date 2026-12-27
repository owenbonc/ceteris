// Check (5.6): the assumption cards as rows, each opening in the side peek, and the decision bar with the model's
// precision beside Lock and see result, the app's one reveal path from a step (rule 5). Nothing here reads a hidden
// number: the run's view carries none before the lock, and only actions.lock reveals.
import type { CleanBlock, Dataset, LogEntry, Project, Run, RunView, TermRecipe, Thread } from '@ceteris/contracts';
import { builtFrom, columnName, columnRecipes, datasetColumns, frameOf, lastLock, panelNow, variableName } from '@ceteris/project';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { actions, useReadyRun, useSession, useSettings, useShownRun } from '../../../state';
import { Button, cx, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, EmptyState, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { clock } from '../../../ui/format';
import { attempt } from '../../../ui/failure';
import { focusPart } from '../../../ui/focus';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Sentence, isolated } from '../../../ui/name';
import { ExpandView, SidePeek } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, StatusLegend, StatusSymbol } from '../../../ui/status';
import { useInstrumentsLink } from '../model/instruments';
import { periodSet } from '../model/panel';
import { CardNote, DataChanged, RunName, formats, mdeNames, mdeReading, seName, useHidden, type MdeNames, type Precision } from '../shared';
import { asksWhySwitch, CARDS, firstLook, labelIfLocked, type CardId } from './cards';
import { ivModel } from './answers';
import { cardsIn, openIn, type CardContext, type Shown, type Tab } from './checklist';
import { controlRows, pairReason } from './controls';
import { ivChecklist } from './iv';
import { LockDialog, type OpenCard } from './LockDialog';
import { LIST_NOTES } from './notes';
import { olsChecklist } from './ols';
import { panelChecklist } from './panel';
import { useLeftOut, type PanelModel } from './PanelCards';
import { MarkReasoned, Unmatched } from './Reasoning';
import { readings } from './TestCards';
import { useAnswers } from './useAnswers';
import './check.css';

/** A card's words: why it has no numbers, unless what did answer found it violated all the same. */
const found = ({ missing, status, finding }: Shown, precision: Precision) => (missing && status !== 'violated' ? missing.lead : finding(precision));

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
  const { view, viewFailed, tests, diagnose, cleaned } = useAnswers(run, dataset, clean, recipes, thread.smallSample);
  const [open, setOpen] = useState<CardId | null>(null);
  const [expanded, setExpanded] = useState<'list' | 'card' | 'mde' | null>(null);
  const [locking, setLocking] = useState(false);
  const [busy, setBusy] = useState(false);
  // A second press can land before React re-renders, when `busy` still reads false (rules 2 and 5: one lock, one look).
  const inFlight = useRef(false);
  const rows = useRef(new Map<CardId, HTMLButtonElement>());
  const back = useRef<HTMLElement | null>(null);
  // Where focus lands in the peek: Done on a testable card; on a reasoning card, which has no Done, the card's content,
  // never the mark (a stray Enter would press it) nor the title's status (its tooltip would take the first Escape).
  const landing = useRef<HTMLElement | null>(null);
  const land = (node: HTMLElement | null) => {
    landing.current = node;
  };
  const { explanations } = useSettings();

  const locked = thread.lockedRunId === run.id;
  const columns = dataset.meta.columns.map((c) => ({ value: c.name, label: columnName(c.name, clean) }));
  const loaded = columnRecipes(snapshot.meta.columns, clean);
  const binary = view?.binary ?? [];
  // A column the data show is built from the variable of interest is no control either (5.1).
  const built = useHidden(run, builtFrom(focus, recipes, datasetColumns(dataset, clean)), view);
  const controls = controlRows(
    run.spec.regressors.filter((r) => !built.has(r)),
    { columns: dataset.meta.columns, clean, recipes, loaded },
  );
  const left = useLeftOut(run.spec, { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash }, panel, tests, new Set(periodSet(snapshot, [], panel?.time)?.dummies.map((d) => d.name)));

  const instruments = useInstrumentsLink(project, thread, run);
  const fixInModel = () => {
    actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'model' });
  };

  const at: CardContext = {
    run,
    thread,
    evidence: { view, viewFailed, tests, diagnose, focus, outcome, related: (a, b) => pairReason(a, b, recipes, loaded) },
    unit,
    loaded: dataset.meta.rows,
    cleaned,
    columns,
    controls,
    fixInModel,
  };
  const checklist = panel ? panelChecklist({ ...at, panel, left }) : iv ? ivChecklist({ ...at, iv }) : olsChecklist({ ...at, instrument: thread.estimand.reading === 'causal' ? instruments : undefined });
  const cards = cardsIn(checklist);
  const card = cards.find(({ id }) => id === open) ?? null;
  const tabs = cards.flatMap((c) => c.tabs ?? []);
  // The tab left open is kept for each family apart: its first tab's id names it.
  const firstTab = tabs[0]?.id ?? '';
  const [lastTab, setTab] = useDraft<string>(usePlaceKey(), `tab ${firstTab}`, firstTab);
  // Random effects' last tab isn't one of fixed effects'.
  const tab = card?.tabs && (tabs.find(({ id }) => id === lastTab) ?? tabs[0]);

  const go = (step: number) => {
    if (open === null) return;
    const now = cards.findIndex(({ id }) => id === open);
    setOpen(cards[(now + step + cards.length) % cards.length]?.id ?? open);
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

  const stillOpen = openIn(checklist);
  const openList: OpenCard[] = stillOpen.map(({ id, status, missing, detail }) => ({
    id,
    name: CARDS[id].name,
    status: status ?? 'not-checked',
    detail: (missing?.lead ?? detail) || (status === 'cant-test' ? 'no reasoning yet' : 'still checking'),
  }));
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
      await actions.lock(thread.id, run.id, stillOpen.map(({ id }) => id), reason);
      return true;
    } catch (error) {
      actions.fail(error);
      return false;
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  };

  const mark = tab?.saved ?? card?.mark;
  const heading = card && CARDS[card.id];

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
            {checklist.map((group) => (
              <section key={group.name} className="check-group" aria-labelledby={`check-${group.name}`}>
                <h4 className="check-group-name" id={`check-${group.name}`}>
                  {group.name}
                </h4>
                {group.cards.map((shown) => {
                  const { id, status } = shown;
                  const { name, subtitle } = CARDS[id];
                  const said = found(shown, 'display');
                  return (
                    <button
                      key={id}
                      type="button"
                      className="check-item"
                      aria-haspopup="dialog"
                      ref={(node) => {
                        if (node) rows.current.set(id, node);
                        else rows.current.delete(id);
                      }}
                      onClick={() => {
                        setOpen(id);
                      }}
                    >
                      {status ? (
                        <Tip label={STATUS[status].label}>
                          <span className={`status status-${status}`} role="img" aria-label={STATUS[status].label}>
                            <Icon name={STATUS[status].icon} />
                          </span>
                        </Tip>
                      ) : (
                        <span className="status" aria-hidden="true">
                          <Icon name="pin" />
                        </span>
                      )}
                      <span className="check-name">
                        {name}
                        {subtitle && <span className="check-sub">{subtitle}</span>}
                      </span>
                      <span className="check-found tn">{said ? <Sentence text={said} names={Object.keys(view?.rowsLost ?? {})} /> : (view ?? viewFailed ? '' : <Skeleton width={120} />)}</span>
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
          card &&
          heading && (
            <span className="peek-name">
              {card.status ? <StatusSymbol status={card.status} /> : <Icon name="pin" />}
              {heading.name}
              {heading.subtitle && <span className="check-sub">{heading.subtitle}</span>}
              {card.status && <InfoLink entry="status" />}
            </span>
          )
        }
        actions={
          <>
            {card?.expands && (
              <IconButton
                icon="expand"
                label={`Expand ${heading?.name ?? ''}`}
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
          card && (
            <>
              <span className="small check-fails">
                {card.fails && (
                  <>
                    <b>If it fails</b> · {card.fails}
                  </>
                )}
              </span>
              {card.fixable && <Button onClick={fixInModel}>Fix in Model</Button>}
              {mark ? (
                <MarkReasoned saved={mark} />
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
        {card && (
          <div
            ref={mark ? land : undefined}
            tabIndex={-1}
            className={cx('peek-wrap', explanations === 'detailed' && 'peek-cols')}
          >
            <div className="peek-main">
              {tab ? (
                <>
                  <Tabs tabs={tabs} value={tab.id} onChange={setTab} />
                  <div role="tabpanel" id="check-tabpanel" aria-labelledby={`tab-${tab.id}`} className="stack check-tabpanel" key={tab.id}>
                    <Unmatched saved={tab.saved} />
                    {tab.body}
                  </div>
                </>
              ) : (
                card.body?.('display')
              )}
            </div>
            {explanations === 'detailed' && (
              <aside className="peek-notes" aria-label="Notes">
                <h2 className="margin-head">
                  <Icon name="book" small />
                  In detail
                </h2>
                {readings(card.id, tests).map((text) => (
                  <Teach key={text}>{text}</Teach>
                ))}
                {(tab?.notes ?? card.notes ?? []).map(([title, text]) => (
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
        className={cx('check-x', expanded === 'card' && card?.expands === 'wide' && 'check-x-wide')}
        open={expanded !== null}
        onOpenChange={(next) => {
          if (!next) setExpanded(null);
        }}
        title={expanded === 'list' ? 'Assumptions' : expanded === 'mde' ? 'Minimum detectable effect' : (heading?.name ?? '')}
      >
        {expanded === 'list' && (
          <ul className="check-full pad">
            {cards.map((shown) => (
              <li key={shown.id}>
                <b>{CARDS[shown.id].name}</b> <span className="tn"><Sentence text={found(shown, 'full')} names={Object.keys(view?.rowsLost ?? {})} /></span>
              </li>
            ))}
          </ul>
        )}
        {expanded === 'mde' && (
          <div className="pad check-mde-full">
            {precision ? <MdeRows precision={precision} names={mdeNames(run.spec, focus, recipes, loaded, binary, view.gap)} digits="full" /> : (viewFailed?.message ?? <Skeleton width={420} />)}
          </div>
        )}
        {expanded === 'card' && card?.body && <div className="pad stack check-x-body">{card.body('full')}</div>}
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
function Tabs({ tabs, value, onChange }: { tabs: Tab[]; value: string; onChange: (tab: string) => void }) {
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
