// The recent projects list and the project groups, kept in the app's settings folder and never in a .ctrs file (§7).
import { projectGroup, projectPlace, recentProject, type Project, type ProjectGroup, type ProjectPlace, type RecentProject } from '@ceteris/contracts';
import { projectSummary, sameValue } from '@ceteris/project';
import { randomUUID } from 'node:crypto';
import { rename } from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { parseJson, readText, serial, writeAtomic } from './files';

// places: the step open when each project last closed, by project id (section 10).
const library = z.strictObject({ recent: z.array(recentProject), groups: z.array(projectGroup), places: z.record(z.string(), projectPlace) });
type Library = z.infer<typeof library>;

const ungroup = (groups: ProjectGroup[], projectId: string) => groups.map((g) => ({ ...g, projects: g.projects.filter((p) => p !== projectId) }));

const entryOf = (project: Project, file: string, openedAt: string): RecentProject => ({
  id: project.id,
  path: file,
  name: project.name,
  openedAt,
  ...projectSummary(project),
});

function groupOf(groups: ProjectGroup[], groupId: string): ProjectGroup {
  const group = groups.find((g) => g.id === groupId);
  if (!group) throw new Error('That group no longer exists.');
  return group;
}

export function libraryFile(userData: string) {
  const file = path.join(userData, 'projects.json');
  const fresh: Library = { recent: [], groups: [], places: {} };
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
    /** A project opened or saved at a path, as it is now: one entry per project, and one per file. */
    opened: (project: Project, file: string, openedAt: string) =>
      update((l) => ({
        ...l,
        recent: [entryOf(project, file, openedAt), ...l.recent.filter((r) => r.id !== project.id && r.path !== file)],
      })),
    /** A project written or renamed: its entry, if it has one, takes its name, stage, datasets and estimands. */
    wrote: (project: Project) =>
      update((l) => {
        const before = l.recent.find((r) => r.id === project.id);
        if (!before) return l;
        const after = entryOf(project, before.path, before.openedAt);
        return sameValue(before, after) ? l : { ...l, recent: l.recent.map((r) => (r === before ? after : r)) };
      }),
    place: async (projectId: string): Promise<ProjectPlace | null> => (await serial(file, read)).places[projectId] ?? null,
    /** The step open as the project closed; null keeps the one recorded before. */
    closedAt: (projectId: string, place: ProjectPlace | null) =>
      update((l) => (place === null ? l : { ...l, places: { ...l.places, [projectId]: place } })),
    /** Remove from list: the file stays on disk, and in its group should it be opened again. */
    forget: (file: string) => update((l) => ({ ...l, recent: l.recent.filter((r) => r.path !== file) })),
    /** A project deleted unsaved leaves the list, its group and its place. */
    discard: (projectId: string) =>
      update((l) => ({
        recent: l.recent.filter((r) => r.id !== projectId),
        groups: ungroup(l.groups, projectId),
        places: Object.fromEntries(Object.entries(l.places).filter(([id]) => id !== projectId)),
      })),
    /** Files a project in the group its original is in: Save As keeps the copy beside it. */
    fileWith: (projectId: string, original: string) =>
      update((l) => ({ ...l, groups: l.groups.map((g) => (g.projects.includes(original) ? { ...g, projects: [...g.projects, projectId] } : g)) })),
    async createGroup(name: string): Promise<ProjectGroup> {
      const group = { id: randomUUID(), name, projects: [] };
      await update((l) => ({ ...l, groups: [...l.groups, group] }));
      return group;
    },
    renameGroup: (groupId: string, name: string) =>
      update((l) => {
        groupOf(l.groups, groupId);
        return { ...l, groups: l.groups.map((g) => (g.id === groupId ? { ...g, name } : g)) };
      }),
    deleteGroup: (groupId: string) => update((l) => ({ ...l, groups: l.groups.filter((g) => g.id !== groupId) })),
    /** Into one group, or out of every group with null: a project is in at most one. */
    move: (projectId: string, groupId: string | null) =>
      update((l) => {
        if (groupId !== null) groupOf(l.groups, groupId);
        const groups = ungroup(l.groups, projectId).map((g) => (g.id === groupId ? { ...g, projects: [...g.projects, projectId] } : g));
        return { ...l, groups };
      }),
  };
}
