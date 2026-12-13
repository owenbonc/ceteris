// Check (5.6): the assumption cards as rows, each opening in the side peek, and the decision bar with the model's
// precision beside Lock and see result, the app's one reveal path from a step (rule 5). Nothing here reads a hidden
// number: the run's view carries none before the lock, and only actions.lock reveals.
import type { Dataset, DiagnoseResult, Project, Run, RunView, TermRecipe, TestKind, Thread } from '@ceteris/contracts';
import { columnName, termNames, variableName } from '@ceteris/project';
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { actions, engine, useSession, useSettings } from '../../../state';
import { Button, IconButton, Tip } from '../../../ui/buttons';
import { Card, DecisionBar, EmptyState, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { formatFull, formatP, formatValue } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { ExpandView, SidePeek } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import { STATUS, StatusLegend, StatusSymbol, type Status } from '../../../ui/status';
import { asksWhySwitch, CARDS, cardStatus, currentRun, DIAGNOSTICS, GROUPS, openCards, ORDER, REASONING, reasonedStatus, rejects, type CardId, type ReasoningId, type Verdicts } from './cards';
import { LockDialog, type OpenCard } from './LockDialog';
import { cardNotes, LIST_NOTES } from './notes';
import { BadControls, MarkReasoned, Measurement, Omitted, Proxy, Selection, savedCard } from './Reasoning';
import { flagged, Influence, Mlr1, Mlr3, Mlr5, Mlr6, seLabel, type Evidence, type Precision, type Tests } from './TestCards';
import './check.css';

export function Check({ threadId }: { threadId: string }) {
  const session = useSession();
  const thread = session?.project.threads.find((t) => t.id === threadId);
  const dataset = session?.project.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame with its thread gone: draw nothing.
  if (!session || !thread || !dataset) return null;
  const run = currentRun(session.project, thread);
  if (!run)
    return (
      <StepBody>
        <EmptyState
          icon="eqn"
          title="Estimate a model first"
          action={
            <Button
              onClick={() => {
                actions.navigate({ screen: 'estimand', threadId, step: 'model' });
              }}
            >
              Go to Model
            </Button>
          }
        />
      </StepBody>
    );
  return <CheckStep key={run.id} project={session.project} thread={thread} dataset={dataset} run={run} />;
}

/** Terms built from the variable of interest, the variable itself included, through the run's recipes. */
function builtOn(focus: string, recipes: TermRecipe[]): Set<string> {
  const built = new Set([focus]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const recipe of recipes)
      if (recipe.inputs.some((input) => built.has(input)))
        for (const name of termNames(recipe))
          if (!built.has(name)) {
            built.add(name);
            grew = true;
          }
  }
  return built;
}

