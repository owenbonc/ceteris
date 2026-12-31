import { SIDEBAR_WIDTH, type CeterisApi, type ChannelOutput, type Dataset, type DatasetMeta, type DatasetStep, type Estimand, type EstimandStep, type InitResult, type LogEntry, type ModelSpec, type PickedFile, type Project, type ProjectGroup, type RecentProject, type Run, type SampleName, type Settings, type SidebarLayout } from '@ceteris/contracts';
import { EngineError, isRefusal, type Waiting } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { useSyncExternalStore } from 'react';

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
  /** Each estimand's desk, by thread id; forgotten when the project closes. */
  desks: Record<string, Desk>;
  /** The dataset the engine is reading, so the main area shows the Data step's skeleton until it lands (5.1). */
  loading: LoadingDataset | null;
};

export type Desk = {
  /** The run on screen, which Model and Check share: held, never worked out again from the lock or the runs, so neither moves it (rule 5). */
  onScreen: string | null;
  /** The run an estimate gave while Model wasn't open, until Model opens or the user picks a run themselves (5.6). */
  landed: string | null;
  /** What the last estimate is doing, until it gives its model. */
  asking: Estimating | null;
};

/** of: the question and data it was asked on; error: why it gave no model, null while it is under way; edited: the user has changed the equation since; changes: the lock the user set out to change with it (4.3); parentId: the run its model comes from, which its Retry keeps (5.10). */
export type Estimating = { spec: ModelSpec; of: Asked | null; error: EngineError | null; edited: boolean; changes: domain.LockId | null; parentId: string | undefined };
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
  desks: {},
  loading: null,
};
const listeners = new Set<() => void>();
/** What the first screen to subscribe starts, once: set by index, as it reads through parts that stand on this one. */
let start: (() => void) | null = null;
export function onFirstScreen(starts: () => void): void {
  start = starts;
}
const subscribe = (listener: () => void) => {
  const starting = start;
  start = null;
  starting?.();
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
  return !session || !thread || domain.pageComplete(session.project, thread) ? route : { ...route, step: 'estimand' };
}
export const modelOnScreen = ({ route }: State) => (route.screen === 'estimand' && route.step === 'model' ? route.threadId : null);
/** An estimate asked for on Model takes the screen there and nowhere else, so nothing the user reads or locks on Check changes under them (rule 5). */
function readyOnModel(next: State): void {
  const on = modelOnScreen(next);
  const landed = on && deskOf(next, on).landed;
  if (landed) next.desks = withDesk(next, on, { onScreen: landed, landed: null });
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
  if (on && next.failure?.attempt === estimating(on) && deskOf(next, on).asking?.error) next.failure = null;
  for (const [threadId, { asking }] of Object.entries(next.desks)) {
    if (!asking || !isRefusal(asking.error)) continue;
    const now = asksOn(next, threadId);
    if (threadId !== on || !asking.of || !now || !sameAsked(asking.of, now, asking.spec)) next.desks = withDesk(next, threadId, { asking: null });
  }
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

const EMPTY: Desk = { onScreen: null, landed: null, asking: null };
export const deskOf = ({ desks }: State, threadId: string): Desk => desks[threadId] ?? EMPTY;
export const withDesk = (now: State, threadId: string, change: Partial<Desk>): State['desks'] => ({ ...now.desks, [threadId]: { ...deskOf(now, threadId), ...change } });
export function setDesk(threadId: string, change: Partial<Desk>): void {
  set({ desks: withDesk(state, threadId, change) });
}

/** The runs that can be on screen: never one the app made for a row, which is never the main model (5.6, 5.8). */
const ownRuns = ({ project, log }: Session, threadId: string): Run[] => project.runs.filter((r) => r.threadId === threadId && !domain.rowMade(log, r.id));

/**
 * desks with a run on screen in each estimand that has one and shows none yet: as the project opens, the locked run,
 * else the latest, a robustness row only when every run is one; after that, its first run. An estimand that shows one keeps it (rule 5).
 */
export function seated(desks: State['desks'], session: Session): State['desks'] {
  const next = { ...desks };
  for (const { id, lockedRunId, robustness } of session.project.threads) {
    if (next[id]?.onScreen) continue;
    const runs = ownRuns(session, id);
    const rows = new Set(Object.values(robustness).flatMap((row) => row.map((r) => r.runId)));
    const first = runs.find((r) => r.id === lockedRunId) ?? runs.findLast((r) => !rows.has(r.id)) ?? runs.at(-1);
    if (first) next[id] = { ...EMPTY, ...next[id], onScreen: first.id };
  }
  return next;
}

/** Puts a run on screen for what the user did: picked it, locked it or unlocked it. One that isn't the user's own in this estimand is passed over. */
export function putOnScreen(threadId: string, runId: string, change: Partial<Desk> = {}): void {
  if (state.session && ownRuns(state.session, threadId).some((r) => r.id === runId)) setDesk(threadId, { ...change, onScreen: runId });
}

const runIn = ({ session }: State, runId: string | null): Run | null => session?.project.runs.find((r) => r.id === runId) ?? null;
export const shownRun = (threadId: string): Run | null => runIn(state, deskOf(state, threadId).onScreen);
export const useShownRun = (threadId: string) => useStore((s) => runIn(s, deskOf(s, threadId).onScreen));
export const useEstimating = (threadId: string) => useStore((s) => deskOf(s, threadId).asking);
/** The run estimated since, which Check offers beside the one it shows. */
export const useReadyRun = (threadId: string) =>
  useStore((s) => {
    const { onScreen, landed } = deskOf(s, threadId);
    return landed === onScreen ? null : runIn(s, landed);
  });

export const estimating = (threadId: string): string => `estimate ${threadId}`;

export const api = (): CeterisApi => window.ceteris;
export const now = () => new Date().toISOString();
export const newId = () => crypto.randomUUID();

export function current(): Session {
  if (!state.session) throw new Error('No project is open.');
  return state.session;
}

export function navigate(route: Route): void {
  set({ route });
}

export const screenActions = {
  navigate,

  /** The user's own choice of run, which no estimate that answered before it takes back. */
  showRun(threadId: string, runId: string): void {
    putOnScreen(threadId, runId, { landed: null });
  },
};
