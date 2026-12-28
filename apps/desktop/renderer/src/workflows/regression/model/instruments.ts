// The way into Model's instruments row from another step (P2.3).
import type { Project, Run, Thread } from '@ceteris/contracts';
import { datasetOf, frameOf, refOf, sameRef, startingModel } from '@ceteris/project';
import { screenKey } from '../../../shell/tree';
import { actions } from '../../../state';
import { leaveDraft, placeKey } from '../../../ui/place';
import { chosenIn, parentOf, type Draft } from './draft';
import { heldDraft, useDraftAt } from './useModelDraft';

/** off: whether the run can't take instruments yet; open: opens Model on the run, with an instruments row for focus, a name in the run's frame. */
export function useInstrumentsLink(project: Project, thread: Thread, run: Run): { off: boolean; open: (focus: string) => void } {
  const dataset = datasetOf(project, thread.dataset ?? '');
  const toModel = { screen: 'estimand', threadId: thread.id, step: 'model' } as const;
  const model = placeKey(true, screenKey(toModel));
  const [{ grows }] = useDraftAt(model);
  // A run asked for under no panel takes instruments on one declared since once Pooled OLS is chosen for it (P2.2).
  const unchosen = startingModel(project, dataset, run).estimator === null;
  const open = (focus: string) => {
    const { meta, clean, terms } = frameOf(project, dataset, run);
    const held = heldDraft(model);
    const endogenous = refOf(focus, meta.columns, clean, terms) ?? { column: focus };
    // Instruments already chosen for it, but not estimated yet, stay.
    const kept = held.instruments && held.instruments !== 'none' && sameRef(held.instruments.endogenous, endogenous);
    leaveDraft(model, 'draft', {
      ...held,
      instruments: kept ? held.instruments : { endogenous, instruments: [] },
      // Only a pooled model takes instruments, so its estimator is held while another is asked for.
      grows: { ...held.grows, from: run.id, parent: held.line && parentOf(held.grows, null), chosen: dataset.panel && chosenIn(run.spec.estimator) === 'ols' ? 'ols' : null, changes: unchosen ? grows.changes : undefined },
    } satisfies Draft);
    leaveDraft(model, 'toInstruments', true);
    // A run that became ready since stays off the screen, or its equation would meet this one's SEs.
    actions.showRun(thread.id, run.id);
    actions.navigate(toModel);
  };
  return { off: unchosen && grows.chosen !== 'ols', open };
}
