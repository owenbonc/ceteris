// The chips of the model on screen: its estimator on a panel (P2.2) and its SE type (rule 10).
import type { Estimator, ModelSpec, Run } from '@ceteris/contracts';
import { columnName, draftOf, estimatorName, unitOf } from '@ceteris/project';
import { EstimatorChip, SeChip, type ClusterColumns } from '../shared';
import { unitGone, type useEstimate } from './useEstimate';
import type { Step } from './useModelDraft';

/** neverChanges: whether the variable of interest never changes within the panel's unit. */
type Props = { step: Step; estimating: ReturnType<typeof useEstimate>; neverChanges: boolean };

/** shown: the estimator the chip names, null while one has yet to be chosen; onPanel: whether OLS is called pooled. Nothing without a panel. */
export function EstimatorPick({ step: { estimator, panel, focus, busy, notNumber }, estimating: { estimatorChip, changeEstimator }, neverChanges, shown, onPanel }: Props & { shown: Estimator['kind'] | null; onPanel: boolean }) {
  return (
    panel && (
      <EstimatorChip
        ref={estimatorChip}
        shown={shown && estimatorName(shown, onPanel)}
        chosen={estimator?.kind ?? null}
        unit={panel.unit}
        neverChanges={neverChanges ? focus : null}
        endogenous={estimator?.kind === '2sls' ? estimator.endogenous : null}
        off={notNumber}
        busy={busy}
        onChange={(kind) => void changeEstimator(kind)}
      />
    )
  );
}

const askedUnderNone = ({ estimator }: ModelSpec) => `Off: this run was asked for under no panel. ${estimator.kind === '2sls' ? 'Choose Pooled OLS, then name its instruments again.' : 'Estimate it with an estimator first.'}`;

/** runNow: the run's spec under the dataset's names now. */
export function RunChips({ run, runNow, ...props }: Props & { run: Run; runNow: ModelSpec }) {
  const { dataset, outcome, estimator, panel, busy, notNumber, unchosen, stale } = props.step;
  const { seChip, changeSe } = props.estimating;
  // Never the outcome, a regressor or a log, nor the unit, which has its own line: grouping columns first (5.6, P2.2).
  const clusterable = dataset.meta.columns
    .filter((c) => c.kind !== 'log')
    .map((c) => ({ kind: c.kind, name: columnName(c.name, dataset.clean) }))
    .filter((c) => c.name !== outcome && !runNow.regressors.includes(c.name) && c.name !== unitOf(runNow));
  const grouping = new Set(['categorical', 'text', 'binary']);
  const clusterColumns: ClusterColumns = {
    grouping: clusterable.filter((c) => grouping.has(c.kind)).map((c) => c.name),
    other: clusterable.filter((c) => !grouping.has(c.kind)).map((c) => c.name),
  };
  const gone = unitGone(runNow, panel);
  const seOff = notNumber ?? (unchosen ? askedUnderNone(runNow) : gone === null ? null : `Off: ${gone} is no longer the panel’s unit. Estimate the equation again first.`);
  return (
    <>
      <EstimatorPick {...props} shown={estimator === null && stale ? null : runNow.estimator.kind} onPanel={run.panel !== null} />
      {!panel && runNow.estimator.kind === '2sls' && <span className="chip">2SLS</span>}
      <SeChip ref={seChip} value={draftOf(runNow).se} columns={clusterColumns} estimator={runNow.estimator} off={seOff} busy={busy} onChange={(to) => void changeSe(to)} />
    </>
  );
}
