// The renderer's project store and the hooks every screen reads. The rule-5 bridge is private to this module: steps get
// masked views from the run actions and open results from `engine`, and only lock and promote reveal.
import {
  ESTIMATORS,
  SAMPLES,
  SIDEBAR_WIDTH,
  datasetStep,
  estimandStep,
  type Analysis,
  type CardState,
  type CeterisApi,
  type ChannelOutput,
  type CleanBlock,
  type ColumnRecipe,
  type Dataset,
  type DatasetMeta,
  type DatasetStep,
  type Estimand,
  type EstimandStep,
  type FrameKey,
  type HelperRequest,
  type HelperView,
  type InitResult,
  type LogEntry,
  type ModelSpec,
  type OpenedProject,
  type Panel,
  type PickedFile,
  type PipelineResult,
  type Project,
  type ProjectGroup,
  type ProjectPlace,
  type RecentProject,
  type Run,
  type RunView,
  type SampleName,
  type Settings,
  type SidebarLayout,
  type TermRecipe,
  type TestRequest,
  type TestView,
  type Thread,
} from '@ceteris/contracts';
import { EngineError, createBridge, isRefusal, wentUnanswered, type Bridge, type Waiting } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { useSyncExternalStore } from 'react';
import { unmatchedAnswers } from '../workflows/regression/check/answers';

/**
 * Where the main area is. start: the composer for a new project, filed in a group when groupId is set (4.1). settings:
 * General or one of Help's pages (5.13); entry: the Why page's entry an info link opened.
 */
export type Route =
  | { screen: 'start'; groupId: string | null }
  | { screen: 'dataset'; dataset: string; step: DatasetStep }
  | { screen: 'estimand'; threadId: string; step: EstimandStep }
  | { screen: 'settings'; page: SettingsPage; entry?: string };
export type SettingsPage = 'general' | 'about' | 'howto' | 'why';

/** The open project: its state, file path (null until first saved), log and the warnings it opened with. */
export type Session = { project: Project; path: string | null; log: LogEntry[]; warnings: string[] };

/** What the start screen's composer sends: the app picks the track from it (4.1). */
export type StartInput = { question: string; dataset: DatasetSource | null; groupId: string | null };
export type DatasetSource = { file: PickedFile } | { sample: SampleName };

/** A working copy a crash left behind, which the app offers to restore (5.11). */
export type Recoverable = ChannelOutput<'project:recoverable'>[number];

export type EngineStatus =
  | { state: 'starting' }
  | ({ state: 'ready' } & InitResult)
  | { state: 'failed' };

type State = {
  route: Route;
  session: Session | null;
  /** null until main has answered, so nothing that depends on an empty list shows early. */
  recent: RecentProject[] | null;
  archived: string[];
  /** The groups in the sidebar; archivedGroups: those Archive group took out of it, which Search lists under Archived. */
  groups: ProjectGroup[];
  archivedGroups: ProjectGroup[];
  /** The sidebar's layout as saved; sidebarShown: as on screen, behind it only while a swap's slide waits for its frame. */
  sidebar: SidebarLayout;
  sidebarShown: SidebarLayout;
  recoverable: Recoverable[];
  /** null until main has answered, so no how-to hint flashes for a returning user. */
  settings: Settings | null;
  engine: EngineStatus;
  /** What a request has waited so long for that the user is offered Stop: the engine to start, or to answer (section 8). */
  engineWaiting: Waiting;
  /** An action that failed, in main's words, shown until the user dismisses it or its attempt goes through. */
  failure: { message: string; attempt: string | undefined } | null;
  /** The run on screen in each estimand, by thread id, which Model and Check share; forgotten when the project closes. */
  shown: Record<string, string>;
  /** The run an estimate gave while Model wasn't open, by thread id, until Model opens or the user puts a run on screen (5.6). */
  ready: Record<string, string | undefined>;
  /** What each estimand's last estimate is doing, by thread id, until it gives its model; forgotten when the project closes. */
  estimates: Record<string, Estimating | undefined>;
  /** The dataset the engine is reading, so the main area shows the Data step's skeleton until it lands (5.1). */
  loading: LoadingDataset | null;
};

/** of: the question and data it was asked on; error: why it gave no model, null while it is under way; changed: the user has changed the equation since; replaces: the lock on the model it changes (4.3). */
export type Estimating = { spec: ModelSpec; of: Asked | null; error: EngineError | null; changed: boolean; replaces: Lock | null };
type Lock = Thread['lockLog'][number];
type Asked = { estimand: Estimand; dataset: Dataset };

/** bytes: the file's size, null for a bundled sample. */
export type LoadingDataset = { name: string; format: DatasetMeta['format']; bytes: number | null };

const concise: Settings = { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: SIDEBAR_WIDTH.start, projectViews: {} };

const startLayout: SidebarLayout = { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };

let state: State = {
  route: { screen: 'start', groupId: null },
  session: null,
  recent: null,
  archived: [],
  groups: [],
  archivedGroups: [],
  sidebar: startLayout,
  sidebarShown: startLayout,
  recoverable: [],
  settings: null,
  engine: { state: 'starting' },
  engineWaiting: false,
  failure: null,
  shown: {},
  ready: {},
  estimates: {},
  loading: null,
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  load();
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function set(next: Partial<State>) {
  state = { ...state, ...next };
  state.route = opened(state.route, state.session);
  readyOnModel(state);
  saidOnModel(state);
  for (const listener of listeners) listener();
}

/** The one guard on every route to a step: an estimand's later steps open only once its page is complete (4.2, 5.4). */
function opened(route: Route, session: Session | null): Route {
  if (route.screen !== 'estimand' || route.step === 'estimand') return route;
  const thread = session?.project.threads.find((t) => t.id === route.threadId);
  return !thread || domain.pageComplete(thread) ? route : { ...route, step: 'estimand' };
}
const modelOnScreen = ({ route }: State) => (route.screen === 'estimand' && route.step === 'model' ? route.threadId : null);
/** An estimate asked for on Model takes the screen there and nowhere else, so nothing the user reads or locks on Check changes under them (rule 5). */
function readyOnModel(next: State): void {
  const on = modelOnScreen(next);
  const runId = on && next.ready[on];
  if (!runId) return;
  next.shown = { ...next.shown, [on]: runId };
  next.ready = { ...next.ready, [on]: undefined };
}
function asksOn({ session }: State, threadId: string): Asked | null {
  const thread = session?.project.threads.find((t) => t.id === threadId);
  return session && thread?.dataset ? { estimand: thread.estimand, dataset: domain.datasetOf(session.project, thread.dataset) } : null;
}
const sameAsked = (then: Asked, now: Asked, spec: ModelSpec) =>
  domain.sameRef(then.estimand.outcome, now.estimand.outcome) && domain.sameRef(then.estimand.focus, now.estimand.focus) && domain.readsTheSame(then.dataset, now.dataset, domain.specVariables(spec));
/** Model says why an estimate gave no model, so no notice over the step does too; a refusal is about its question and data, and goes with either or with Model (5.5). */
function saidOnModel(next: State): void {
  const on = modelOnScreen(next);
  if (on && next.failure?.attempt === estimating(on) && next.estimates[on]?.error) next.failure = null;
  const gone = Object.entries(next.estimates).filter(([threadId, asked]) => {
    if (!asked || !isRefusal(asked.error)) return false;
    const now = asksOn(next, threadId);
    return threadId !== on || !asked.of || !now || !sameAsked(asked.of, now, asked.spec);
  });
  if (gone.length > 0) next.estimates = { ...next.estimates, ...Object.fromEntries(gone.map(([threadId]) => [threadId, undefined])) };
}
const useStore = <T>(select: (current: State) => T): T => useSyncExternalStore(subscribe, () => select(state));

export const useRoute = () => useStore((s) => s.route);
export const useSession = () => useStore((s) => s.session);
export const useRecentProjects = () => useStore((s) => s.recent);
export const useArchived = () => useStore((s) => s.archived);
export const useGroups = () => useStore((s) => s.groups);
export const useArchivedGroups = () => useStore((s) => s.archivedGroups);
export const useSidebarLayout = () => useStore((s) => s.sidebarShown);
export const useRecoverable = () => useStore((s) => s.recoverable);
export const useSettings = () => useStore((s) => s.settings ?? concise);
export const useTipsDone = () => useStore((s) => s.settings?.tipsDone ?? null);
/** false until main has answered, so nothing saves the defaults over the user's settings. */
export const useSettingsLoaded = () => useStore((s) => s.settings !== null);
/** undefined until the settings have loaded, so a dismissed release never shows for a moment. */
export const useUpdateDismissed = () => useStore((s) => s.settings?.updateDismissed);
export const useEngineStatus = () => useStore((s) => s.engine);
export const useEngineWaiting = () => useStore((s) => s.engineWaiting);
export const useFailure = () => useStore((s) => s.failure?.message ?? null);
export const useLoadingDataset = () => useStore((s) => s.loading);

/**
 * The estimand's run on screen: the one last shown while it is still the estimand's, else the locked run, else the
 * latest that is no robustness row. Never a run the app made for a row, which is never the main model (5.6, 5.8).
 */
function shownOf({ session, shown }: State, threadId: string): Run | null {
  if (!session) return null;
  const thread = session.project.threads.find((t) => t.id === threadId);
  const runs = session.project.runs.filter((r) => r.threadId === threadId && !domain.rowMade(session.log, r.id));
  const rows = new Set(Object.values(thread?.robustness ?? {}).flatMap((row) => row.map((r) => r.runId)));
  return runs.find((r) => r.id === shown[threadId]) ?? runs.find((r) => r.id === thread?.lockedRunId) ?? runs.findLast((r) => !rows.has(r.id)) ?? runs.at(-1) ?? null;
}
export const useShownRun = (threadId: string) => useStore((s) => shownOf(s, threadId));
export const useEstimating = (threadId: string) => useStore((s) => s.estimates[threadId] ?? null);
export const shownRun = (threadId: string): Run | null => shownOf(state, threadId);
/** The run estimated since, which Check offers beside the one it shows. */
export const useReadyRun = (threadId: string) =>
  useStore((s) => (s.ready[threadId] === shownOf(s, threadId)?.id ? null : (s.session?.project.runs.find((r) => r.id === s.ready[threadId]) ?? null)));

/** The lock in force, which another on the same run made later is not. */
export const lockOf = (thread: Thread): Lock | null => domain.lastLock(thread, thread.lockedRunId) ?? null;

function pin(threadId: string, runId: string): void {
  set({ shown: { ...state.shown, [threadId]: runId } });
}
/** The user's own choice of run, which no estimate that answered before it takes back. */
function show(threadId: string, runId: string): void {
  set({ shown: { ...state.shown, [threadId]: runId }, ready: { ...state.ready, [threadId]: undefined } });
}
function answered(threadId: string, runId: string): void {
  set({ ready: { ...state.ready, [threadId]: runId } });
}

/** An error in the user's words: Electron wraps an error from main in its own, and the user needs only main's. */
export const plainMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

/** What kind of answer the engine refused with; undefined when the error isn't the engine's. */
export const failureKind = (error: unknown) => (error instanceof EngineError ? error.failure.kind : undefined);

/** The attempt each error stopped, so that its notice goes once that goes through (section 10). */
const attempts = new WeakMap<Error, string>();
/** An error worded anew carries the attempt of its cause. */
const attemptOf = (error: unknown): string | undefined => (error instanceof Error ? (attempts.get(error) ?? attemptOf(error.cause)) : undefined);

/** The attempt at an alternative to a locked model: a notice about its refusal goes once either is through. */
const alternative = (lockedId: string, spec: ModelSpec): string => `alternative ${lockedId} ${JSON.stringify(spec)}`;
const estimating = (threadId: string): string => `estimate ${threadId}`;
/** The model an estimate was asked for, which its notice names: the equation on screen may be another by then. */
export function askedFor({ outcome, regressors, estimator, ...se }: ModelSpec): string {
  const by =
    estimator.kind === 'ols' ? [] : [estimator.kind === '2sls' ? `2SLS, instruments for ${estimator.endogenous}: ${estimator.instruments.join(', ')}` : `${domain.estimatorName(estimator.kind, true)} by ${estimator.unit}`];
  return `${outcome} on ${regressors.join(', ')} (${[...by, se.se === 'cluster' ? `clustered by ${se.clusterBy}` : `${se.se} SEs`].join('; ')})`;
}

/** Runs an estimate, kept in estimates until it gives its model; a refusal is about the terms asked with, so it is dropped once they have changed (5.5). */
async function kept<T>(threadId: string, spec: ModelSpec, replaces: Lock | null, job: () => Promise<T>): Promise<T> {
  const opened = sessions;
  const put = (now: Estimating | undefined, rest: Partial<State> = {}) => {
    set({ estimates: { ...state.estimates, [threadId]: now }, ...rest });
  };
  // Another asked for since has taken its place.
  const own = () => (state.estimates[threadId]?.spec === spec ? state.estimates[threadId] : undefined);
  put({ spec, of: asksOn(state, threadId), error: null, changed: false, replaces });
  try {
    const done = await job();
    if (own()) put(undefined);
    return done;
  } catch (error) {
    if (!(error instanceof EngineError)) {
      if (own()) put(undefined);
      throw error;
    }
    if (opened !== sessions) throw closedFirst();
    const now = own();
    if (now) put(now.changed && isRefusal(error) ? undefined : { ...now, error }, modelOnScreen(state) === threadId ? {} : { failure: { message: `${askedFor(spec)}: ${plainMessage(error)}`, attempt: estimating(threadId) } });
    throw error;
  }
}

/** Runs job as an attempt; an error that a narrower attempt inside it has named keeps that name. */
async function trying<T>(attempt: string, job: () => Promise<T>): Promise<T> {
  try {
    const done = await job();
    if (state.failure?.attempt === attempt) set({ failure: null });
    return done;
  } catch (error) {
    if (error instanceof Error && attemptOf(error) === undefined) attempts.set(error, attempt);
    throw error;
  }
}

const closedListeners = new Set<() => void>();
/** Calls closed each time the open project closes, before another opens: for what is kept only while one is open. */
export function onProjectClosed(closed: () => void): void {
  closedListeners.add(closed);
}

const api = (): CeterisApi => window.ceteris;
const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

function current(): Session {
  if (!state.session) throw new Error('No project is open.');
  return state.session;
}

let loading = false;
// Whether the layout on screen is main's answer, so a failed read's start layout never overwrites the stored one.
let sidebarRead = false;

/** One read at a time: a change waits for the read in flight, and after a failed one starts another. */
function reader<T>(read: () => Promise<T>): () => Promise<T> {
  let reading: Promise<T> | null = null;
  return () =>
    (reading ??= read().catch((error: unknown) => {
      reading = null;
      throw error;
    }));
}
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
function load(): void {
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

async function refreshLibrary(): Promise<void> {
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

/** Runs each job once every earlier one in its queue is done, whether or not it failed. */
function queue(): <T>(job: () => Promise<T>) => Promise<T> {
  let last: Promise<unknown> = Promise.resolve();
  return (job) => {
    const next = last.then(job);
    last = next.catch(() => undefined);
    return next;
  };
}
const queued = queue();
// Opening, starting and archiving close the open project first, one at a time, so none is left half open by the next.
const queuedOpen = queue();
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

/**
 * Makes a change to the open project once every earlier one is done, from the state they left: its entries are
 * appended first, then the session takes it and the working copy autosaves it, so a failed append leaves no trace.
 * opened: the session it was begun in, for one that waited on the engine first.
 */
const persist = <C extends domain.Change>(change: (project: Project) => C, opened = sessions): Promise<C> => queuedHere(() => save(change(current().project)), { opened });

/** A job on the open project in its turn, refused once that project has closed; opened: the session it was begun in. */
function queuedHere<T>(job: () => Promise<T>, { opened = sessions, closed }: { opened?: number; closed?: string } = {}): Promise<T> {
  return queued(() => {
    stillOpen(opened, closed);
    return job();
  });
}

/**
 * Opens the estimand made. One that is in the project though its save failed opens too, the failure said over it: left
 * where they were, the user would make it a second time (5.11).
 */
async function opensEstimand(threadId: string, made: Promise<unknown>): Promise<void> {
  const held = () => state.session?.project.threads.some((t) => t.id === threadId) ?? false;
  await made.catch((error: unknown) => {
    if (!held()) throw error;
    actions.fail(error);
  });
  if (held()) actions.navigate({ screen: 'estimand', threadId, step: 'estimand' });
}

const closedFirst = (then = 'so nothing was changed') => new Error(`The project was closed before this finished, ${then}.`);

/** Refuses what was begun in a project since closed, so nothing of it goes into the next one (5.11). */
function stillOpen(session: number, then?: string): void {
  if (session !== sessions) throw closedFirst(then);
}

/**
 * persist's body, for a job already in the queue. The log is the record: a change stands once its entries are on disk,
 * and what the log decides reopens from the log (enter), so a failed project write after them never contradicts it.
 */
async function save<C extends domain.Change>(next: C): Promise<C> {
  const { project } = current();
  await append(next);
  take(next);
  // A change that changes nothing still saves what an earlier write couldn't.
  if (next.project !== project || unwritten) {
    await write(next.project).catch((error: unknown) => {
      throw unsaved(error, ' Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    });
  }
  return next;
}

/** save, for a change that shows all the same when only its save failed: that is said, and what follows goes on (5.11). */
async function saveShown(next: domain.Change): Promise<void> {
  const { log } = current();
  await save(next).catch((error: unknown) => {
    // Taking a change always makes a new log, though the project itself may stay the same.
    if (current().log === log) throw error;
    actions.fail(error);
  });
}

async function append({ project, entries }: domain.Change, failed = 'nothing was changed'): Promise<void> {
  if (entries.length === 0) return;
  await api()
    .invoke('project:appendLog', { projectId: project.id, entries })
    .catch((error: unknown) => {
      throw new Error(`Ceteris couldn’t write to this project’s log, so ${failed}. Try again: ${plainMessage(error)}`, { cause: error });
    });
}

function take({ project, entries }: domain.Change): void {
  const session = current();
  set({ session: { ...session, project, log: [...session.log, ...entries] } });
}

async function write(project: Project): Promise<void> {
  unwritten = true;
  await trying(SAVING, () => api().invoke('project:write', { project }));
  unwritten = false;
  warned = null;
}

/** A Save under way, which gives the project another id as Save As: what is asked of main outside its queue waits for it. */
let saving: Promise<unknown> = Promise.resolve();

/** The open project once no Save is under way, for work that must not wait for the whole queue: the queue may wait on it. */
async function settled(): Promise<Project> {
  await saving;
  // Only work begun in a project asks, so with none open its project closed first.
  if (!state.session) throw closedFirst();
  return state.session.project;
}

/** Main makes a file from the working copy, so what an autosave couldn't put there goes first; failing again, no file is written. */
async function catchUp(): Promise<void> {
  if (!unwritten) return;
  await write(current().project).catch((error: unknown) => {
    throw unsaved(error, ' No file was written, and your changes are still here.');
  });
}

const unsaved = (error: unknown, then = '') => new Error(`Ceteris couldn’t save the project: ${plainMessage(error).replace(/\.?$/, '.')}${then}`, { cause: error });

/** Every write holds the whole project, so any that goes through saves what an earlier one couldn't. */
const SAVING = 'saving the project';

/** Set while the latest of this session's project writes failed: its changes are in the session alone. */
let unwritten = false;

async function edit(change: (project: Project) => Project): Promise<void> {
  await persist((project) => ({ project: change(project), entries: [] }));
}

/** The blocks and recipes behind each hash the engine answered this session, newest last, so a lost frame can be rebuilt. */
const applied = { pipelines: new Map<string, CleanBlock[]>(), recipes: new Map<string, TermRecipe[]>() };
function remember<T>(kept: Map<string, T>, hash: string, value: T): void {
  kept.delete(hash);
  kept.set(hash, value);
  // shortcut: the last 48 of each, well past the engine's 8 frames; raise it if a step asks for older ones.
  for (const old of kept.keys()) if (kept.size > 48) kept.delete(old);
}

/** Datasets whose rows are being compared, one for each add, so the engine can be sent one again before the project holds it. */
const adding = new Set<{ meta: DatasetMeta; bytes: Uint8Array<ArrayBuffer> }>();

let booted: { bridge: Bridge; ready: () => Promise<InitResult> } | undefined;

/** A Stop while the engine starts replaces it, so its start is asked of the one that takes its place. */
const init = (bridge: Bridge): Promise<InitResult> =>
  bridge.request('init', {}).catch((error: unknown) => {
    if (error instanceof EngineError && error.failure.kind === 'cancelled') return init(bridge);
    throw error;
  });

/** The app's one engine behind the rule-5 bridge, booted on first use. Only actions.lock and actions.promote reveal. */
function boot(): NonNullable<typeof booted> {
  if (booted) return booted;
  const bridge = createBridge({
    restore: {
      async dataset(hash) {
        const project = await settled();
        const { meta, bytes } = [...adding].find((a) => a.meta.hash === hash) ?? { ...domain.datasetOf(project, hash), bytes: await api().invoke('project:readData', { projectId: project.id, hash }) };
        return { type: 'loadDataset', payload: { name: meta.name, format: fileFormatOf(meta), firstRow: meta.reading.firstRow, saved: { csv: meta.reading.csv, rows: meta.rows, columns: meta.columns.map((c) => c.name) }, bytes } };
      },
      pipeline(key) {
        const { project } = current();
        // A run's frame comes from its snapshots; any other frame from a pipeline applied this session.
        const clean = project.pipelines[key.pipeline] ?? applied.pipelines.get(key.pipeline);
        const terms = project.recipes[key.recipes] ?? applied.recipes.get(key.recipes);
        if (!clean || !terms) return Promise.reject(new Error('Ceteris no longer holds this cleaned data; open the step again to rebuild it.'));
        const { firstRow, csv } = domain.datasetOf(project, key.dataset).meta.reading;
        return Promise.resolve({ firstRow, csv, clean, terms });
      },
    },
    onWait: (engineWaiting) => {
      set({ engineWaiting });
    },
    async record(runId, results) {
      const { id: projectId } = await settled();
      await api().invoke('project:recordResults', { projectId, runId, results }).catch((error: unknown) => {
        throw new Error(`Ceteris couldn’t keep this model’s results in the project. Try again: ${plainMessage(error)}`, { cause: error });
      });
    },
  });
  const ready = reader(async () => {
    set({ engine: { state: 'starting' } });
    try {
      const result = await init(bridge);
      set({ engine: { state: 'ready', ...result } });
      return result;
    } catch (error) {
      set({ engine: { state: 'failed' } });
      throw error;
    }
  });
  ready().catch(() => undefined);
  return (booted = { bridge, ready });
}

/** Every use of the engine comes through here, so one that couldn't start is started again by the next (section 8). */
function theBridge(): Bridge {
  const { bridge, ready } = boot();
  if (state.engine.state === 'failed') ready().catch(() => undefined);
  return bridge;
}

/** The library versions the engine reported, which a project file records and opening one compares (5.11). */
const versions = async () => (await boot().ready()).versions;

/** Requests rule 5 never hides: rows, summary, health check, diagnose and the rest. Runs go through the actions. */
export const engine: Pick<Bridge, 'request' | 'cancel'> & { start(): void } = {
  /** Boots the engine now, so it is ready before a step asks; any request boots it too. */
  start() {
    theBridge();
  },
  async request(type, payload) {
    const result = await theBridge().request(type, payload);
    if (type === 'applyPipeline') {
      const { clean, terms } = payload as Parameters<typeof engine.request<'applyPipeline'>>[1];
      const { pipelineHash, recipeHash } = result as Awaited<ReturnType<typeof engine.request<'applyPipeline'>>>;
      remember(applied.pipelines, pipelineHash, clean);
      remember(applied.recipes, recipeHash, terms);
    }
    return result;
  },
  cancel() {
    booted?.bridge.cancel();
  },
};

/** A sample is the bundled CSV's bytes, kept in data/ like any loaded file, so a newer bundle can't change it. */
const fileFormatOf = ({ format }: DatasetMeta) => (format === 'sample' ? 'csv' : format);

/** The dataset's rows compared both ways with each of the others' (5.4). */
async function overlapWith(meta: DatasetMeta, bytes: Uint8Array<ArrayBuffer>, others: Dataset[]): Promise<Dataset['overlap']> {
  const share = async (a: DatasetMeta, b: DatasetMeta) => (await engine.request('compareRows', { a: domain.readAs(a), b: domain.readAs(b) })).share;
  const added = { meta, bytes };
  adding.add(added);
  return Promise.all(others.map(async ({ meta: other }) => ({ with: other.hash, share: await share(meta, other), reverse: await share(other, meta) }))).finally(() => adding.delete(added));
}

/** A dataset read by the engine, with the bytes and file name the project keeps in data/. */
async function read(source: DatasetSource): Promise<{ meta: DatasetMeta; bytes: Uint8Array<ArrayBuffer>; name: string }> {
  if ('file' in source) {
    const { name, format, bytes } = source.file;
    return { meta: await engine.request('loadDataset', { name, format, firstRow: null, saved: null, bytes }), bytes, name };
  }
  const { meta, bytes } = await engine.request('loadSample', { name: source.sample });
  return { meta, bytes, name: `${source.sample}.csv` };
}

const loads: LoadingDataset[] = [];

/** Shows the Data step's skeleton while any load runs, the latest one's, until each has landed or failed (5.1). */
async function loadingWhile<T>(source: DatasetSource, load: () => Promise<T>): Promise<T> {
  const shown: LoadingDataset = 'file' in source ? { ...source.file, bytes: source.file.bytes.length } : { name: SAMPLES[source.sample].label, format: 'sample', bytes: null };
  loads.push(shown);
  set({ loading: shown });
  try {
    return await load();
  } finally {
    loads.splice(loads.indexOf(shown), 1);
    set({ loading: loads.at(-1) ?? null });
  }
}

/** analysis.py and analysis.do, regenerated on every save (5.10); a project still saves when the engine can't write one. */
async function scripts(project: Project): Promise<Analysis> {
  const [python, stata] = await Promise.all([script('exportPython', project), script('exportStata', project)]);
  return { python, stata };
}

async function script(type: 'exportPython' | 'exportStata', project: Project, again = true): Promise<string> {
  try {
    return (await engine.request(type, { project: domain.withPrintedTests(project) })).script;
  } catch (error) {
    // Queued behind other work, it ends with that work's Stop or crash, through no fault of its own (section 8).
    if (again && wentUnanswered(error)) return script(type, project, false);
    // Python ends a line at \r\n, \r or \n, so each line of the message is commented, or its text would run.
    const note = `Ceteris couldn't write this script: ${error instanceof Error ? error.message : String(error)}`;
    const lines = note.split(/\r\n|\r|\n/);
    // Even in a comment Stata reads macros, and /* and /// carry it on to the next line.
    const commented = type === 'exportPython' ? lines.map((line) => `# ${line}`) : lines.map((line) => `* ${line.replace(/`/g, "'").replace(/\$/g, '$ ').replace(/(?<=[/*])(?=[/*])/g, ' ')}`);
    return `${commented.join('\n')}\n`;
  }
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

/** Counts each project opened or closed, so work begun in one never lands in the next. */
let sessions = 0;
/** The session the last close ended and its project, so a rename queued behind that close still reaches it. */
let closed: { session: number; projectId: string } | null = null;
/** The project as it was when a failed quit said what quitting again would leave behind; null once those words no longer hold. */
let warned: Project | null = null;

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
  const answers = unmatchedAnswers(cards);
  return answers.length === 0
    ? []
    : [`${text ? `“${text}”` : 'An estimand'}: these answers on Check were saved under a name alone, so they can’t be matched to your data: ${answers.join(', ')}. Answer them again on Check, then mark each card as reasoned through.`];
};

/** Opens saved at route, or where its place lands once the log has decided its locks. */
function enter(saved: OpenedProject, route?: Route): void {
  sessions++;
  // A run's lookedAt and panel and each estimand's lock, rows and small-sample rule are what the log says, so a project
  // write that failed after its entries reached the log reopens as the log has it (rule 2, rule 6, rule 10).
  const marked = saved.log.reduce((p, e) => (e.type === 'look' ? domain.markLooked(p, e) : p), saved.project);
  const looked = { ...marked, runs: marked.runs.map((r) => domain.underLogged(saved.log, r)) };
  const held = new Set(looked.runs.map((r) => r.id));
  // A lock on a run whose writes all failed is no lock: the project can't show that model, nor put an earlier one in its place.
  const lockOn = (thread: Thread, { lockedRunId, lockLog }: ReturnType<typeof domain.locks>): Thread =>
    lockedRunId !== null && held.has(lockedRunId) ? { ...thread, lockLog, lockedRunId, reached: domain.lockedSteps(thread.reached) } : { ...thread, lockLog, lockedRunId: null };
  const project = { ...looked, threads: looked.threads.map((t) => ({ ...lockOn(t, domain.locks(saved.log, t.id)), robustness: domain.rowsOf(saved.log, t.id, held), smallSample: t.smallSample || domain.smallSampleIn(saved.log, t.id) })) };
  // What the log decided is written before a file is made from the working copy.
  unwritten = !domain.sameValue(project, saved.project);
  const lost = [...domain.lostRuns(project, saved.log)];
  const warnings = [
    ...saved.warnings,
    ...(lost.length === 0 ? [] : [lostWarning(lost.length, lost.filter((id) => domain.appMade(saved.log, id)).length)]),
    ...project.threads.flatMap(unmatchedWarning),
  ];
  const opened = { ...saved, project, warnings };
  theBridge().open(project, opened.log);
  set({ session: opened, route: route ?? landing(project, saved.place), recoverable: state.recoverable.filter((r) => r.projectId !== opened.project.id) });
  void refreshLibrary();
}

/**
 * Closes the open project once every change before it has reached the working copy; it never asks (5.11). A failed
 * write of the working copy or the file keeps it open. Closing again, or with none open, does nothing.
 */
async function close(): Promise<void> {
  if (!state.session) return;
  const closing = sessions;
  // The step open as it closes, which reopening returns to (section 10).
  const { route } = state;
  const place = route.screen === 'dataset' || route.screen === 'estimand' ? route : null;
  await queued(async () => {
    if (closing !== sessions) return;
    const { project, path } = current();
    // A change whose own write failed after its entries is in the session alone, and main packs the working copy.
    await trying(SAVING, () => api().invoke('project:write', { project })).catch((error: unknown) => {
      throw unsaved(error);
    });
    if (unwritten) warned = null;
    unwritten = false;
    const file = path === null ? null : { analysis: await scripts(project), versions: await versions() };
    await api().invoke('project:close', { projectId: project.id, file, place });
    closed = { session: closing, projectId: project.id };
    sessions++;
    set({ session: null, shown: {}, ready: {}, estimates: {}, route: { screen: 'start', groupId: null } });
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
async function quit(): Promise<void> {
  if (quitting === 'closing') return;
  if (quitting === null) {
    quitting = 'closing';
    const timer = setTimeout(() => {
      quitting = 'stalled';
      warned = null;
      actions.fail(new Error(stillWaiting()));
    }, QUIT_WAIT_MS);
    try {
      // A project still starting or opening is open once its turn is done, so the close waits for it.
      await queuedOpen(() => Promise.resolve());
      await queued(() => Promise.resolve());
      await close();
    } catch (error) {
      // An edit made while the close was under way is queued behind it, and has to land before the app can leave it.
      await queued(() => Promise.resolve());
      const { project } = current();
      if (warned !== project) {
        warned = project;
        actions.fail(unclosed(error));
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
  `Ceteris has waited ${String(QUIT_WAIT_MS / 1000)} seconds for earlier work to finish (the engine, or a Save dialog still open), so this project isn’t closed yet. Ceteris quits once it is; quit again to leave now: Ceteris keeps every change it saved and offers it back when it next opens; a change still waiting then is lost${unwritten ? ', and so are the changes Ceteris couldn’t save' : ''}.`;

const unclosed = (error: unknown) =>
  new Error(
    `${plainMessage(error)} Quit again to leave it: ${unwritten ? 'the changes since Ceteris last saved this project aren’t in its working copy, so they are lost.' : 'Ceteris keeps your work and offers it back when it next opens.'}`,
    { cause: error },
  );

/**
 * Fits the run, refitting it after a reopen, then puts change (a lock or a row) and the run's first look in the log in
 * one append, so both are there or neither is. The session takes them once the bridge shows the run, so no screen reads
 * it still masked. change answers null once it no longer applies: nothing is logged, and the view stays as it was.
 */
async function reveal(runId: string, change: (project: Project) => domain.Change | null): Promise<RunView> {
  const opened = sessions;
  const bridge = theBridge();
  await bridge.estimate(current().project, runId);
  return queued(async () => {
    stillOpen(opened);
    const { project, log } = current();
    // Fitted again only if a change queued before this one, such as the small-sample rule switching on, asks for it.
    const view = await bridge.estimate(project, runId);
    const changed = change(project);
    if (!changed) return view;
    let next = changed;
    const seen = log.some((e) => e.type === 'look' && e.runId === runId);
    const shown = await bridge.reveal(runId, async (look) => {
      if (!seen) next = { project: domain.markLooked(next.project, look), entries: [...next.entries, look] };
      await append(next, 'nothing was changed and no result was shown');
    });
    take(next);
    // The look is logged, so the result shows whether or not the project saves.
    if (next.project !== project) {
      await write(next.project).catch((error: unknown) => {
        actions.fail(new Error(`The result shows and the project’s log has it, but Ceteris couldn’t save the project. It tries again with your next change and when the project closes: ${plainMessage(error)}`, { cause: error }));
      });
    }
    return shown;
  });
}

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
    actions.navigate(loaded ? { screen: 'dataset', dataset: loaded.meta.hash, step: 'data' } : { screen: 'estimand', threadId, step: 'estimand' });
  });
}

/** The model a draft asks for, before the engine has looked at the panel's periods. */
function wanted(threadId: string, draft: domain.ModelDraft): ModelSpec {
  const { dataset } = domain.threadOf(current().project, threadId);
  if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
  const made = domain.specToEstimate(domain.datasetOf(current().project, dataset), draft, 0);
  if ('refused' in made) throw new domain.DraftRefusedError(made);
  return made.spec;
}

/** The one way a draft becomes a model to estimate (P2.2): fixed and random effects only once the engine finds no repeated unit and period. */
async function specOn(dataset: Pick<Dataset, 'panel' | 'clean'>, key: FrameKey, draft: domain.ModelDraft): Promise<ModelSpec> {
  const panel = domain.panelNow(dataset);
  const periods = panel?.time && typeof draft.estimator === 'string' && ESTIMATORS[draft.estimator].byUnit ? (await engine.request('panelShape', { key, panel })).periods : null;
  const made = domain.specToEstimate(dataset, draft, periods?.repeats.count ?? 0);
  if ('refused' in made) throw new domain.DraftRefusedError(made);
  return made.spec;
}

export const actions = {
  navigate(route: Route): void {
    set({ route });
  },

  showRun: show,

  async start(input: StartInput): Promise<void> {
    if (input.dataset) await loadingWhile(input.dataset, () => started(input));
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
  openListed: ({ id, path }: { id: string; path: string | null }, options?: { place?: ProjectPlace }): Promise<void> =>
    path === null ? actions.restoreProject(id, options) : actions.openProject(path, options),

  /** as: always ask where, for Save As; saved as another file, the project carries on under that file's new id. */
  async saveProject(as: boolean): Promise<void> {
    const save = async () => {
      await catchUp();
      const { project } = current();
      const [analysis, running] = await Promise.all([scripts(project), versions()]);
      const written = api().invoke('project:save', { projectId: project.id, as, analysis, versions: running }).then((saved) => {
        const session = current();
        if (saved) set({ session: { ...session, project: { ...session.project, id: saved.projectId }, path: saved.path } });
      });
      saving = written.catch(() => undefined);
      await written;
    };
    await queuedHere(save, { closed: 'and every change to it is kept' });
    await refreshLibrary();
  },

  /**
   * The replication package (5.10): main zips the working copy's data and log with both scripts and the report, all made
   * in the package's turn, so a change still being made when it is asked for is in all of them.
   */
  exportPackage(reportOf: (session: Session) => Promise<string>): Promise<string | null> {
    const opened = sessions;
    return queued(async () => {
      if (opened !== sessions) throw new Error('The project this package was asked of is no longer open, so no replication package was saved.');
      await catchUp();
      const session = current();
      const [report, analysis, running] = await Promise.all([reportOf(session), scripts(session.project), versions()]);
      return api().invoke('project:exportPackage', { projectId: session.project.id, report, analysis, versions: running });
    });
  },

  /** The warnings the project opened with stay dismissed while it is open, on every step. */
  dismissWarnings(): void {
    set({ session: { ...current(), warnings: [] } });
  },

  async closeProject(): Promise<void> {
    await close();
  },

  /** Renames the open project; one whose close was queued first is renamed by its id once it is closed. */
  renameProject(name: string): Promise<void> {
    const opened = sessions;
    return queued(async () => {
      if (sessions === opened) {
        await save({ project: domain.renameProject(current().project, name), entries: [] });
        return;
      }
      if (closed?.session !== opened) throw closedFirst();
      await api().invoke('project:rename', { projectId: closed.projectId, name });
      await refreshLibrary();
    });
  },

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

  /** Shows a failed action where the user is looking, until dismissed or its attempt goes through. */
  fail: (error: unknown): void => {
    set({ failure: { message: plainMessage(error), attempt: attemptOf(error) } });
  },

  dismissFailure: (): void => {
    set({ failure: null });
  },

  /**
   * Loads another dataset, comparing its rows with each of the project's both ways (5.4); the same file twice is the same
   * dataset. Answers its hash, or null when another project opened while it loaded, which it then leaves alone.
   */
  addDataset: (source: DatasetSource): Promise<string | null> =>
    loadingWhile(source, async () => {
      const session = sessions;
      const { meta, bytes, name } = await read(source);
      if (session !== sessions) return null;
      const { project } = current();
      if (!project.datasets.some((d) => d.meta.hash === meta.hash)) {
        let overlap = await overlapWith(meta, bytes, project.datasets);
        if (session !== sessions) return null;
        // The bytes and the dataset in one turn, so a Save As in between can't leave the bytes behind under the old id.
        const landed = await queued(async () => {
          if (session !== sessions) return false;
          const others = current().project.datasets.filter((d) => d.meta.hash !== meta.hash);
          // One added since was compared with nothing, and one read again since on rows it no longer has.
          if (others.some((d) => !project.datasets.some((was) => was.meta.hash === d.meta.hash && was.meta.reading === d.meta.reading))) overlap = await overlapWith(meta, bytes, others);
          await api().invoke('project:addData', { projectId: current().project.id, hash: meta.hash, name, bytes }).catch((error: unknown) => {
            throw new Error(`Ceteris couldn’t keep a copy of ${name} in the project, so it wasn’t added. Try again: ${plainMessage(error)}`, { cause: error });
          });
          await saveShown(domain.addDataset(current().project, { dataset: { meta, clean: [], terms: [], overlap, recipeHistory: [], panel: null }, now: now() }));
          return true;
        });
        if (!landed) return null;
      }
      actions.navigate({ screen: 'dataset', dataset: meta.hash, step: 'data' });
      return meta.hash;
    }),

  /** Reads the dataset's file again with another first data row, while nothing is built on it (5.1). */
  setFirstRow: (hash: string, firstRow: number): Promise<void> =>
    trying(`first row ${hash}`, () =>
      queuedHere(async () => {
        const { project } = current();
        const fixed = domain.readingFixed(project, hash);
        if (fixed) throw new Error(`The first data row can’t change: ${fixed}.`);
        const { meta } = domain.datasetOf(project, hash);
        const bytes = await api().invoke('project:readData', { projectId: project.id, hash });
        const read = await engine.request('loadDataset', { name: meta.name, format: fileFormatOf(meta), firstRow, saved: null, bytes });
        const overlap = await overlapWith(read, bytes, project.datasets.filter((d) => d.meta.hash !== hash));
        await save(domain.rereadDataset(project, { meta: read, overlap, now: now() }));
      }),
    ),

  /**
   * Logs each Clean block that changed as a sample change, and answers what the engine said of the pipeline (5.2).
   * update runs on the pipeline as the queue reaches it, so a change queued earlier is never undone.
   */
  changeClean: (dataset: string, update: (clean: CleanBlock[]) => CleanBlock[]): Promise<PipelineResult> =>
    queuedHere(async () => {
      const at = now();
      const { clean: old, meta } = domain.datasetOf(current().project, dataset);
      const read = domain.readAs(meta);
      const clean = update(old);
      const change = (project: Project, pipelineHash: string) => domain.changeClean(project, { dataset, clean, pipelineHash, now: at });
      // The recipes follow the columns the new pipeline renames, so the engine builds them as the project will hold them.
      const { terms } = domain.datasetOf(change(current().project, '').project, dataset);
      const applied = await engine.request('applyPipeline', { ...read, clean, terms });
      // Only a Mark as missing and a Read as number turn text into numbers. A pipeline the engine refused shows no types to compare with.
      const marks = [...old, ...clean].some((b) => b.enabled && (b.kind === 'markMissing' || b.kind === 'readNumber'));
      const before = marks ? await engine.request('applyPipeline', { ...read, clean: old, terms: [] }).catch(() => null) : null;
      const next = change(current().project, applied.pipelineHash);
      await save(before ? { ...next, project: domain.followKinds(next.project, { dataset, clean: old, before: before.meta.columns, after: applied.meta.columns }) } : next);
      return applied;
    }),

  /** change runs on the dataset's terms as the queue reaches it, so an edit queued earlier is never undone. */
  changeTerms: (dataset: string, change: (terms: TermRecipe[]) => TermRecipe[]): Promise<void> =>
    edit((project) => domain.changeTerms(project, { dataset, terms: change(domain.datasetOf(project, dataset).terms) })),

  /** A built variable's recipe changed: saved as a new recipe, so earlier runs keep theirs (5.5). */
  changeRecipe: (dataset: string, from: string, recipe: TermRecipe): Promise<void> => edit((project) => domain.changeRecipe(project, { dataset, from, recipe })),

  /** A loaded column renamed from its details card: a Rename block in Clean, and the recipes built on it follow (5.2, 5.5). */
  async renameColumn(dataset: string, column: string, to: string): Promise<void> {
    const [blockId, at, opened] = [newId(), now(), sessions];
    const rename = (project: Project, pipelineHash: string) => domain.renameColumn(project, { dataset, column, to, blockId, pipelineHash, now: at });
    const { meta, clean, terms } = domain.datasetOf(rename(current().project, '').project, dataset);
    const { pipelineHash } = await engine.request('applyPipeline', { ...domain.readAs(meta), clean, terms });
    await persist((project) => rename(project, pipelineHash), opened);
  },

  /** A column's type, set on Data (5.1): a log names the variable it is the log of. It changes no data and no run. */
  setColumnType: (dataset: string, column: string, type: domain.ColumnType): Promise<void> =>
    edit((project) => domain.setColumnType(project, { dataset, column, type })),

  /** What a column is built from, named on Data (5.1); null clears it. It changes no data and no run. */
  setColumnRecipe: (dataset: string, column: string, recipe: ColumnRecipe | null): Promise<void> =>
    edit((project) => domain.setColumnRecipe(project, { dataset, column, recipe })),

  /** The Estimand page's Add a term (5.4): column is built from input too, keeping its type and form. */
  addBuiltFrom: (dataset: string, column: string, input: string): Promise<void> => edit((project) => domain.addBuiltFrom(project, { dataset, column, input })),

  /**
   * The dataset's panel in loaded-file names (P2.2); null removes it. It changes no data and no run. Fails with nothing
   * stored when the engine can't read the time column as a time. A function runs on the panel as the queue reaches it, so
   * it undoes no change queued earlier.
   */
  setPanel: (dataset: string, next: Panel | null | ((panel: Panel | null) => Panel | null)): Promise<void> =>
    queuedHere(async () => {
      const { project } = current();
      const panel = typeof next === 'function' ? next(domain.datasetOf(project, dataset).panel) : next;
      const change = domain.setPanel(project, { dataset, panel, now: now() });
      const { meta, clean, terms } = domain.datasetOf(change.project, dataset);
      const declared = domain.panelNow({ clean, panel });
      if (declared?.time) {
        const { pipelineHash, recipeHash } = await engine.request('applyPipeline', { ...domain.readAs(meta), clean, terms });
        await engine.request('panelShape', { key: { dataset, pipeline: pipelineHash, recipes: recipeHash }, panel: declared });
      }
      await save(change);
    }),

  /** Where the dataset came from (5.1); blank removes it. */
  setSource: (dataset: string, source: string): Promise<void> => edit((project) => domain.setSource(project, { dataset, source })),

  /** A column's plain-English description (5.1), from its details card; it changes no data and no run. */
  describeColumn: (dataset: string, column: string, description: string): Promise<void> =>
    edit((project) => domain.describeColumn(project, { dataset, column, description })),

  async newEstimand(text: string, dataset: string | null): Promise<void> {
    const threadId = newId();
    await opensEstimand(threadId, persist((project) => domain.newEstimand(project, { threadId, text, dataset, now: now() })));
  },

  /** Copies the estimand onto another dataset by variable name; its page asks for any the dataset lacks (5.4). */
  async askOnAnotherDataset(threadId: string, dataset: string): Promise<void> {
    const copy = newId();
    await opensEstimand(copy, persist((project) => domain.askOnAnotherDataset(project, { from: threadId, threadId: copy, dataset, rename: {}, now: now(), newId })));
  },

  async pickDataset(threadId: string, dataset: string): Promise<void> {
    await persist((project) => domain.pickDataset(project, { threadId, dataset, now: now() }));
  },

  /**
   * change goes onto the estimand as the queue reaches it, so it undoes no edit still being saved and carries none that
   * couldn't be logged. After the first estimate, a new outcome, variable of interest or reading starts a new estimand with its
   * own expected sign, history and lock, and opens its page (5.4); the expected sign itself can't change.
   */
  async editEstimand(threadId: string, change: Partial<Estimand> | ((now: Estimand) => Partial<Estimand>)): Promise<void> {
    const fresh = newId();
    const edited = persist((latest) => {
      const { estimand: before, dataset } = domain.threadOf(latest, threadId);
      const estimand = { ...before, ...(typeof change === 'function' ? change(before) : change) };
      const same = domain.sameRef(before.outcome, estimand.outcome) && domain.sameRef(before.focus, estimand.focus) && before.reading === estimand.reading;
      if (!domain.estimated(latest, threadId) || same) return domain.editEstimand(latest, { threadId, estimand, now: now() });
      const created = domain.newEstimand(latest, { threadId: fresh, text: estimand.text, dataset, now: now() });
      const filled = domain.editEstimand(created.project, { threadId: fresh, estimand: { ...estimand, expected: null }, now: now() });
      return { project: filled.project, entries: [...created.entries, ...filled.entries] };
    });
    await opensEstimand(fresh, edited);
  },

  /** Opens the step a Next button leads to, adding it to the sidebar's reached steps (4.2). */
  async reach(route: Exclude<Route, { screen: 'start' | 'settings' }>): Promise<void> {
    const target = route.screen === 'dataset' ? { dataset: route.dataset, step: route.step } : { threadId: route.threadId, step: route.step };
    actions.navigate(route);
    await edit((project) => domain.reach(project, target));
  },

  /**
   * Runs, through the bridge: an existing run of this model whose data hasn't changed as 5.5 compares it reopens, with no
   * new run and no new look (5.10), except that one the app made for a robustness row becomes the user's, as a new
   * run would (5.10). A locked model whose data changed, or, with changes, that this estimate changes (4.3), is unlocked
   * in the one write that keeps the run, so nothing that ends the estimate after it leaves the old lock (5.5). warnings:
   * the engine's notes on the built terms, such as rows a log left out (5.5); reopened: an existing run came back; number: the run's in the estimand's History.
   * Fails with DraftRefusedError when the draft makes no model.
   */
  estimate: (threadId: string, draft: domain.ModelDraft, { parentId, changes = false }: { parentId?: string; changes?: boolean } = {}): Promise<{ run: Run; number: number; view: RunView; warnings: string[]; reopened: boolean }> =>
    trying(estimating(threadId), async () => kept(threadId, wanted(threadId, draft), changes ? lockOf(domain.threadOf(current().project, threadId)) : null, async () => {
      const opened = sessions;
      const thread = domain.threadOf(current().project, threadId);
      const { dataset, estimand } = thread;
      if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
      const own = domain.datasetOf(current().project, dataset);
      const numberOf = ({ id }: Run) => current().project.runs.filter((r) => r.threadId === threadId).findIndex((r) => r.id === id) + 1;
      const locked = current().project.runs.find((r) => r.id === thread.lockedRunId);
      const moved = locked && domain.changedSince(current().project, own, locked, wanted(threadId, draft));
      const lock = moved && (moved.data || (changes && moved.equation)) ? lockOf(thread) : null;
      /** Saves the change with the lock this estimate replaces taken off in the same write; one made since stays (5.5). */
      const land = async (change: domain.Change): Promise<Project> => {
        // The run shown by default is the locked or the latest one, so without this the write itself could put another on screen.
        const before = shownOf(state, threadId);
        if (before) pin(threadId, before.id);
        const unlocks = lock && domain.sameValue(lockOf(domain.threadOf(change.project, threadId)), lock);
        const { project, entries } = unlocks ? domain.unlock(change.project, { threadId, now: now() }) : { project: change.project, entries: [] };
        await saveShown({ project, entries: [...change.entries, ...entries] });
        return project;
      };
      const { clean, terms } = own;
      const { pipelineHash, recipeHash, warnings } = await engine.request('applyPipeline', { ...domain.readAs(own.meta), clean, terms });
      stillOpen(opened);
      /**
       * Until its first estimate is recorded the estimand can change, and a model of the one before is no run of this one
       * (5.4). The panel can change at any time, and a run recorded after it would read as chosen on it (P2.2).
       */
      const stillAsked = () => {
        const now = domain.threadOf(current().project, threadId);
        if (now.dataset !== dataset || !domain.sameRef(now.estimand.outcome, estimand.outcome) || !domain.sameRef(now.estimand.focus, estimand.focus))
          throw new Error('The estimand changed while this model was being estimated, so the model wasn’t kept. Estimate again on Model.');
        if (!domain.sameValue(domain.datasetOf(current().project, dataset).panel, own.panel))
          throw new Error('The panel declared on Data changed while this model was being estimated, so the model wasn’t kept. Estimate again on Model.');
      };
      const spec = await specOn(own, { dataset, pipeline: pipelineHash, recipes: recipeHash }, draft);
      stillOpen(opened);
      stillAsked();
      // As they stood when it was asked: a recipe may be named again before the answer comes.
      const key = { threadId, spec, pipelineHash, recipeHash, panel: domain.panelNow(own), columnRecipes: domain.recipesOf(own.meta.columns) };
      const existing = domain.findRunNow(current().project, own, threadId, spec);
      if (existing && !domain.appMade(current().log, existing.id)) {
        const view = await theBridge().estimate(current().project, existing.id);
        const run = await queuedHere(async () => {
          stillAsked();
          const { project } = current();
          const held = project.runs.find((r) => r.id === existing.id) ?? existing;
          // Logged again, so the choice of pooled OLS on the panel, or of a row's model, is on record (P2.2).
          const chosen = (own.panel !== null && !held.panel) || domain.rowMade(current().log, held.id);
          if (!chosen && !lock) return held;
          const { run, ...change } = chosen ? domain.claimRun(project, { runId: held.id, n: view.n, panel: own.panel, now: now() }) : { project, entries: [], run: held };
          await land(change);
          return run;
        }, { opened });
        answered(threadId, run.id);
        return { run, number: numberOf(run), view, warnings, reopened: true };
      }

      const fresh: Run = { id: newId(), createdAt: now(), ...key, ...(parentId !== undefined && { parentId }), tests: [] };
      const asked = existing ?? fresh;
      // Fitted before it is recorded, since its observation count decides the estimand's small-sample rule (rule 10).
      const { n } = await theBridge().estimate(existing ? current().project : domain.addRun(current().project, { run: asked, clean, terms, now: asked.createdAt }).project, asked.id);
      return queuedHere(async () => {
        stillAsked();
        const latest = current().project;
        // The same model asked for meanwhile, by the user or for a standard row, may have been recorded first: this is its run.
        const held = domain.findRunNow(latest, own, threadId, spec);
        const { run, ...change } = !held
          ? domain.recordRun(latest, { run: asked, clean, terms, n, now: asked.createdAt })
          : domain.rowMade(current().log, held.id) || (own.panel && !held.panel)
            ? domain.claimRun(latest, { runId: held.id, n, panel: own.panel, now: now() })
            : { project: latest, entries: [], run: held };
        const project = await land(change);
        // The rule just switched on: every run of the estimand is refit under it, its tests with it (rule 10, 5.11). In this
        // turn, so a save or close waits for the refits; one that fails leaves the others refit, but the user's Stop ends them.
        if (!domain.threadOf(latest, threadId).smallSample && domain.threadOf(project, threadId).smallSample) {
          const failed: unknown[] = [];
          for (const other of project.runs.filter((r) => r.threadId === threadId)) {
            await theBridge().estimate(project, other.id).catch((error: unknown) => failed.push(error));
            const last = failed.at(-1);
            if (last instanceof EngineError && last.failure.kind === 'cancelled') break;
          }
          if (failed.length > 0) {
            answered(threadId, run.id);
            const unfitted = new Error(`The model is estimated, but not every model of this estimand is fitted again under the small-sample rule yet: each is when it is next shown. ${plainMessage(failed[0])}`, { cause: failed[0] });
            // Its own attempt: a change to the equation leaves it true.
            attempts.set(unfitted, `refits ${threadId}`);
            throw unfitted;
          }
        }
        answered(threadId, run.id);
        return { run, number: numberOf(run), view: await theBridge().estimate(project, run.id), warnings, reopened: change.entries.length === 0 };
      }, { opened });
    })),

  /** What the last estimate gave no model for goes with a change to the equation (5.5). */
  equationChanged(threadId: string): void {
    const now = state.estimates[threadId];
    if (state.failure?.attempt === estimating(threadId)) set({ failure: null });
    if (now) set({ estimates: { ...state.estimates, [threadId]: now.error ? undefined : { ...now, changed: true } } });
  },

  /**
   * A robustness alternative to lockedId, the locked model (5.8): estimated on its own snapshots under the estimand's
   * small-sample rule as it stands. It never switches the rule on nor refits another run (rule 2, rule 10); an existing
   * run with the same spec and snapshots reopens. standard: the app makes it for a standard row, else for one without a
   * debatable control, which the log records.
   * null, with nothing kept, once lockedId is no longer the locked model. Fails with DraftRefusedError for fixed or random
   * effects by a unit other than the one the locked model stands on.
   */
  estimateAlternative: (threadId: string, lockedId: string, asked: ModelSpec, standard?: true): Promise<Run | null> =>
    trying(alternative(lockedId, asked), async () => {
      const stale = (project: Project) => domain.threadOf(project, threadId).lockedRunId !== lockedId;
      if (stale(current().project)) return null;
      const locked = current().project.runs.find((r) => r.id === lockedId);
      if (!locked) throw new Error(`The project has no run ${lockedId}.`);
      const { pipelineHash, recipeHash } = locked;
      const clean = current().project.pipelines[pipelineHash];
      const terms = current().project.recipes[recipeHash];
      if (!clean || !terms) throw new Error('The project has lost the snapshots of the locked model’s Clean pipeline or term recipes, so no row can be estimated on its data.');
      const { dataset } = domain.threadOf(current().project, threadId);
      if (dataset === null) throw new Error('Pick a dataset for this estimand first.');
      const panel = domain.panelOf({ clean, panel: domain.datasetOf(current().project, dataset).panel }, locked.spec);
      const unit = domain.unitOf(asked);
      if (panel && unit !== null && unit !== panel.unit) throw new domain.DraftRefusedError({ refused: 'other-unit' });
      // panelOf's names are the snapshots' own, so no Rename is left to apply.
      const spec = await specOn({ panel, clean: [] }, { dataset, pipeline: pipelineHash, recipes: recipeHash }, domain.draftOf(asked));
      const key = { threadId, spec, pipelineHash, recipeHash, panel, columnRecipes: locked.columnRecipes };
      const existing = domain.findRun(current().project, key);
      if (existing) return existing;
      const fresh: Run = { id: newId(), createdAt: now(), ...key, parentId: locked.id, tests: [] };
      // Fitted before it is recorded, so a model the engine refuses leaves no run behind.
      await theBridge().estimate(domain.addRun(current().project, { run: fresh, clean, terms, now: fresh.createdAt }).project, fresh.id);
      const added = await persist((latest) =>
        stale(latest) ? { project: latest, entries: [], run: null } : domain.addRun(latest, { run: fresh, clean, terms, now: fresh.createdAt, ...(standard ? { standard } : { debatable: true }) }),
      ).catch((error: unknown) => {
        // In the project though its save failed, the run is still a row to add.
        const run = state.session?.project.runs.find((r) => r.id === fresh.id);
        if (!run) throw error;
        actions.fail(error);
        return { run };
      });
      return added.run;
    }),

  /** Logs a row the app couldn't add, with why, which the report names under its table (5.8). */
  refuseRow(threadId: string, lockedRunId: string, spec: ModelSpec, reason: string): Promise<void> {
    const opened = sessions;
    return queued(() =>
      trying(alternative(lockedRunId, spec), async () => {
        stillOpen(opened);
        const { project, log } = current();
        const next = domain.refuseRow(project, { threadId, lockedRunId, spec, reason, now: now(), log });
        await append(next, 'the report won’t name the row it couldn’t add');
        take(next);
      }),
    );
  },

  runView: (runId: string): Promise<RunView> => theBridge().estimate(current().project, runId),

  /** Rule 5's hidden set for the run, as the bridge masks it, which no test or control list outside Result offers (5.1). */
  hidden: (runId: string): Promise<Set<string>> => theBridge().hidden(current().project, runId),

  async runTest(runId: string, test: TestRequest): Promise<TestView> {
    const view = await theBridge().test(current().project, runId, test);
    // A test the run already holds is read, not written again, and a refused one the user sees as withheld was never run.
    const stored = current().project.runs.find((r) => r.id === runId)?.tests.some((t) => domain.sameValue(t, test)) ?? false;
    if (!stored && !theBridge().refused(view)) await queuedHere(() => saveShown({ project: domain.addTest(current().project, { runId, test }), entries: [] }));
    return view;
  },

  /** A test's answer without listing it among the run's own, for the report's Hausman test (P2.2). */
  readTest: (runId: string, test: TestRequest): Promise<TestView> => theBridge().test(current().project, runId, test),

  runHelper: (runId: string, helper: HelperRequest): Promise<HelperView> => theBridge().helper(current().project, runId, helper),

  noteRun: (runId: string, note: string): Promise<void> => edit((project) => domain.noteRun(project, { runId, note })),

  /** change: from the cards as they are once every edit before it is in, so two quick answers never undo each other. */
  setCard: (threadId: string, change: (cards: CardState[]) => CardState): Promise<void> =>
    edit((project) => domain.setCard(project, { threadId, card: change(domain.threadOf(project, threadId).cards) })),

  /**
   * Lock and see result, which opens Result if the user is on Check with that run then (5.6). openCards:
   * the cards still open, which the lock dialog listed; reason: the answer to Why switch (4.3).
   */
  lock: (threadId: string, runId: string, openCards: string[], reason?: string): Promise<RunView> =>
    trying(`lock ${threadId}`, async () => {
      const at = now();
      pin(threadId, runId);
      const view = await reveal(runId, (project) => domain.lock(project, { threadId, runId, openCards, reason, now: at, log: current().log }));
      const { route } = state;
      if (route.screen === 'estimand' && route.step === 'check' && route.threadId === threadId && shownOf(state, threadId)?.id === runId) actions.navigate({ ...route, step: 'result' });
      return view;
    }),

  async release(threadId: string, column: string, released: boolean): Promise<void> {
    await persist((project) => domain.setReleased(project, { threadId, column, released, now: now() }));
  },

  /** Pins the locked run on screen first: with no lock to fall back to, the screen would move to the latest run. */
  async unlock(threadId: string): Promise<void> {
    const { lockedRunId } = domain.threadOf(current().project, threadId);
    if (lockedRunId) pin(threadId, lockedRunId);
    await persist((project) => domain.unlock(project, { threadId, now: now() }));
  },

  /**
   * Adds the run as a robustness row of lockedId and shows its result; nothing once lockedId is no longer the locked
   * model. standard: a row the app fills in (5.8).
   */
  promote: (threadId: string, lockedId: string, runId: string, standard?: true): Promise<void> =>
    trying(`row ${lockedId} ${runId}`, async () => {
      const at = now();
      await reveal(runId, (project) =>
        domain.threadOf(project, threadId).lockedRunId === lockedId ? domain.promote(project, { threadId, runId, lockedRunId: lockedId, now: at, standard }) : null,
      );
    }),
};
