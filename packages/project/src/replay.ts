// The looks, runs, locks, unlocks, robustness rows and removed estimands of log.jsonl, applied to the Project model: each as it is logged, and all again on opening.
import type { EstimandStep, LogEntry, Project } from '@ceteris/contracts';
import { threadOf, updateRun, updateThread, withStep, type Change } from './project';

/** The steps a lock reaches: Result and Robustness (4.2). */
const lockedSteps = (reached: EstimandStep[]): EstimandStep[] => withStep(withStep(reached, 'result'), 'robustness');

const underRule = (project: Project, threadId: string) => updateThread(project, threadId, (t) => ({ ...t, smallSample: true }));

/** Records a run's first look. */
export function markLooked(project: Project, { runId, at }: { runId: string; at: string }): Project {
  return updateRun(project, runId, (run) => (run.lookedAt === undefined ? { ...run, lookedAt: at } : run));
}

/** What a look, run, lock, unlock, robustness or removal entry does to the project; opening redoes no other. */
export function applied(project: Project, entry: LogEntry): Project {
  const holds = (runId: string) => project.runs.some((r) => r.id === runId);
  switch (entry.type) {
    case 'look':
      return markLooked(project, entry);
    case 'run': {
      const { runId, threadId, panel, smallSample } = entry;
      const next = updateRun(project, runId, (run) => ({ ...run, panel }));
      return smallSample ? underRule(next, threadId) : next;
    }
    case 'lock': {
      const { at, threadId, runId, openCards, reason } = entry;
      return updateThread(project, threadId, (t) => ({
        ...t,
        // A lock on a run whose writes all failed is no lock: the project can't show that model, nor put an earlier one in its place.
        lockedRunId: holds(runId) ? runId : null,
        lockLog: [...t.lockLog, { at, runId, openCards, ...(reason !== undefined && { reason }) }],
        reached: lockedSteps(t.reached),
      }));
    }
    case 'unlock':
      return updateThread(project, entry.threadId, (t) => ({ ...t, lockedRunId: null, lockLog: [...t.lockLog, { at: entry.at, runId: null, openCards: [] }] }));
    case 'robustness': {
      const { threadId, runId, lockedRunId, standard } = entry;
      if (!holds(runId)) return project;
      const row = { runId, ...(standard && { standard }) };
      return updateThread(project, threadId, (t) => {
        const rows = t.robustness[lockedRunId] ?? [];
        const next = rows.some((r) => r.runId === runId) ? rows.map((r) => (r.runId === runId ? row : r)) : [...rows, row];
        return { ...t, robustness: { ...t.robustness, [lockedRunId]: next } };
      });
    }
    case 'estimandRemoved':
      return { ...project, threads: project.threads.filter((t) => t.id !== entry.threadId) };
    default:
      return project;
  }
}

export const logged = (project: Project, entry: LogEntry): Change => ({ project: applied(project, entry), entries: [entry] });

/**
 * The project with its looks, runs' panels, locks, rows, removed estimands and small-sample rule as the log has them, whatever a write that
 * failed after its entries were logged left out (rules 2, 6, 10).
 * Only a lock still in force adds its steps, and the small-sample rule stays on once the project has it.
 */
export function reopened(project: Project, log: LogEntry[]): Project {
  const bare: Project = { ...project, threads: project.threads.map((t) => ({ ...t, lockedRunId: null, lockLog: [], robustness: {} })) };
  const next = log.reduce(applied, bare);
  return { ...next, threads: next.threads.map((t) => (t.lockedRunId === null ? { ...t, reached: threadOf(project, t.id).reached } : t)) };
}
