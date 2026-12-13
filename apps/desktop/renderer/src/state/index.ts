// The renderer's project store and the hooks every screen reads. The rule-5 bridge is private to this module: steps get
// masked views from the run actions and open results from `engine`, and only lock and promote reveal.
import {
  datasetStep,
  estimandStep,
  type CardState,
  type CeterisApi,
  type ChannelOutput,
  type CleanBlock,
  type DatasetMeta,
  type DatasetStep,
  type Estimand,
  type EstimandStep,
  type HelperRequest,
  type HelperView,
  type InitResult,
  type LogEntry,
  type ModelSpec,
  type OpenedProject,
  type PickedFile,
  type Project,
  type ProjectGroup,
  type RecentProject,
  type Run,
  type RunView,
  type SampleName,
  type Settings,
  type TermRecipe,
  type TestRequest,
  type TestView,
} from '@ceteris/contracts';
import { createBridge, type Bridge } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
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

/** A working copy a crash left behind, which the app offers to restore (5.11). */
export type Recoverable = ChannelOutput<'project:recoverable'>[number];

export type EngineStatus =
  | { state: 'starting' }
  | ({ state: 'ready' } & InitResult)
  | { state: 'failed'; message: string };

type State = {
  route: Route;
  session: Session | null;
  recent: RecentProject[];
  groups: ProjectGroup[];
  recoverable: Recoverable[];
  settings: Settings;
  engine: EngineStatus;
};

let state: State = {
  route: { screen: 'start', groupId: null },
  session: null,
  recent: [],
  groups: [],
  recoverable: [],
  settings: { explanations: 'concise', tipsDone: [] },
  engine: { state: 'starting' },
};
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  load();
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
export const useRecoverable = () => useStore((s) => s.recoverable);
export const useSettings = () => useStore((s) => s.settings);
export const useEngineStatus = () => useStore((s) => s.engine);

const api = (): CeterisApi => window.ceteris;
const now = () => new Date().toISOString();
const newId = () => crypto.randomUUID();

function current(): Session {
  if (!state.session) throw new Error('No project is open.');
  return state.session;
}

let loading = false;

/** Settings, the recent list, groups and crash leftovers, read once when the first screen subscribes. */
function load(): void {
  if (loading) return;
  loading = true;
  api().on('project:openRequested', ({ path }) => void actions.openProject(path));
  void Promise.all([api().invoke('settings:get'), refreshLibrary(), api().invoke('project:recoverable')]).then(([settings, , recoverable]) => {
    set({ settings, recoverable });
  });
}

async function refreshLibrary(): Promise<void> {
  const [recent, groups] = await Promise.all([api().invoke('project:recent'), api().invoke('groups:list')]);
  set({ recent, groups });
}

// Writes to the working copy, one after another, so the log always leads and the latest project always lands last.
let writes: Promise<unknown> = Promise.resolve();
function queued<T>(job: () => Promise<T>): Promise<T> {
  const next = writes.then(job);
  writes = next.catch(() => undefined);
  return next;
}

/** Takes the change at once, then appends its entries and autosaves the project, the log first. */
function persist({ project, entries }: domain.Change): Promise<void> {
  const session = current();
  set({ session: { ...session, project, log: [...session.log, ...entries] } });
  return queued(async () => {
    if (entries.length > 0) await api().invoke('project:appendLog', { projectId: project.id, entries });
    const latest = state.session?.project;
    if (latest?.id === project.id) await api().invoke('project:write', { project: latest });
  });
}

const edit = (project: Project) => persist({ project, entries: [] });

let bridge: Bridge | undefined;

/** The app's one engine behind the rule-5 bridge, booted on first use. Only actions.lock and actions.promote reveal. */
function theBridge(): Bridge {
  if (bridge) return bridge;
  bridge = createBridge({
    restore: {
      async dataset(hash) {
        const { project } = current();
        const meta = project.datasets.find((d) => d.meta.hash === hash)?.meta;
        if (!meta) throw new Error(`The project has no dataset ${hash}.`);
        const bytes = await api().invoke('project:readData', { projectId: project.id, hash });
        // A sample is the bundled CSV's bytes, kept in data/ like any loaded file, so a newer bundle can't change it.
        return { type: 'loadDataset', payload: { name: meta.name, format: meta.format === 'sample' ? 'csv' : meta.format, bytes } };
      },
      pipeline(key) {
        const { project } = current();
        const dataset = project.datasets.find((d) => d.meta.hash === key.dataset);
        // A run's frame comes from its snapshots; every other request works on the dataset's current pipeline.
        const clean = project.pipelines[key.pipeline] ?? dataset?.clean;
        const terms = project.recipes[key.recipes] ?? dataset?.terms;
        if (!clean || !terms) return Promise.reject(new Error(`The project has no dataset ${key.dataset}.`));
        return Promise.resolve({ clean, terms });
      },
    },
    appendLook: async (entry) => {
      const session = current();
      set({ session: { ...session, log: [...session.log, entry] } });
      await queued(() => api().invoke('project:appendLog', { projectId: session.project.id, entries: [entry] }));
    },
    record: (runId, results) => api().invoke('project:recordResults', { projectId: current().project.id, runId, results }),
  });
  bridge.request('init', {}).then(
    (result) => {
      set({ engine: { state: 'ready', ...result } });
    },
    (error: unknown) => {
      set({ engine: { state: 'failed', message: error instanceof Error ? error.message : String(error) } });
    },
  );
  return bridge;
}

