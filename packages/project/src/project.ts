// What every operation on the Project model stands on: the change it answers, value equality, and its datasets, estimands and runs.
import type { Dataset, LogEntry, Project, Run, Thread } from '@ceteris/contracts';

/** An operation's result: the project's next state and the log entries to append for it. */
export type Change = { project: Project; entries: LogEntry[] };

export const unchanged = (project: Project): Change => ({ project, entries: [] });

/** Whether two JSON values are equal, whatever order their objects' keys come in. */
export function sameValue(a: unknown, b: unknown): boolean {
  const sorted = (_key: string, value: unknown): unknown =>
    value !== null && typeof value === 'object' && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([x], [y]) => (x < y ? -1 : 1)))
      : value;
  return JSON.stringify(a, sorted) === JSON.stringify(b, sorted);
}

export function datasetOf(project: Project, hash: string): Dataset {
  const dataset = project.datasets.find((d) => d.meta.hash === hash);
  if (!dataset) throw new Error(`The project has no dataset ${hash}.`);
  return dataset;
}

export const updateDataset = (project: Project, hash: string, update: (dataset: Dataset) => Dataset): Project => ({
  ...project,
  datasets: project.datasets.map((d) => (d.meta.hash === hash ? update(d) : d)),
});

export const withStep = <T extends string>(steps: T[], step: T): T[] => (steps.includes(step) ? steps : [...steps, step]);

export function threadOf(project: Project, threadId: string): Thread {
  const thread = project.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error(`The project has no estimand ${threadId}.`);
  return thread;
}

export const updateThread = (project: Project, threadId: string, update: (thread: Thread) => Thread): Project => ({
  ...project,
  threads: project.threads.map((t) => (t.id === threadId ? update(t) : t)),
});

export const updateRun = (project: Project, runId: string, update: (run: Run) => Run): Project => ({
  ...project,
  runs: project.runs.map((r) => (r.id === runId ? update(r) : r)),
});

/** Whether the estimand has a run, which fixes its dataset, outcome, variable of interest, reading and expected sign (5.4). */
export const estimated = (project: Project, threadId: string) => project.runs.some((r) => r.threadId === threadId);

export function createProject({ id, name, track, now }: { id: string; name: string; track: Project['track']; now: string }): Project {
  return {
    id,
    name,
    createdAt: now,
    track,
    workflow: 'regression',
    datasets: [],
    pipelines: {},
    recipes: {},
    threads: [],
    reached: {},
    runs: [],
  };
}

/** A project's name as the start of a file's name, without the characters macOS and Windows keep out of one. */
export const plainName = (name: string) => name.replace(/[/\\:*?"<>|]/g, '-');

export function renameProject(project: Project, name: string): Project {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('A project needs a name.');
  return { ...project, name: trimmed };
}
