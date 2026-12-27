// Model (5.5): build the equation from the tray, estimate it, and test what belongs in it. Results come only as masked
// views (rule 5): before the look the variable of interest and its built terms show only their standard errors, and R² and
// F are not in the page.
import type { Estimator, ModelSpec, Run, VariableRef } from '@ceteris/contracts';
import { builtFrom, columnName, columnRecipes, datasetColumns, draftOf, estimatorName, frameOf, lastLock, sameRef, sameValue, unitOf, variableName, type ModelDraft } from '@ceteris/project';
import { useEffect, useState, type ReactNode } from 'react';
import { actions, useSession } from '../../../state';
import { Button, IconButton } from '../../../ui/buttons';
import { Card, DecisionBar, Skeleton, StepBody } from '../../../ui/card';
import { useHintDone } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { clock } from '../../../ui/format';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Sentence } from '../../../ui/name';
import { ExpandView } from '../../../ui/overlays';
import { useDraft } from '../../../ui/place';
import { Compare } from '../../../shell/history/Compare';
import { History } from '../../../shell/history/History';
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
  RunName,
  SeChip,
  TestBuilder,
  TestList,
  helperRequests,
  isRestrictionTest,
  levelOf,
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
  type HelperItem,
} from '../shared';
import { pooled } from './draft';
import { EquationCard } from './EquationCard';
import { ModelMargin } from './ModelMargin';
import { InstrumentsFor } from './notices';
import { usePanelFacts } from './panel';
import { TermBuilder, VariableDetails, useVariableDetails } from './terms';
import { unitGone, useEstimate } from './useEstimate';
import { useInstruments } from './useInstruments';
import { useModelDraft, type StepProps } from './useModelDraft';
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

