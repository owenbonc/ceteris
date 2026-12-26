// Check (5.6): the assumption cards as rows, each opening in the side peek, and the decision bar with the model's
// precision beside Lock and see result, the app's one reveal path from a step (rule 5). Nothing here reads a hidden
// number: the run's view carries none before the lock, and only actions.lock reveals.
import type { CleanBlock, Dataset, DiagnoseResult, LogEntry, Project, Run, RunView, TermRecipe, TestKind, Thread } from '@ceteris/contracts';
import { builtFrom, columnName, columnRecipes, datasetColumns, lastLock, readAs, variableName } from '@ceteris/project';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { flushSync } from 'react-dom';
import { actions, engine, plainMessage, useReadyRun, useSession, useSettings, useShownRun } from '../../../state';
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
import { useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, StatusLegend, StatusSymbol, type Status } from '../../../ui/status';
import { CardNote, DataChanged, RunName, decidingP, formats, mdeNames, mdeReading, pText, seName, useHidden, type MdeNames, type Precision } from '../shared';
import { asksWhySwitch, CARDS, cardStatus, cardWithoutNumbers, DIAGNOSTICS, firstLook, GROUPS, labelIfLocked, openCards, ORDER, REASONING, reasonedLine, verdictsOf, type CardId, type Diagnosed, type Failed, type ReasoningId, type Tests } from './cards';
import { controlRows, pairReason, type ControlRow } from './controls';
import { LockDialog, type OpenCard } from './LockDialog';
import { cardNotes, LIST_NOTES } from './notes';
import { BadControls, MarkReasoned, Measurement, Omitted, Proxy, Selection, Unmatched, savedCard, type Columns } from './Reasoning';
import { Influence, Mlr1, Mlr3, Mlr5, Mlr6, readings, sesOf, type Evidence } from './TestCards';
import './check.css';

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
function MdeRows({ precision, names, digits }: { precision: { mde: RunView['mde']; label: string }; names: MdeNames; digits: Precision }) {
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
  const [view, setView] = useState<RunView | null>(null);
  const [viewFailed, setViewFailed] = useState<Failed | null>(null);
  const [answers, setAnswers] = useState<Tests>({});
  const [diagnosed, setDiagnosed] = useState<Diagnosed>(null);
  const tests: Tests = viewFailed ? Object.fromEntries(DIAGNOSTICS.map((kind) => [kind, viewFailed])) : answers;
  const diagnose = viewFailed ?? diagnosed;
  const [cleaned, setCleaned] = useState<number | null>(null);
  const [open, setOpen] = useState<CardId | null>(null);
  const [tab, setTab] = useDraft<ReasoningId>(usePlaceKey(), 'mlr4-tab', 'mlr4-omitted');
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
          DIAGNOSTICS.map(async (kind) => {
            const test = await actions.runTest(run.id, { kind }).catch((error: unknown) => ({ state: 'failed' as const, message: plainMessage(error) }));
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
  const status = (card: CardId) => cardStatus(card, context);
  const locked = thread.lockedRunId === run.id;
  const columns = dataset.meta.columns.map((c) => ({ value: c.name, label: columnName(c.name, clean) }));
  const loaded = columnRecipes(dataset.meta.columns, clean);
  const binary = view?.binary ?? [];
  const evidence: Evidence = { view, tests, diagnose, focus, outcome, related: (a, b) => pairReason(a, b, recipes, loaded) };
  // A column the data show is built from the variable of interest is no control either (5.1).
  const built = useHidden(run, builtFrom(focus, recipes, datasetColumns(dataset, clean)), view);
  const controls = controlRows(
    run.spec.regressors.filter((r) => !built.has(r)),
    { columns: dataset.meta.columns, clean, recipes, loaded },
  );
  const reasoned = reasonedLine(thread.cards);

  function finding(card: CardId, precision: Precision): string {
    const f = formats(precision);
    const p = (kind: TestKind) => {
      const test = tests[kind];
      return test?.state === 'shown' && !('unavailable' in test) ? `p ${pText(f.p(decidingP(test)))}` : '';
    };
    const missing = cardWithoutNumbers(card, tests, diagnose);
    if (missing && status(card) !== 'violated') return missing.lead;
    switch (card) {
      case 'mlr1':
        return tests.reset ? `RESET ${p('reset')}` : '';
      case 'mlr3': {
        const highest = diagnose?.state === 'shown' && diagnose.vif.reduce((top, v) => (v.value > top ? v.value : top), 0);
        return highest ? `No exact combination · highest VIF ${f.stat(highest)}` : '';
      }
      case 'mlr2': {
        if (status('mlr2') === 'reasoned') return 'Reasoned through';
        if (!view) return '';
        const lost = Object.entries(view.rowsLost).filter(([, n]) => n > 0);
        return lost.length === 0 ? 'No rows lost to missing values' : `Rows lost to missing ${lost.map(([v]) => v).join(', ')}`;
      }
      case 'mlr4':
        return reasoned;
      case 'mlr5':
        if (status('mlr5') === 'violated') return ses === 'classical' ? 'Classical SEs assume equal spread' : `Handled by ${ses === 'hc3' ? 'HC3' : 'robust'} SEs`;
        return status('mlr5') === 'looks-fine' ? 'No evidence against equal spread' : '';
      case 'mlr6':
        if (view && ses && verdicts.jarqueBera) return `Not needed: ${{ robust: 'robust SEs, ', hc3: 'HC3 SEs, ', classical: '' }[ses]}${formatCount(view.n)} rows`;
        return status('mlr6') === 'looks-fine' ? `Jarque-Bera ${p('jarqueBera')}` : '';
      case 'influence': {
        if (diagnose?.state !== 'shown') return '';
        const n = diagnose.influential.rows.length;
        return n === 0 ? 'None above the cut-off' : `${String(n)} above the cut-off`;
      }
    }
  }

  const go = (step: number) => {
    if (open === null) return;
    setOpen(ORDER[(ORDER.indexOf(open) + step + ORDER.length) % ORDER.length] ?? open);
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

  const fixInModel = () => {
    actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'model' });
  };

  const stillOpen = openCards(context);
  const openList: OpenCard[] = stillOpen.map((card) => {
    const s = status(card) ?? 'not-checked';
    const missing = cardWithoutNumbers(card, tests, diagnose);
    return { id: card, name: CARDS[card].name, status: s, detail: card === 'mlr4' ? reasoned : (missing?.lead ?? (s === 'cant-test' ? 'no reasoning yet' : 'still checking')) };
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

  const focusCoef = view?.coefs.find((c) => c.term === focus);
  const precision = focusCoef && view && { label: focusCoef.hc3 ? 'HC3' : seName(view.seType), mde: view.mde };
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
              <StatusLegend />
              <InfoLink entry="status" />
            </div>
            {GROUPS.map((group) => (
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
                        {CARDS[card].name}
                        {CARDS[card].subtitle && <span className="check-sub">{CARDS[card].subtitle}</span>}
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
              {CARDS[open].name}
              {CARDS[open].subtitle && <span className="check-sub">{CARDS[open].subtitle}</span>}
              {status(open) && <InfoLink entry="status" />}
            </span>
          )
        }
        actions={
          <>
            {open && ['mlr1', 'mlr3', 'mlr5', 'mlr6', 'influence'].includes(open) && (
              <IconButton
                icon="expand"
                label={`Expand ${CARDS[open].name}`}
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
                {CARDS[open].fails && (
                  <>
                    <b>If it fails</b> · {open === 'mlr4' ? `the estimate on ${focus} is biased, and more data doesn't fix it` : CARDS[open].fails}
                  </>
                )}
              </span>
              {(open === 'mlr1' || open === 'mlr5') && <Button onClick={fixInModel}>Fix in Model</Button>}
              {open === 'mlr2' && <MarkReasoned saved={savedCard(thread.id, thread.cards, 'mlr2')} />}
              {open === 'mlr4' && <MarkReasoned saved={savedCard(thread.id, thread.cards, tab)} />}
              {open !== 'mlr2' && open !== 'mlr4' && (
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
            ref={open === 'mlr2' || open === 'mlr4' ? land : undefined}
            tabIndex={-1}
            className={cx('peek-wrap', explanations === 'detailed' && 'peek-cols')}
          >
            <div className="peek-main">
              {open === 'mlr4' && <Tabs value={tab} onChange={setTab} />}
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
                fixInModel={fixInModel}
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
                {cardNotes(open, tab, { focus, outcome }).map(([title, text]) => (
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
        className={cx('check-x', expanded === 'card' && open === 'mlr3' && 'check-x-wide')}
        open={expanded !== null}
        onOpenChange={(next) => {
          if (!next) setExpanded(null);
        }}
        title={expanded === 'list' ? 'Assumptions' : expanded === 'mde' ? 'Minimum detectable effect' : open ? CARDS[open].name : ''}
      >
        {expanded === 'list' && (
          <ul className="check-full pad">
            {ORDER.map((card) => (
              <li key={card}>
                <b>{CARDS[card].name}</b> <span className="tn"><Sentence text={finding(card, 'full')} names={Object.keys(view?.rowsLost ?? {})} /></span>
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
              fixInModel={fixInModel}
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

/** MLR.4's four reasoning cards as tabs: left and right move between them, as people expect of tabs. */
function Tabs({ value, onChange }: { value: ReasoningId; onChange: (tab: ReasoningId) => void }) {
  const move = (event: ReactKeyboardEvent, at: number) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = REASONING[(at + (event.key === 'ArrowRight' ? 1 : -1) + REASONING.length) % REASONING.length];
    if (!next) return;
    onChange(next.id);
    document.getElementById(`tab-${next.id}`)?.focus();
  };
  return (
    <div className="check-tabs" role="tablist" aria-label="Reasoning cards">
      {REASONING.map((r, i) => (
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
  fixInModel,
}: {
  card: CardId;
  tab: ReasoningId;
  evidence: Evidence;
  precision: Precision;
  thread: Thread;
  loaded: number;
  cleaned: number | null;
  columns: Columns;
  controls: ControlRow[];
  fixInModel: () => void;
}) {
  const selection = savedCard(thread.id, thread.cards, 'mlr2');
  const reasoning = savedCard(thread.id, thread.cards, tab);
  const { focus, outcome } = evidence;
  switch (card) {
    case 'mlr1':
      return <Mlr1 evidence={evidence} precision={precision} />;
    case 'mlr3':
      return <Mlr3 evidence={evidence} precision={precision} />;
    case 'mlr5':
      return <Mlr5 evidence={evidence} precision={precision} />;
    case 'mlr6':
      return <Mlr6 evidence={evidence} precision={precision} />;
    case 'influence':
      return <Influence evidence={evidence} precision={precision} />;
    case 'mlr2':
      return <Selection saved={selection} view={evidence.view} loaded={loaded} cleaned={cleaned} columns={columns} fixInModel={fixInModel} />;
    case 'mlr4':
      return (
        <div role="tabpanel" id="check-tabpanel" aria-labelledby={`tab-${tab}`} className="stack check-tabpanel" key={tab}>
          <Unmatched saved={reasoning} />
          {tab === 'mlr4-omitted' && <Omitted saved={reasoning} focus={focus} outcome={outcome} />}
          {tab === 'mlr4-measurement' && <Measurement saved={reasoning} estimand={thread.estimand} focus={focus} outcome={outcome} />}
          {tab === 'mlr4-proxy' && <Proxy saved={reasoning} focus={focus} outcome={outcome} columns={columns} />}
          {tab === 'mlr4-bad' && <BadControls saved={reasoning} cards={thread.cards} focus={focus} outcome={outcome} controls={controls} />}
        </div>
      );
  }
}
