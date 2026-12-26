// Result (5.7): the locked model's full result in one view. Its reading first (the size, then the significance, borderline
// when the model's SEs and HC3 disagree), the expected sign beside the found one, the hypothesis tests about the estimand, then the
// full table. Only the locked run is shown, and only what its masked view carries (rule 5), with Check's line when the
// data changed since it.
import type { Dataset, LogEntry, Project, Run, RunView, TestRequest, Thread } from '@ceteris/contracts';
import { builtFrom, columnRecipes, datasetColumns, estimatorName, frameOf, groupedBy, modelLabel, panelNow, unitOf } from '@ceteris/project';
import { useEffect, useState } from 'react';
import { actions, plainMessage, useSession } from '../../../state';
import { Button, IconButton } from '../../../ui/buttons';
import { Card, Chip, Skeleton, StepBody } from '../../../ui/card';
import { Margin, Teach } from '../../../ui/explain';
import { attempt } from '../../../ui/failure';
import { InfoLink } from '../../../ui/help';
import { Icon } from '../../../ui/icons';
import { Sentence, isRightToLeft, isolated, shortened, wordsWith } from '../../../ui/name';
import { ExpandView } from '../../../ui/overlays';
import { useDraft, usePlaceKey } from '../../../ui/place';
import {
  ASKS,
  CoefTable,
  DataChanged,
  Division,
  FirstStageCard,
  Helpers,
  ReducedFormCard,
  ResultsTable,
  TestBuilder,
  TestList,
  Weak,
  atDummyValues,
  conclusionOf,
  formats,
  estimatorLabel,
  helperRequests,
  isRestrictionTest,
  levelOf,
  readsOf,
  rescaleHint,
  seName,
  termsOf,
  testsUnderWideTable,
  useHidden,
  useRunTests,
  whereOf,
  type Ask,
  type HelperItem,
  type Precision,
  type Read,
  type ShownCoef,
  type TestOf,
  equationLine,
  fewClusters,
  type RowGroups,
} from '../shared';
import '../model/model.css';
import { LockedBar, NoLockedModel, focusIn, seOf } from './locked';
import { foundSign, percentTooLarge, signWord, significanceOf, sizeOf } from './reading';

export function Result({ threadId }: { threadId: string }) {
  const session = useSession();
  const project = session?.project;
  const thread = project?.threads.find((t) => t.id === threadId);
  const dataset = project?.datasets.find((d) => d.meta.hash === thread?.dataset);
  // During a step transition the old route draws for a frame against the new state: draw nothing then.
  if (!session || !project || !thread || !dataset) return null;
  const locked = project.runs.find((r) => r.id === thread.lockedRunId);
  if (!locked) return <NoLockedModel threadId={thread.id} />;
  const focus = focusIn(project, thread, dataset, locked);
  if (!focus) return null;
  const label = modelLabel(session.log, thread.id);
  return (
    <ResultStep
      key={`${locked.id}:${String(thread.smallSample)}`}
      project={project}
      log={session.log}
      thread={thread}
      dataset={dataset}
      locked={locked}
      focus={focus}
      label={label && (label.kind === 'pre-specified' ? 'Pre-specified' : `Chosen after looking at ${String(label.looked)} of ${String(label.of)} models`)}
    />
  );
}

type Props = {
  project: Project;
  log: LogEntry[];
  thread: Thread;
  dataset: Dataset;
  locked: Run;
  focus: string;
  label: string | null;
};

/** What the engine's helpers answered for the view as it was then; failed: why it gave no size of the variable of interest. */
type Sizes = { visibility: RunView['visibility']; helpers: HelperItem[]; failed: string | null };

