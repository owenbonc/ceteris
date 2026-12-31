import { datasetStep, estimandStep, type InitResult, type OpenedProject, type Project, type ProjectPlace, type Thread } from '@ceteris/contracts';
import * as domain from '@ceteris/project';
import { isolated } from '../ui/name';
import { loadingWhile, loadShown, read, scripts } from './datasets';
import { theBridge, versions } from './engine';
import { fail, plainMessage, trying } from './failure';
import { refreshLibrary } from './library';
import { api, current, navigate, newId, now, seated, set, state, type Route, type Session, type StartInput } from './store';
import { append, catchUp, CLOSED, keepTyped, open, queued, queuedOpen, replaceOpen, save, SAVING, take, unsaved, write } from './writes';

const closedListeners = new Set<() => void>();
/** Calls closed each time the open project closes, before another opens: for what is kept only while one is open. */
export function onProjectClosed(closed: () => void): void {
  closedListeners.add(closed);
}

/** Where an opened project lands: place, while that step is still reached, else the furthest step it reached (section 10). */
function landing(project: Project, place: ProjectPlace | null): Route {
  if (place?.screen === 'dataset' && project.reached[place.dataset]?.includes(place.step)) return place;
  const thread = place?.screen === 'estimand' ? project.threads.find((t) => t.id === place.threadId) : undefined;
  if (place?.screen === 'estimand' && thread && (place.step === 'estimand' || thread.reached.includes(place.step))) return place;
  return furthest(project);
}

/** The furthest step reached in its latest estimand, else in its latest dataset. */
function furthest(project: Project): Route {
  const thread = project.threads.at(-1);
  if (thread) return { screen: 'estimand', threadId: thread.id, step: estimandStep.options.findLast((s) => thread.reached.includes(s)) ?? 'estimand' };
  const hash = project.datasets.at(-1)?.meta.hash;
  const reached = hash === undefined ? [] : (project.reached[hash] ?? []);
  if (hash) return { screen: 'dataset', dataset: hash, step: datasetStep.options.findLast((s) => reached.includes(s)) ?? 'data' };
  return { screen: 'start', groupId: null };
}

/** rows: those of the lost runs that Ceteris made for a standard robustness row, which Robustness makes again (5.8). */
const lostWarning = (lost: number, rows: number) => {
  const models = lost - rows;
  const some = (n: number, what: string, then = '') => (n === 0 ? [] : [`${String(n)} ${what}${n === 1 ? '' : 's'}${then}`]);
  const them = [...some(models, 'model', ' estimated then'), ...some(rows, 'standard robustness row')].join(' and ');
  const again = [
    ...(models === 0 ? [] : [models === 1 ? 'Estimate the model again on Model to have it back.' : 'Estimate the models again on Model to have them back.']),
    ...(rows === 0 ? [] : [`Robustness fills the row${rows === 1 ? '' : 's'} in again when you open it.`]),
  ];
  return `The last changes before Ceteris failed to save this project weren’t kept: ${them} ${lost === 1 ? 'is' : 'are'} in its log but not in the project. ${again.join(' ')}`;
};

const unmatchedWarning = ({ estimand: { text }, cards }: Thread): string[] => {
  const answers = domain.unmatchedAnswers(cards, (name) => isolated(name, [name]));
  return answers.length === 0
    ? []
    : [`${text ? `“${text}”` : 'An estimand'}: these answers on Check were saved under a name alone, so they can’t be matched to your data: ${answers.join(', ')}. Answer them again on Check, then mark each card as reasoned through.`];
};

