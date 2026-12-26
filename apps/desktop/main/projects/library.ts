// The recent projects list with its archived marks, the project groups and the sidebar's layout, kept in the app's
// settings folder and never in a .ctrs file (§7).
import {
  projectGroup,
  projectPlace,
  recentProject,
  sidebarLayout,
  type Project,
  type ProjectGroup,
  type ProjectPlace,
  type RecentProject,
  type SidebarLayout,
} from '@ceteris/contracts';
import { projectSummary, sameValue } from '@ceteris/project';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { parseJson, readText, serial, writeAtomic } from './files';

// archived: project ids; a mark without a recent entry is dropped with it.
const library = z.strictObject({
  recent: z.array(recentProject),
  archived: z.array(z.string().min(1)),
  groups: z.array(projectGroup),
  places: z.record(z.string(), projectPlace),
  sidebar: sidebarLayout,
});
type Library = z.infer<typeof library>;

const ungroup = (groups: ProjectGroup[], projectId: string) => groups.map((g) => ({ ...g, projects: g.projects.filter((p) => p !== projectId) }));
/** Into one group, or out of every group with null: a project is in at most one. */
function movedTo(groups: ProjectGroup[], projectId: string, groupId: string | null): ProjectGroup[] {
  if (groupId !== null) groupOf(groups, groupId);
  return ungroup(groups, projectId).map((g) => (g.id === groupId ? { ...g, projects: [...g.projects, projectId] } : g));
}
const fileWith = (groups: ProjectGroup[], projectId: string, original: string) =>
  groups.map((g) => (g.projects.includes(original) && !g.projects.includes(projectId) ? { ...g, projects: [...g.projects, projectId] } : g));
/** A project back in the sidebar brings its group's row back with it (4.1). */
const unhideGroupOf = (groups: ProjectGroup[], projectId: string) => groups.map((g) => (g.archived && g.projects.includes(projectId) ? { ...g, archived: false } : g));

const entryOf = (project: Project, file: string | null, openedAt: string): RecentProject => ({
  id: project.id,
  path: file,
  name: project.name,
  openedAt,
  createdAt: project.createdAt,
  ...projectSummary(project),
});

function groupOf(groups: ProjectGroup[], groupId: string): ProjectGroup {
  const group = groups.find((g) => g.id === groupId);
  if (!group) throw new Error('That group no longer exists.');
  return group;
}