function ResultStep({ project, log, thread, dataset, locked, focus, label }: Props) {
  const key = usePlaceKey();
  const [view, setView] = useState<RunView | null>(null);
  const [sizes, setSizes] = useState<Sizes | null>(null);
  const [builder, setBuilder] = useState<Ask | null>(null);
  const [expanded, setExpanded] = useState<'reading' | 'tests' | 'table' | null>(null);
  const [classical, setClassical] = useDraft(key, 'classical', false);
  const { clean, terms: recipes } = frameOf(project, dataset, locked);
  const focusTerms = useHidden(locked, builtFrom(focus, recipes, datasetColumns(dataset, clean)));
  const [tests, setTests] = useRunTests(locked);
  const outcome = locked.spec.outcome;
  const iv = locked.spec.estimator.kind === '2sls' ? locked.spec.estimator : null;
  const equation = equationLine(locked.spec);
  const equationNames = [outcome, ...locked.spec.regressors, ...(iv?.instruments ?? [])];
  const loaded = columnRecipes(dataset.meta.columns, clean);
  const levelName = (name: string) => levelOf(name, recipes, loaded);
  // Only a view of the locked run is ever drawn, and it carries only what its look revealed.
  const shown = view?.runId === locked.id ? view : null;
  const binary = new Set(shown?.binary);
  const coef = shown?.coefs.find((c): c is ShownCoef => c.term === focus && c.state === 'shown') ?? null;
  // null until the helpers have answered for this view, so the reading never leads with the coefficient alone.
  const read = shown && sizes?.visibility === shown.visibility ? sizes : null;
  const helpers = read?.helpers ?? [];
  const direction = thread.estimand.expected?.sign;
  const about = (test: TestOf) => termsOf(test).some((term) => focusTerms.has(term));

  useEffect(() => {
    let live = true;
    actions.runView(locked.id).then((next) => {
      if (live) setView(next);
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
    return () => {
      live = false;
    };
  }, [locked.id, locked.lookedAt]);

  useEffect(() => {
    if (!shown) return;
    let live = true;
    const requests = atDummyValues(helperRequests(locked.spec, recipes, columnRecipes(dataset.meta.columns, clean), focus, shown.gap), binary);
    void Promise.allSettled(
      requests.map(async (request) => ({
        request,
        view: await actions.runHelper(locked.id, request),
      })),
    ).then((settled) => {
      if (!live) return;
      let failed: string | null = null;
      settled.forEach((s, i) => {
        if (s.status === 'fulfilled') return;
        if (requests[i]?.term === focus) failed ??= plainMessage(s.reason);
        else actions.fail(s.reason);
      });
      setSizes({ visibility: shown.visibility, helpers: settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : [])), failed });
    });
    return () => {
      live = false;
    };
  }, [locked.id, shown?.visibility]);

  const runTest = async (test: TestRequest) => {
    if (isRestrictionTest(test) && !about(test))
      throw new Error(`A test here includes ${focus} or a term built from it. Tests of the other terms are on Model.`);
    const result = await actions.runTest(locked.id, test);
    setTests((current) => [...current.filter((t) => JSON.stringify(t.request) !== JSON.stringify(test)), { request: test, view: result }]);
  };
  const readAt: Parameters<typeof Helpers>[0]['onAt'] = (request, next) => {
    attempt(
      actions.runHelper(locked.id, next).then((result) => {
        setSizes((current) => current && { ...current, helpers: current.helpers.map((h) => (h.request === request ? { request: next, view: result } : h)) });
      }),
    );
  };

  // Result lists only the tests with the variable of interest or a term built from it (5.7).
  const shownTests = tests.filter((t) => t.view.state === 'shown' && isRestrictionTest(t.request) && about(t.request));
  const seLabel = seName(locked.spec.se);
  const reading = (precision: Precision) =>
    shown &&
    coef &&
    read?.failed === null && (
      <Reading
        run={shown}
        reads={readsOf(coef, helpers, focus, binary)}
        size={sizeOf({ coef, helpers, focus, outcome, level: levelName(outcome), focusLevel: levelName(focus), dummies: binary, gap: shown.gap, unit: locked.spec.estimator.kind === 'fe' ? unitOf(locked.spec) : null })}
        rescale={percentTooLarge(helpers, focus)}
        focus={focus}
        names={[outcome, levelName(outcome), levelName(focus), ...locked.spec.regressors, ...[unitOf(locked.spec) ?? []].flat(), ...helpers.flatMap(({ view: of }) => (of.state === 'shown' && of.kind === 'average' ? Object.keys(of.at) : []))]}
        se={locked.spec.se}
        moved={iv?.endogenous ?? null}
        groups={groupedBy(project, locked)}
        small={thread.smallSample && locked.spec.estimator.kind !== 'ols' ? locked.spec.estimator.kind : null}
        expected={direction}
        precision={precision}
      />
    );

  return (
    <>
      <div className="conclude-step">
        <StepBody className="conclude result">
          <Card
            className="result-reading"
            name="Result"
            title={
              <span className="result-spec">
                <span className="nm" title={isolated(equation, equationNames)}>
                  <Sentence text={equation} names={equationNames} />
                </span>
                {(panelNow(dataset) || locked.spec.estimator.kind !== 'ols') && <Chip>{estimatorLabel(locked.spec.estimator.kind)}</Chip>}
                <Chip>{seOf(locked.spec)}</Chip>
                {label && (
                  <>
                    <Chip icon={label === 'Pre-specified' ? 'check' : undefined}>{label}</Chip>
                    <InfoLink entry="label" />
                  </>
                )}
              </span>
            }
            onExpand={
              coef && read?.failed === null
                ? () => {
                    setExpanded('reading');
                  }
                : undefined
            }
          >
            <DataChanged project={project} log={log} dataset={dataset} run={locked} />
            {!read ? (
              <div className="result-wait" aria-label="Loading the result">
                <Skeleton width="48%" height={22} />
                <Skeleton width="62%" />
              </div>
            ) : (
              reading('display') || (
                <p className="result-wait muted">
                  {coef ? `Couldn’t give a reading of ${focus}: ${read.failed ?? ''}` : `The result on ${focus} shows once this model’s look is logged: lock it on Check.`}
                </p>
              )
            )}
          </Card>
          <div ref={testsUnderWideTable} className="result-lower model-results">
            <Card
              className="result-table"
              title="Full table"
              actions={
                locked.spec.se !== 'classical' && (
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
                      setExpanded('table');
                    }
                  : undefined
              }
            >
              {shown ? (
                <ResultsTable runs={[shown]} focus={[focus]} units={[unitOf(locked.spec)]} groups={[groupedBy(project, locked)]} classical={classical} footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} gap={shown.gap} level={levelName} onAt={readAt} />} />
              ) : (
                <div className="result-wait" aria-label="Loading the table">
                  {[70, 90, 80, 60].map((w) => (
                    <Skeleton key={w} width={`${String(w)}%`} height={14} />
                  ))}
                </div>
              )}
            </Card>
            <div className="model-side">
              <Card
                className="spec-card"
                name="Hypothesis tests"
                title={
                  <>
                    Hypothesis tests <span className="result-sub muted">about {focus} · two-sided</span>
                  </>
                }
                actions={
                  <IconButton
                    icon="plus"
                    label="New test"
                    aria-haspopup="dialog"
                    disabled={!coef}
                    onClick={() => {
                      setBuilder('value');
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
                    <TestList tests={shownTests} seLabel={seLabel} binary={binary} groups={groupedBy(project, locked)} />
                  </div>
                ) : (
                  coef && (
                    <ul className="spec-asks">
                      <li className="small muted spec-none">No tests about {focus} yet.</li>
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
                  )
                )}
              </Card>
            </div>
            {builder && (
              <TestBuilder
                terms={locked.spec.regressors}
                ask={builder}
                seLabel={seLabel}
                binary={binary}
                direction={direction === '+' || direction === '-' ? direction : undefined}
                note={`Each test here includes ${focus} or a term built from it; tests of the other terms are on Model.`}
                onRun={runTest}
                onClose={() => {
                  setBuilder(null);
                }}
              />
            )}
          </div>
          {shown && iv && (
            <>
              <Division run={shown} {...iv} />
              <FirstStageCard run={shown} endogenous={iv.endogenous} instruments={iv.instruments} classical={classical} />
              <ReducedFormCard run={shown} instruments={iv.instruments} classical={classical} />
            </>
          )}
        </StepBody>
        <Margin>
          <Teach title="Reading the result">
            The first line gives the size of the effect of {focus} on {outcome} in plain units, then whether it is significant at 5 percent. Size comes first: a
            tiny effect can be significant in a big sample, and a large one can miss in a small sample.
          </Teach>
          {coef?.hc3 && (
            <Teach title="HC3 decides">
              The estimand has a model under 250 rows, so the conclusion follows HC3, the more cautious standard error, decided before you looked.
              {locked.spec.se !== 'HC3' && ` When ${seLabel} and HC3 disagree at 5 percent, the result is borderline.`} <InfoLink entry="se" />
            </Teach>
          )}
          {iv && (
            <Teach title="Two regressions behind 2SLS">
              The first stage explains {iv.endogenous} by the instruments and the other regressors. The reduced form explains {outcome} by the same, and waited for the lock because with one
              instrument the result is the one divided by the other. <InfoLink entry="firststage" />
            </Teach>
          )}
          <Teach title="Hypothesis tests">
            Ask whether the effect of {focus} differs from a value, equals another coefficient, or matters together with terms built from it. Each test is
            two-sided; with an expected sign, the one-sided p in that direction shows beside it.
          </Teach>
        </Margin>
      </div>
      <LockedBar thread={thread}>
        <Button
          onClick={() => {
            actions.navigate({
              screen: 'estimand',
              threadId: thread.id,
              step: 'model',
            });
          }}
        >
          Back to Model
        </Button>
        <Button
          variant="primary"
          trailingIcon="arrowr"
          onClick={() => {
            attempt(
              actions.reach({
                screen: 'estimand',
                threadId: thread.id,
                step: 'robustness',
              }),
            );
          }}
        >
          Next: Robustness
        </Button>
      </LockedBar>
      {coef && (
        <ExpandView
          open={expanded === 'reading'}
          onOpenChange={(open) => {
            if (!open) setExpanded(null);
          }}
          title="Result"
        >
          {reading('full')}
        </ExpandView>
      )}
      <ExpandView
        open={expanded === 'tests'}
        onOpenChange={(open) => {
          if (!open) setExpanded(null);
        }}
        title={`Hypothesis tests about ${focus}`}
      >
        <TestList tests={shownTests} seLabel={seLabel} binary={binary} groups={groupedBy(project, locked)} precision="full" />
      </ExpandView>
      {shown && (
        <ExpandView
          open={expanded === 'table'}
          onOpenChange={(open) => {
            if (!open) setExpanded(null);
          }}
          title="Full table"
        >
          <ResultsTable runs={[shown]} focus={[focus]} units={[unitOf(locked.spec)]} groups={[groupedBy(project, locked)]} classical={classical} precision="full" footer={<Helpers helpers={helpers} seType={shown.seType} binary={binary} gap={shown.gap} level={levelName} precision="full" />} />
        </ExpandView>
      )}
    </>
  );
}