/** Opens saved at route, or where its place lands once the log has decided its locks. */
function enter(saved: OpenedProject, route?: Route): void {
  replaceOpen();
  const project = domain.reopened(saved.project, saved.log);
  // What the log decided is written before a file is made from the working copy.
  open.unwritten = !domain.sameValue(project, saved.project);
  const lost = [...domain.lostRuns(project, saved.log)];
  const warnings = [
    ...saved.warnings,
    ...(lost.length === 0 ? [] : [lostWarning(lost.length, lost.filter((id) => domain.appMade(saved.log, id)).length)]),
    ...project.threads.flatMap(unmatchedWarning),
  ];
  const opened = { ...saved, project, warnings };
  theBridge().open(project);
  set({ session: opened, desks: seated({}, opened), route: route ?? landing(project, saved.place), recoverable: state.recoverable.filter((r) => r.projectId !== opened.project.id) });
  void refreshLibrary();
}

/**
 * Closes the open project once every change before it has reached the working copy; it never asks (5.11). A failed
 * write of the working copy or the file keeps it open. Closing again, or with none open, does nothing.
 */
export async function close(): Promise<void> {
  if (!state.session) return;
  const closing = open;
  keepTyped();
  // The step open as it closes, which reopening returns to (section 10).
  const { route } = state;
  const place = route.screen === 'dataset' || route.screen === 'estimand' ? route : null;
  await queued(async () => {
    if (closing !== open) return;
    const { project, path } = current();
    // A change whose own write failed after its entries is in the session alone, and main packs the working copy.
    await trying(SAVING, () => api().invoke('project:write', { project })).catch((error: unknown) => {
      throw unsaved(error);
    });
    if (closing.unwritten) closing.warned = null;
    closing.unwritten = false;
    const file = path === null ? null : { analysis: await scripts(project), versions: await versions() };
    await api().invoke('project:close', { projectId: project.id, file, place });
    // Words typed while it closed are too late: asking for them now has the app say so (5.11).
    keepTyped();
    closing.closedAs = project.id;
    replaceOpen();
    set({ session: null, desks: {}, loading: loadShown(), route: { screen: 'start', groupId: null } });
    for (const listener of closedListeners) listener();
  });
  void refreshLibrary();
}

/** How long a quit waits on the work queued before its close (the engine, a Save dialog) before it says so (5.11). */
const QUIT_WAIT_MS = 20_000;
/** The quit under way: closing the project, or stalled once it has said that it still waits. */
let quitting: 'closing' | 'stalled' | null = null;

/**
 * Quitting closes the open project as Close does, once the project starting or opening and every change before it are
 * done. When that fails the app stays open to say so, and asked again it leaves what it said it would. Past QUIT_WAIT_MS
 * it says it still waits: asked again it quits at once, else once the close is done. A quit asked while the first hasn't
 * answered waits for that answer (5.11).
 */
export async function quit(): Promise<void> {
  if (quitting === 'closing') return;
  if (quitting === null) {
    quitting = 'closing';
    const timer = setTimeout(() => {
      quitting = 'stalled';
      open.warned = null;
      fail(new Error(stillWaiting()));
    }, QUIT_WAIT_MS);
    let closing = open;
    try {
      // A project still starting or opening is open once its turn is done, so the close waits for it.
      await queuedOpen(() => Promise.resolve());
      await queued(() => Promise.resolve());
      closing = open;
      await close();
    } catch (error) {
      // An edit made while the close was under way is queued behind it, and has to land before the app can leave it.
      await queued(() => Promise.resolve());
      // Closed by another close meanwhile, the project has nothing left to say.
      const project = closing === open ? current().project : null;
      if (project && open.warned !== project) {
        open.warned = project;
        fail(unclosed(error));
        return;
      }
    } finally {
      clearTimeout(timer);
      quitting = null;
    }
  }
  await api().invoke('app:quit');
}

const stillWaiting = () =>
  `Ceteris has waited ${String(QUIT_WAIT_MS / 1000)} seconds for earlier work to finish (the engine, or a Save dialog still open), so this project isn’t closed yet. Ceteris quits once it is; quit again to leave now: Ceteris keeps every change it saved and offers it back when it next opens; a change still waiting then is lost${open.unwritten ? ', and so are the changes Ceteris couldn’t save' : ''}.`;

