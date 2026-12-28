import { SIDEBAR_WIDTH, type CeterisApi, type ChannelOutput, type Dataset, type DatasetMeta, type DatasetStep, type Estimand, type EstimandStep, type InitResult, type LogEntry, type ModelSpec, type PickedFile, type Project, type ProjectGroup, type RecentProject, type Run, type SampleName, type Settings, type SidebarLayout } from '@ceteris/contracts';
import { EngineError, isRefusal, type Waiting } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { useSyncExternalStore } from 'react';
import { load } from './library';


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

export type State = {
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

/** of: the question and data it was asked on; error: why it gave no model, null while it is under way; edited: the user has changed the equation since; changes: the lock the user set out to change with it (4.3). */
export type Estimating = { spec: ModelSpec; of: Asked | null; error: EngineError | null; edited: boolean; changes: domain.LockId | null };
type Asked = { estimand: Estimand; dataset: Dataset };

/** bytes: the file's size, null for a bundled sample. */
export type LoadingDataset = { name: string; format: DatasetMeta['format']; bytes: number | null };

const concise: Settings = { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: SIDEBAR_WIDTH.start, projectViews: {} };

const startLayout: SidebarLayout = { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };

export let state: State = {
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
export function set(next: Partial<State>) {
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
export const modelOnScreen = ({ route }: State) => (route.screen === 'estimand' && route.step === 'model' ? route.threadId : null);
/** An estimate asked for on Model takes the screen there and nowhere else, so nothing the user reads or locks on Check changes under them (rule 5). */
function readyOnModel(next: State): void {
  const on = modelOnScreen(next);
  const runId = on && next.ready[on];
  if (!runId) return;
  next.shown = { ...next.shown, [on]: runId };
  next.ready = { ...next.ready, [on]: undefined };
}
export function asksOn({ session }: State, threadId: string): Asked | null {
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
export function shownOf({ session, shown }: State, threadId: string): Run | null {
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

export function pin(threadId: string, runId: string): void {
  set({ shown: { ...state.shown, [threadId]: runId } });
}
/** The user's own choice of run, which no estimate that answered before it takes back. */
function show(threadId: string, runId: string): void {
  set({ shown: { ...state.shown, [threadId]: runId }, ready: { ...state.ready, [threadId]: undefined } });
}
export function answered(threadId: string, runId: string): void {
  set({ ready: { ...state.ready, [threadId]: runId } });
}

export const estimating = (threadId: string): string => `estimate ${threadId}`;

export const api = (): CeterisApi => window.ceteris;
export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export function current(): Session {
  if (!state.session) throw new Error('No project is open.');
  return state.session;
}

export const screenActions = {
  navigate(route: Route): void {
    set({ route });
  },

  showRun: show,
};
