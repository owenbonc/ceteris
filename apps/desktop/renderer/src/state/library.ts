import type { ProjectGroup, Settings, SidebarLayout } from '@ceteris/contracts';
import { plainMessage } from './failure';
import { actions } from './index';
import { close, quit } from './session';
import { api, set, state } from './store';
import { queue, queuedOpen, reader } from './writes';

let loading = false;
// Whether the layout on screen is main's answer, so a failed read's start layout never overwrites the stored one.
let sidebarRead = false;

let settingsSaved: Settings | null = null;
const readSettings = reader(async () => {
  const settings = await api().invoke('settings:get');
  settingsSaved = settings;
  set({ settings });
  return settings;
});
const readSidebar = reader(async () => {
  const sidebar = await api().invoke('sidebar:get');
  sidebarRead = true;
  set({ sidebar, sidebarShown: sidebar });
});
const unread = (what: string, error: unknown) => new Error(`Ceteris couldn’t read your ${what}, so it changed nothing: ${plainMessage(error)}`, { cause: error });

/** Settings, the recent list, groups and crash leftovers, read once when the first screen subscribes, each on its own. */
export function load(): void {
  if (loading) return;
  loading = true;
  api().on('app:closeRequested', () => void quit().catch(actions.fail));
  readSettings().then(() => {
    void pruneViews().catch(actions.fail);
  }, actions.fail);
  readSidebar().catch(actions.fail);
  api().invoke('project:recoverable').then((recoverable) => {
    set({ recoverable });
  }, actions.fail);
  void refreshLibrary();
}

// Whether the recent list on screen is main's answer, not the empty stand-in a failed read leaves.
let libraryRead = false;

export async function refreshLibrary(): Promise<void> {
  try {
    const [recent, archived, groups] = await Promise.all([api().invoke('project:recent'), api().invoke('project:archived'), api().invoke('groups:list')]);
    set({ recent, archived, groups: groups.filter((g) => !g.archived), archivedGroups: groups.filter((g) => g.archived) });
    libraryRead = true;
    await pruneViews();
  } catch (error) {
    set({ recent: state.recent ?? [] });
    actions.fail(error);
  }
}

const queuedSettings = queue();

/**
 * Views of projects the library no longer lists go, however they left it (forgotten, deleted, replaced by main, or before
 * this run); the open project's always stays. Only on a library main answered, and nothing is written when none goes.
 */
async function pruneViews(): Promise<void> {
  if (!state.settings || !state.recent || !libraryRead) return;
  const listed = new Set([...state.recent.map((r) => r.id), state.session?.project.id]);
  const views = Object.entries(state.settings.projectViews);
  const kept = views.filter(([id]) => listed.has(id));
  if (kept.length < views.length) await actions.setSettings({ projectViews: Object.fromEntries(kept) });
}
const queuedSidebar = queue();

export const libraryActions = {
  async renameListedProject(projectId: string, name: string): Promise<void> {
    await api().invoke('project:rename', { projectId, name });
    await refreshLibrary();
  },

  async forgetProject(projectId: string): Promise<void> {
    await api().invoke('project:forget', { projectId });
    await refreshLibrary();
  },

  /** Delete project…, for a project with no file: main asks first, and only a Delete there removes it. */
  async deleteProject(projectId: string): Promise<void> {
    if (await api().invoke('project:delete', { projectId })) await refreshLibrary();
  },

  /** Archiving the open project closes it first, as Close does, so every change reaches its file (4.1). */
  async archiveProject(projectId: string, archived: boolean): Promise<void> {
    await queuedOpen(async () => {
      if (archived && state.session?.project.id === projectId) await close();
      await api().invoke('project:archive', { projectId, archived });
    });
    await refreshLibrary();
  },

  async archiveGroup(groupId: string, archived: boolean): Promise<void> {
    await queuedOpen(async () => {
      const openId = state.session?.project.id;
      // Main's list, not the sidebar's cached one, which a move just made may not have reached.
      if (archived && openId !== undefined && (await api().invoke('groups:list')).find((g) => g.id === groupId)?.projects.includes(openId)) await close();
      await api().invoke('groups:archive', { groupId, archived });
    });
    await refreshLibrary();
  },

  async revealProject(projectId: string): Promise<void> {
    await api().invoke('project:reveal', { projectId });
  },

  /**
   * Saves the layout at once; show puts it on screen, at once unless the caller holds that for a slide's frame. A layout
   * main fails to keep goes back, on screen too. Waits for the layout to be read, as setSettings does.
   */
  async setSidebarLayout(change: Partial<SidebarLayout>, show = (flip: () => void) => { flip(); }): Promise<void> {
    if (!sidebarRead) await readSidebar().catch((error: unknown) => { throw unread('sidebar layout', error); });
    const before = state.sidebar;
    const sidebar = { ...before, ...change };
    set({ sidebar });
    const saved = queuedSidebar(() => api().invoke('sidebar:set', sidebar));
    // The latest layout asked for, which a change made while this one waited for its frame has moved past.
    show(() => { set({ sidebarShown: state.sidebar }); });
    try {
      await saved;
    } catch (error) {
      if (state.sidebar === sidebar) set({ sidebar: before, sidebarShown: before });
      throw error;
    }
  },

  async createGroup(name: string): Promise<ProjectGroup> {
    const group = await api().invoke('groups:create', { name });
    await refreshLibrary();
    return group;
  },

  async renameGroup(groupId: string, name: string): Promise<void> {
    await api().invoke('groups:rename', { groupId, name });
    await refreshLibrary();
  },

  async deleteGroup(groupId: string): Promise<void> {
    await api().invoke('groups:delete', { groupId });
    await refreshLibrary();
  },

  async moveToGroup(projectId: string, groupId: string | null): Promise<void> {
    await api().invoke('groups:move', { projectId, groupId });
    await refreshLibrary();
  },

  /**
   * Takes the change at once onto the settings as they are now, so changes close together all stick, then saves it; one
   * main fails to save goes back, unless a later change is on top of it, whose own write decides.
   * Waits for the settings to be read, reading them again after a failed read, so the defaults never overwrite them.
   */
  async setSettings(change: Partial<Settings> | ((now: Settings) => Partial<Settings>)): Promise<void> {
    const read = state.settings ?? (await readSettings().catch((error: unknown) => { throw unread('settings', error); }));
    // A change that waited with this one may have landed first, on the settings the read set.
    const now = state.settings ?? read;
    const settings = { ...now, ...(typeof change === 'function' ? change(now) : change) };
    set({ settings });
    try {
      await queuedSettings(async () => {
        await api().invoke('settings:set', settings);
        settingsSaved = settings;
      });
    } catch (error) {
      if (state.settings === settings) set({ settings: settingsSaved });
      throw error;
    }
  },

  /** Retires a how-to hint when its action first happens; retiring it again, or before the settings are read, does nothing. */
  async retireTip(id: string): Promise<void> {
    const tipsDone = state.settings?.tipsDone;
    if (tipsDone && !tipsDone.includes(id)) await actions.setSettings({ tipsDone: [...tipsDone, id] });
  },
};