const unclosed = (error: unknown) =>
  new Error(
    `${plainMessage(error)} Quit again to leave it: ${open.unwritten ? 'the changes since Ceteris last saved this project aren’t in its working copy, so they are lost.' : 'Ceteris keeps your work and offers it back when it next opens.'}`,
    { cause: error },
  );

/** A new project from the start screen's composer, on the track its input picks (4.1). */
async function started({ question, dataset, groupId }: StartInput): Promise<void> {
  const text = question.trim();
  if (!text && !dataset) throw new Error('Type a question or attach a dataset to start.');
  const loaded = dataset && (await read(dataset));
  await queuedOpen(async () => {
    await close();
    const threadId = newId();
    // In the write queue's turn, so a quit meanwhile closes the project once it is there.
    await queued(async () => {
      const at = now();
      // Named after its first dataset or estimand (4.1); with both at once, the question says more.
      const name = text || (loaded ? loaded.meta.name.replace(/\.(csv|xlsx|xls|dta)$/i, '') : '');
      const created = domain.createProject({ id: newId(), name, track: loaded ? 'data-first' : 'question-first', now: at });
      const added = loaded ? domain.addDataset(created, { dataset: { meta: loaded.meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at }) : { project: created, entries: [] };
      const asked = text ? domain.newEstimand(added.project, { threadId, text, dataset: loaded ? loaded.meta.hash : null, now: at }) : { project: added.project, entries: [] };
      const { project } = asked;
      const entries = [...added.entries, ...asked.entries];
      await api()
        .invoke('project:create', { project, groupId, entries, ...(loaded && { data: { hash: loaded.meta.hash, name: loaded.name, bytes: loaded.bytes } }) })
        .catch((error: unknown) => {
          throw new Error(`Ceteris couldn’t start the project, so nothing was made. Try again: ${plainMessage(error)}`, { cause: error });
        });
      enter({ project, path: null, log: entries, warnings: [], place: null }, state.route);
    });
    navigate(loaded ? { screen: 'dataset', dataset: loaded.meta.hash, step: 'data' } : { screen: 'estimand', threadId, step: 'estimand' });
  });
}

export const sessionActions = {
  async start(input: StartInput): Promise<void> {
    if (input.dataset) await loadingWhile(input.dataset, null, () => started(input));
    else await started(input);
  },

  /**
   * Import project, or a project from the sidebar or Search: path null asks for the file first. groupId files it there,
   * and without one it keeps its group; place: the step to open it at, instead of where it was left.
   */
  async openProject(path: string | null, { groupId = null, place }: { groupId?: string | null; place?: ProjectPlace } = {}): Promise<void> {
    const file = path ?? (await api().invoke('project:pick'));
    if (file === null) return;
    await queuedOpen(async () => {
      await close();
      const opened = await api().invoke('project:open', { path: file, groupId, versions: await versions() });
      enter({ ...opened, place: place ?? opened.place });
    });
  },

  /** A .ctrs file the operating system asked to open, as Import project opens one: main keeps its path, by request. */
  async openRequested(request: string): Promise<void> {
    await queuedOpen(async () => {
      let running: InitResult['versions'];
      try {
        await close();
        running = await versions();
      } catch (error) {
        await api().invoke('app:openDropped', { request });
        throw error;
      }
      const opened = await api().invoke('app:openRequested', { request, versions: running });
      enter(opened);
    });
  },

  /** Opens a project from its working copy: a crash's leftover, or one with no file; place as for openProject. */
  async restoreProject(projectId: string, { place }: { place?: ProjectPlace } = {}): Promise<void> {
    await queuedOpen(async () => {
      await close();
      const opened = await api().invoke('project:restore', { projectId });
      enter({ ...opened, place: place ?? opened.place });
    });
  },

  /** A project from the sidebar or Search: from its file, or from its working copy when it has none (5.11). */
  openListed({ id, path }: { id: string; path: string | null }, options?: { place?: ProjectPlace }): Promise<void> {
    return path === null ? this.restoreProject(id, options) : this.openProject(path, options);
  },

  /** as: always ask where, for Save As; saved as another file, the project carries on under that file's new id. */
  async saveProject(as: boolean): Promise<void> {
    keepTyped();
    const save = async () => {
      await catchUp();
      const { project } = current();
      const [analysis, running] = await Promise.all([scripts(project), versions()]);
      const written = api().invoke('project:save', { projectId: project.id, as, analysis, versions: running }).then((saved) => {
        const session = current();
        if (saved) set({ session: { ...session, project: { ...session.project, id: saved.projectId }, path: saved.path } });
      });
      open.saving = written.catch(() => undefined);
      await written;
    };
    await open.queued(save, 'The project was closed before this finished, and every change to it is kept.');
    await refreshLibrary();
  },

  /**
   * The replication package (5.10): main zips the working copy's data and log with both scripts and the report, all made
   * in the package's turn, so a change still being made when it is asked for is in all of them.
   */
  exportPackage(reportOf: (session: Session) => Promise<string>): Promise<string | null> {
    return open.queued(async () => {
      await catchUp();
      const session = current();
      const [report, analysis, running] = await Promise.all([reportOf(session), scripts(session.project), versions()]);
      return api().invoke('project:exportPackage', { projectId: session.project.id, report, analysis, versions: running });
    }, 'The project this package was asked of is no longer open, so no replication package was saved.');
  },

  /** The warnings the project opened with stay dismissed while it is open, on every step. */
  dismissWarnings(): void {
    set({ session: { ...current(), warnings: [] } });
  },

  async closeProject(): Promise<void> {
    await close();
  },

  /** Archiving the open project closes it first, as Close does, so every change reaches its file (4.1). */
  async archiveProject(projectId: string, archived: boolean): Promise<void> {
    await queuedOpen(async () => {
      if (archived && state.session?.project.id === projectId) await close();
      await api().invoke('project:archive', { projectId, archived });
    });
    await refreshLibrary();
  },

  /** Remove from the list, closing the open project first as archiving does. */
  async forgetProject(projectId: string): Promise<void> {
    await queuedOpen(async () => {
      if (state.session?.project.id === projectId) await close();
      await api().invoke('project:forget', { projectId });
    });
    await refreshLibrary();
  },

  /** Delete project…, for a project with no file: main asks while it is still as it was, and only a Delete there closes and removes it. */
  async deleteProject(projectId: string): Promise<void> {
    if (!(await api().invoke('project:confirmDelete', { projectId }))) return;
    await queuedOpen(async () => {
      if (state.session?.project.id === projectId) await close();
      await api().invoke('project:delete', { projectId });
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

  /** Delete, for an estimand (5.4): the screen leaves the estimand with it, before the project is written, so no step shows without its estimand. */
  removeEstimand: (threadId: string): Promise<void> =>
    open.queued(async () => {
      const { project, log } = current();
      const next = domain.removeEstimand(project, { threadId, now: now(), log });
      await append(next);
      take(next);
      const { route } = state;
      if (route.screen === 'estimand' && route.threadId === threadId) navigate(furthest(next.project));
      await write(next.project).catch((error: unknown) => {
        fail(unsaved(error, ' The estimand is deleted all the same, and Ceteris tries again with your next change and when the project closes.'));
      });
    }),

  /** Renames the open project; one whose close was queued first is renamed by its id once it is closed. */
  renameProject(name: string): Promise<void> {
    const opened = open;
    return queued(async () => {
      if (opened === open) {
        await save({ project: domain.renameProject(current().project, name), entries: [] });
        return;
      }
      if (opened.closedAs === null) throw new Error(CLOSED);
      await api().invoke('project:rename', { projectId: opened.closedAs, name });
      await refreshLibrary();
    });
  },
};