/** The most letters a name takes in the reading's line (5.7). */
const NAME_LETTERS = 24;

/** The line with its long names cut (5.7); a screen reader gets it whole. */
function ShortNames({ text, names }: { text: string; names: string[] }) {
  const long = (name: string) => name.length > NAME_LETTERS;
  if (!names.some((name) => long(name) && text.includes(name))) return <Sentence text={text} names={names} />;
  const words = wordsWith(text, names.filter((name) => long(name) || isRightToLeft(name)));
  return (
    <>
      <span className="result-whole">{isolated(text, names)}</span>
      <span aria-hidden="true">
        {words.map((word, i) =>
          typeof word === 'string' ? (
            word
          ) : (
            <bdi key={i} className="result-name" title={word.name}>
              {shortened(word.name, names, NAME_LETTERS)}
            </bdi>
          ),
        )}
      </span>
    </>
  );
}

/** The one-line reading, then the rows it is read from, then what rule 10 did and the expected sign against the found one. */
function Reading({
  run,
  reads,
  size,
  rescale,
  focus,
  names,
  se,
  moved,
  small,
  groups,
  expected,
  precision,
}: {
  run: RunView;
  /** The effects the size gives, whose own verdicts these are (5.7). */
  reads: Read[];
  size: string;
  /** The size's percentage is too large for a number, so the reading names the fix (5.7). */
  rescale: boolean;
  focus: string;
  /** Every variable the line can name. */
  names: string[];
  se: Run['spec']['se'];
  /** A 2SLS model's endogenous regressor. */
  moved: string | null;
  /** The estimator of a model with no HC3 to follow in a small-sample estimand (rule 10). */
  small: 'fe' | 're' | '2sls' | null;
  groups: RowGroups;
  expected: NonNullable<Thread['estimand']['expected']>['sign'] | undefined;
  precision: Precision;
}) {
  const few = fewClusters(run);
  const verdicts = reads.map((read) => ({ read, verdict: conclusionOf(read.effect) }));
  const reasons = [...new Set(verdicts.flatMap(({ verdict }) => ('unavailable' in verdict ? [verdict.unavailable] : [])))];
  const isBorderline = ({ effect }: Read) => {
    const verdict = conclusionOf(effect);
    return 'borderline' in verdict && verdict.borderline;
  };
  const line = `${size} · ${significanceOf(reads, formats(precision).p)}${rescale ? `. ${rescaleHint(focus)}` : ''}`;
  const say = (text: string) => <Sentence text={text} names={names} />;
  return (
    <div className="result-read">
      {run.firstStage?.weak && (
        <p className="result-flag result-warn small">
          <Icon name="alert" small />
          <span>
            <Weak /> <InfoLink entry="weak" />
          </span>
        </p>
      )}
      <p className="result-headline">{precision === 'display' ? <ShortNames text={line} names={names} /> : say(line)}</p>
      {reasons.map((why) => (
        <p key={why} className="small muted">
          {why}
        </p>
      ))}
      <div className="result-row small" role="group" aria-label={`Estimate on ${focus}`}>
        <CoefTable run={run} focus={focus} only={reads} precision={precision} />
      </div>
      <p className="result-flags small">
        {reads.some(isBorderline) && (
          <span className="result-flag result-warn">
            <Icon name="alert" small /> Borderline{say(whereOf(reads, isBorderline))}: {seName(se)} and HC3 disagree <InfoLink entry="se" />
          </span>
        )}
        {verdicts.some(({ verdict }) => verdict.followsHc3) && (
          <span className="result-flag">
            HC3 · under 250 rows <InfoLink entry="se" />
          </span>
        )}
        {small && (
          <span className="result-flag result-warn">
            <Icon name="alert" small />
            <span>
              Small sample: a model here has under 250 rows, so read this {estimatorName(small, small)} model’s p value and interval with more care
            </span>
          </span>
        )}
        {few !== null && verdicts.some(({ verdict }) => !('unavailable' in verdict)) && (
          <span className="result-flag result-warn">
            <Icon name="alert" small />
            <span>
              Few {groups}: with only {few}, the clustered SEs tend to be too small, so the p value and interval may look surer than they are <InfoLink entry="se" />
            </span>
          </span>
        )}
        {expected && (
          <span className="result-flag muted">
            Expected {signWord(expected)}, found {say(foundSign(reads))} <InfoLink entry="question" />
          </span>
        )}
      </p>
      {verdicts.map(({ read, verdict }) => {
        const where = read.where && ` ${read.where}`;
        return (
          <Teach key={read.label}>
            {say(
              'unavailable' in verdict
                ? `The data give the size of this effect${where}, but not the standard error its test needs, so nothing here says whether it differs from zero.`
                : verdict.borderline
                  ? `${seName(se)} and HC3 disagree at the 5 percent level${where && ` on the effect${where}`}, so the result is borderline: the conclusion follows HC3, the more cautious one, as decided before you looked.`
                  : verdict.significant
                    ? `The data reject that ${focus} has no effect${where} at the 5 percent level; the interval gives the range of effects the data are consistent with.`
                    : `The data can’t tell this effect${where} from zero at the 5 percent level; the interval shows how large it could still be.`,
            )}
          </Teach>
        );
      })}
      {moved && <Teach>{say(`With instruments, the effect is the one for the units whose ${moved} the instruments move.`)}</Teach>}
    </div>
  );
}