const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function CheckStep({ project, thread, dataset, run }: { project: Project; thread: Thread; dataset: Dataset; run: Run }) {
  const clean = project.pipelines[run.pipelineHash] ?? dataset.clean;
  const recipes = project.recipes[run.recipeHash] ?? dataset.terms;
  const focus = (thread.estimand.focus && variableName(thread.estimand.focus, clean, recipes)) ?? run.spec.regressors[0] ?? '';
  const outcome = run.spec.outcome;
  const [view, setView] = useState<RunView | null>(null);
  const [tests, setTests] = useState<Tests>({});
  const [diagnose, setDiagnose] = useState<DiagnoseResult | null>(null);
  const [cleaned, setCleaned] = useState<number | null>(null);
  const [open, setOpen] = useState<CardId | null>(null);
  const [tab, setTab] = useDraft<ReasoningId>(usePlaceKey(), 'mlr4-tab', 'mlr4-omitted');
  const [expanded, setExpanded] = useState<'list' | 'card' | 'mde' | null>(null);
  const [locking, setLocking] = useState(false);
  const [busy, setBusy] = useState(false);
  const rows = useRef(new Map<CardId, HTMLButtonElement>());
  const back = useRef<HTMLElement | null>(null);
  const done = useRef<HTMLButtonElement>(null);
  const { explanations } = useSettings();

  useEffect(() => {
    let live = true;
    const key = { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash };
    // The view first, so the bridge holds the run before the tests ask for it.
    void actions
      .runView(run.id)
      .then(async (next) => {
        if (!live) return;
        setView(next);
        await Promise.all(
          DIAGNOSTICS.map(async (kind) => {
            const test = await actions.runTest(run.id, { kind } as { kind: Exclude<TestKind, 'joint' | 'linear' | 'restrictions' | 'nested'> });
            if (live) setTests((done) => ({ ...done, [kind]: test }));
          }),
        );
      })
      .catch(actions.fail);
    engine.request('diagnose', { key, spec: run.spec }).then((next) => {
      if (live) setDiagnose(next);
    }, actions.fail);
    engine.request('applyPipeline', { dataset: dataset.meta.hash, clean, terms: recipes }).then((next) => {
      if (live) setCleaned(next.meta.rows);
    }, actions.fail);
    return () => {
      live = false;
    };
    // A run's spec and snapshots never change; the step remounts for another run.
  }, []);

  const verdicts: Verdicts = {};
  for (const kind of DIAGNOSTICS) {
    const test = tests[kind];
    const verdict = test ? rejects(test) : null;
    if (verdict !== null) verdicts[kind] = verdict;
  }
  const context = { cards: thread.cards, verdicts, estimated: view !== null };
  const status = (card: CardId) => cardStatus(card, context);
  const evidence: Evidence = { view, tests, diagnose, focus, outcome };
  const locked = thread.lockedRunId === run.id;
  const columns = dataset.meta.columns.map((c) => columnName(c.name, clean));
  const built = builtOn(focus, recipes);
  const controls = run.spec.regressors.filter((r) => !built.has(r));
  const robust = view !== null && (view.seType !== 'classical' || view.coefs.some((c) => c.hc3 !== undefined));
  const reasonedCount = REASONING.filter((r) => reasonedStatus(thread.cards, r.id) === 'reasoned').length;

  function finding(card: CardId, precision: Precision): string {
    const f = precision === 'full' ? { value: formatFull, p: formatFull } : { value: formatValue, p: formatP };
    const p = (kind: TestKind) => {
      const test = tests[kind];
      if (test?.state !== 'shown') return '';
      const shown = f.p(test.hc3?.p ?? test.p);
      // "p < 0.0001" reads as it is; any other value takes an equals sign.
      return shown.startsWith('<') ? `p ${shown}` : `p = ${shown}`;
    };
    switch (card) {
      case 'mlr1':
        return tests.reset ? `RESET ${p('reset')}` : '';
      case 'mlr3': {
        const highest = diagnose?.vif.reduce((top, v) => (v.value > top ? v.value : top), 0);
        return highest ? `Highest VIF ${f.value(highest)}` : '';
      }
      case 'mlr2': {
        if (status('mlr2') === 'reasoned') return 'Reasoned through';
        const lost = Object.entries(view?.rowsLost ?? {}).filter(([, n]) => n > 0);
        return lost.length === 0 ? 'No rows lost to missing values' : `Rows lost to missing ${lost.map(([v]) => v).join(', ')}`;
      }
      case 'mlr4':
        return `${String(reasonedCount)} of ${String(REASONING.length)} reasoned`;
      case 'mlr5':
        if (status('mlr5') === 'violated') return robust ? 'Handled by robust SEs' : 'Classical SEs assume equal spread';
        return status('mlr5') === 'looks-fine' ? 'No evidence against equal spread' : '';
      case 'mlr6':
        if (status('mlr6') === 'violated') return robust ? 'Not needed: robust SEs' : 'Matters for classical SEs in small samples';
        return status('mlr6') === 'looks-fine' ? `Jarque-Bera ${p('jarqueBera')}` : '';
      case 'influence': {
        if (!diagnose) return '';
        const n = flagged(diagnose).length;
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
    if (open !== null && popup && !popup.contains(document.activeElement)) done.current?.focus();
  }, [open]);

  // Up and down move between cards without closing, unless a control that uses those keys has focus.
  useEffect(() => {
    if (open === null) return;
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'ArrowUp' && event.key !== 'ArrowDown') || event.altKey || event.metaKey || event.ctrlKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest('input, textarea, select, [role="radio"], [role="listbox"], [role="option"], [role="menu"], [role="menuitem"], [role="combobox"]')) return;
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

  const open_ = openCards(context);
  const openList: OpenCard[] = open_.map((card) => {
    const s = status(card) ?? 'not-checked';
    return {
      id: card,
      name: CARDS[card].name,
      status: s,
      detail: card === 'mlr4' ? `${String(reasonedCount)} of ${String(REASONING.length)} reasoned` : s === 'cant-test' ? 'no reasoning yet' : 'not checked yet',
    };
  });
  const whySwitch = asksWhySwitch(project, thread, run.id);
  const firstLock = thread.lockLog.every((entry) => entry.runId === null);

  const lock = (reason?: string) => {
    setBusy(true);
    actions
      .lock(thread.id, run.id, open_, reason)
      .then(() => {
        actions.navigate({ screen: 'estimand', threadId: thread.id, step: 'result' });
      })
      .catch(actions.fail)
      .finally(() => {
        setBusy(false);
      });
  };

  const focusCoef = view?.coefs.find((c) => c.term === focus);
  const precision = focusCoef && view && { se: focusCoef.hc3?.se ?? focusCoef.se, label: focusCoef.hc3 ? 'HC3' : seLabel(view), mde: view.mde };
  const lockedAt = thread.lockLog.findLast((entry) => entry.runId === run.id)?.at;

  return (
    <>
      <div className="check-row">
        <StepBody>
          <Card
            title="Assumptions"
            className="check-list"
            onExpand={() => {
              setExpanded('list');
            }}
          >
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
                        <span className={`status status-${s}`} role="img" aria-label={STATUS[s].label}>
                          <Icon name={STATUS[s].icon} />
                        </span>
                      ) : (
                        <span className="status" aria-hidden="true">
                          <Icon name="pin" />
                        </span>
                      )}
                      <span className="check-name">{CARDS[card].name}</span>
                      <span className="check-found tn">{found || (view ? '' : <Skeleton width={120} />)}</span>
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
                  <Icon name="lock" small /> Locked {time(lockedAt)}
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
                <span className="tn">
                  Smallest effect this model could detect <b>{formatValue(precision.mde)}</b> in {outcome} per unit of {focus} · SE of {focus} <b>{formatValue(precision.se)}</b> ({precision.label})
                </span>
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
              <Skeleton width={420} />
            )
          }
        >
          <Button onClick={fixInModel}>Fix in Model</Button>
          <InfoLink entry="lockrule" />
          <Button
            variant="primary"
            icon="lock"
            aria-haspopup="dialog"
            disabled={busy}
            onClick={() => {
              if (open_.length === 0 && !whySwitch) lock();
              else setLocking(true);
            }}
          >
            Lock and see result
          </Button>
        </DecisionBar>
      )}

      <SidePeek
        open={open !== null}
        onOpenChange={(next) => {
          if (!next) setOpen(null);
        }}
        initialFocus={done}
        finalFocus={back}
        title={
          open && (
            <span className="peek-name">
              {status(open) ? <StatusSymbol status={status(open) as Status} /> : <Icon name="pin" />}
              {CARDS[open].name}
              {status(open) && <InfoLink entry="status" />}
            </span>
          )
        }
        actions={
          <>
            {open && ['mlr1', 'mlr3', 'mlr5', 'mlr6', 'influence'].includes(open) && (
              <IconButton
                icon="expand"
                label="Expand"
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
              <Button
                ref={done}
                variant="primary"
                onClick={() => {
                  setOpen(null);
                }}
              >
                Done
              </Button>
            </>
          )
        }
      >
        {open && (
          <div className={explanations === 'detailed' ? 'peek-cols' : undefined}>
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
        open={expanded !== null}
        onOpenChange={(next) => {
          if (!next) setExpanded(null);
        }}
        title={expanded === 'list' ? 'Assumptions' : expanded === 'mde' ? 'Minimum detectable effect' : open ? CARDS[open].name : ''}
      >
        {expanded === 'list' && (
          <ul className="check-full">
            {ORDER.map((card) => (
              <li key={card}>
                <b>{CARDS[card].name}</b> <span className="tn">{finding(card, 'full')}</span>
              </li>
            ))}
          </ul>
        )}
        {expanded === 'mde' && precision && (
          <p className="tn">
            Smallest effect this model could detect <b>{formatFull(precision.mde)}</b> in {outcome} per unit of {focus} · SE of {focus} <b>{formatFull(precision.se)}</b> ({precision.label})
          </p>
        )}
        {expanded === 'card' && open && (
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
        )}
      </ExpandView>

      <LockDialog open={locking} onOpenChange={setLocking} cards={openList} whySwitch={whySwitch} firstLock={firstLock} onLock={lock} />
    </>
  );
}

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
  columns: string[];
  controls: string[];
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
          {tab === 'mlr4-omitted' && <Omitted saved={reasoning} focus={focus} outcome={outcome} />}
          {tab === 'mlr4-measurement' && <Measurement saved={reasoning} focus={focus} outcome={outcome} />}
          {tab === 'mlr4-proxy' && <Proxy saved={reasoning} focus={focus} outcome={outcome} columns={columns} />}
          {tab === 'mlr4-bad' && <BadControls saved={reasoning} focus={focus} outcome={outcome} controls={controls} />}
        </div>
      );
  }
}
