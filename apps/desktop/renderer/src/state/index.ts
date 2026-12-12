// The renderer's project store and the hooks every screen reads. Agent C fills the stubs; the engine status is real.
// Reads return empty values until then, so the shell can render; actions reject with "not implemented".
import type {
  CardState,
  CleanBlock,
  DatasetStep,
  Estimand,
  EstimandStep,
  HelperRequest,
  HelperView,
  InitResult,
  LogEntry,
  ModelSpec,
  PickedFile,
  Project,
  ProjectGroup,
  RecentProject,
  Run,
  RunView,
  SampleName,
  Settings,
  TermRecipe,
  TestRequest,
  TestView,
} from '@ceteris/contracts';
import { createBridge } from '@ceteris/engine-bridge';
import { useSyncExternalStore } from 'react';

/** Where the main area is. start: the composer for a new project, filed in a group when groupId is set (4.1). */
export type Route =
  | { screen: 'start'; groupId: string | null }
  | { screen: 'dataset'; dataset: string; step: DatasetStep }
  | { screen: 'estimand'; threadId: string; step: EstimandStep }
  | { screen: 'settings' };

/** The open project: its state, file path (null until first saved), log and the warnings it opened with. */
export type Session = { project: Project; path: string | null; log: LogEntry[]; warnings: string[] };

/** What the start screen's composer sends: the app picks the track from it (4.1). */
export type StartInput = { question: string; dataset: DatasetSource | null; groupId: string | null };
export type DatasetSource = { file: PickedFile } | { sample: SampleName };

export type EngineStatus =
  | { state: 'starting' }
  | ({ state: 'ready' } & InitResult)
  | { state: 'failed'; message: string };

type State = {
  route: Route;
  session: Session | null;
  recent: RecentProject[];
  groups: ProjectGroup[];
  settings: Settings;
  engine: EngineStatus;
};

let state: State = {
  route: { screen: 'start', groupId: null },
  session: null,
  recent: [],
  groups: [],
  settings: { explanations: 'concise', tipsDone: [] },
  engine: { state: 'starting' },
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function set(next: Partial<State>) {
  state = { ...state, ...next };
  for (const listener of listeners) listener();
}
const useStore = <T>(select: (current: State) => T): T => useSyncExternalStore(subscribe, () => select(state));

export const useRoute = () => useStore((s) => s.route);
export const useSession = () => useStore((s) => s.session);
export const useRecentProjects = () => useStore((s) => s.recent);
export const useGroups = () => useStore((s) => s.groups);
export const useSettings = () => useStore((s) => s.settings);
export const useEngineStatus = () => useStore((s) => s.engine);

const notYet = (name: string) => Promise.reject(new Error(`not implemented: ${name}`));

/** The app's one engine, behind the rule-5 bridge: steps get masked views from the actions below, never raw results. */
export const bridge = createBridge({
  restore: {
    dataset: () => notYet('restore.dataset'),
    pipeline: () => notYet('restore.pipeline'),
  },
  appendLook: () => notYet('appendLook'),
  record: () => notYet('record'),
});
bridge.request('init', {}).then(
  (result) => {
    set({ engine: { state: 'ready', ...result } });
  },
  (error: unknown) => {
    set({ engine: { state: 'failed', message: error instanceof Error ? error.message : String(error) } });
  },
);

export const actions = {
  navigate(route: Route): void {
    set({ route });
  },
  // The shell: projects, groups and settings.
  start: (_input: StartInput): Promise<void> => notYet('start'),
  openProject: (_path: string | null): Promise<void> => notYet('openProject'),
  restoreProject: (_projectId: string): Promise<void> => notYet('restoreProject'),
  saveProject: (_as: boolean): Promise<void> => notYet('saveProject'),
  closeProject: (): Promise<void> => notYet('closeProject'),
  renameProject: (_name: string): Promise<void> => notYet('renameProject'),
  forgetProject: (_path: string): Promise<void> => notYet('forgetProject'),
  createGroup: (_name: string): Promise<ProjectGroup> => notYet('createGroup'),
  renameGroup: (_groupId: string, _name: string): Promise<void> => notYet('renameGroup'),
  deleteGroup: (_groupId: string): Promise<void> => notYet('deleteGroup'),
  moveToGroup: (_projectId: string, _groupId: string | null): Promise<void> => notYet('moveToGroup'),
  setSettings: (_settings: Settings): Promise<void> => notYet('setSettings'),
  // Datasets and estimands.
  addDataset: (_source: DatasetSource): Promise<void> => notYet('addDataset'),
  changeClean: (_dataset: string, _clean: CleanBlock[]): Promise<void> => notYet('changeClean'),
  changeTerms: (_dataset: string, _terms: TermRecipe[]): Promise<void> => notYet('changeTerms'),
  newEstimand: (_text: string, _dataset: string | null): Promise<void> => notYet('newEstimand'),
  askOnAnotherDataset: (_threadId: string, _dataset: string): Promise<void> => notYet('askOnAnotherDataset'),
  pickDataset: (_threadId: string, _dataset: string): Promise<void> => notYet('pickDataset'),
  editEstimand: (_threadId: string, _estimand: Estimand): Promise<void> => notYet('editEstimand'),
  /** Opens the step a Next button leads to, adding it to the sidebar's reached steps (4.2). */
  reach: (_route: Exclude<Route, { screen: 'start' | 'settings' }>): Promise<void> => notYet('reach'),
  // Runs, through the bridge: an existing run with the same spec and hashes reopens (5.10).
  estimate: (_threadId: string, _spec: ModelSpec, _parentId?: string): Promise<{ run: Run; view: RunView }> =>
    notYet('estimate'),
  runView: (_runId: string): Promise<RunView> => notYet('runView'),
  runTest: (_runId: string, _test: TestRequest): Promise<TestView> => notYet('runTest'),
  runHelper: (_runId: string, _helper: HelperRequest): Promise<HelperView> => notYet('runHelper'),
  noteRun: (_runId: string, _note: string): Promise<void> => notYet('noteRun'),
  setCard: (_threadId: string, _card: CardState): Promise<void> => notYet('setCard'),
  /** Lock and see result: logs the lock, then reveals the run through the bridge, which logs the look first. */
  lock: (_threadId: string, _runId: string, _reason?: string): Promise<RunView> => notYet('lock'),
  unlock: (_threadId: string): Promise<void> => notYet('unlock'),
  promote: (_threadId: string, _runId: string): Promise<void> => notYet('promote'),
};
