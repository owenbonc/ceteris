// What every operation on the Project model stands on: the change it answers, value equality, and its dataset, estimand and run.
import { variableRef, type CardState, type Dataset, type LogEntry, type Project, type Run, type Thread } from '@ceteris/contracts';
import { sameRef } from './variables';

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

export function threadOf(project: Project, threadId: string): Thread {
  const thread = project.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error(`The project has no estimand ${threadId}.`);
  return thread;
}

export function runOf(project: Project, threadId: string, runId: string): Run {
  const run = project.runs.find((r) => r.id === runId && r.threadId === threadId);
  if (!run) throw new Error(`The estimand has no run ${runId}.`);
  return run;
}

/** Whether the estimand has a run, which fixes its dataset, outcome, variable of interest, reading and expected sign (5.4). */
export const estimated = (project: Project, threadId: string) => project.runs.some((r) => r.threadId === threadId);

const BUILT_FROM = 'built-from';

/** No others (5.4), kept with the estimand's reasoning answers: for its variable of interest on its dataset. */
export const confirmCard = (thread: Thread): CardState => ({ card: BUILT_FROM, status: 'reasoned', answers: { focus: thread.estimand.focus, dataset: thread.dataset } });

/** Whether No others holds: pressed for the estimand's variable of interest on its dataset. */
export function confirmed(thread: Thread): boolean {
  const answers = thread.cards.find((c) => c.card === BUILT_FROM)?.answers;
  const focus = variableRef.safeParse(answers?.focus);
  return focus.success && sameRef(focus.data, thread.estimand.focus) && thread.dataset !== null && answers?.dataset === thread.dataset;
}
