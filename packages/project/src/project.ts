// What every operation on the Project model stands on: the change it answers, its dataset and value equality.
import type { Dataset, LogEntry, Project } from '@ceteris/contracts';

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
