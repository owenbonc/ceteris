// What the sidebar shows, worked out from the store alone (4.1, 4.2): the groups and projects, and the open project's
// two sections with the steps reached so far.
import {
  SIDEBAR_WIDTH,
  datasetStep,
  estimandStep,
  type DatasetStep,
  type EstimandStep,
  type LogEntry,
  type Project,
  type ProjectGroup,
  type ProjectStage,
  type ProjectSummary,
  type ProjectView,
  type RecentProject,
  type SidebarLayout,
  type SidebarSort,
} from '@ceteris/contracts';
import { datasetLabel, estimandMarking, openSteps, removable, written } from '@ceteris/project';
import type { Route } from '../state';
import { stepScreen } from '../ui/place';

export { datasetLabel };

/** The open project as the sidebar shows it; path: null before its first save, which the recent list doesn't hold yet. */
export type OpenProject = { id: string; name: string; path: string | null; createdAt: string } & ProjectSummary;
export type ProjectRow = OpenProject & { open: boolean };
/** count: the projects a group holds, which a folded Groups section doesn't all list. */
export type Library = { groups: { group: ProjectGroup; projects: ProjectRow[]; count: number }[]; loose: ProjectRow[]; empty: boolean };

/** A project's stage, which its row names to screen readers (4.2); rows carry no icon for it (4.1). */
export const STAGE_NAMES: Record<ProjectStage, string> = { datasets: 'Datasets', specify: 'Specify', conclude: 'Conclude' };

export const datasetChip = ({ datasets }: ProjectSummary): string | null =>
  datasets[0] ? `${datasets[0].name}${datasets.length > 1 ? ` +${String(datasets.length - 1)}` : ''}` : null;

type Row = ProjectRow & { openedAt: string | null };

