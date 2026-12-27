// The way into Model's instruments row from another step (P2.3), which knows the drafts Model keeps.
import type { Project, Run, Thread } from '@ceteris/contracts';
import { datasetOf, frameOf, refOf, sameRef, startingModel } from '@ceteris/project';
import { screenKey } from '../../../shell/tree';
import { actions } from '../../../state';
import { draftLeft, leaveDraft, placeKey, useDraft } from '../../../ui/place';
import type { InstrumentDraft } from './InstrumentRow';
import type { Grows } from './Model';

/** off: whether the run can't take instruments yet; open: opens Model on the run, with an instruments row for focus, a name in the run's frame. */
export function useInstrumentsLink(project: Project, thread: Thread, run: Run): { off: boolean; open: (focus: string) => void } {
  const dataset = datasetOf(project, thread.dataset ?? '');
  const toModel = { screen: 'estimand', threadId: thread.id, step: 'model' } as const;
  const model = placeKey(true, screenKey(toModel));
  const [grows] = useDraft<Grows | null>(model, 'grows', null);
  // A run asked for under no panel takes instruments on one declared since once Pooled OLS is chosen for it (P2.2).
  const unchosen = startingModel(project, dataset, run).estimator === null;
  const open = (focus: string) => {
    const { meta, clean, terms } = frameOf(project, dataset, run);
    const held = draftLeft(model, 'instruments') as InstrumentDraft | 'none' | undefined;
    const endogenous = refOf(focus, meta.columns, clean, terms) ?? { column: focus };
    // Instruments already chosen for it, but not estimated yet, stay.
    if (!held || held === 'none' || !sameRef(held.endogenous, endogenous)) leaveDraft(model, 'instruments', { endogenous, instruments: [] } satisfies InstrumentDraft);
    leaveDraft(model, 'toInstruments', true);
    // Only a pooled model takes instruments, and one asked for since can be another by the time Model opens.
    leaveDraft(model, 'grows', { ...(unchosen && grows), from: run.id, chosen: unchosen ? 'ols' : null } satisfies Grows);
    // A run that became ready since stays off the screen, or its equation would meet this one's SEs.
    actions.showRun(thread.id, run.id);
    actions.navigate(toModel);
  };
  return { off: unchosen && grows?.chosen !== 'ols', open };
}