/** Requests rule 5 never hides: rows, summary, health check, diagnose and the rest. Runs go through the actions. */
export const engine: Pick<Bridge, 'request' | 'cancel'> & { start(): void } = {
  /** Boots the engine now, so it is ready before a step asks; any request boots it too. */
  start() {
    theBridge();
  },
  request: (type, payload) => theBridge().request(type, payload),
  cancel() {
    bridge?.cancel();
  },
};

/** A dataset read by the engine, with the bytes and file name the project keeps in data/. */
async function read(source: DatasetSource): Promise<{ meta: DatasetMeta; bytes: Uint8Array<ArrayBuffer>; name: string }> {
  if ('file' in source) {
    const { name, format, bytes } = source.file;
    return { meta: await engine.request('loadDataset', { name, format, bytes }), bytes, name };
  }
  const { meta, bytes } = await engine.request('loadSample', { name: source.sample });
  return { meta, bytes, name: `${source.sample}.csv` };
}

/** analysis.py, regenerated on every save (5.10); a project still saves when the engine can't write it. */
async function script(project: Project): Promise<string> {
  try {
    return (await engine.request('exportPython', { project })).script;
  } catch (error) {
    return `# Ceteris couldn't write this script: ${error instanceof Error ? error.message : String(error)}\n`;
  }
}

/** Where an opened project lands: the furthest step reached in its latest estimand, else its latest dataset. */
function landing(project: Project): Route {
  const thread = project.threads.at(-1);
  if (thread) return { screen: 'estimand', threadId: thread.id, step: estimandStep.options.findLast((s) => thread.reached.includes(s)) ?? 'estimand' };
  const hash = project.datasets.at(-1)?.meta.hash;
  const reached = hash === undefined ? [] : (project.reached[hash] ?? []);
  if (hash) return { screen: 'dataset', dataset: hash, step: datasetStep.options.findLast((s) => reached.includes(s)) ?? 'data' };
  return { screen: 'start', groupId: null };
}

function enter(opened: OpenedProject, route: Route = landing(opened.project)): void {
  theBridge().open(opened.project, opened.log);
  set({ session: opened, route, recoverable: state.recoverable.filter((r) => r.projectId !== opened.project.id) });
  void refreshLibrary();
}

/** Closes the open project; false when the user cancelled the Save, Don't save or Cancel question. */
async function close(): Promise<boolean> {
  const session = state.session;
  if (!session) return true;
  const analysis = await script(session.project);
  const closed = await queued(() => api().invoke('project:close', { projectId: session.project.id, analysis }));
  if (closed === 'cancelled') return false;
  set({ session: null, route: { screen: 'start', groupId: null } });
  void refreshLibrary();
  return true;
}

const threadOf = (project: Project, threadId: string) => {
  const thread = project.threads.find((t) => t.id === threadId);
  if (!thread) throw new Error(`The project has no estimand ${threadId}.`);
  return thread;
};

const datasetOf = (project: Project, hash: string | null) => {
  const dataset = project.datasets.find((d) => d.meta.hash === hash);
  if (!dataset) throw new Error('Pick a dataset for this estimand first.');
  return dataset;
};

/** Holds the run in the bridge, refitting it after a reopen, then reveals it: the look is logged before any number shows. */
async function reveal(runId: string): Promise<RunView> {
  await theBridge().estimate(current().project, runId);
  const view = await theBridge().reveal(runId);
  await edit(domain.markLooked(current().project, { runId, at: now() }));
  return view;
}