function rows(recent: RecentProject[], open: OpenProject | null): Row[] {
  const listed = recent
    .map((r): Row => (r.id === open?.id ? { ...open, path: r.path, open: true, openedAt: r.openedAt } : { ...r, open: false }))
    .toSorted((a, b) => Number(b.open) - Number(a.open) || (b.openedAt ?? '').localeCompare(a.openedAt ?? ''));
  return open && !listed.some((r) => r.open) ? [{ ...open, open: true, openedAt: null }, ...listed] : listed;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const sorts: Record<SidebarSort, ((a: Row, b: Row) => number) | null> = {
  recent: null,
  name: (a, b) => byName.compare(a.name, b.name),
  created: (a, b) => b.createdAt.localeCompare(a.createdAt),
};

/**
 * Recent's order, worked out once while the app runs (4.1): the first list main gives, most recently opened first; a
 * project that appears later (made or imported) goes on top once, and one that leaves the list leaves the order. The same
 * order back when nothing came or went.
 */
export function keptOrder(before: readonly string[] | null, recent: RecentProject[] | null): readonly string[] | null {
  if (!recent) return before;
  const newest = (list: RecentProject[]) => list.toSorted((a, b) => b.openedAt.localeCompare(a.openedAt)).map((r) => r.id);
  if (!before) return newest(recent);
  const ids = new Set(recent.map((r) => r.id));
  const fresh = newest(recent.filter((r) => !before.includes(r.id)));
  const kept = before.filter((id) => ids.has(id));
  return fresh.length === 0 && kept.length === before.length ? before : [...fresh, ...kept];
}

/**
 * Groups with their projects and the projects in no group, in the sidebar's sort, leaving archived projects out. The
 * open project shows under its own name wherever it is filed; moved: a drop not yet saved, shown at once (projectId to
 * groupId, null for no group); order: Recent's kept order (keptOrder), where a project it doesn't hold yet goes first.
 */
export function library(
  recent: RecentProject[],
  groups: ProjectGroup[],
  open: OpenProject | null,
  { sort, archived, moved, order }: { sort: SidebarSort; archived: readonly string[]; moved?: { projectId: string; groupId: string | null }; order?: readonly string[] | null },
): Library {
  const listed = rows(recent, open).filter((r) => !archived.includes(r.id));
  const by = sorts[sort] ?? (order ? (a: Row, b: Row) => order.indexOf(a.id) - order.indexOf(b.id) : null);
  const all: ProjectRow[] = (by ? listed.toSorted(by) : listed).map(({ openedAt: _, ...row }) => row);
  const filed = groups.map((group) => {
    const ids = new Set(group.projects.filter((id) => id !== moved?.projectId));
    if (moved?.groupId === group.id) ids.add(moved.projectId);
    return { group, ids };
  });
  const grouped = new Set(filed.flatMap(({ ids }) => [...ids]));
  return {
    groups: filed.map(({ group, ids }) => {
      const projects = all.filter((r) => ids.has(r.id));
      return { group, projects, count: projects.length };
    }),
    loose: all.filter((r) => !grouped.has(r.id)),
    empty: all.length === 0 && groups.length === 0,
  };
}

/**
 * A folded section shows only what the user is working in (4.1): under Groups, the open project's group with that
 * project alone; under Projects, the open project when no group holds it.
 */
export function foldedTo(list: Library, folded: SidebarLayout['folded']): Library {
  return {
    ...list,
    groups: folded.groups ? list.groups.map((g) => ({ ...g, projects: g.projects.filter((p) => p.open) })).filter((g) => g.projects.length > 0) : list.groups,
    loose: folded.projects ? list.loose.filter((p) => p.open) : list.loose,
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

export type DatasetEntry = { hash: string; name: string; steps: DatasetStep[]; here: boolean };
export type EstimandEntry = {
  id: string;
  question: string;
  dataset: string | null;
  /** The compass and its words, for an estimand set after another's look or on overlapping data (5.4). */
  exploratory: string | null;
  /** While its page is being written: a skeleton row (4.1). */
  writing: boolean;
  /** The steps under its row, which start at its page, Estimand. */
  steps: EstimandStep[];
  here: boolean;
  /** Whether Remove is offered, and whether it asks first (5.4); null once anything was done under it. */
  remove: 'asks' | 'now' | null;
};
export type ProjectTree = { datasets: DatasetEntry[]; estimands: EstimandEntry[]; inEstimands: boolean };

export function projectTree(project: Project, log: LogEntry[], route: Route): ProjectTree {
  const name = (hash: string | null) => {
    const found = hash === null ? undefined : project.datasets.find((d) => d.meta.hash === hash);
    return found ? datasetLabel(found.meta) : null;
  };
  const first = log.find((e) => e.type === 'estimandCreated');
  const questionText = (threadId: string) => project.threads.find((t) => t.id === threadId)?.estimand.text ?? 'another estimand';
  return {
    datasets: project.datasets.map(({ meta }) => ({
      hash: meta.hash,
      name: datasetLabel(meta),
      steps: datasetStep.options.filter((s) => project.reached[meta.hash]?.includes(s)),
      here: route.screen === 'dataset' && route.dataset === meta.hash,
    })),
    estimands: project.threads.map((thread) => {
      const marking = estimandMarking(log, thread.id);
      // The question-first track moves on from the first estimand's page by loading its data (4.1).
      const movedOn = thread.reached.includes('model') || (project.track === 'question-first' && first?.threadId === thread.id && thread.dataset !== null);
      return {
        id: thread.id,
        question: thread.estimand.text,
        dataset: name(thread.dataset),
        exploratory:
          marking.kind !== 'exploratory'
            ? null
            : 'after' in marking
              ? `Exploratory: set after seeing the result of “${questionText(marking.after)}”`
              : `Exploratory: copied from “${questionText(marking.overlap.from)}” and asked on data that shares ${String(Math.round(marking.overlap.share * 100))}% of its rows with the data it came from`,
        writing: !movedOn,
        steps: estimandStep.options.filter((s) => openSteps(project, thread).includes(s)),
        here: route.screen === 'estimand' && route.threadId === thread.id,
        remove: !removable(log, thread.id) ? null : written(thread) ? 'asks' : 'now',
      };
    }),
    inEstimands: route.screen === 'estimand',
  };
}

/** A project opened for the first time: both sections open, no entry unfolded, no last steps (4.1). */
export const FRESH_VIEW: ProjectView = { open: ['datasets', 'estimands'], last: {} };

/**
 * Going to a step unfolds its section and its entry and makes the step the entry's last; it folds nothing (4.1). The same
 * view back when it already says so, so nothing is saved again.
 */
export function visited(view: ProjectView, route: Route): ProjectView {
  if (route.screen !== 'dataset' && route.screen !== 'estimand') return view;
  const [section, entry] = route.screen === 'dataset' ? ['datasets', route.dataset] : ['estimands', route.threadId];
  const opening = [section, entry].filter((key) => !view.open.includes(key));
  if (opening.length === 0 && view.last[entry] === route.step) return view;
  return { open: [...view.open, ...opening], last: { ...view.last, [entry]: route.step } };
}

/** Folds or unfolds a section or an entry, the only way one folds. */
export const toggled = (view: ProjectView, key: string): ProjectView => ({
  ...view,
  open: view.open.includes(key) ? view.open.filter((k) => k !== key) : [...view.open, key],
});

/** The step an entry's row opens: its last while the row still lists it, else the first it lists, else first. */
export const rowStep = <S extends string>(steps: readonly S[], last: string | undefined, first: S): S => steps.find((s) => s === last) ?? steps[0] ?? first;

/** The sidebar's width, kept in its range in whole points. */
export const sidebarWidth = (width: number): number => Math.min(SIDEBAR_WIDTH.max, Math.max(SIDEBAR_WIDTH.min, Math.round(width)));

/** A section's block on screen, as it was when its heading's drag began. */
export type Span = { top: number; bottom: number };

/** Whether a section dragged dy points has passed the other's middle with its leading edge, so the two swap (4.1). */
export function blockPassed(dragged: Span, other: Span, dy: number): boolean {
  const middle = (other.top + other.bottom) / 2;
  return other.top > dragged.top ? dragged.bottom + dy > middle : dragged.top + dy < middle;
}

/** How far the other section slides once passed: into the place the dragged one left, at its top or its bottom. */
export const slideBy = (dragged: Span, other: Span): number => (other.top > dragged.top ? dragged.top - other.top : dragged.bottom - other.bottom);

export type SearchTab = 'all' | 'project' | 'group' | 'estimand' | 'dataset' | 'archived';

/** A Search result (4.1); an estimand or dataset names its project, which opening it opens there. */
export type SearchResult = { key: string; name: string } & (
  | { kind: 'project'; project: ProjectRow; openedAt: string | null }
  | { kind: 'archived'; project: ProjectRow; openedAt: string | null; group: string | null }
  | { kind: 'group'; groupId: string }
  | { kind: 'archivedGroup'; groupId: string }
  | { kind: 'estimand'; project: ProjectRow; threadId: string }
  | { kind: 'dataset'; project: ProjectRow; hash: string }
);

/**
 * Every project in the sidebar by name, its estimands by question and its datasets by name, and the groups by name: a
 * plain case-insensitive substring, never a dataset's contents (rule 1). Most recent first: the open project, then by
 * when each was last opened; a group ranks with its most recent project. Archived groups and projects show only under
 * Archived, by name, the groups first and each project with its group's name (4.1). groups: archived ones too.
 */
export function searchResults(
  recent: RecentProject[],
  groups: ProjectGroup[],
  open: OpenProject | null,
  archived: readonly string[],
  tab: SearchTab,
  query: string,
): SearchResult[] {
  const needle = query.trim().toLocaleLowerCase();
  const hit = (text: string) => text.toLocaleLowerCase().includes(needle);
  const all = rows(recent, open);
  if (tab === 'archived')
    return [
      ...groups.filter((g) => g.archived && hit(g.name)).map((g): SearchResult => ({ kind: 'archivedGroup', key: `ag:${g.id}`, name: g.name, groupId: g.id })),
      ...all
        .filter((r) => archived.includes(r.id) && hit(r.name))
        .map(({ openedAt, ...project }): SearchResult => {
          const group = groups.find((g) => g.projects.includes(project.id))?.name ?? null;
          return { kind: 'archived', key: `a:${project.id}`, name: project.name, project, openedAt, group };
        }),
    ];
  const projects = all.filter((r) => !archived.includes(r.id));
  const ranked: [number, SearchResult][] = [];
  projects.forEach(({ openedAt, ...project }, rank) => {
    if (hit(project.name)) ranked.push([rank, { kind: 'project', key: `p:${project.id}`, name: project.name, project, openedAt }]);
    for (const e of project.estimands) if (hit(e.question)) ranked.push([rank, { kind: 'estimand', key: `e:${project.id}:${e.id}`, name: e.question, project, threadId: e.id }]);
    for (const d of project.datasets) if (hit(d.name)) ranked.push([rank, { kind: 'dataset', key: `d:${project.id}:${d.hash}`, name: d.name, project, hash: d.hash }]);
  });
  for (const group of groups.filter((g) => !g.archived)) {
    const rank = Math.min(projects.length, ...group.projects.map((id) => projects.findIndex((p) => p.id === id)).filter((i) => i !== -1));
    if (hit(group.name)) ranked.push([rank, { kind: 'group', key: `g:${group.id}`, name: group.name, groupId: group.id }]);
  }
  return ranked
    .filter(([, r]) => tab === 'all' || r.kind === tab)
    .toSorted(([a], [b]) => a - b)
    .map(([, r]) => r);
}

/** The name a screen's place is kept under (ui/place). */
export const screenKey = (route: Route): string => {
  switch (route.screen) {
    case 'start':
      return 'start';
    case 'settings':
      return `settings/${route.page}`;
    case 'dataset':
      return stepScreen(route.dataset, route.step);
    case 'estimand':
      return `estimand/${route.threadId}/${route.step}`;
  }
};
