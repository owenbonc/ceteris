// What the sidebar shows, worked out from the store alone (4.1, 4.2): the groups and projects, and the open project's
// two sections with the steps reached so far.
import { datasetStep, estimandStep, type DatasetMeta, type DatasetStep, type EstimandStep, type LogEntry, type Project, type ProjectGroup, type RecentProject } from '@ceteris/contracts';
import { estimandMarking } from '@ceteris/project';
import type { Route } from '../state';

/** path: null for the open project before its first save, which the recent list doesn't hold yet. */
export type ProjectRow = { id: string; name: string; path: string | null; open: boolean };
export type Library = { groups: { group: ProjectGroup; projects: ProjectRow[] }[]; loose: ProjectRow[]; empty: boolean };

/**
 * Groups with their projects and the projects in no group, most recent first. The open project shows under its own
 * name wherever it is filed; moved: a drop not yet saved, shown at once (projectId to groupId, null for no group).
 */
export function library(
  recent: RecentProject[],
  groups: ProjectGroup[],
  open: { id: string; name: string; path: string | null } | null,
  moved?: { projectId: string; groupId: string | null },
): Library {
  const rows: ProjectRow[] = recent.map((r) => ({ id: r.id, name: r.id === open?.id ? open.name : r.name, path: r.path, open: r.id === open?.id }));
  if (open && !rows.some((r) => r.id === open.id)) rows.unshift({ ...open, open: true });
  const filed = groups.map((group) => {
    const ids = new Set(group.projects.filter((id) => id !== moved?.projectId));
    if (moved?.groupId === group.id) ids.add(moved.projectId);
    return { group, ids };
  });
  const grouped = new Set(filed.flatMap(({ ids }) => [...ids]));
  return {
    groups: filed.map(({ group, ids }) => ({ group, projects: rows.filter((r) => ids.has(r.id)) })),
    loose: rows.filter((r) => !grouped.has(r.id)),
    empty: rows.length === 0 && groups.length === 0,
  };
}

/** Each step's name in the sidebar and the top bar. */
export const STEP_NAMES: Record<DatasetStep | EstimandStep, string> = {
  data: 'Data',
  clean: 'Clean',
  summary: 'Summary',
  estimand: 'Estimand',
  model: 'Model',
  check: 'Check',
  result: 'Result',
  robustness: 'Robustness',
  report: 'Report',
};

export const datasetLabel = (meta: DatasetMeta): string => (meta.format === 'sample' ? meta.name.replace(/\.csv$/i, '').toUpperCase() : meta.name);

export type DatasetEntry = { hash: string; name: string; steps: DatasetStep[]; here: boolean };
export type EstimandEntry = {
  id: string;
  question: string;
  dataset: string | null;
  /** The compass and its words, for an estimand started after another's look or on overlapping data (5.4). */
  exploratory: string | null;
  /** While its page is being written: a skeleton row (4.1). */
  writing: boolean;
  /** The steps under its row, which start at Model. */
  steps: EstimandStep[];
  here: boolean;
};
export type ProjectTree = { datasets: DatasetEntry[]; estimands: EstimandEntry[]; inEstimands: boolean };

export function projectTree(project: Project, log: LogEntry[], route: Route): ProjectTree {
  const name = (hash: string | null) => {
    const found = hash === null ? undefined : project.datasets.find((d) => d.meta.hash === hash);
    return found ? datasetLabel(found.meta) : null;
  };
  const questionText = (threadId: string) => project.threads.find((t) => t.id === threadId)?.estimand.text ?? 'another estimand';
  return {
    datasets: project.datasets.map(({ meta }) => ({
      hash: meta.hash,
      name: datasetLabel(meta),
      steps: datasetStep.options.filter((s) => project.reached[meta.hash]?.includes(s)),
      here: route.screen === 'dataset' && route.dataset === meta.hash,
    })),
    estimands: project.threads.map((thread, index) => {
      const marking = estimandMarking(log, thread.id);
      // The question-first track moves on from the first estimand's page by loading its data (4.1).
      const movedOn = thread.reached.includes('model') || (project.track === 'question-first' && index === 0 && thread.dataset !== null);
      return {
        id: thread.id,
        question: thread.estimand.text,
        dataset: name(thread.dataset),
        exploratory:
          marking.kind !== 'exploratory'
            ? null
            : 'after' in marking
              ? `Exploratory: started after seeing the result of “${questionText(marking.after)}”`
              : `Exploratory: its data shares ${String(Math.round(marking.overlap.share * 100))}% of its rows with the data of “${questionText(marking.overlap.from)}”`,
        writing: !movedOn,
        steps: estimandStep.options.filter((s) => s !== 'estimand' && thread.reached.includes(s)),
        here: route.screen === 'estimand' && route.threadId === thread.id,
      };
    }),
    inEstimands: route.screen === 'estimand',
  };
}