export const actions = {
  navigate(route: Route): void {
    set({ route });
  },

  async start({ question, dataset, groupId }: StartInput): Promise<void> {
    const text = question.trim();
    if (!text && !dataset) throw new Error('Type a question or attach a dataset to start.');
    if (!(await close())) return;
    const loaded = dataset && (await read(dataset));
    const id = newId();
    const at = now();
    // Named after its first dataset or estimand (4.1); with both at once, the question says more.
    const name = text || (loaded ? loaded.meta.name.replace(/\.(csv|xlsx|dta)$/i, '') : '');
    let change: domain.Change = { project: domain.createProject({ id, name, track: loaded ? 'data-first' : 'question-first', now: at }), entries: [] };
    await api().invoke('project:create', { project: change.project, groupId });
    const merge = (next: domain.Change) => (change = { project: next.project, entries: [...change.entries, ...next.entries] });
    if (loaded) {
      await api().invoke('project:addData', { projectId: id, hash: loaded.meta.hash, name: loaded.name, bytes: loaded.bytes });
      merge(domain.addDataset(change.project, { dataset: { meta: loaded.meta, clean: [], terms: [], overlap: [] }, now: at }));
    }
    const threadId = newId();
    if (text) merge(domain.newEstimand(change.project, { threadId, text, dataset: loaded ? loaded.meta.hash : null, now: at }));
    enter(
      { project: change.project, path: null, log: [], warnings: [] },
      loaded ? { screen: 'dataset', dataset: loaded.meta.hash, step: 'data' } : { screen: 'estimand', threadId, step: 'estimand' },
    );
    await persist(change);
  },

  async openProject(path: string | null): Promise<void> {
    if (!(await close())) return;
    const opened = await api().invoke('project:open', { path });
    if (opened) enter(opened);
  },

  async restoreProject(projectId: string): Promise<void> {
    if (!(await close())) return;
    enter(await api().invoke('project:restore', { projectId }));
  },

  /** as: always ask where, for Save As. */
  async saveProject(as: boolean): Promise<void> {
    const { project } = current();
    const analysis = await script(project);
    const saved = await queued(() => api().invoke('project:save', { projectId: project.id, as, analysis }));
    if (saved && state.session) set({ session: { ...state.session, path: saved.path } });
    await refreshLibrary();
  },

  async closeProject(): Promise<void> {
    await close();
  },

  renameProject: (name: string): Promise<void> => edit(domain.renameProject(current().project, name)),

  /** Remove from list: the file stays on disk. */
  async forgetProject(path: string): Promise<void> {
    await api().invoke('project:forget', { path });
    await refreshLibrary();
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

  /** Its projects go back to the Projects list; no project file changes. */
  async deleteGroup(groupId: string): Promise<void> {
    await api().invoke('groups:delete', { groupId });
    await refreshLibrary();
  },

  /** groupId null: out of every group. */
  async moveToGroup(projectId: string, groupId: string | null): Promise<void> {
    await api().invoke('groups:move', { projectId, groupId });
    await refreshLibrary();
  },

  async setSettings(settings: Settings): Promise<void> {
    await api().invoke('settings:set', settings);
    set({ settings });
  },

  /** Loads another dataset, comparing its rows with each of the project's (5.4); the same file twice is the same dataset. */
  async addDataset(source: DatasetSource): Promise<void> {
    const { meta, bytes, name } = await read(source);
    const { project } = current();
    if (!project.datasets.some((d) => d.meta.hash === meta.hash)) {
      const overlap = await Promise.all(
        project.datasets.map(async (d) => ({ with: d.meta.hash, share: (await engine.request('compareRows', { a: meta.hash, b: d.meta.hash })).share })),
      );
      await api().invoke('project:addData', { projectId: project.id, hash: meta.hash, name, bytes });
      await persist(domain.addDataset(current().project, { dataset: { meta, clean: [], terms: [], overlap }, now: now() }));
    }
    actions.navigate({ screen: 'dataset', dataset: meta.hash, step: 'data' });
  },

  async changeClean(dataset: string, clean: CleanBlock[]): Promise<void> {
    const { terms } = datasetOf(current().project, dataset);
    const { pipelineHash } = await engine.request('applyPipeline', { dataset, clean, terms });
    await persist(domain.changeClean(current().project, { dataset, clean, pipelineHash, now: now() }));
  },

  changeTerms: (dataset: string, terms: TermRecipe[]): Promise<void> => edit(domain.changeTerms(current().project, { dataset, terms })),

  async newEstimand(text: string, dataset: string | null): Promise<void> {
    const threadId = newId();
    await persist(domain.newEstimand(current().project, { threadId, text, dataset, now: now() }));
    actions.navigate({ screen: 'estimand', threadId, step: 'estimand' });
  },

  /** Copies the estimand onto another dataset by variable name; its page asks for any the dataset lacks (5.4). */
  async askOnAnotherDataset(threadId: string, dataset: string): Promise<void> {
    const copy = newId();
    await persist(domain.askOnAnotherDataset(current().project, { from: threadId, threadId: copy, dataset, rename: {}, now: now() }));
    actions.navigate({ screen: 'estimand', threadId: copy, step: 'estimand' });
  },

  pickDataset: (threadId: string, dataset: string): Promise<void> => persist(domain.pickDataset(current().project, { threadId, dataset, now: now() })),

  /**
   * After the first estimate, a new outcome or variable of interest starts a new estimand with its own expected sign,
   * history and lock, and opens its page (5.4); the expected sign itself can't change.
   */
  async editEstimand(threadId: string, estimand: Estimand): Promise<void> {
    const { project } = current();
    const { estimand: before } = threadOf(project, threadId);
    const estimated = project.runs.some((r) => r.threadId === threadId);
    if (!estimated || (domain.sameRef(before.outcome, estimand.outcome) && domain.sameRef(before.focus, estimand.focus))) {
      await edit(domain.editEstimand(project, { threadId, estimand }));
      return;
    }
    const fresh = newId();
    const created = domain.newEstimand(project, { threadId: fresh, text: estimand.text, dataset: threadOf(project, threadId).dataset, now: now() });
    await persist({ project: domain.editEstimand(created.project, { threadId: fresh, estimand: { ...estimand, expected: null } }), entries: created.entries });
    actions.navigate({ screen: 'estimand', threadId: fresh, step: 'estimand' });
  },

  /** Opens the step a Next button leads to, adding it to the sidebar's reached steps (4.2). */
  async reach(route: Exclude<Route, { screen: 'start' | 'settings' }>): Promise<void> {
    const target = route.screen === 'dataset' ? { dataset: route.dataset, step: route.step } : { threadId: route.threadId, step: route.step };
    actions.navigate(route);
    await edit(domain.reach(current().project, target));
  },

  /**
   * Runs, through the bridge: an existing run with the same spec and hashes reopens, with no new run and no new look
   * (5.10). Estimating never unlocks: Model unlocks a locked estimand when its model changes.
   */
  async estimate(threadId: string, spec: ModelSpec, parentId?: string): Promise<{ run: Run; view: RunView }> {
    const { clean, terms, meta } = datasetOf(current().project, threadOf(current().project, threadId).dataset);
    const { pipelineHash, recipeHash } = await engine.request('applyPipeline', { dataset: meta.hash, clean, terms });
    const key = { threadId, spec, pipelineHash, recipeHash };
    const existing = domain.findRun(current().project, key);
    if (existing) return { run: existing, view: await theBridge().estimate(current().project, existing.id) };

    const fresh: Run = { id: newId(), createdAt: now(), ...key, ...(parentId !== undefined && { parentId }), tests: [] };
    // n is known only once estimated: the run is fitted first under the estimand's current small-sample rule.
    const staged = domain.recordRun(current().project, { run: fresh, clean, terms, n: Number.POSITIVE_INFINITY, now: fresh.createdAt });
    let view = await theBridge().estimate(staged.project, fresh.id);
    const recorded = domain.recordRun(current().project, { run: fresh, clean, terms, n: view.n, now: fresh.createdAt });
    await persist(recorded);
    const turnedSmall = threadOf(recorded.project, threadId).smallSample !== threadOf(staged.project, threadId).smallSample;
    // The rule-10 HC3 column now applies, or the same model was recorded meanwhile under another id.
    if (turnedSmall || recorded.run.id !== fresh.id) view = await theBridge().estimate(current().project, recorded.run.id);
    return { run: recorded.run, view };
  },

  runView: (runId: string): Promise<RunView> => theBridge().estimate(current().project, runId),

  async runTest(runId: string, test: TestRequest): Promise<TestView> {
    const view = await theBridge().test(current().project, runId, test);
    await edit(domain.addTest(current().project, { runId, test }));
    return view;
  },

  runHelper: (runId: string, helper: HelperRequest): Promise<HelperView> => theBridge().helper(current().project, runId, helper),

  noteRun: (runId: string, note: string): Promise<void> => edit(domain.noteRun(current().project, { runId, note })),

  setCard: (threadId: string, card: CardState): Promise<void> => edit(domain.setCard(current().project, { threadId, card })),

  /**
   * Lock and see result: logs the lock, then reveals the run through the bridge, which logs the look first. openCards:
   * the cards still open, which the lock dialog listed (5.6); reason: the answer to Why switch (4.3).
   */
  async lock(threadId: string, runId: string, openCards: string[], reason?: string): Promise<RunView> {
    await theBridge().estimate(current().project, runId);
    await persist(domain.lock(current().project, { threadId, runId, openCards, reason, now: now() }));
    return reveal(runId);
  },

  unlock: (threadId: string): Promise<void> => persist(domain.unlock(current().project, { threadId, now: now() })),

  /** Adds the run as a robustness row and reveals it through the bridge, which logs the look first. */
  async promote(threadId: string, runId: string): Promise<void> {
    await theBridge().estimate(current().project, runId);
    await persist(domain.promote(current().project, { threadId, runId, now: now() }));
    await reveal(runId);
  },
};