export function libraryFile(userData: string) {
  const file = path.join(userData, 'projects.json');
  const fresh: Library = { recent: [], archived: [], groups: [], places: {}, sidebar: { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } } };
  /** A list Ceteris can't read is set aside under a dated name, never overwritten, and the app starts a fresh one. */
  const read = async (): Promise<Library> => {
    const text = await readText(file);
    if (text === null) return fresh;
    try {
      return parseJson(library, text, 'projects.json');
    } catch {
      await rename(file, path.join(userData, `projects.unreadable-${new Date().toISOString().replaceAll(':', '-')}.json`));
      return fresh;
    }
  };
  /** One read-modify-write at a time; an edit that returns the library unchanged writes nothing. */
  const update = (edit: (current: Library) => Library) =>
    serial(file, async () => {
      const current = await read();
      const next = edit(current);
      if (next !== current) await writeAtomic(file, JSON.stringify(next));
    });

  return {
    recent: async (): Promise<RecentProject[]> => (await serial(file, read)).recent.toSorted((a, b) => b.openedAt.localeCompare(a.openedAt)),
    groups: async (): Promise<ProjectGroup[]> => (await serial(file, read)).groups,
    group: async (groupId: string): Promise<ProjectGroup> => groupOf((await serial(file, read)).groups, groupId),
    entry: async (projectId: string): Promise<RecentProject | undefined> => (await serial(file, read)).recent.find((r) => r.id === projectId),
    /**
     * Opening an archived project brings it back (4.1). file: null for a project with no file; groupId: the group it goes
     * into, if any; original: the project it is a copy of, whose group it joins. One write, so a failed one changes nothing.
     */
    opened: (project: Project, file: string | null, openedAt: string, { groupId = null, original }: { groupId?: string | null; original?: string } = {}) =>
      update((l) => {
        const groups = original !== undefined ? fileWith(l.groups, project.id, original) : groupId !== null ? movedTo(l.groups, project.id, groupId) : l.groups;
        const recent = [entryOf(project, file, openedAt), ...l.recent.filter((r) => r.id !== project.id && (file === null || r.path !== file))];
        return { ...l, recent, archived: l.archived.filter((id) => id !== project.id && recent.some((r) => r.id === id)), groups: unhideGroupOf(groups, project.id) };
      }),
    wrote: (project: Project) =>
      update((l) => {
        const before = l.recent.find((r) => r.id === project.id);
        if (!before) return l;
        const after = entryOf(project, before.path, before.openedAt);
        return sameValue(before, after) ? l : { ...l, recent: l.recent.map((r) => (r === before ? after : r)) };
      }),
    place: async (projectId: string): Promise<ProjectPlace | null> => (await serial(file, read)).places[projectId] ?? null,
    closedAt: (projectId: string, place: ProjectPlace | null) =>
      update((l) => (place === null ? l : { ...l, places: { ...l.places, [projectId]: place } })),
    /** Remove from list: the file stays on disk, and in its group should it be opened again. */
    forget: (projectId: string) =>
      update((l) => {
        if (l.recent.some((r) => r.id === projectId && r.path === null)) throw new Error('That project has no file, so removing it from the list would lose it: delete it instead.');
        const recent = l.recent.filter((r) => r.id !== projectId);
        return { ...l, recent, archived: l.archived.filter((id) => recent.some((r) => r.id === id)) };
      }),
    discard: (projectId: string) =>
      update((l) => ({
        ...l,
        recent: l.recent.filter((r) => r.id !== projectId),
        archived: l.archived.filter((id) => id !== projectId),
        groups: ungroup(l.groups, projectId),
        places: Object.fromEntries(Object.entries(l.places).filter(([id]) => id !== projectId)),
      })),
    archived: async (): Promise<string[]> => (await serial(file, read)).archived,
    /** Archive or bring back a project in the recent list; only the mark changes, never its file. */
    archive: (projectId: string, archived: boolean) =>
      update((l) => {
        if (!l.recent.some((r) => r.id === projectId)) throw new Error('That project isn’t in the list.');
        const others = l.archived.filter((id) => id !== projectId);
        return archived ? { ...l, archived: [...others, projectId] } : { ...l, archived: others, groups: unhideGroupOf(l.groups, projectId) };
      }),
    /** open: the open project's id, read in the same turn as the group so a move in between can't slip past. */
    archiveGroup: (groupId: string, archived: boolean, open: () => string | null) =>
      update((l) => {
        const { projects } = groupOf(l.groups, groupId);
        const opened = open();
        if (archived && opened !== null && projects.includes(opened)) throw new Error('A project in that group is open: close it before archiving the group.');
        const others = l.archived.filter((id) => !projects.includes(id));
        const listed = projects.filter((id) => l.recent.some((r) => r.id === id));
        return { ...l, archived: archived ? [...others, ...listed] : others, groups: l.groups.map((g) => (g.id === groupId ? { ...g, archived } : g)) };
      }),
    sidebar: async (): Promise<SidebarLayout> => (await serial(file, read)).sidebar,
    setSidebar: (sidebar: SidebarLayout) => update((l) => (sameValue(l.sidebar, sidebar) ? l : { ...l, sidebar })),
    async createGroup(name: string): Promise<ProjectGroup> {
      const group = { id: randomUUID(), name, projects: [], archived: false };
      await update((l) => ({ ...l, groups: [...l.groups, group] }));
      return group;
    },
    renameGroup: (groupId: string, name: string) =>
      update((l) => {
        groupOf(l.groups, groupId);
        return { ...l, groups: l.groups.map((g) => (g.id === groupId ? { ...g, name } : g)) };
      }),
    deleteGroup: (groupId: string) => update((l) => ({ ...l, groups: l.groups.filter((g) => g.id !== groupId) })),
    move: (projectId: string, groupId: string | null) =>
      update((l) => {
        const groups = movedTo(l.groups, projectId, groupId);
        return { ...l, groups: l.archived.includes(projectId) ? groups : unhideGroupOf(groups, projectId) };
      }),
  };
}
