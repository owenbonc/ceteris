import type { EstimandStep, Project } from '@ceteris/contracts';
import { updateRun, updateThread, withStep } from './project';

/** The steps a lock reaches: Result and Robustness (4.2). */
export const lockedSteps = (reached: EstimandStep[]): EstimandStep[] => withStep(withStep(reached, 'result'), 'robustness');

export const underRule = (project: Project, threadId: string) => updateThread(project, threadId, (t) => ({ ...t, smallSample: true }));

/** Records a run's first look, once the bridge's reveal has logged it. */
export function markLooked(project: Project, { runId, at }: { runId: string; at: string }): Project {
  return updateRun(project, runId, (run) => (run.lookedAt === undefined ? { ...run, lookedAt: at } : run));
}
