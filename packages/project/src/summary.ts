// What the sidebar and Search show of a project, worked out once for main's recent list and the open project alike (4.1).
import type { DatasetMeta, Project, ProjectStage, ProjectSummary } from '@ceteris/contracts';

/** A dataset's name in the sidebar: a bundled sample by its label, a loaded file by its file name. */
export const datasetLabel = (meta: DatasetMeta): string => (meta.format === 'sample' ? meta.name.replace(/\.csv$/i, '').toUpperCase() : meta.name);

/** The section of the furthest step any estimand reached (4.2); a project with no estimand past its page is in Datasets. */
export function projectStage(project: Project): ProjectStage {
  const reached = new Set(project.threads.flatMap((t) => t.reached));
  if (reached.has('result') || reached.has('robustness') || reached.has('report')) return 'conclude';
  if (reached.has('model') || reached.has('check')) return 'specify';
  return 'datasets';
}

/** Its stage, datasets by name and estimands by question; an estimand whose question isn't written yet is left out. */
export const projectSummary = (project: Project): ProjectSummary => ({
  stage: projectStage(project),
  datasets: project.datasets.map(({ meta }) => ({ hash: meta.hash, name: datasetLabel(meta) })),
  estimands: project.threads.filter((t) => t.estimand.text.trim() !== '').map((t) => ({ id: t.id, question: t.estimand.text })),
});