function ModelStep(props: StepProps) {
  const step = useModelDraft(props);
  const { key, project, thread, dataset, outcome, focus, focusTerms, runs, run, runNow, locked, draft, at, line, terms, iv, next, estimator, panel, busy, unchosen, nowChosen, since, stale, said } = step;
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const [helpers, setHelpers] = useState<HelperItem[]>([]);
  const [builder, setBuilder] = useState<Ask | null>(null);
  const [building, setBuilding] = useState(false);
  const [expanded, setExpanded] = useState<'results' | 'tests' | null>(null);
  const details = useVariableDetails();
  const built = useHintDone('model-build');
  // The run's results, tests and helpers name its variables as its own frame does, so they are matched by those names.
  const frame = run && frameOf(project, dataset, run);
  const runFocus = (run && focusIn(project, thread, dataset, run)) ?? focus;
  const levelName = (name: string) => (frame ? levelOf(name, frame.terms, columnRecipes(frame.meta.columns, frame.clean)) : name);
  const { view: shown, failed: unread, retry: readAgain, take } = useRunView(run);
  const runFocusTerms = useHidden(run, frame ? builtFrom(runFocus, frame.terms, datasetColumns(dataset, frame.clean)) : focusTerms, shown);
  const [tests, runTest] = useRunTests(run);
  const instruments = useInstruments(step);
  const { judging } = instruments;
  const estimating = useEstimate(step, { shown, take });
  const { estimate, changeSe, changeEstimator, warnings, compared, setCompared, estimateButton, estimatorChip, seChip, resultsCard } = estimating;
  const { periods, focusNeverChanges } = usePanelFacts(dataset, focus);
  const lineHasRecipeOf = (variable: VariableRef) => line.some((ref) => ('term' in ref && 'term' in variable ? ref.term === variable.term : sameRef(ref, variable)));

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
  const chipFor = (shown: Estimator['kind'] | null, onPanel: boolean) =>
    panel && (
      <EstimatorChip
        ref={estimatorChip}
        shown={shown && estimatorName(shown, onPanel)}
        chosen={estimator?.kind ?? null}
        unit={panel.unit}
        neverChanges={focusNeverChanges ? focus : null}
        endogenous={estimator?.kind === '2sls' ? estimator.endogenous : null}
        busy={busy}
        onChange={(kind) => void changeEstimator(kind)}
      />
    );

  const gone = runNow && unitGone(runNow, panel);
  const seOff = runNow && (unchosen ? askedUnderNone(runNow) : gone === null ? null : `Off: ${gone} is no longer the panel’s unit. Estimate the equation again first.`);

  // Which it will be, beside Estimate; a panel's chip says 2SLS itself.
  const willBe = iv && (iv.instruments.length === 0 ? `${panel ? 'Pooled OLS' : 'OLS'} until the row holds an instrument` : !panel && '2SLS');
  const estimateAction = (
    <>
      {willBe && <span className="small muted">{willBe}</span>}
      {/* Keyed, or React would turn it, still focused, into the Next: Check that takes its place. */}
      <Button key="estimate" ref={estimateButton} variant="primary" icon="play" aria-disabled={busy || judging.length > 0} onClick={judging.length > 0 ? undefined : () => void estimate(next, draft.grows.changes)}>
        {busy ? 'Estimating…' : 'Estimate'}
      </Button>
    </>
  );

  const detailsName = details.shown && variableName(details.shown.variable, dataset.clean, dataset.terms);

  let notice: ReactNode = null;
  if (run && since && stale)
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
      <SeChip ref={seChip} value={draftOf(runNow).se} columns={clusterColumns} estimator={runNow.estimator} off={seOff} busy={busy} onChange={(to) => void changeSe(to)} />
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
          columns={[{ run, view: shown, focus: runFocus }]}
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
          <TestList tests={shownTests} run={run} binary={binary} />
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
        <StepBody className={run ? 'model-body model-est' : 'model-body'}>
          <EquationCard
            step={step}
            instruments={instruments}
            estimating={estimating}
            periods={periods}
            details={details}
            onBuild={() => {
              setBuilding(true);
            }}
          >
            {!run && (
              <div className="eq-act">
                {chipFor(estimator?.kind ?? null, true)}
                {estimator !== null && estimateAction}
              </div>
            )}
          </EquationCard>
          {run && (
            <div
              ref={testsUnderWideTable}
              className={estimating.entering ? 'model-results model-enter' : 'model-results'}
              onAnimationEnd={() => {
                estimating.setEntering(false);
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
                <History threadId={thread.id} current={run.id} reopened={estimating.reopened === run.id} compared={compared} onCompare={setCompared} onStart={estimating.restart} />
                {shown && run.spec.estimator.kind === '2sls' && (
                  <FirstStageCard run={shown} endogenous={run.spec.estimator.endogenous} instruments={run.spec.estimator.instruments} classical={classical} brief />
                )}
                {testsCard}
              </div>
            </div>
          )}
        </StepBody>
        <ModelMargin step={step} shown={shown} />
      </div>
      {run && (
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
                !pooled(draft, at)
                  ? 'Choose Pooled OLS as the estimator first. Instruments with fixed or random effects come later.'
                  : iv
                    ? `${iv.endogenous} has the instruments, and only one regressor can.`
                    : null
              }
              onUse={() => {
                details.close();
                instruments.openRow(detailsName);
              }}
              onStop={() => {
                details.close();
                instruments.stopRow();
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
          <ResultsTable columns={[{ run, view: shown, focus: runFocus }]} classical={classical} precision="full" footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} gap={shown.gap} level={levelName} precision="full" />} />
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
          <TestList tests={shownTests} run={run} binary={binary} precision="full" />
        </ExpandView>
      )}
    </>
  );
}

/** "+ nonwhite; without tenure; estimator: 2SLS; + instruments: motheduc": how the next model differs from the run shown, its SE type too, unless the estimator changed. nowChosen: its estimator is a choice the run didn't make. */
function describeChange({ regressors, estimator, se }: ModelDraft, before: ModelSpec, onPanel: boolean, nowChosen: boolean): { what: 'Equation' | 'Estimator' | 'SE type'; how: string } {
  const kind = estimator?.kind ?? null;
  const then = before.estimator;
  const [now, was] = [estimator?.kind === '2sls' ? estimator : null, then.kind === '2sls' ? then : null];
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
  if (kind && !other && !sameValue(se, draftOf(before).se)) {
    if (parts.length === 0) return { what: 'SE type', how: seChoiceLabel(se) };
    parts.push(`SE: ${seChoiceLabel(se)}`);
  }
  return other && parts.length === 1 ? { what: 'Estimator', how: other } : { what: 'Equation', how: parts.join('; ') };
}
