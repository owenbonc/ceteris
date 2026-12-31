import { READING } from '@ceteris/contracts/reading.test-util';
import { channels, type AppEvent, type CeterisApi, type Channel, type CleanBlock, type ColumnMeta, type ColumnRecipe, type FrameKey, type LogEntry, type ModelSpec, type OpenedProject, type Panel, type Project, type ProjectGroup, type ProjectPlace, type RecentProject, type TermRecipe, type TestRequest, type Thread } from '@ceteris/contracts';
import { EngineError, type Bridge, type Restore, type Waiting } from '@ceteris/engine-bridge';
import { columnName, confirmCard, datasetOf, draftOf, estimandMarking, lastLock, lockInForce, modelLabel, startingModel, threadLog, threadOf, type ModelDraft, type SeChoice } from '@ceteris/project';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { unzipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { call } from '../../../main/ipc';
import { asksWhySwitch } from '../workflows/regression/check/cards';
import { projectFiles } from '../../../main/projects';

type BridgeOptions = ConstructorParameters<typeof Bridge>[0];

const bytes = new TextEncoder().encode('wage,lwage,educ,exper\n3.10,1.131,11,2\n');
const file = createHash('sha256').update(bytes).digest('hex');
const sample = 'e'.repeat(64);
const columns = ['lwage', 'educ', 'exper'].map((name) => ({ name, kind: 'numeric' as const }));
const lookTime = '2026-12-12T15:00:00.000Z';
/** The bridge's clock for each look, lookTime unless a test moves it. */
let lookNow = lookTime;
/** The lock and lock log an estimand's entries make, read here and not by the code under test. */
function locks(log: LogEntry[], threadId: string) {
  const lockLog = log.flatMap((e): Thread['lockLog'] => {
    if (e.type === 'lock' && e.threadId === threadId) return [{ at: e.at, runId: e.runId, openCards: e.openCards, ...(e.reason !== undefined && { reason: e.reason }) }];
    return e.type === 'unlock' && e.threadId === threadId ? [{ at: e.at, runId: null, openCards: [] }] : [];
  });
  return { lockedRunId: lockLog.at(-1)?.runId ?? null, lockLog };
}
const digest = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** The engine's far side: answers by request type, and keeps every request it got. */
function fakeEngine() {
  const requests: { type: string; payload: Record<string, unknown> }[] = [];
  let n = 526;
  let repeated = 0;
  let pipeline = { effects: [] as unknown[], warnings: [] as string[] };
  // How the engine types each column of the frame a pipeline builds; as loaded unless a test says.
  let types = (_clean: CleanBlock[]): ColumnMeta[] => columns;
  // The engine's frame cache: the pipelines it still holds, newest last, when the test bounds it.
  let frames: string[] | null = null;
  let intercepted: { when: (type: string, payload: Record<string, unknown>) => boolean; then: () => Promise<void> } | undefined;
  const request = (type: string, payload: Record<string, unknown>): unknown => {
    requests.push({ type, payload });
    switch (type) {
      case 'init':
        return { versions: { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' }, loadMs: 1 };
      case 'loadDataset':
        if (payload.name === 'broken.csv') throw new Error('broken.csv is unreadable.');
        return { name: payload.name, format: payload.format, rows: 1, hash: file, reading: { ...READING, firstRow: (payload.firstRow as number | null) ?? 2 }, columns };
      case 'loadSample':
        return { meta: { name: 'WAGE1', format: 'sample', rows: 1, hash: sample, reading: READING, columns }, bytes };
      case 'rows': {
        const { pipeline } = payload.key as { pipeline: string };
        if (frames && !frames.includes(pipeline)) throw new EngineError({ kind: 'missing-pipeline', message: 'The engine no longer holds this cleaned data.' });
        return { total: 1, positions: [0], values: [[pipeline]] };
      }
      case 'compareRows':
        return { share: (payload.a as { dataset: string }).dataset === file ? 0.94 : 0.5 };
      case 'applyPipeline':
        frames = frames && [...frames.filter((f) => f !== digest(payload.clean)), digest(payload.clean)].slice(-8);
        return { meta: { name: 'wage1.csv', format: 'csv', rows: 1, hash: payload.dataset, reading: READING, columns: types(payload.clean as CleanBlock[]) }, pipelineHash: digest(payload.clean), recipeHash: digest(payload.terms), ...pipeline };
      case 'estimate': {
        const spec = payload.spec as ModelSpec;
        const hc3 = payload.smallSample ? { hc3: { se: 0.03, t: 1000, p: 1000, ci: [1000, 1001] } } : {};
        const coefs = ['const', ...spec.regressors].map((term, i) => ({ term, estimate: 1000 + i, se: 0.01, classicalSe: 0.02, t: 1000, p: 1000, ci: [1000, 1001], ownSignificant: true, conclusion: { significant: true, borderline: payload.smallSample === true }, ...hc3 }));
        const f = { stat: 1000, p: 1000, df: [coefs.length - 1, n - coefs.length] };
        const stage = { coefs, f: { ...f, classical: { statistic: 1000, df: f.df, p: 1000 } } };
        const own = {
          ols: { r2: 1000, adjR2: 1000 },
          fe: { r2: 1000, panel: { units: 25, rowsPerUnit: [7, 8, 9], belowMost: 12, singletons: 1, unitShare: 0.5, absorbed: 25 } },
          re: { r2: 1000, panel: { units: 25, rowsPerUnit: [7, 8, 9], belowMost: 12, singletons: 1, unitShare: 0.5, r2: { within: 0.1, between: 0.1, overall: 0.1 } } },
          '2sls': { firstStage: { ...stage, partialR2: 0.2, weak: false }, reducedForm: stage },
        }[spec.estimator.kind];
        return { estimator: spec.estimator.kind, n, df: n - coefs.length, rowsLost: {}, coefs, binary: [], ...own, f: { ...f, robust: true }, seType: spec.se, ...(spec.se === 'cluster' && { clusters: 545 }), mde: { value: payload.smallSample ? 0.03 : 0.02, se: 0.0074, unit: 'level' } };
      }
      case 'panelShape': {
        const { time } = payload.panel as Panel;
        const none = { count: 0, rows: [] };
        return { units: 25, rowsPerUnit: [7, 8, 9], noUnit: none, periods: time === null ? null : { count: 8, balanced: false, repeats: { count: repeated, rows: [] }, noTime: none } };
      }
      case 'builtFromFocus':
        return { built: [], releasable: [] };
      case 'runTest': {
        const test = payload.test as TestRequest;
        const result = { test: test.kind, statistic: 1000, p: 1000, reading: 'reading', conclusion: { significant: true, borderline: false } };
        return payload.smallSample ? { ...result, hc3: { statistic: 1000, df: [2, 520], p: 1000 } } : result;
      }
      case 'helper':
        return { kind: 'logs', form: 'log-level', effect: { estimate: 1.5, se: 0.1, ci: [1.3, 1.7] } };
      case 'exportStata':
        return { script: '* analysis\n' };
      default:
        throw new Error(`not implemented: ${type}`);
    }
  };
  return {
    requests,
    of: (type: string) => requests.filter((r) => r.type === type).map((r) => r.payload),
    observations(count: number) {
      n = count;
    },
    /** The rows panelShape finds repeating a unit and period. */
    repeats(count: number) {
      repeated = count;
    },
    /** What applyPipeline answers beside its meta and hashes. */
    says(said: typeof pipeline) {
      pipeline = said;
    },
    typesColumns(by: typeof types) {
      types = by;
    },
    /** Keeps only the last 8 frames, as the engine does, re-sending a lost one through the store's restore as the client does. */
    evicts() {
      frames = [];
    },
    /** Makes the matching requests wait for then(), and fail if it rejects. */
    intercept(when: NonNullable<typeof intercepted>['when'], then: () => Promise<void>) {
      intercepted = { when, then };
    },
    engine: {
      async request(type: string, payload: Record<string, unknown>) {
        if (intercepted?.when(type, payload)) await intercepted.then();
        try {
          return request(type, payload);
        } catch (error) {
          if (!(error instanceof EngineError) || error.failure.kind !== 'missing-pipeline') throw error;
          const key = payload.key as FrameKey;
          request('applyPipeline', { dataset: key.dataset, ...(await restore.pipeline(key)) });
          return request(type, payload);
        }
      },
      cancel: () => undefined,
    } as unknown as BridgeOptions['engine'],
  };
}

type Copy = { project: Project; log: LogEntry[]; data: Map<string, Uint8Array>; results: Record<string, unknown>; path: string | null };

/** The preload's API over an in-memory main: every input and answer parsed with the channel's own schemas. */
function fakeMain() {
  const copies = new Map<string, Copy>();
  const files = new Map<string, Copy>();
  const places = new Map<string, ProjectPlace>();
  const groups: ProjectGroup[] = [];
  // The library and the settings file as main holds them.
  const library: RecentProject[] = [];
  let confirms = true;
  let settings: unknown = { explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
  const sent: { channel: Channel; input: Record<string, unknown> }[] = [];
  const listeners = new Map<AppEvent, (payload: unknown) => void>();
  let closing: Error | null = null;
  let writing: Error | null = null;
  let settingsFailures: (Error | null)[] = [];
  let opensWith: string[] = [];
  let picked: string | null = null;
  let packaged: Copy | null = null;
  // The files the operating system asked to open, by request id, as main keeps them.
  const requests = new Map<string, string>();
  let held: { channel: Channel; when: (input: Record<string, unknown>) => boolean; until: Promise<undefined> } | undefined;
  const copy = (projectId: string) => {
    const found = copies.get(projectId);
    if (!found) throw new Error(`no working copy ${projectId}`);
    return found;
  };
  const answer = (channel: Channel, input: Record<string, unknown>): unknown => {
    switch (channel) {
      case 'settings:get':
        return settings;
      case 'settings:set': {
        const failure = settingsFailures.shift();
        if (failure) throw failure;
        settings = input;
        return undefined;
      }
      case 'sidebar:get':
        return { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };
      case 'sidebar:set':
        return undefined;
      case 'groups:list':
        return groups;
      case 'project:recent':
        return library;
      case 'project:archived':
      case 'project:recoverable':
        return [];
      case 'project:archive':
      case 'groups:archive':
      case 'project:forget':
        library.splice(library.findIndex((r) => r.id === input.projectId), 1);
        return undefined;
      case 'project:delete':
        library.splice(library.findIndex((r) => r.id === input.projectId), 1);
        return undefined;
      case 'project:confirmDelete':
        return confirms;
      case 'groups:move':
        for (const g of groups) g.projects = g.id === input.groupId ? [...g.projects, input.projectId as string] : g.projects.filter((p) => p !== input.projectId);
        return undefined;
      case 'project:create': {
        const project = input.project as Project;
        const data = input.data as { hash: string; bytes: Uint8Array } | undefined;
        copies.set(project.id, { project, log: [...(input.entries as LogEntry[])], data: new Map(data && [[data.hash, data.bytes]]), results: {}, path: null });
        return undefined;
      }
      case 'project:addData':
        copy(input.projectId as string).data.set(input.hash as string, input.bytes as Uint8Array);
        return undefined;
      case 'project:readData':
        return copy(input.projectId as string).data.get(input.hash as string);
      case 'project:appendLog':
        copy(input.projectId as string).log.push(...(input.entries as LogEntry[]));
        return undefined;
      case 'project:recordResults':
        copy(input.projectId as string).results[input.runId as string] = input.results;
        return undefined;
      case 'project:write':
        if (writing) throw writing;
        copy((input.project as Project).id).project = input.project as Project;
        return undefined;
      case 'project:save': {
        let saved = copy(input.projectId as string);
        if (input.as === true && saved.path !== null) {
          // Saved as another file: a new project under a new id.
          copies.delete(saved.project.id);
          saved = { ...saved, project: { ...saved.project, id: `${saved.project.id}-as` }, path: `/projects/${saved.project.name} again.ctrs` };
          copies.set(saved.project.id, saved);
        }
        saved.path ??= `/projects/${saved.project.name}.ctrs`;
        files.set(saved.path, structuredClone({ ...saved, analysis: input.analysis }));
        return { path: saved.path, projectId: saved.project.id };
      }
      case 'project:exportPackage':
        packaged = structuredClone(copy(input.projectId as string));
        return '/projects/replication.zip';
      case 'project:close': {
        if (closing) throw closing;
        const saved = copy(input.projectId as string);
        if (input.place) places.set(saved.project.id, input.place as ProjectPlace);
        // A project with no file keeps its working copy (5.11).
        if (saved.path !== null) {
          const written = input.file as { analysis: unknown } | null;
          if (!written) throw new Error('A linked file closed without its script.');
          files.set(saved.path, structuredClone({ ...saved, analysis: written.analysis }));
          copies.delete(saved.project.id);
        }
        return undefined;
      }
      case 'project:restore': {
        const kept = copy(input.projectId as string);
        return { project: kept.project, path: kept.path, log: kept.log, warnings: [], place: places.get(kept.project.id) ?? null } satisfies OpenedProject;
      }
      case 'project:rename': {
        const renamed = copy(input.projectId as string);
        renamed.project = { ...renamed.project, name: input.name as string };
        return undefined;
      }
      case 'app:quit':
        return undefined;
      case 'project:pick':
        return picked;
      case 'app:openDropped':
        requests.delete(input.request as string);
        return undefined;
      case 'app:openRequested': {
        const path = requests.get(input.request as string);
        if (path === undefined) throw new Error('That file was already opened, or was never asked for.');
        requests.delete(input.request as string);
        return answer('project:open', { path });
      }
      case 'project:open': {
        const saved = files.get(input.path as string);
        if (!saved) throw new Error(`no file ${input.path as string}`);
        copies.set(saved.project.id, structuredClone(saved));
        return { project: saved.project, path: saved.path, log: saved.log, warnings: opensWith, place: places.get(saved.project.id) ?? null } satisfies OpenedProject;
      }
      default:
        throw new Error(`unexpected ${channel}`);
    }
  };
  const api = {
    async invoke(channel: Channel, input?: unknown) {
      const parsed = channels[channel].input.parse(input) as Record<string, unknown>;
      sent.push({ channel, input: parsed });
      if (held?.channel === channel && held.when(parsed)) await held.until;
      return channels[channel].output.parse(answer(channel, parsed));
    },
    on(event: AppEvent, listener: (payload: unknown) => void) {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
  } as unknown as CeterisApi;
  return {
    api,
    copies,
    files,
    places,
    groups,
    library,
    /** What settings:get answers from now on. */
    storesSettings(value: unknown) {
      settings = value;
    },
    sent: (channel: Channel) => sent.filter((s) => s.channel === channel).map((s) => s.input),
    /** Every call in the order it was made. */
    calls: () => [...sent],
    emit(event: AppEvent) {
      listeners.get(event)?.(undefined);
    },
    /** The warnings project:open answers with, such as library versions that differ from the file's. */
    warnsOnOpen(warnings: string[]) {
      opensWith = warnings;
    },
    picks(path: string | null) {
      picked = path;
    },
    /** The operating system asks to open path, which main keeps under request. */
    asks(request: string, path: string) {
      requests.set(request, path);
    },
    requests,
    /** The working copy the last replication package was made from. */
    packaged: () => packaged,
    /** What the user answers Delete project's question. */
    confirms(answer: boolean) {
      confirms = answer;
    },
    closeFails(error: Error | null) {
      closing = error;
    },
    /** Every project:write fails with error from now on, as on a disk too full for recipe.json but not for log lines. */
    writesFail(error: Error | null) {
      writing = error;
    },
    /** How the next writes of the settings end, in turn: null goes through, an error fails that write. */
    settingsWrites(...ends: (Error | null)[]) {
      settingsFailures = ends;
    },
    /** Holds the answers to matching calls until the returned function is called, which fails them when given an error. */
    hold(channel: Channel, when: (input: Record<string, unknown>) => boolean) {
      const { promise, resolve, reject } = Promise.withResolvers<undefined>();
      held = { channel, when, until: promise };
      return (error?: Error) => {
        held = undefined;
        if (error) reject(error);
        else resolve(undefined);
      };
    },
  };
}

let engine: ReturnType<typeof fakeEngine>;
let main: ReturnType<typeof fakeMain>;
let restore: Restore;
let onWait: (waiting: Waiting) => void;
let store: typeof import('./index');

// The hooks read the store as a screen would, outside React.
vi.mock('react', () => ({
  useSyncExternalStore: <T>(subscribe: (listener: () => void) => unknown, snapshot: () => T): T => {
    subscribe(() => undefined);
    return snapshot();
  },
}));

const dialog = vi.hoisted(() => ({ showSaveDialog: vi.fn() }));
vi.mock('electron', () => ({ ipcMain: {}, dialog }));

vi.mock('@ceteris/engine-bridge', async (original) => {
  const bridge = await original<typeof import('@ceteris/engine-bridge')>();
  return {
    ...bridge,
    createBridge: (options: Parameters<typeof bridge.createBridge>[0]) => {
      ({ restore, onWait } = options);
      return new bridge.Bridge({ ...options, engine: engine.engine, now: () => lookNow });
    },
  };
});

beforeEach(async () => {
  lookNow = lookTime;
  engine = fakeEngine();
  main = fakeMain();
  vi.stubGlobal('window', { ceteris: main.api });
  vi.resetModules();
  store = await import('./index');
});

const question = 'What is the effect of education on wages?';
const wage1 = { file: { name: 'wage1.csv', format: 'csv' as const, bytes } };
const session = () => {
  const open = store.useSession();
  if (!open) throw new Error('No project is open.');
  return open;
};

/** A data-first project with its first estimand filled in, as the estimand page leaves it. */
async function ready() {
  await store.actions.start({ question, dataset: wage1, groupId: null });
  const threadId = session().project.threads[0]?.id ?? '';
  await store.actions.editEstimand(threadId, {
    text: question,
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal',
    expected: { sign: '+', at: '2026-12-12T14:00:00.000Z' },
  });
  await confirm(threadId);
  onModel(threadId);
  return threadId;
}
/** Where an estimate is asked for, so its model comes on screen (5.5). */
const onModel = (threadId: string) => { store.actions.navigate({ screen: 'estimand', threadId, step: 'model' }); };
/** No others on the estimand's page (5.4). */
const confirm = (threadId: string) => store.actions.setCard(threadId, () => confirmCard(threadOf(session().project, threadId)));
const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' });
const types = (log: LogEntry[]) => log.map((e) => e.type);

describe('an engine that gives no answer', () => {
  const isInit = (type: string) => type === 'init';
  const failing = (kind: 'internal' | 'cancelled' | 'stopped') => () => Promise.reject(new EngineError({ kind, message: 'No answer.' }));
  const answering = () => {
    engine.intercept(() => false, () => Promise.resolve());
  };

  it('that couldn’t start says so until the next thing that needs it starts it again, and a save then works', async () => {
    engine.intercept(isInit, failing('stopped'));
    store.engine.start();
    await vi.waitFor(() => {
      expect(store.useEngineStatus()).toEqual({ state: 'failed' });
    });
    answering();
    await store.actions.start({ question, dataset: wage1, groupId: null });
    await vi.waitFor(() => {
      expect(store.useEngineStatus()).toMatchObject({ state: 'ready', versions: { pandas: '3.0.2' } });
    });
    await store.actions.saveProject(false);
    expect(main.sent('project:save')).toMatchObject([{ versions: { pandas: '3.0.2' } }]);
    expect(engine.of('init')).toHaveLength(1);
  });

  it('because the user stopped it while it started goes on starting, rather than reading as failed', async () => {
    let stops = 1;
    engine.intercept((type) => isInit(type) && stops-- > 0, failing('cancelled'));
    const seen: string[] = [];
    store.engine.start();
    await vi.waitFor(() => {
      seen.push(store.useEngineStatus().state);
      expect(seen.at(-1)).toBe('ready');
    });
    expect(seen).not.toContain('failed');
  });

  it('is asked again for a save’s script after a Stop or a crash, once, so the file never holds a stopped script in place of a real one', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    for (const kind of ['cancelled', 'stopped'] as const) {
      const ended = new Set<string>();
      engine.intercept((type) => /^export/.test(type) && !ended.has(type) && !!ended.add(type), failing(kind));
      await store.actions.saveProject(false);
      expect([...ended].sort()).toEqual(['exportPython', 'exportStata']);
      expect(JSON.stringify(main.sent('project:save').at(-1)?.analysis)).not.toContain('No answer.');
    }
    const asked: string[] = [];
    engine.intercept((type) => /^export/.test(type) && !!asked.push(type), failing('cancelled'));
    await store.actions.saveProject(false);
    expect(asked.sort()).toEqual(['exportPython', 'exportPython', 'exportStata', 'exportStata']);
    expect(main.sent('project:save').at(-1)?.analysis).toEqual({ python: '# Ceteris couldn\'t write this script: No answer.\n', helper: '# Ceteris couldn\'t write this script: No answer.\n', stata: '* Ceteris couldn\'t write this script: No answer.\n' });
  });

  it('is not asked again for a script it failed on through a fault of its own, which would only repeat', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    const asked: string[] = [];
    engine.intercept((type) => /^export/.test(type) && !!asked.push(type), failing('internal'));
    await store.actions.saveProject(false);
    expect(asked.sort()).toEqual(['exportPython', 'exportStata']);
    expect(main.sent('project:save').at(-1)?.analysis).toEqual({ python: '# Ceteris couldn\'t write this script: No answer.\n', helper: '# Ceteris couldn\'t write this script: No answer.\n', stata: '* Ceteris couldn\'t write this script: No answer.\n' });
  });

  it('is sent the dataset being added again too, when it was replaced while their rows were compared', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const sent: unknown[] = [];
    engine.intercept((type) => type === 'compareRows', async () => {
      sent.push(await restore.dataset(file).catch((error: unknown) => error));
    });
    await store.actions.addDataset(wage1);
    const again = { type: 'loadDataset', payload: { name: 'wage1.csv', format: 'csv', firstRow: 2, saved: { csv: READING.csv, rows: 1, columns: columns.map((c) => c.name) }, bytes } };
    expect(sent).toEqual([again, again]);
    expect(session().project.datasets).toHaveLength(2);
    // Once added, the project's own copy is what it is sent, and the bytes aren't kept twice.
    expect(main.sent('project:readData')).toEqual([]);
    expect(await restore.dataset(file)).toEqual(again);
    expect(main.sent('project:readData')).toHaveLength(1);
  });

  it('is sent a file added twice at once for the slower add too, once the quicker one is done', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const [quick, slow] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    let asked = 0;
    // Each add asks for one comparison after another: with both on their first, the first add's are answered.
    engine.intercept((type) => type === 'compareRows' && ++asked > 0, () => (asked === 2 ? slow : quick).promise);
    const held = main.hold('project:addData', () => true);
    const first = store.actions.addDataset(wage1);
    const second = store.actions.addDataset(wage1);
    await vi.waitFor(() => { expect(asked).toBe(2); });
    quick.resolve(undefined);
    await vi.waitFor(() => { expect(main.sent('project:addData').at(-1)?.hash).toBe(file); });
    expect(await restore.dataset(file).catch((error: unknown) => error)).toEqual({ type: 'loadDataset', payload: { name: 'wage1.csv', format: 'csv', firstRow: 2, saved: { csv: READING.csv, rows: 1, columns: columns.map((c) => c.name) }, bytes } });
    held();
    slow.resolve(undefined);
    await Promise.all([first, second]);
    expect(session().project.datasets).toHaveLength(2);
  });

  it('is waited on while the client says so', () => {
    store.engine.start();
    expect(store.useEngineWaiting()).toBe(false);
    onWait('working');
    expect(store.useEngineWaiting()).toBe('working');
    onWait(false);
    expect(store.useEngineWaiting()).toBe(false);
  });
});

describe('starting a project', () => {
  it('lands a dataset and a question on the Data step, the question started as the first estimand (4.1)', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: 'g1' });
    const { project, log } = session();
    expect(main.sent('project:create')).toEqual([{ project: expect.objectContaining({ track: 'data-first', name: question }) as unknown, groupId: 'g1', entries: log, data: { hash: file, name: 'wage1.csv', bytes } }]);
    expect(main.copies.get(project.id)?.data.get(file)).toEqual(bytes);
    expect(types(main.copies.get(project.id)?.log ?? [])).toEqual(['datasetAdded', 'estimandCreated']);
    expect(log).toEqual(main.copies.get(project.id)?.log);
    expect(main.copies.get(project.id)?.project).toEqual(project);
    expect(project.threads[0]).toMatchObject({ dataset: file, estimand: { text: question } });
    expect(store.useRoute()).toEqual({ screen: 'dataset', dataset: file, step: 'data' });
  });

  it('saves a question alone as the first estimand, which takes the first dataset added (4.1, 5.4)', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    const threadId = session().project.threads[0]?.id;
    expect(session().project.track).toBe('question-first');
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
    await store.actions.addDataset({ sample: 'wage1' });
    expect(session().project.threads[0]?.dataset).toBe(sample);
    expect(main.copies.get(session().project.id)?.data.get(sample)).toEqual(bytes);
    expect(main.sent('project:addData')).toMatchObject([{ name: 'wage1.csv', hash: sample }]);
  });

  it('compares a second dataset’s rows with the project’s others both ways, and keeps the same file once', async () => {
    await store.actions.start({ question: '', dataset: { sample: 'wage1' }, groupId: null });
    expect(session().project.name).toBe('WAGE1');
    await store.actions.addDataset(wage1);
    await store.actions.addDataset(wage1);
    expect(engine.of('compareRows')).toEqual([
      { a: { dataset: file, firstRow: 2, csv: READING.csv }, b: { dataset: sample, firstRow: 2, csv: READING.csv } },
      { a: { dataset: sample, firstRow: 2, csv: READING.csv }, b: { dataset: file, firstRow: 2, csv: READING.csv } },
    ]);
    expect(session().project.datasets.map((d) => d.overlap)).toEqual([[], [{ with: sample, share: 0.94, reverse: 0.5 }]]);
  });

  it('compares two datasets added at once with each other too (5.4)', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    await Promise.all([store.actions.addDataset(wage1), store.actions.addDataset({ sample: 'wage1' })]);
    const [first, second] = session().project.datasets;
    expect(first?.overlap).toEqual([]);
    expect(second?.overlap.map((o) => o.with)).toEqual([first?.meta.hash]);
  });

  it('sets a first data row in turn: after a step added just before, not at all, and before a dataset is compared with it (5.1)', async () => {
    await store.actions.start({ question: '', dataset: wage1, groupId: null });
    await Promise.all([store.actions.setFirstRow(file, 3), store.actions.addDataset({ sample: 'wage1' })]);
    expect(engine.of('compareRows').slice(-2)).toEqual([
      { a: { dataset: sample, firstRow: 2, csv: READING.csv }, b: { dataset: file, firstRow: 3, csv: READING.csv } },
      { a: { dataset: file, firstRow: 3, csv: READING.csv }, b: { dataset: sample, firstRow: 2, csv: READING.csv } },
    ]);
    const step = store.actions.changeClean(file, () => [{ id: 'd', enabled: true, kind: 'dropDuplicates', params: {} }]);
    await expect(store.actions.setFirstRow(file, 4)).rejects.toThrow('Clean has a step');
    await step;
    expect(session().project.datasets[0]?.meta.reading.firstRow).toBe(3);
  });

  it('reads a dataset again from the first data row the user sets, and asks the engine for that reading from then on (5.1)', async () => {
    await store.actions.start({ question: '', dataset: wage1, groupId: null });
    await store.actions.addDataset({ sample: 'wage1' });
    await store.actions.setFirstRow(file, 3);
    expect(engine.of('loadDataset').at(-1)).toEqual({ name: 'wage1.csv', format: 'csv', firstRow: 3, saved: null, bytes });
    expect(engine.of('compareRows').slice(-2)).toEqual([
      { a: { dataset: file, firstRow: 3, csv: READING.csv }, b: { dataset: sample, firstRow: 2, csv: READING.csv } },
      { a: { dataset: sample, firstRow: 2, csv: READING.csv }, b: { dataset: file, firstRow: 3, csv: READING.csv } },
    ]);
    expect(session().project.datasets.map((d) => [d.meta.reading.firstRow, d.overlap])).toEqual([[3, [{ with: sample, share: 0.94, reverse: 0.5 }]], [2, []]]);
    expect(session().log.at(-1)).toMatchObject({ type: 'datasetReread', dataset: file, firstRow: 3 });
    expect(await restore.dataset(file)).toMatchObject({ payload: { firstRow: 3 } });
    await store.actions.changeClean(file, () => [{ id: 'd', enabled: true, kind: 'dropDuplicates', params: {} }]);
    expect(engine.of('applyPipeline').at(-1)).toMatchObject({ dataset: file, firstRow: 3 });
    // The same file added again is the dataset the project has, read as the project reads it.
    await store.actions.addDataset(wage1);
    expect(session().project.datasets.map((d) => d.meta.reading.firstRow)).toEqual([3, 2]);
    const asked = engine.of('loadDataset').length;
    await expect(store.actions.setFirstRow(file, 4)).rejects.toThrow('The first data row can’t change: Clean has a step.');
    expect(engine.of('loadDataset')).toHaveLength(asked);
  });

  it('drops a dataset whose file was read after another project opened, leaving that project as it was', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const { promise: read, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type) => type === 'loadDataset', () => read);
    const adding = store.actions.addDataset(wage1);
    await store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    const other = session();
    resolve(undefined);
    expect(await adding).toBeNull();
    expect(session()).toEqual(other);
    expect(main.sent('project:addData').map((s) => s.projectId)).not.toContain(other.project.id);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId: other.project.threads[0]?.id, step: 'estimand' });
  });

  it('drops a dataset whose rows were still being compared when another project opened', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const { promise: compared, resolve } = Promise.withResolvers<undefined>();
    let comparing = false;
    engine.intercept((type) => type === 'compareRows' && (comparing = true), () => compared);
    const adding = store.actions.addDataset(wage1);
    await vi.waitFor(() => {
      expect(comparing).toBe(true);
    });
    await store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    const other = session();
    resolve(undefined);
    await expect(adding).resolves.toBeNull();
    expect(session()).toEqual(other);
    expect(main.sent('project:addData').map((s) => s.projectId)).not.toContain(other.project.id);
  });

  it('shows the loading skeleton until every load in flight has landed', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const { promise: read, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type, payload) => type === 'loadDataset' && payload.name === 'slow.csv', () => read);
    const slow = store.actions.addDataset({ file: { name: 'slow.csv', format: 'csv', bytes } });
    await store.actions.addDataset(wage1);
    expect(store.useLoadingDataset()).toMatchObject({ name: 'slow.csv' });
    resolve(undefined);
    await slow;
    expect(store.useLoadingDataset()).toBeNull();
  });

  it.each([
    ['opened again', (id: string) => store.actions.restoreProject(id)],
    ['another one', () => store.actions.start({ question: 'Another question', dataset: null, groupId: null })],
  ])('a dataset still being read as its project closes shows no skeleton in the next, %s (5.1, 5.11)', async (_, next) => {
    await store.actions.start({ question, dataset: wage1, groupId: null });
    const { promise: read, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type, payload) => type === 'loadDataset' && payload.name === 'slow.csv', () => read);
    const slow = store.actions.addDataset({ file: { name: 'slow.csv', format: 'csv', bytes } });
    expect(store.useLoadingDataset()).toMatchObject({ name: 'slow.csv' });
    const { id } = session().project;
    await store.actions.closeProject();
    expect(store.useLoadingDataset()).toBeNull();
    await next(id);
    expect(store.useLoadingDataset()).toBeNull();
    resolve(undefined);
    await slow;
  });

  it('a dataset a new project is started with keeps its skeleton as the open project closes (5.1)', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: null });
    const { promise: read, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type, payload) => type === 'loadDataset' && payload.name === 'slow.csv', () => read);
    const started = store.actions.start({ question: 'Another question', dataset: { file: { name: 'slow.csv', format: 'csv', bytes } }, groupId: null });
    await store.actions.closeProject();
    expect(store.useLoadingDataset()).toMatchObject({ name: 'slow.csv' });
    resolve(undefined);
    await started;
    expect(store.useLoadingDataset()).toBeNull();
  });

  it('reads the new dataset before closing the open project, so one it can’t read leaves that project open', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: null });
    const open = session();
    const broken = { file: { name: 'broken.csv', format: 'csv' as const, bytes } };
    await expect(store.actions.start({ question: '', dataset: broken, groupId: null })).rejects.toThrow('unreadable');
    expect(session()).toEqual(open);
    expect(main.sent('project:close')).toEqual([]);
  });
});

describe('what the engine said', () => {
  it('comes back from Clean and from estimating: each block’s effect and the notes on built terms (5.2, 5.5)', async () => {
    const threadId = await ready();
    const said = { effects: [{ block: 'b1', dropped: 3, changed: 0 }], warnings: ['log(wage) left out 2 rows where wage <= 0.'] };
    engine.says(said);
    const block: CleanBlock = { id: 'b1', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } };
    expect(await store.actions.changeClean(file, () => [block])).toMatchObject({ ...said, meta: { rows: 1 } });
    expect((await store.actions.estimate(threadId, draftOf(spec(['educ'])))).warnings).toEqual(said.warnings);
  });
});

describe('Clean', () => {
  it('builds the pipeline with the recipes following a column a Rename block no longer renames, and saves them (criterion 5)', async () => {
    await ready();
    const rename: CleanBlock = { id: 'r1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } };
    await store.actions.changeClean(file, () => [rename]);
    const square: TermRecipe = { id: 'sq', name: 'schoolsq', kind: 'power', inputs: ['schooling'], params: { power: 2 } };
    await store.actions.changeTerms(file, (terms) => [...terms, square]);
    await store.actions.changeClean(file, (clean) => clean.map((b) => ({ ...b, enabled: false })));
    expect(engine.of('applyPipeline').at(-1)?.terms).toEqual([{ ...square, inputs: ['educ'] }]);
    expect(session().project.datasets[0]?.terms).toEqual([{ ...square, inputs: ['educ'] }]);
  });

  it('builds each change from the pipeline as the queue reaches it, so two quick switches both land (5.2)', async () => {
    await ready();
    const drop = (id: string): CleanBlock => ({ id, enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } });
    await store.actions.changeClean(file, () => [drop('a'), drop('b')]);
    const off = (id: string) => (clean: CleanBlock[]) => clean.map((b) => (b.id === id ? { ...b, enabled: false } : b));
    await Promise.all([store.actions.changeClean(file, off('a')), store.actions.changeClean(file, off('b'))]);
    expect(session().project.datasets[0]?.clean.map((b) => b.enabled)).toEqual([false, false]);
  });

  it.each<CleanBlock>([
    { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['schooling'], values: ['NA'] } },
    { id: 'm1', enabled: true, kind: 'readNumber', params: { columns: ['schooling'], decimal: ',', thousands: null, currency: false, percent: false } },
  ])('types a text column as numbers once $kind leaves it only numbers, and back when that block goes (5.1)', async (mark) => {
    await ready();
    const rename: CleanBlock = { id: 'r1', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } };
    const marked = (clean: CleanBlock[]) => clean.some((b) => b.enabled && b.kind === mark.kind);
    engine.typesColumns((clean) => columns.map((c) => ({ name: columnName(c.name, clean), kind: c.name === 'educ' && !marked(clean) ? 'categorical' : 'numeric' })));
    const kind = () => session().project.datasets[0]?.meta.columns.find((c) => c.name === 'educ')?.kind;
    await store.actions.setColumnType(file, 'educ', { kind: 'categorical' });
    await store.actions.changeClean(file, () => [rename]);
    expect(kind()).toBe('categorical');
    await store.actions.changeClean(file, (clean) => [...clean, mark]);
    expect(kind()).toBe('numeric');
    // The user's own choice of type holds through a change that leaves the column numbers.
    await store.actions.setColumnType(file, 'educ', { kind: 'categorical' });
    await store.actions.changeClean(file, (clean) => [...clean, { id: 'd1', enabled: true, kind: 'dropDuplicates', params: {} }]);
    expect(kind()).toBe('categorical');
    await store.actions.setColumnType(file, 'educ', { kind: 'numeric' });
    await store.actions.changeClean(file, (clean) => clean.map((b) => (b.id === 'm1' ? { ...b, enabled: false } : b)));
    expect(kind()).toBe('categorical');
  });

  it.each([
    [{ kind: 'binary' as const }, 'binary'],
    [{ kind: 'log' as const, recipe: { kind: 'log' as const, inputs: ['wage'] as [string], params: {} } }, 'numeric'],
  ])('types a text column the frame shows as %j as %s, taking no recipe from it (5.1)', async (shown, typed) => {
    await ready();
    const mark: CleanBlock = { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['educ'], values: ['NA'] } };
    engine.typesColumns((clean) => columns.map((c) => ({ name: c.name, ...(c.name !== 'educ' ? { kind: 'numeric' as const } : clean.length ? shown : { kind: 'categorical' as const }) })));
    await store.actions.setColumnType(file, 'educ', { kind: 'categorical' });
    await store.actions.changeClean(file, () => [mark]);
    expect(session().project.datasets[0]?.meta.columns.find((c) => c.name === 'educ')?.kind).toBe(typed);
  });

  it('a pipeline the engine refuses can still be replaced by one it takes (5.2)', async () => {
    await ready();
    const mark: CleanBlock = { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['educ'], values: ['NA'] } };
    await store.actions.changeClean(file, () => [mark]);
    engine.intercept((type, payload) => type === 'applyPipeline' && (payload.clean as CleanBlock[]).length > 0, () => Promise.reject(new EngineError({ kind: 'bad-request', message: 'No.' })));
    await store.actions.changeClean(file, () => []);
    expect(session().project.datasets[0]?.clean).toEqual([]);
  });
});

describe('built variables', () => {
  it('each change to the terms runs on the latest list, so two queued from the same render both land (5.5)', async () => {
    await ready();
    const square: TermRecipe = { id: 'sq', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
    const cube: TermRecipe = { id: 'cu', name: 'educcu', kind: 'power', inputs: ['educ'], params: { power: 3 } };
    await Promise.all([store.actions.changeTerms(file, (terms) => [...terms, square]), store.actions.changeTerms(file, (terms) => [...terms, cube])]);
    expect(session().project.datasets[0]?.terms.map((r) => r.id)).toEqual(['sq', 'cu']);
  });
});

describe('a column’s type', () => {
  it('is saved on the dataset with no log entry, and read as a log by the next run, never by one asked for before (5.1, 5.5, 5.10)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const entries = session().log.length;
    await store.actions.setColumnType(file, 'lwage', { kind: 'log', of: 'wage' });
    expect(session().project.datasets[0]?.meta.columns[0]).toEqual({ name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } });
    expect(main.copies.get(session().project.id)?.project).toEqual(session().project);
    expect(session().log).toHaveLength(entries);
    const next = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(next).toMatchObject({ reopened: false, run: { columnRecipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} } } } });
    for (const { id } of [run, next.run]) await store.actions.runHelper(id, { kind: 'logs', term: 'exper' });
    expect(engine.of('helper').map((asked) => asked.recipes)).toEqual([{}, next.run.columnRecipes]);
  });

  it('names what a column is built from with no log entry and no run touched, and remembers it once cleared (5.1)', async () => {
    await ready();
    const { runs } = session().project;
    const entries = session().log.length;
    const square: ColumnRecipe = { kind: 'power', inputs: ['wage'], params: { power: 2 } };
    await store.actions.setColumnRecipe(file, 'lwage', square);
    await store.actions.setColumnRecipe(file, 'lwage', null);
    expect(session().project.datasets[0]?.meta.columns[0]).toEqual({ name: 'lwage', kind: 'numeric' });
    expect(session().project.datasets[0]?.recipeHistory).toEqual([{ column: 'lwage', recipe: square }]);
    expect(session().project.runs).toBe(runs);
    expect(session().log).toHaveLength(entries);
    expect(main.copies.get(session().project.id)?.project).toEqual(session().project);
  });
});

describe('a dataset’s panel (P2.2)', () => {
  const panel = { unit: 'exper', time: 'educ' };

  it('is declared, changed and removed from the store, logged each time, and survives a Rename and a reopen (P2-2)', async () => {
    await ready();
    const dataset = session().project.datasets[0]?.meta.hash ?? '';
    const declared = () => session().project.datasets[0]?.panel;
    await store.actions.setPanel(dataset, panel);
    await store.actions.renameColumn(dataset, 'exper', 'years');
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
    expect(declared()).toEqual(panel);
    await store.actions.setPanel(dataset, { ...panel, time: null });
    await store.actions.setPanel(dataset, null);
    expect(declared()).toBeNull();
    expect(session().log.flatMap((e) => (e.type === 'panelChange' ? [e.panel] : []))).toEqual([panel, { ...panel, time: null }, null]);
  });

  it('estimates nothing until an estimator is chosen, and each estimator’s run starts hidden after another’s look (P2-3)', async () => {
    const threadId = await ready();
    const dataset = session().project.datasets[0]?.meta.hash ?? '';
    await store.actions.setPanel(dataset, { unit: 'exper', time: null });
    const draft = (): ModelDraft => ({ outcome: 'lwage', regressors: ['educ'], ...startingModel(session().project, datasetOf(session().project, dataset), store.shownRun(threadId)) });
    await expect(store.actions.estimate(threadId, draft())).rejects.toMatchObject({ refusal: { refused: 'no-estimator' }, message: 'Choose an estimator for this model first.' });
    expect(engine.of('estimate')).toEqual([]);
    expect(session().project.runs).toEqual([]);
    const estimate = (kind: 'ols' | 'fe') => store.actions.estimate(threadId, { ...draft(), estimator: { kind } });
    const pooled = await estimate('ols');
    expect(pooled.run.spec).toMatchObject({ se: 'cluster', clusterBy: 'exper' });
    expect((await store.actions.lock(threadId, pooled.run.id, [])).visibility).toBe('revealed');
    const fixed = await estimate('fe');
    expect(fixed.run.id).not.toBe(pooled.run.id);
    expect(fixed.view).toMatchObject({ visibility: 'hidden', estimator: 'fe', fit: { state: 'hidden' } });
    expect(fixed.view.coefs.find((c) => c.term === 'educ')?.state).toBe('hidden');
    expect(draft().estimator).toEqual({ kind: 'fe' });
  });

  it('asks the engine about a time column first, and stores no declaration it refuses (P2.2)', async () => {
    await ready();
    const declared = () => session().project.datasets[0]?.panel;
    await store.actions.renameColumn(file, 'educ', 'schooling');
    const entries = session().log.length;
    engine.intercept((type) => type === 'panelShape', () => Promise.reject(new EngineError({ kind: 'not-a-time', message: 'schooling isn’t a time.', column: 'schooling' })));
    await expect(store.actions.setPanel(file, panel)).rejects.toMatchObject({ failure: { kind: 'not-a-time', column: 'schooling' } });
    expect(declared()).toBeNull();
    expect(session().log).toHaveLength(entries);
    // With no time column there is nothing to ask, and the frame's names are what the engine is asked under.
    await store.actions.setPanel(file, { ...panel, time: null });
    expect(declared()).toEqual({ ...panel, time: null });
    engine.intercept(() => false, () => Promise.resolve());
    await store.actions.setPanel(file, panel);
    expect(declared()).toEqual(panel);
    expect(engine.of('panelShape').at(-1)?.panel).toEqual({ unit: 'exper', time: 'schooling' });
  });

  it('a change to the panel is made on the one before it, still being checked when it was asked for (P2.2)', async () => {
    await ready();
    await store.actions.setPanel(file, panel);
    const held = holding('panelShape');
    const first = store.actions.setPanel(file, (now) => now && { ...now, unit: 'lwage' });
    await held.asked;
    const second = store.actions.setPanel(file, (now) => now && { ...now, time: null });
    held.answer();
    await Promise.all([first, second]);
    expect(session().project.datasets[0]?.panel).toEqual({ unit: 'lwage', time: null });
    expect(session().log.flatMap((e) => (e.type === 'panelChange' ? [e.panel] : [])).slice(1)).toEqual([{ ...panel, unit: 'lwage' }, { unit: 'lwage', time: null }]);
  });

  it('asks the panel about repeats only for the estimators they stop, so 2SLS on a panel never waits for it (P2.3)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(file, panel);
    const checks = engine.of('panelShape').length;
    engine.intercept((type) => type === 'estimate', () => Promise.reject(new Error('Asked to estimate.')));
    const estimate = (estimator: ModelDraft['estimator']) => expect(store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), estimator, se: { se: 'classical' } })).rejects.toThrow('Asked to estimate.');
    await estimate({ kind: '2sls', endogenous: 'educ', instruments: ['exper'] });
    expect(engine.of('panelShape')).toHaveLength(checks);
    await estimate({ kind: 'fe' });
    expect(engine.of('panelShape')).toHaveLength(checks + 1);
  });

  /** Holds the engine's next answer of this type: until resolves once it is asked for. */
  function holding(type: string) {
    const [asked, answer] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    let first = true;
    engine.intercept((t) => t === type && first && !(first = false), () => { asked.resolve(undefined); return answer.promise.then(() => undefined); });
    return { asked: asked.promise, answer: () => { answer.resolve(undefined); } };
  }
  const CHANGED = 'The panel declared on Data changed while this model was being estimated, so the model wasn’t kept.';

  it.each([
    ['declared', 'applyPipeline', null, panel, 'ols'],
    ['declared', 'estimate', null, panel, 'ols'],
    ['given another unit', 'estimate', panel, { unit: 'educ', time: null }, 'fe'],
    ['given another time', 'estimate', { ...panel, time: null }, panel, 're'],
    ['removed', 'panelShape', panel, null, 'fe'],
    ['removed', 'estimate', panel, null, 'ols'],
  ] as const)('a panel %s while the first estimate is at the engine (%s) keeps that model out of the project, and says so (P2.2, 5.4)', async (_what, at, before, after, estimator) => {
    const threadId = await ready();
    await store.actions.setPanel(file, before);
    const held = holding(at);
    const refused = expect(store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), estimator: { kind: estimator }, se: { se: 'classical' } })).rejects.toThrow(CHANGED);
    await held.asked;
    await store.actions.setPanel(file, after);
    held.answer();
    await refused;
    expect(session().project.runs).toEqual([]);
    expect(types(session().log)).not.toContain('run');
    expect(engine.of('estimate')).toHaveLength(at === 'estimate' ? 1 : 0);
    // Nothing was chosen on the new declaration, so the next model starts as any first one on it does.
    expect(startingModel(session().project, datasetOf(session().project, file), store.shownRun(threadId)).estimator).toEqual(after ? null : { kind: 'ols' });
  });

  it('a panel declared while a later model is estimated, or a run chosen again, records neither on it (P2.2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    let held = holding('estimate');
    const refused = expect(store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).rejects.toThrow(CHANGED);
    await held.asked;
    await store.actions.setPanel(file, panel);
    held.answer();
    await refused;
    expect(session().project.runs.map((r) => r.id)).toEqual([run.id]);

    // Another declaration is still being checked as the run is chosen again on this one.
    held = holding('panelShape');
    const changing = store.actions.setPanel(file, { ...panel, unit: 'lwage' });
    await held.asked;
    const again = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow(CHANGED);
    await new Promise((resolve) => setTimeout(resolve, 0));
    held.answer();
    await Promise.all([changing, again]);
    expect(types(session().log).filter((type) => type === 'run')).toHaveLength(1);
  });

  it('a panel declared while a run the engine has yet to give is chosen again says so, and shows no other run (P2.2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const later = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
    store.actions.showRun(threadId, later.run.id);
    const held = holding('estimate');
    const again = expect(store.actions.estimate(threadId, draftOf(run.spec))).rejects.toThrow(CHANGED);
    await held.asked;
    await store.actions.setPanel(file, panel);
    held.answer();
    await again;
    expect(store.shownRun(threadId)?.id).toBe(later.run.id);
  });

  it('a panel changed while a robustness row is estimated keeps the row, which stands on the locked model (P2.2, 5.8)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(file, panel);
    const fixed: ModelSpec = { ...spec(['educ']), estimator: { kind: 'fe', unit: 'exper' }, se: 'cluster', clusterBy: 'exper' };
    const locked = (await store.actions.estimate(threadId, draftOf(fixed))).run.id;
    await store.actions.lock(threadId, locked, []);
    const held = holding('estimate');
    const row = store.actions.estimateAlternative(threadId, locked, { ...spec(['educ']), estimator: fixed.estimator, se: 'classical' }, true);
    await held.asked;
    await store.actions.setPanel(file, null);
    held.answer();
    expect(await row).toMatchObject({ spec: { estimator: fixed.estimator, se: 'classical' }, panel });
    expect(session().project.runs).toHaveLength(2);
  });

  it('the panel of another dataset declared while a model is estimated keeps the model (P2.2)', async () => {
    const threadId = await ready();
    await store.actions.addDataset({ sample: 'wage1' });
    const held = holding('estimate');
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await held.asked;
    await store.actions.setPanel(sample, { unit: 'exper', time: null });
    held.answer();
    expect((await estimating).reopened).toBe(false);
  });

  it('keeps pooled OLS as the choice when it reopens a run made before the panel was declared (P2.2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, panel);
    const start = () => startingModel(session().project, datasetOf(session().project, file), store.shownRun(threadId));
    expect(start().estimator).toBeNull();
    const again = await store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), estimator: { kind: 'ols' } });
    expect(again).toMatchObject({ run: { id: run.id }, reopened: true });
    expect(start()).toEqual({ estimator: { kind: 'ols' }, se: { se: 'HC1' } });
    expect(session().project.runs).toHaveLength(1);
    // Chosen once, it isn't logged again.
    const entries = session().log.length;
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    expect(session().log).toHaveLength(entries);
  });

  it('records the panel each model was asked for under, whatever is declared after it (P2.2)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), estimator: { kind: 'ols' } });
    await store.actions.setPanel(file, panel);
    expect(startingModel(session().project, datasetOf(session().project, file), store.shownRun(threadId)).estimator).toBeNull();
    await store.actions.estimate(threadId, { ...draftOf(spec(['exper'])), estimator: { kind: 'ols' } });
    await store.actions.setPanel(file, null);
    expect(session().log.flatMap((e) => (e.type === 'run' ? [e.panel] : []))).toEqual([null, panel]);
    expect(session().project.runs.map((r) => r.panel)).toEqual([null, panel]);
  });

  it('records the recipes the columns had when the model was asked for, whatever they are named when its answer comes (5.1)', async () => {
    const threadId = await ready();
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'estimate' && (asked = true), () => answer.promise);
    const estimate = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.setColumnRecipe(file, 'educ', { kind: 'power', inputs: ['exper'], params: { power: 2 } });
    answer.resolve(undefined);
    expect((await estimate).run.columnRecipes).toEqual({});
  });

  it('records the choice when the same model is asked for on the panel while the user’s row of it, asked for before, is still coming (P2.2, 5.8)', async () => {
    const threadId = await ready();
    const locked = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, locked, []);
    const answers = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    let asked = 0;
    engine.intercept((type) => type === 'estimate' && asked < 2, () => answers[asked++]?.promise ?? Promise.resolve());
    const hc3 = { ...spec(['educ']), se: 'HC3' as const };
    const row = store.actions.estimateAlternative(threadId, locked, hc3);
    await vi.waitFor(() => { expect(asked).toBe(1); });
    await store.actions.setPanel(file, panel);
    const chosen = store.actions.estimate(threadId, draftOf(hc3));
    await vi.waitFor(() => { expect(asked).toBe(2); });
    answers[0]?.resolve(undefined);
    expect((await row)?.panel).toBeNull();
    answers[1]?.resolve(undefined);
    expect((await chosen).run.panel).toEqual(panel);
    expect(session().project.runs.map((r) => r.panel)).toEqual([null, panel]);
  });

  it('logs a model once, asked for twice on a panel before its answer comes (5.10)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(file, panel);
    const answer = Promise.withResolvers<undefined>();
    let asked = 0;
    engine.intercept((type) => type === 'estimate' && ++asked > 0, () => answer.promise);
    const twice = [1, 2].map(() => store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), estimator: { kind: 'ols' } }));
    await vi.waitFor(() => { expect(asked).toBe(2); });
    answer.resolve(undefined);
    await Promise.all(twice);
    expect(session().log.filter((e) => e.type === 'run')).toHaveLength(1);
  });

  it('gives a robustness row the run already made of its model, whatever a column neither reads was named between them (5.8, 5.10)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.setColumnRecipe(file, 'exper', { kind: 'power', inputs: ['tenure'], params: { power: 2 } });
    const hc3 = { ...spec(['educ']), se: 'HC3' as const };
    const b = (await store.actions.estimate(threadId, draftOf(hc3))).run.id;
    await store.actions.lock(threadId, a, []);
    expect((await store.actions.estimateAlternative(threadId, a, hc3, true))?.id).toBe(b);
  });

  it('gives a robustness row the recipes of the locked model it stands beside, whatever the columns are named now (5.8)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.setColumnRecipe(file, 'educ', { kind: 'power', inputs: ['exper'], params: { power: 2 } });
    const row = await store.actions.estimateAlternative(threadId, run.id, { ...spec(['educ']), se: 'HC0' }, true);
    expect(row?.columnRecipes).toEqual({});
  });

  it('shows a run chosen again after the panel was declared, though the save fails, and says so (P2.2, 5.11)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    main.writesFail(new Error('disk full'));
    await expect(store.actions.setPanel(file, panel)).rejects.toThrow('Your change is still here');
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ run: { id: run.id }, reopened: true });
    expect(store.shownRun(threadId)?.id).toBe(run.id);
    expect(store.useFailure()).toContain('Ceteris couldn’t save the project: disk full');
  });

  it('logs the choice of a run asked for twice at once only once (P2.2)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, panel);
    await Promise.all([1, 2].map(() => store.actions.estimate(threadId, draftOf(spec(['educ'])))));
    expect(session().log.filter((e) => e.type === 'run')).toHaveLength(2);
  });

  it('says a run chosen again after the declaration wasn’t recorded when the log refuses it, until another try goes through (P2.2, 5.11)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, panel);
    const release = main.hold('project:appendLog', () => true);
    const refused = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('couldn’t write to this project’s log, so nothing was changed');
    await vi.waitFor(() => { expect(main.sent('project:appendLog').at(-1)?.entries).toMatchObject([{ type: 'run' }]); });
    release(new Error('disk full'));
    await refused;
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ run: { id: run.id } });
    expect(session().log.filter((e) => e.type === 'run')).toHaveLength(2);
  });

  it('estimates fixed or random effects by no route while rows repeat a unit and period; pooled OLS estimates (P2.2)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(file, panel);
    engine.repeats(6);
    const byUnit = { se: 'cluster', clusterBy: 'exper' } as const;
    const pooled: ModelSpec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' }, ...byUnit };
    const locked = (await store.actions.estimate(threadId, draftOf(pooled))).run.id;
    await store.actions.lock(threadId, locked, []);
    const { project, log } = session();
    const refused = { refusal: { refused: 'repeated-periods', rows: 6 }, message: '6 rows repeat a unit and period, so fixed and random effects can’t be estimated. Fix them in Clean, or use pooled OLS.' };
    for (const kind of ['fe', 're'] as const)
      for (const se of [byUnit, { se: 'classical' } as const]) {
        const model: ModelSpec = { outcome: 'lwage', regressors: ['educ'], estimator: { kind, unit: 'exper' }, ...se };
        await expect(store.actions.estimate(threadId, draftOf(model))).rejects.toMatchObject(refused);
        await expect(store.actions.estimateAlternative(threadId, locked, model, true)).rejects.toMatchObject(refused);
      }
    expect(engine.of('estimate').map((p) => (p.spec as ModelSpec).estimator.kind)).not.toContain('fe');
    expect(engine.of('estimate').map((p) => (p.spec as ModelSpec).estimator.kind)).not.toContain('re');
    expect(session().project).toEqual(project);
    expect(session().log).toEqual(log);
    // The rows fixed in Clean, both estimate.
    engine.repeats(0);
    await store.actions.estimate(threadId, draftOf({ ...pooled, estimator: { kind: 'fe', unit: 'exper' } }));
    expect(engine.of('estimate').at(-1)?.spec).toEqual({ ...pooled, estimator: { kind: 'fe', unit: 'exper' } });
  });
});

describe('a robustness row’s panel', () => {
  const panel = { unit: 'exper', time: 'educ' };
  const under = (kind: 'fe' | 're', unit: string): ModelSpec => ({ outcome: 'lwage', regressors: ['educ'], estimator: { kind, unit }, se: 'cluster', clusterBy: unit });

  it('is the locked model’s own: fixed or random effects by any other unit are refused, and nothing is kept (P2.2)', async () => {
    const threadId = await ready();
    const locked = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, locked, []);
    const refusedBy = async (unit: string, refused: string) => {
      const { project, log } = session();
      const asked = engine.of('estimate').length;
      for (const kind of ['fe', 're'] as const) await expect(store.actions.estimateAlternative(threadId, locked, under(kind, unit), true)).rejects.toMatchObject({ refusal: { refused } });
      expect(engine.of('estimate')).toHaveLength(asked);
      expect(session()).toMatchObject({ project, log });
    };
    await refusedBy('exper', 'no-panel');
    await store.actions.setPanel(file, panel);
    await refusedBy('educ', 'other-unit');
    // By the declared unit it is estimated, its repeats checked first.
    const checked = engine.of('panelShape').length;
    expect((await store.actions.estimateAlternative(threadId, locked, under('fe', 'exper'), true))?.spec).toEqual(under('fe', 'exper'));
    expect(engine.of('panelShape')).toHaveLength(checked + 1);
  });

  it('stays the locked fixed effects model’s unit once another is declared (P2.2)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(file, panel);
    const locked = (await store.actions.estimate(threadId, draftOf(under('fe', 'exper')))).run.id;
    await store.actions.lock(threadId, locked, []);
    await store.actions.setPanel(file, { unit: 'educ', time: null });
    await expect(store.actions.estimateAlternative(threadId, locked, under('re', 'educ'), true)).rejects.toMatchObject({ refusal: { refused: 'other-unit' } });
    expect((await store.actions.estimateAlternative(threadId, locked, under('re', 'exper'), true))?.spec).toEqual(under('re', 'exper'));
  });
});

describe('the Estimand page’s release', () => {
  it('writes the release and its log entry in one action, and the tick back the same way (5.4)', async () => {
    const threadId = await ready();
    await store.actions.release(threadId, 'exper', true);
    expect(threadOf(session().project, threadId).released).toEqual(['exper']);
    expect(main.copies.get(session().project.id)?.log.at(-1)).toMatchObject({ type: 'release', threadId, column: 'exper', released: true });
    await store.actions.release(threadId, 'exper', false);
    expect(threadOf(session().project, threadId).released).toEqual([]);
    expect(session().log.at(-1)).toMatchObject({ type: 'release', threadId, column: 'exper', released: false });
    expect(main.copies.get(session().project.id)?.log.filter((e) => e.type === 'release')).toHaveLength(2);
  });
});

describe('Remove on an estimand (5.4)', () => {
  const removals = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'estimandRemoved');

  it('logs it, then takes it out of the project, the scripts and the screen, which goes to the latest estimand left', async () => {
    const threadId = await ready();
    await store.actions.newEstimand('Do women earn less?', file);
    const second = session().project.threads[1]?.id ?? '';
    expect(store.useRoute()).toMatchObject({ threadId: second });
    await store.actions.removeEstimand(second);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
    const kept = main.copies.get(session().project.id);
    expect(kept?.log.at(-1)).toMatchObject({ type: 'estimandRemoved', threadId: second });
    expect(kept?.project.threads.map((t) => t.id)).toEqual([threadId]);
    await store.actions.saveProject(false);
    for (const type of ['exportPython', 'exportStata'] as const) expect(JSON.stringify(engine.of(type).at(-1)?.project)).not.toContain('Do women earn less?');
  });

  it('leaves the user where they are when it wasn’t the one open, and goes to the dataset’s furthest step when none is left', async () => {
    const threadId = await ready();
    store.actions.navigate({ screen: 'settings', page: 'general' });
    await store.actions.newEstimand('', file);
    const second = session().project.threads[1]?.id ?? '';
    store.actions.navigate({ screen: 'dataset', dataset: file, step: 'data' });
    await store.actions.removeEstimand(second);
    expect(store.useRoute()).toEqual({ screen: 'dataset', dataset: file, step: 'data' });
    store.actions.navigate({ screen: 'estimand', threadId, step: 'estimand' });
    await store.actions.removeEstimand(threadId);
    expect(store.useRoute()).toEqual({ screen: 'dataset', dataset: file, step: 'data' });
  });

  it('a log that can’t be written changes nothing, and a project that can’t be saved after it says so with the estimand gone', async () => {
    const threadId = await ready();
    const before = session();
    const release = main.hold('project:appendLog', removals);
    const removing = store.actions.removeEstimand(threadId);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').some(removals)).toBe(true); });
    expect(session()).toEqual(before);
    release(new Error('disk full'));
    await expect(removing).rejects.toThrow('nothing was changed');
    expect(session()).toEqual(before);
    main.writesFail(new Error('disk full'));
    await store.actions.removeEstimand(threadId);
    expect(store.useFailure()).toContain('The estimand is deleted all the same');
    expect(session().project.threads).toEqual([]);
    expect(store.useRoute()).toMatchObject({ screen: 'dataset' });
    main.writesFail(null);
  });

  it('a model still at the engine isn’t kept for an estimand removed meanwhile, and the app says so', async () => {
    const threadId = await ready();
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'estimate' && (asked = true), () => answer.promise.then(() => undefined));
    const refused = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The estimand was deleted while its model was being estimated, so the model wasn’t kept.');
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.removeEstimand(threadId);
    answer.resolve(undefined);
    await refused;
    expect(session().project.runs).toEqual([]);
    expect(types(session().log)).not.toContain('run');
  });
});

describe('the Estimand page’s Add a term', () => {
  it('hides the column it names with the variable of interest until the lock (rule 5, 5.4)', async () => {
    const threadId = await ready();
    await store.actions.addBuiltFrom(file, 'exper', 'educ');
    const { run, view } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(view.coefs.find((c) => c.term === 'exper')).toMatchObject({ state: 'hidden' });
    const shown = await store.actions.lock(threadId, run.id, []);
    expect(shown.coefs.find((c) => c.term === 'exper')).toMatchObject({ state: 'shown' });
  });
});

describe('runs', () => {
  it('records a new model as a run, and reopens it for the same spec with no new run and no new entry (5.10)', async () => {
    const threadId = await ready();
    const { run, view, reopened } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(view).toMatchObject({ runId: run.id, visibility: 'hidden', fit: { state: 'hidden' } });
    expect(reopened).toBe(false);
    expect(types(session().log).at(-1)).toBe('run');
    const before = session().log.length;
    const again = await store.actions.estimate(threadId, draftOf(spec(['exper', 'educ'])));
    expect(again.run).toEqual(run);
    expect(again.reopened).toBe(true);
    expect(session().log).toHaveLength(before);
    expect(session().project.runs).toHaveLength(1);
    expect(main.copies.get(session().project.id)?.results).toHaveProperty(run.id);
  });

  it('estimated twice at once, a new model is one run, which both answers show (5.10)', async () => {
    const threadId = await ready();
    const both = await Promise.allSettled([store.actions.estimate(threadId, draftOf(spec(['educ', 'exper']))), store.actions.estimate(threadId, draftOf(spec(['exper', 'educ'])))]);
    const [run] = session().project.runs;
    expect(session().project.runs).toHaveLength(1);
    expect(both).toMatchObject([
      { status: 'fulfilled', value: { run: { id: run?.id }, view: { runId: run?.id }, reopened: false } },
      { status: 'fulfilled', value: { run: { id: run?.id }, view: { runId: run?.id }, reopened: true } },
    ]);
    expect(types(session().log).filter((t) => t === 'run')).toHaveLength(1);
    expect(store.shownRun(threadId)?.id).toBe(run?.id);
  });

  it('estimated again after a Rename of a column it doesn’t read, while the first is still being fitted, a new model is one run (5.10)', async () => {
    const threadId = await ready();
    const fitted = Promise.withResolvers<undefined>();
    let asked = 0;
    engine.intercept((type) => type === 'estimate' && ++asked > 0, () => fitted.promise.then(() => undefined));
    const first = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(asked).toBe(1); });
    await store.actions.changeClean(session().project.datasets[0]?.meta.hash ?? '', () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'exper', to: 'experience' } }]);
    const second = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(engine.of('applyPipeline').length).toBeGreaterThan(1); });
    fitted.resolve(undefined);
    expect((await second).run.id).toBe((await first).run.id);
    expect(session().project.runs).toHaveLength(1);
    expect(types(session().log).filter((t) => t === 'run')).toHaveLength(1);
  });

  it('reopens the run after a Rename of a column it doesn’t read; a Rename of one it reads, or a recode, makes a new run (5.5, 5.10)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.changeClean(file, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'tenure_years' } }]);
    const before = session().log.length;
    const again = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(again).toMatchObject({ run, reopened: true });
    expect(session().log).toHaveLength(before);
    expect(session().project.runs).toHaveLength(1);
    await store.actions.changeClean(file, (clean) => [...clean, { id: 'r2', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }]);
    expect(await store.actions.estimate(threadId, draftOf(spec(['schooling', 'exper'])))).toMatchObject({ reopened: false });
    expect(session().project.runs).toHaveLength(2);
    await store.actions.changeClean(file, (clean) => [...clean, { id: 'm1', enabled: true, kind: 'markMissing', params: { columns: ['exper'], values: [-99] } }]);
    expect(await store.actions.estimate(threadId, draftOf(spec(['schooling', 'exper'])))).toMatchObject({ reopened: false });
    expect(session().project.runs).toHaveLength(3);
  });

  it('turns on the HC3 rule once a run has under 250 observations, and refits under it (rule 10)', async () => {
    const threadId = await ready();
    engine.observations(200);
    const { view } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    expect(session().project.threads[0]?.smallSample).toBe(true);
    expect(engine.of('estimate').map((p) => p.smallSample)).toEqual([false, true]);
    expect(view.mde).toEqual({ value: 0.03, se: 0.0074, unit: 'level' });
    // The first estimate's view is the refit: it carries the HC3 column and the conclusion that follows it.
    expect(view.coefs.find((c) => c.term === 'const')).toMatchObject({ state: 'shown', hc3: { se: 0.03 }, conclusion: { borderline: true } });
  });

  it('starts a new estimand when the variable of interest changes after the first estimate (5.4)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { estimand } = session().project.threads[0] ?? {};
    if (!estimand) throw new Error('no estimand');
    await store.actions.editEstimand(threadId, { ...estimand, focus: { column: 'exper' } });
    const [first, second] = session().project.threads;
    expect(first?.estimand.focus).toEqual({ column: 'educ' });
    expect(second?.estimand).toMatchObject({ focus: { column: 'exper' }, expected: null });
    // The log holds when each was set, which its marking reads (5.4).
    expect(session().log.filter((e) => e.type === 'estimandDefined')).toEqual([
      expect.objectContaining({ threadId, focus: { column: 'educ' } }),
      expect.objectContaining({ threadId: second?.id, outcome: estimand.outcome, focus: { column: 'exper' } }),
    ]);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId: second?.id, step: 'estimand' });
    await expect(store.actions.editEstimand(threadId, { ...estimand, expected: { sign: '-', at: estimand.expected?.at ?? '' } })).rejects.toThrow('fixed');
  });

  it('starts a new estimand when the reading changes after the first estimate (5.4)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { estimand } = session().project.threads[0] ?? {};
    if (!estimand) throw new Error('no estimand');
    await store.actions.editEstimand(threadId, { ...estimand, reading: 'association' });
    const [first, second] = session().project.threads;
    expect(first?.estimand.reading).toBe('causal');
    expect(second?.estimand).toMatchObject({ reading: 'association', focus: { column: 'educ' }, expected: null });
  });
});

describe('the Estimand page’s edits (5.4)', () => {
  it('each change only what they name, on the estimand as the queue reaches it, so one asked for from an older page undoes nothing', async () => {
    const threadId = await ready();
    const release = main.hold('project:appendLog', () => true);
    const edits = [
      store.actions.editEstimand(threadId, { focus: { column: 'exper' } }),
      store.actions.editEstimand(threadId, { unit: 'worker' }),
      store.actions.editEstimand(threadId, (now) => ({ reading: now.unit === 'worker' ? 'association' : 'causal' })),
    ];
    await vi.waitFor(() => { expect(main.sent('project:appendLog').at(-1)?.entries).toMatchObject([{ type: 'estimandDefined' }]); });
    release();
    await Promise.allSettled(edits);
    expect(threadOf(session().project, threadId).estimand).toEqual({
      text: question,
      outcome: { column: 'lwage' },
      focus: { column: 'exper' },
      unit: 'worker',
      reading: 'association',
      expected: { sign: '+', at: '2026-12-12T14:00:00.000Z' },
    });
  });

  it('one whose log write failed is not carried by the next', async () => {
    const threadId = await ready();
    const release = main.hold('project:appendLog', () => true);
    const refused = expect(store.actions.editEstimand(threadId, { focus: { column: 'exper' } })).rejects.toThrow('disk full');
    await vi.waitFor(() => { expect(main.sent('project:appendLog').at(-1)?.entries).toMatchObject([{ type: 'estimandDefined' }]); });
    release(new Error('disk full'));
    await refused;
    await Promise.allSettled([store.actions.editEstimand(threadId, { unit: 'worker' })]);
    expect(threadOf(session().project, threadId).estimand).toMatchObject({ focus: { column: 'educ' }, unit: 'worker' });
  });

  it('one logged whose project couldn’t be saved stays, and saving it again saves it and clears the notice', async () => {
    const threadId = await ready();
    main.writesFail(new Error('disk full'));
    await store.actions.editEstimand(threadId, { text: 'New words?' }).catch(store.actions.fail);
    expect(threadOf(session().project, threadId).estimand.text).toBe('New words?');
    expect(store.useFailure()).toBe('Ceteris couldn’t save the project: disk full. Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    main.writesFail(null);
    const writes = main.sent('project:write').length;
    await store.actions.editEstimand(threadId, { text: 'New words?' });
    expect(main.sent('project:write')).toHaveLength(writes + 1);
    expect(threadOf(main.sent('project:write').at(-1)?.project as Project, threadId).estimand.text).toBe('New words?');
    expect(store.useFailure()).toBeNull();
  });

  it('a new outcome asked for while the first estimate is being recorded starts a new estimand', async () => {
    const threadId = await ready();
    const release = main.hold('project:appendLog', (input) => (input.entries as LogEntry[]).some((e) => e.type === 'run'));
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(main.sent('project:appendLog').at(-1)?.entries).toMatchObject([{ type: 'run' }]); });
    const editing = store.actions.editEstimand(threadId, { outcome: { column: 'exper' } });
    release();
    await Promise.allSettled([estimating, editing]);
    expect(session().project.threads.map((t) => t.estimand.outcome)).toEqual([{ column: 'lwage' }, { column: 'exper' }]);
  });

  it.each([
    ['variable of interest', 'applyPipeline', { focus: { column: 'exper' } }],
    ['variable of interest', 'estimate', { focus: { column: 'exper' } }],
    ['outcome', 'estimate', { outcome: { column: 'exper' } }],
  ])('a new %s set while the first estimate is at the engine (%s) keeps that model out of the changed estimand, and says so', async (_what, at, change) => {
    const threadId = await ready();
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === at && (asked = true), () => answer.promise.then(() => undefined));
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const refused = expect(estimating).rejects.toThrow('The estimand changed while this model was being estimated, so the model wasn’t kept.');
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.editEstimand(threadId, change);
    answer.resolve(undefined);
    await refused;
    expect(session().project.runs).toEqual([]);
    expect(types(session().log)).not.toContain('run');
    expect(session().project.threads).toMatchObject([{ id: threadId, estimand: change }]);
    expect((await store.actions.estimate(threadId, draftOf({ ...spec([]), outcome: 'lwage', regressors: ['exper', 'educ'] }))).reopened).toBe(false);
  });

  it('a variable of interest cleared before the first estimate’s fit is asked for says so, and asks for none', async () => {
    const threadId = await ready();
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'applyPipeline' && (asked = true), () => answer.promise.then(() => undefined));
    const refused = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The estimand changed while');
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.editEstimand(threadId, { focus: null });
    answer.resolve(undefined);
    await refused;
  });

  it('another dataset picked while the first estimate is at the engine keeps that model out of the estimand', async () => {
    const threadId = await ready();
    await store.actions.addDataset({ sample: 'wage1' });
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'estimate' && (asked = true), () => answer.promise.then(() => undefined));
    const refused = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The estimand changed while');
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.pickDataset(threadId, sample);
    answer.resolve(undefined);
    await refused;
    expect(session().project.runs).toEqual([]);
  });

  it('a new reading, sign or unit set while the first estimate is at the engine keeps the model, whose numbers they don’t change', async () => {
    const threadId = await ready();
    const answer = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'estimate' && (asked = true), () => answer.promise.then(() => undefined));
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.editEstimand(threadId, { reading: 'association', unit: 'worker' });
    answer.resolve(undefined);
    const { run } = await estimating;
    expect(session().project).toMatchObject({ runs: [{ id: run.id, threadId }], threads: [{ estimand: { reading: 'association', unit: 'worker' } }] });
  });

  it('one that changes nothing writes nothing', async () => {
    const threadId = await ready();
    const writes = main.sent('project:write').length;
    await store.actions.editEstimand(threadId, { text: question });
    expect(main.sent('project:write')).toHaveLength(writes);
  });

  it('a new variable of interest after the first estimate starts a new estimand with the rest of the page as it stands', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const writes = main.sent('project:write').length;
    const release = main.hold('project:write', () => true);
    const edits = [store.actions.editEstimand(threadId, { unit: 'worker' }), store.actions.editEstimand(threadId, { focus: { column: 'exper' } })];
    await vi.waitFor(() => { expect(main.sent('project:write').length).toBeGreaterThan(writes); });
    release();
    await Promise.allSettled(edits);
    expect(session().project.threads.map((t) => t.estimand)).toMatchObject([
      { focus: { column: 'educ' }, unit: 'worker' },
      { focus: { column: 'exper' }, unit: 'worker', outcome: { column: 'lwage' }, reading: 'causal', expected: null, text: question },
    ]);
    const [first, second] = session().project.threads;
    expect(second?.dataset).toBe(first?.dataset);
    expect(types(session().log.filter((e) => 'threadId' in e && e.threadId === second?.id))).toEqual(['estimandCreated', 'estimandDefined']);
  });
});

describe('locking', () => {
  it('logs the lock, then the look, and shows the result only once the look is on disk (rule 5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const isLook = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'look');
    const release = main.hold('project:appendLog', isLook);
    let shown = false;
    const locked = store.actions.lock(threadId, run.id, ['mlr4']).then((view) => {
      shown = true;
      return view;
    });
    await vi.waitFor(() => {
      expect(main.sent('project:appendLog').some(isLook)).toBe(true);
    });
    expect(shown).toBe(false);
    release();
    const view = await locked;
    expect(view).toMatchObject({ visibility: 'revealed', fit: { state: 'shown', r2: 1000 } });
    const log = main.copies.get(session().project.id)?.log ?? [];
    expect(log.slice(-2)).toMatchObject([
      { type: 'lock', runId: run.id, openCards: ['mlr4'] },
      { type: 'look', runId: run.id },
    ]);
    expect(session().log.at(-1)).toEqual({ type: 'look', at: lookTime, runId: run.id, threadId });
    expect(session().project.runs[0]?.lookedAt).toBe(lookTime);
    expect(modelLabel(session().log, threadId)).toEqual({ kind: 'pre-specified' });
  });
});

/** A failing stand-in for the engine, and one that answers again. */
const noAnswer = (kind: 'stopped' | 'cancelled' | 'internal' = 'stopped') => () => Promise.reject(new EngineError({ kind, message: 'No answer.' }));
const answers = () => {
  engine.intercept(() => false, () => Promise.resolve());
};
const isRefit = (type: string, payload: Record<string, unknown>) => type === 'estimate' && payload.smallSample === true;
/** The working copy after the app died and was opened again. */
async function crash() {
  const { id, threads: [thread] } = session().project;
  vi.resetModules();
  store = await import('./index');
  await store.actions.restoreProject(id);
  onModel(thread?.id ?? '');
}
const duplicates: CleanBlock = { id: 'd', enabled: true, kind: 'dropDuplicates', params: {} };

describe('the lock and the model on screen (rules 2, 5)', () => {
  const lockOf = (threadId: string) => threadOf(session().project, threadId).lockedRunId;

  /** A locked model whose data then changed, with too few rows for the next, so the small-sample rule fits every model again. */
  async function moved() {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.changeClean(file, () => [duplicates]);
    engine.observations(200);
    return { threadId, old: run.id };
  }

  it.each(['stopped', 'cancelled', 'internal'] as const)('a refit that gets no answer (%s) leaves the new model on screen and the old one unlocked (5.5, rule 10)', async (kind) => {
    const { threadId, old } = await moved();
    engine.intercept(isRefit, noAnswer(kind));
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('No answer.');
    expect(store.shownRun(threadId)?.id).toBe(session().project.runs.at(-1)?.id);
    expect(store.shownRun(threadId)?.id).not.toBe(old);
    expect(lockOf(threadId)).toBeNull();
  });

  it('the app dying during the refits reopens on the new model, with the old one unlocked (5.11)', async () => {
    const { threadId } = await moved();
    const refit = vi.fn(() => new Promise<void>(() => undefined));
    engine.intercept(isRefit, refit);
    void store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(refit).toHaveBeenCalled(); });
    answers();
    await crash();
    expect(session().project.runs).toHaveLength(2);
    expect(store.shownRun(threadId)?.id).toBe(session().project.runs[1]?.id);
    expect(lockOf(threadId)).toBeNull();
  });

  it('records the new model and the unlock in one append, so neither is ever on disk alone (rule 2)', async () => {
    const { threadId } = await moved();
    const from = main.sent('project:appendLog').length;
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const [recorded] = main.sent('project:appendLog').slice(from).map((s) => types(s.entries as LogEntry[]));
    expect(recorded?.[0]).toBe('run');
    expect(recorded).toContain('unlock');
  });

  it('a model reopened on changed data leaves the old one locked, and on screen, when the unlock can’t be logged (rule 2)', async () => {
    const threadId = await ready();
    await store.actions.changeClean(file, () => [duplicates]);
    const { run: reopened } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.changeClean(file, () => []);
    const { run: locked } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, locked.id, []);
    await store.actions.changeClean(file, () => [duplicates]);
    const from = main.sent('project:appendLog').length;
    const fail = main.hold('project:appendLog', () => true);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    estimating.catch(() => undefined);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').length).toBeGreaterThan(from); });
    fail(new Error('the disk is full'));
    await expect(estimating).rejects.toThrow('the disk is full');
    expect([lockOf(threadId), store.shownRun(threadId)?.id]).toEqual([locked.id, locked.id]);

    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ reopened: true, run: { id: reopened.id } });
    expect([lockOf(threadId), store.shownRun(threadId)?.id]).toEqual([null, reopened.id]);
  });

  it('keeps the locked model on screen until the refits are done, though the project has just been reopened (5.5)', async () => {
    const { threadId, old } = await moved();
    await crash();
    const gate = Promise.withResolvers<undefined>();
    const refit = vi.fn(() => gate.promise);
    engine.intercept(isRefit, refit);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(refit).toHaveBeenCalled(); });
    expect(store.shownRun(threadId)?.id).toBe(old);
    gate.resolve(undefined);
    const { run } = await estimating;
    expect(store.shownRun(threadId)?.id).toBe(run.id);
  });

  /** Run 1 (HC3) and Run 3 beside the locked Run 2 (HC1), in a project just opened again, so no run was put on screen. */
  async function reopenedOnRun2() {
    const threadId = await ready();
    const { run: one } = await store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } });
    const { run: two } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, two.id, []);
    await crash();
    return { threadId, one: one.id, two: two.id };
  }

  it('a run reopened in the lock’s place shows after the locked one, never a third between them (5.5)', async () => {
    const { threadId, one, two } = await reopenedOnRun2();
    const release = main.hold('project:write', () => true);
    const estimating = store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } }, changing(threadId, 'the one in force'));
    await vi.waitFor(() => { expect(lockOf(threadId)).toBeNull(); });
    expect(store.shownRun(threadId)?.id).toBe(two);
    release();
    await estimating;
    expect(store.shownRun(threadId)?.id).toBe(one);
  });

  it('a run reopened in the lock’s place shows though only its save fails, which is said (5.11)', async () => {
    const { threadId, one } = await reopenedOnRun2();
    main.writesFail(new Error('the disk is full'));
    await expect(store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } }, changing(threadId, 'the one in force'))).resolves.toMatchObject({ reopened: true });
    expect([lockOf(threadId), store.shownRun(threadId)?.id]).toEqual([null, one]);
    expect(store.useFailure()).toContain('the disk is full');
  });

  it('a run reopened in the lock’s place unlocks after a change still being saved, and neither undoes the other', async () => {
    const { threadId } = await reopenedOnRun2();
    const added = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'estimandCreated');
    const release = main.hold('project:appendLog', added);
    const adding = store.actions.newEstimand(question, file);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').some(added)).toBe(true); });
    const estimating = store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } }, changing(threadId, 'the one in force'));
    await new Promise((settle) => setTimeout(settle, 20));
    release();
    await Promise.all([adding, estimating]);
    expect(session().project.threads).toHaveLength(2);
    expect(lockOf(threadId)).toBeNull();
  });

  /** The lock an estimate sets out to change: none, one another has taken the place of since, or the one in force. */
  const changing = (threadId: string, which: 'none' | 'an earlier one' | 'the one in force') => ({
    changes: { none: null, 'an earlier one': 0, 'the one in force': lockInForce(threadOf(session().project, threadId)) }[which],
  });

  it.each<[data: string, equation: string, which: Parameters<typeof changing>[1], off: boolean]>([
    ['the same data', 'the same equation', 'none', false],
    ['the same data', 'the same equation', 'an earlier one', false],
    ['the same data', 'the same equation', 'the one in force', false],
    ['the same data', 'another equation', 'none', false],
    ['the same data', 'another equation', 'an earlier one', false],
    ['the same data', 'another equation', 'the one in force', true],
    ['changed data', 'the same equation', 'none', true],
    ['changed data', 'the same equation', 'an earlier one', true],
    ['changed data', 'the same equation', 'the one in force', true],
    ['changed data', 'another equation', 'none', true],
    ['changed data', 'another equation', 'an earlier one', true],
    ['changed data', 'another equation', 'the one in force', true],
  ])('an estimate on %s, of %s, that sets out to change the lock “%s” takes the lock off: %s; never one made meanwhile (4.3, 5.5)', async (data, equation, which, off) => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.unlock(threadId);
    await store.actions.lock(threadId, run.id, ['mlr4']);
    if (data === 'changed data') await store.actions.changeClean(file, () => [duplicates]);
    const draft: ModelDraft = { ...draftOf(spec(['educ'])), se: { se: equation === 'another equation' ? 'HC3' : 'HC1' } };

    const { promise, resolve } = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'applyPipeline' && (asked = true), () => promise);
    const estimating = store.actions.estimate(threadId, draft, changing(threadId, which));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await store.actions.unlock(threadId);
    await store.actions.lock(threadId, run.id, ['mlr4', 'mlr5']);
    resolve(undefined);
    await estimating;
    answers();
    expect(lockOf(threadId)).toBe(run.id);

    const before = session().log.length;
    // Its model is a run by now, so the same estimate reopens it.
    await store.actions.estimate(threadId, draft, changing(threadId, which));
    expect(lockOf(threadId)).toBe(off ? null : run.id);
    expect(types(session().log.slice(before))).toEqual(off ? ['unlock'] : []);
  });

  it('a lock made again in the same millisecond as the one an estimate changes is another lock, and stays (4.3, 5.5)', async () => {
    const { threadId, two } = await reopenedOnRun2();
    const clock = vi.spyOn(Date.prototype, 'toISOString').mockReturnValue(lookTime);
    onTestFinished(() => { clock.mockRestore(); });
    const relock = async () => {
      await store.actions.unlock(threadId);
      await store.actions.lock(threadId, two, []);
    };
    await relock();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'applyPipeline' && (asked = true), () => promise);
    const estimating = store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } }, changing(threadId, 'the one in force'));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    await relock();
    resolve(undefined);
    await estimating;
    expect(lockOf(threadId)).toBe(two);
  });

  it('a run reopened that changes nothing writes nothing, though an earlier save failed (5.11)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    main.writesFail(new Error('the disk is full'));
    await expect(store.actions.noteRun(run.id, 'first')).rejects.toThrow('the disk is full');
    const writes = main.sent('project:write').length;
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ reopened: true });
    expect(main.sent('project:write')).toHaveLength(writes);
    expect(store.useFailure()).toBeNull();
  });

  it('a run reopened in the place of a lock taken off meanwhile saves what that unlock couldn’t (5.11)', async () => {
    const { threadId } = await reopenedOnRun2();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'applyPipeline' && (asked = true), () => promise);
    const estimating = store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC3' } }, changing(threadId, 'the one in force'));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    main.writesFail(new Error('the disk is full'));
    await expect(store.actions.unlock(threadId)).rejects.toThrow('the disk is full');
    main.writesFail(null);
    const [writes, logged] = [main.sent('project:write').length, session().log.length];
    resolve(undefined);
    await estimating;
    expect(main.sent('project:write')).toHaveLength(writes + 1);
    expect(session().log).toHaveLength(logged);
  });

  it('a run reopened as a choice of pooled OLS that has too few rows switches the small-sample rule on with it, for every model shown from then on (P2.2, rule 10)', async () => {
    const threadId = await ready();
    const { run: other } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, { unit: 'exper', time: null });
    await crash();
    // The engine counts fewer rows than when the run was made, which only a fake one can.
    engine.observations(200);
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ run: { id: run.id }, reopened: true });
    expect(session().log.at(-1)).toMatchObject({ type: 'run', runId: run.id, smallSample: true });
    expect(threadOf(session().project, threadId).smallSample).toBe(true);
    for (const id of [run.id, other.id]) expect((await store.actions.runView(id)).coefs.find((c) => c.term === 'const')).toMatchObject({ hc3: { se: 0.03 } });
  });

  it('a run reopened that switches the small-sample rule on is answered under it, and every other model is fitted again before that (rule 10)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, { unit: 'exper', time: null });
    await crash();
    engine.observations(200);
    const { view } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    expect(view.coefs.find((c) => c.term === 'const')).toMatchObject({ hc3: { se: 0.03 } });
    expect(engine.requests.filter((r) => isRefit(r.type, r.payload))).toHaveLength(2);
  });

  it('a standard row’s model is newly estimated when it becomes the user’s, and a row without a control reopens (5.8, 5.10)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, run.id, []);
    const hc0: ModelSpec = { ...spec(['educ', 'exper']), se: 'HC0' };
    const standard = await store.actions.estimateAlternative(threadId, run.id, hc0, true);
    const without = await store.actions.estimateAlternative(threadId, run.id, spec(['educ']));
    await expect(store.actions.estimate(threadId, draftOf(hc0))).resolves.toMatchObject({ run: { id: standard?.id }, reopened: false });
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).resolves.toMatchObject({ run: { id: without?.id }, reopened: true });
  });

  it('a row without a control that the app records while the user’s own estimate of its model is at the engine reopens (5.10)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, run.id, []);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept((type) => type === 'estimate' && !asked && (asked = true), () => promise);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await vi.waitFor(() => { expect(asked).toBe(true); });
    const row = await store.actions.estimateAlternative(threadId, run.id, spec(['educ']));
    resolve(undefined);
    await expect(estimating).resolves.toMatchObject({ run: { id: row?.id }, reopened: true });
  });

  it('a run locked while an estimate that reopens it waits its turn is answered revealed (rule 5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const locks = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'lock');
    const release = main.hold('project:appendLog', locks);
    const locking = store.actions.lock(threadId, run.id, []);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').some(locks)).toBe(true); });
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await new Promise((settle) => setTimeout(settle, 20));
    release();
    await locking;
    await expect(estimating).resolves.toMatchObject({ run: { id: run.id }, reopened: true, view: { visibility: 'revealed' } });
  });

  it('a model made before the panel, chosen on it in the locked one’s place, records the choice and the unlock in one append, or neither (P2.2, rule 2)', async () => {
    const threadId = await ready();
    const { run: before } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { run: locked } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, locked.id, []);
    await store.actions.setPanel(file, { unit: 'exper', time: null });
    const choose = () => store.actions.estimate(threadId, draftOf(spec(['educ'])), changing(threadId, 'the one in force'));
    const from = main.sent('project:appendLog').length;
    const refuse = main.hold('project:appendLog', () => true);
    const refused = choose().then(() => 'chosen', plain);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').length).toBeGreaterThan(from); });
    refuse(new Error('the disk is full'));
    expect(await refused).toContain('the disk is full');
    const chosenOn = () => session().project.runs.find((r) => r.id === before.id)?.panel;
    expect([lockOf(threadId), store.shownRun(threadId)?.id, chosenOn()]).toEqual([locked.id, locked.id, null]);

    const next = main.sent('project:appendLog').length;
    await choose();
    expect(main.sent('project:appendLog').slice(next).map((s) => types(s.entries as LogEntry[]))).toEqual([['run', 'unlock']]);
    expect([lockOf(threadId), store.shownRun(threadId)?.id, chosenOn()]).toEqual([null, before.id, { unit: 'exper', time: null }]);
  });

  it('an app-made row the user estimates themselves isn’t shown when the log refuses it (rule 2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    const row = await store.actions.estimateAlternative(threadId, run.id, { ...spec(['educ']), se: 'HC0' }, true);
    await store.actions.promote(threadId, run.id, row?.id ?? '', true);
    await store.actions.unlock(threadId);
    const claims = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'run');
    const from = main.sent('project:appendLog').filter(claims).length;
    const refuse = main.hold('project:appendLog', claims);
    const estimating = store.actions.estimate(threadId, { ...draftOf(spec(['educ'])), se: { se: 'HC0' } }).then(() => 'shown', plain);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').filter(claims).length).toBeGreaterThan(from); });
    refuse(new Error('the disk is full'));
    expect(await estimating).toContain('the disk is full');
    expect(store.shownRun(threadId)?.id).toBe(run.id);
  });
  const plain = (error: unknown) => (error as Error).message;

  /** A deterministic stream of numbers in [0, 1), so a failing sequence replays. */
  const random = (seed: number) => () => ((seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) / 2_147_483_648);

  const PANEL = { unit: 'exper', time: null };
  const CLUSTERED = { se: 'cluster', clusterBy: PANEL.unit } as const;
  const IV = { kind: '2sls' as const, endogenous: 'educ', instruments: ['exper'] };
  /** Each world's equations, by the terms or estimator that tell them apart, the SE types it gives them and their fit's numbers. */
  const WORLDS: Record<string, { panel: Panel | null; models: Record<string, { of: Pick<ModelDraft, 'regressors' | 'estimator'>; ses: SeChoice[]; fit: string[] }> }> = {
    'no panel': {
      panel: null,
      models: {
        educ: { of: { regressors: ['educ'], estimator: { kind: 'ols' } }, ses: [{ se: 'HC1' }, { se: 'HC3' }], fit: ['r2', 'adjR2'] },
        'educ, exper': { of: { regressors: ['educ', 'exper'], estimator: { kind: 'ols' } }, ses: [{ se: 'HC1' }, { se: 'HC3' }], fit: ['r2', 'adjR2'] },
      },
    },
    'a panel': {
      panel: PANEL,
      models: {
        pooled: { of: { regressors: ['educ'], estimator: { kind: 'ols' } }, ses: [CLUSTERED, { se: 'HC1' }], fit: ['r2', 'adjR2'] },
        fe: { of: { regressors: ['educ'], estimator: { kind: 'fe' } }, ses: [CLUSTERED, { se: 'classical' }], fit: ['r2', 'panel'] },
        re: { of: { regressors: ['educ'], estimator: { kind: 're' } }, ses: [CLUSTERED, { se: 'classical' }], fit: ['r2', 'panel'] },
        '2sls': { of: { regressors: ['educ'], estimator: IV }, ses: [CLUSTERED, { se: 'HC1' }], fit: [] },
      },
    },
  };

  it.each(Object.keys(WORLDS))('part only as 5.5 says, on %s, over seeded orders of estimates, a panel changed or steps to Check while one runs, refits, Stops, faults, crashes, locks, unlocks and starts from another run, and only what was looked at is readable (rule 5)', async (name) => {
    type Known = { id: string; terms: string; se: string; data: number };
    const world = WORLDS[name];
    if (!world) throw new Error('no world');
    const ends = { fault: 0, died: 0, moved: 0, waited: 0, redeclared: 0 };
    for (let seed = 1; seed <= 60; seed++) {
      engine = fakeEngine();
      main = fakeMain();
      vi.stubGlobal('window', { ceteris: main.api });
      vi.resetModules();
      store = await import('./index');
      const next = random(seed);
      const choose = <T>(items: T[]): T => items[Math.floor(next() * items.length)] as T;
      const threadId = await ready();
      if (world.panel) await store.actions.setPanel(file, world.panel);
      // What the lock, the screen and the looks have to be, kept beside the store: known, the models in the order made.
      const known: Known[] = [];
      const looked = new Set<string>();
      let locked: Known | null = null;
      let shown: Known | null = null;
      // The model that answered while the user was on Check, which shows once they are on Model.
      let waiting: Known | null = null;
      let away = false;
      const back = () => {
        onModel(threadId);
        shown = waiting ?? shown;
        waiting = null;
        away = false;
      };
      let data = 0;
      const said: string[] = [];

      for (let step = 0; step < 14; step++) {
        const kind = next();
        if (away && (kind < 0.55 || next() < 0.3)) back();
        if (kind < 0.55) {
          const terms = choose(Object.keys(world.models));
          const model = world.models[terms];
          if (!model) throw new Error('no model');
          const choice = choose(model.ses);
          const { se } = choice;
          const changes = next() < 0.5;
          const end = choose(['answer', 'answer', 'refused', 'stopped', 'cancelled', 'died', ...(world.panel ? (['redeclared'] as const) : [])] as const);
          if (next() < 0.3) engine.observations(200);
          let refits = 0;
          const hung = Promise.withResolvers<null>();
          const before = session().project.runs.length;
          const small = threadOf(session().project, threadId).smallSample;
          if (end === 'refused') engine.intercept((type) => type === 'estimate', noAnswer());
          else if (end === 'redeclared') {
            // Its time column alone, so every model stays the one it was.
            let once = false;
            engine.intercept((type) => type === 'estimate' && !once && (once = true), () => {
              ends.redeclared += 1;
              const { panel: declared } = datasetOf(session().project, file);
              return store.actions.setPanel(file, { ...PANEL, time: declared?.time ? null : 'educ' });
            });
          } else if (end !== 'answer') {
            // Whatever is asked after the model itself: the refits, and the view of the model once they are done.
            engine.intercept((type) => type === 'estimate' && session().project.runs.length > before, () => {
              refits += 1;
              if (end !== 'died') return noAnswer(end)();
              hung.resolve(null);
              return new Promise<void>(() => undefined);
            });
          }
          said.push(`${end} ${terms} ${se}${changes ? ' changes' : ''} data ${String(data)}`);
          const estimating = store.actions.estimate(threadId, { outcome: 'lwage', ...model.of, se: choice }, changing(threadId, changes ? 'the one in force' : 'none')).then(() => true, () => false);
          if (next() < 0.4) {
            away = true;
            said.push('to Check');
            store.actions.navigate({ screen: 'estimand', threadId, step: 'check' });
          }
          const settled = await Promise.race([estimating, hung.promise]);
          answers();
          const kept = known.find((k) => k.terms === terms && k.se === se && k.data === data);
          const made = session().project.runs.length > before ? session().project.runs.at(-1) : undefined;
          const now: Known | undefined = made ? { id: made.id, terms, se, data } : settled ? kept : undefined;
          if (made && now) known.push(now);
          if (now) {
            if (locked && (locked.data !== data || (changes && (locked.terms !== now.terms || locked.se !== se)))) {
              locked = null;
              ends.moved += 1;
            }
            if (!away || !shown) shown = now;
            else if (now !== shown) {
              waiting = now;
              ends.waited += 1;
            }
          }
          if (refits > 0 && !small) ends.fault += 1;
          if (end === 'died') {
            if (settled === null) ends.died += 1;
            await crash();
            [away, waiting] = [false, null];
            shown = locked ?? known.at(-1) ?? null;
          }
        } else if (kind < 0.7 && shown) {
          said.push('lock');
          await store.actions.lock(threadId, shown.id, []);
          locked = shown;
          looked.add(shown.id);
        } else if (kind < 0.78 && locked) {
          said.push('unlock');
          await store.actions.unlock(threadId);
          shown = locked;
          locked = null;
        } else if (kind < 0.82 && known.length > 0) {
          [shown, waiting] = [choose(known), null];
          said.push('start from another run');
          store.actions.showRun(threadId, shown.id);
        } else if (kind < 0.95) {
          data = 1 - data;
          said.push(`data ${String(data)}`);
          await store.actions.changeClean(file, () => (data === 1 ? [duplicates] : []));
        } else {
          said.push('crash');
          await crash();
          [away, waiting] = [false, null];
          shown = locked ?? known.at(-1) ?? null;
        }

        const at = `seed ${String(seed)}: ${said.join(', ')}`;
        const lock = lockOf(threadId);
        const screen = store.shownRun(threadId)?.id ?? null;
        expect([lock, screen], at).toEqual([locked?.id ?? null, shown?.id ?? null]);
        expect(locks(session().log, threadId).lockedRunId, at).toBe(lock);
        // Not after every step: a view fits again what a refit left, so a fault's state is also met by the next step.
        if (next() < 0.5) {
          for (const { id, terms, se, data: on } of known) {
            const view = await store.actions.runView(id);
            // Clustering decides the rows a model uses, so it shows no estimate of one that doesn't (rule 10).
            const seen = known.some((k) => looked.has(k.id) && k.terms === terms && (k.se === 'cluster') === (se === 'cluster') && k.data === on);
            const focus = view.coefs.find((c) => c.term === 'educ') ?? {};
            const open = Object.entries({ ...focus, ...view.fit }).flatMap(([key, value]) => (value === undefined ? [] : [key])).filter((key) => ['estimate', 't', 'p', 'ci', 'conclusion', 'r2', 'adjR2', 'f', 'panel'].includes(key));
            const fit = world.models[terms]?.fit ?? [];
            expect(open.sort(), at).toEqual((looked.has(id) ? ['estimate', 't', 'p', 'ci', 'conclusion', ...fit, 'f'] : seen ? ['estimate', ...fit] : []).sort());
          }
        }
      }
    }
    // The sequences reach what the property is about.
    expect(ends.fault).toBeGreaterThan(10);
    expect(ends.died).toBeGreaterThan(3);
    expect(ends.moved).toBeGreaterThan(20);
    expect(ends.waited).toBeGreaterThan(20);
    if (world.panel) expect(ends.redeclared).toBeGreaterThan(20);
  }, 60_000);
});

describe('the run on screen, which Model and Check share', () => {
  const shown = (threadId: string) => store.shownRun(threadId)?.id;

  it('is the run last estimated, reopened or locked, and stays on the locked run through an unlock', async () => {
    const threadId = await ready();
    expect(store.shownRun(threadId)).toBeNull();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    expect(shown(threadId)).toBe(b.id);
    // Reopening an older model shows it.
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    expect(shown(threadId)).toBe(a.id);
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    // The review's sequence: relocking A, then unlocking, leaves A on screen, not the latest run.
    await store.actions.lock(threadId, a.id, []);
    expect(shown(threadId)).toBe(a.id);
    // The run put on screen comes before the locked one.
    store.actions.showRun(threadId, b.id);
    expect(shown(threadId)).toBe(b.id);
    store.actions.showRun(threadId, a.id);
    await store.actions.unlock(threadId);
    expect(shown(threadId)).toBe(a.id);
    store.actions.showRun(threadId, b.id);
    expect(shown(threadId)).toBe(b.id);
  });

  it('is the locked run after an unlock off Model, where a model that answered meanwhile still comes on screen (5.5)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    await store.actions.lock(threadId, a.id, []);
    store.actions.navigate({ screen: 'estimand', threadId, step: 'result' });
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    await store.actions.unlock(threadId);
    expect(shown(threadId)).toBe(a.id);
    onModel(threadId);
    expect(shown(threadId)).toBe(b.id);
  });

  it('a model that answered off Model is forgotten when the project closes', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    store.actions.navigate({ screen: 'estimand', threadId, step: 'check' });
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, a.id, []);
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
    onModel(threadId);
    expect(shown(threadId)).toBe(a.id);
  });

  it('a lock made in one estimand opens nothing over Check of another (5.6)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    await store.actions.newEstimand('Another question', file);
    const other = session().project.threads[1]?.id ?? '';
    await store.actions.editEstimand(other, { ...threadOf(session().project, threadId).estimand, text: 'Another question' });
    await confirm(other);
    onModel(other);
    await store.actions.estimate(other, draftOf(spec(['educ'])));
    store.actions.navigate({ screen: 'estimand', threadId: other, step: 'check' });
    await store.actions.lock(threadId, a.id, []);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId: other, step: 'check' });
  });

  it('an unlock with another run on screen puts the locked run back, so the next lock locks it', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    await store.actions.lock(threadId, a.id, []);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    expect(shown(threadId)).toBe(b.id);
    await store.actions.unlock(threadId);
    expect(shown(threadId)).toBe(a.id);
  });

  it('stays through an unlock that a change to the equation makes, since the next model comes from it (4.3, 5.10)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    await store.actions.lock(threadId, a.id, []);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    await store.actions.unlock(threadId, { edited: true });
    expect([session().project.threads[0]?.lockedRunId, shown(threadId)]).toEqual([null, b.id]);
  });

  it("stays as it is when asked for a run that isn't in the estimand", async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    store.actions.showRun(threadId, a.id);
    store.actions.showRun(threadId, 'gone');
    expect(shown(threadId)).toBe(a.id);
    await store.actions.lock(threadId, a.id, []);
    store.actions.showRun(threadId, b.id);
    store.actions.showRun(threadId, 'gone');
    expect(shown(threadId)).toBe(b.id);
    // A run of another estimand is never this one's.
    await store.actions.newEstimand(question, session().project.datasets[0]?.meta.hash ?? null);
    const other = session().project.threads[1]?.id ?? '';
    store.actions.showRun(other, a.id);
    expect(store.shownRun(other)).toBeNull();
  });

  it('is never a run the app made for a robustness row, which can never be locked: reopened after an unlock, it is the model the user locked (5.6, rule 3)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const rows = [
      { model: { ...spec(['educ', 'exper']), se: 'HC0' as const }, standard: true as const },
      { model: { ...spec(['educ', 'exper']), excludeRows: [0] }, standard: true as const },
      // A row without a control the user marked debatable, which they never estimated themselves.
      { model: spec(['educ']), standard: undefined },
    ];
    const made = [];
    for (const { model, standard } of rows) {
      const row = await store.actions.estimateAlternative(threadId, a, model, standard);
      if (!row) throw new Error('no row');
      await store.actions.promote(threadId, a, row.id, standard);
      made.push(row.id);
    }
    await store.actions.unlock(threadId);
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
    expect(shown(threadId)).toBe(a);
    // Put on screen by hand, a row the app made is passed over, and lock refuses a standard one.
    for (const row of made) {
      store.actions.showRun(threadId, row);
      expect(shown(threadId)).toBe(a);
    }
    for (const row of made.slice(0, 2)) {
      // The store is imported afresh for each test, so its error class is matched by name.
      await expect(store.actions.lock(threadId, row, [])).rejects.toMatchObject({ name: 'AppMadeRunError', runId: row });
    }
    expect(session().project.threads[0]?.lockedRunId).toBeNull();
    expect(session().log.filter((e) => e.type === 'lock').map((e) => e.runId)).toEqual([a]);
  });

  it('is forgotten when the project closes: reopened, it starts from the locked run, else the latest', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    store.actions.showRun(threadId, a.id);
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
    expect(shown(threadId)).toBe(b.id);
    await store.actions.lock(threadId, a.id, []);
    store.actions.showRun(threadId, b.id);
    await store.actions.saveProject(false);
    await store.actions.closeProject();
    await store.actions.openProject(path);
    expect(shown(threadId)).toBe(a.id);
  });
});

describe('robustness rows', () => {
  const hc0 = (regressors: string[]): ModelSpec => ({ ...spec(regressors), se: 'HC0' });
  const alternative = async (threadId: string, lockedId: string, model: ModelSpec) => {
    const run = await store.actions.estimateAlternative(threadId, lockedId, model, true);
    if (!run) throw new Error(`no row for ${lockedId}`);
    return run;
  };
  /** Holds the engine's fit of the HC0 row until release, as a slow engine would, and waits until it is asked. */
  async function holdRow(start: () => Promise<unknown>) {
    const { promise, resolve } = Promise.withResolvers<undefined>();
    let asked = false;
    engine.intercept(
      (type, payload) => {
        const row = type === 'estimate' && (payload.spec as ModelSpec).se === 'HC0';
        asked ||= row;
        return row;
      },
      () => promise,
    );
    const pending = start();
    await vi.waitFor(() => {
      expect(asked).toBe(true);
    });
    return {
      pending,
      release: () => {
        resolve(undefined);
      },
    };
  }

  it('a row of A still being estimated when B is locked is never B’s: no run kept, no look, no promotion, the label as it was', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const { pending, release } = await holdRow(() => store.actions.estimateAlternative(threadId, a, hc0(['educ']), true));
    await store.actions.unlock(threadId);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, b, []);
    const unseen = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'tenure'])))).run.id;
    const label = modelLabel(session().log, threadId);
    const { log, project } = session();
    release();
    expect(await pending).toBeNull();
    const runs = project.runs.map((r) => r.id);
    // A promotion asked for A after the relock, of a run never looked at, changes nothing either: no row, no look.
    await expect(store.actions.promote(threadId, a, unseen, true)).resolves.toBeUndefined();
    expect(session().log).toEqual(log);
    // Its result stays hidden too: shown with no look logged, it would break rule 5.
    expect(await store.actions.runView(unseen)).toMatchObject({ visibility: 'hidden' });
    expect(session().project.runs.map((r) => r.id)).toEqual(runs);
    expect(session().project.threads[0]?.robustness).toEqual({});
    expect(modelLabel(session().log, threadId)).toEqual(label);
  });

  it('a row of A asked for once B is locked is none, and nothing is fitted, though A’s estimand has a run of its model', async () => {
    const threadId = await ready();
    const [a, b] = [(await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id, (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id];
    await store.actions.lock(threadId, b, []);
    const before = [engine.of('estimate').length, session().log.length];
    for (const row of [spec(['educ', 'exper']), hc0(['educ'])]) expect(await store.actions.estimateAlternative(threadId, a, row, true)).toBeNull();
    expect([engine.of('estimate').length, session().log.length]).toEqual(before);
  });

  it('unlocking while a row is being estimated records no refusal and promotes nothing', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const { pending, release } = await holdRow(() => store.actions.estimateAlternative(threadId, a, hc0(['educ']), true));
    await store.actions.unlock(threadId);
    const { log } = session();
    release();
    await expect(pending).resolves.toBeNull();
    await store.actions.promote(threadId, a, a, true);
    expect(session().log).toEqual(log);
    expect(session().project.threads[0]?.robustness).toEqual({});
  });

  it('keeps each row under the locked run it was added under, and its promotion names that run (5.8)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const ofA = await alternative(threadId, a, hc0(['educ']));
    await store.actions.promote(threadId, a, ofA.id, true);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, b, []);
    const ofB = await alternative(threadId, b, hc0(['educ', 'exper']));
    await store.actions.promote(threadId, b, ofB.id, true);
    expect(session().project.threads[0]?.robustness).toEqual({ [a]: [{ runId: ofA.id, standard: true }], [b]: [{ runId: ofB.id, standard: true }] });
    expect(session().log.flatMap((e) => (e.type === 'robustness' ? [[e.runId, e.lockedRunId]] : []))).toEqual([
      [ofA.id, a],
      [ofB.id, b],
    ]);
  });

  it('leaves the locked result as it was when a panel’s estimator rows join it, small ones too (rule 2, P2-10)', async () => {
    const threadId = await ready();
    await store.actions.setPanel(session().project.datasets[0]?.meta.hash ?? '', { unit: 'exper', time: null });
    const byUnit = { se: 'cluster', clusterBy: 'exper' } as const;
    const model = { outcome: 'lwage', regressors: ['educ'], ...byUnit };
    const locked = (await store.actions.estimate(threadId, draftOf({ ...model, estimator: { kind: 'ols' } }))).run.id;
    const main = await store.actions.lock(threadId, locked, []);
    const before = { run: session().project.runs[0], label: modelLabel(session().log, threadId) };
    engine.observations(200);
    for (const kind of ['fe', 're'] as const) {
      const row = await alternative(threadId, locked, { ...model, estimator: { kind, unit: 'exper' } });
      expect(row.id).not.toBe(locked);
      await store.actions.promote(threadId, locked, row.id, true);
    }
    const [thread] = session().project.threads;
    expect(thread).toMatchObject({ lockedRunId: locked, smallSample: false });
    expect(thread?.robustness[locked]).toHaveLength(2);
    expect(await store.actions.runView(locked)).toEqual(main);
    expect(session().project.runs[0]).toEqual(before.run);
    expect(modelLabel(session().log, threadId)).toEqual(before.label);
    expect(store.shownRun(threadId)?.id).toBe(locked);
  });

  it('a row whose run is logged but whose project couldn’t be saved is still a row to add, the notice saying what isn’t saved (5.8, 5.11)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    main.writesFail(new Error('disk full'));
    const row = await store.actions.estimateAlternative(threadId, run.id, hc0(['educ']), true).catch((error: unknown) => error);
    expect(row).toMatchObject({ spec: hc0(['educ']), parentId: run.id });
    expect(store.useFailure()).toContain('Your change is still here');
    main.writesFail(null);
    await store.actions.renameProject('Saved');
    expect(store.useFailure()).toBeNull();

    const release = main.hold('project:appendLog', () => true);
    const unlogged = expect(store.actions.estimateAlternative(threadId, run.id, { ...spec(['educ']), se: 'HC2' }, true)).rejects.toThrow('nothing was changed');
    await vi.waitFor(() => { expect(main.sent('project:appendLog').at(-1)?.entries).toMatchObject([{ type: 'run', spec: { se: 'HC2' } }]); });
    release(new Error('disk full'));
    await unlogged;
    expect(session().project.runs.some((r) => r.spec.se === 'HC2')).toBe(false);
  });

  it('refuses an alternative when the locked run’s snapshots are missing, rather than estimating on an empty pipeline', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    const saved = main.files.get(path ?? '');
    if (!saved) throw new Error('not saved');
    saved.project.pipelines = {};
    await store.actions.openProject(path);
    const fits = engine.of('estimate').length;
    await expect(store.actions.estimateAlternative(threadId, run.id, { ...spec(['educ']), se: 'HC0' }, true)).rejects.toThrow('snapshots');
    expect(engine.of('estimate')).toHaveLength(fits);
    expect(session().project.runs).toHaveLength(1);
  });

  it('a model the user estimates while the app is adding it as a standard row is one run, and theirs to lock (5.10)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const [row, own] = await Promise.all([alternative(threadId, a, hc0(['educ'])), store.actions.estimate(threadId, draftOf(hc0(['educ'])))]);
    expect(own.run.id).toBe(row.id);
    expect(session().log.flatMap((e) => (e.type === 'run' && e.runId === row.id ? [e.standard] : []))).toEqual([true, undefined]);
    await store.actions.unlock(threadId);
    expect(await store.actions.lock(threadId, row.id, [])).toMatchObject({ visibility: 'revealed' });
  });

  it.each(['after the row', 'while the row is added'])('a row without a debatable control is logged as one, and is the user’s, shown and logged once more, when they estimate its model %s (5.8, 5.10)', async (when) => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const model = spec(['educ']);
    const adding = store.actions.estimateAlternative(threadId, a, model);
    if (when === 'after the row') await adding;
    const own = await store.actions.estimate(threadId, draftOf(model));
    const row = await adding;
    expect(own.run.id).toBe(row?.id);
    expect(store.shownRun(threadId)?.id).toBe(row?.id);
    const flags = () => session().log.flatMap((e) => (e.type === 'run' && e.runId === row?.id ? [[e.standard, e.debatable]] : []));
    expect(flags()).toEqual([[undefined, true], [undefined, undefined]]);
    await expect(store.actions.estimate(threadId, draftOf(model))).resolves.toMatchObject({ reopened: true });
    expect(flags()).toHaveLength(2);
  });

  it('a model the user estimates that so far is only an app-made row becomes theirs: logged, under rule 10 as a new run, counted', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    engine.observations(200);
    const row = await alternative(threadId, a, hc0(['educ']));
    await store.actions.promote(threadId, a, row.id, true);
    expect(session().project.threads[0]?.smallSample).toBe(false);
    await store.actions.unlock(threadId);

    const { run, view } = await store.actions.estimate(threadId, draftOf(hc0(['educ'])));
    expect(run.id).toBe(row.id);
    expect(session().log.flatMap((e) => (e.type === 'run' && e.runId === row.id ? [e.standard] : []))).toEqual([true, undefined]);
    expect(session().project.threads[0]?.smallSample).toBe(true);
    expect(view.mde).toEqual({ value: 0.03, se: 0.0074, unit: 'level' });
    const logged = session().log.length;
    await store.actions.estimate(threadId, draftOf(hc0(['educ'])));
    expect(session().log).toHaveLength(logged);

    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, b, []);
    expect(modelLabel(session().log, threadId)).toEqual({ kind: 'chosen-after', looked: 2, of: 3 });
  });
});

describe('log first', () => {
  const isLock = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'lock');

  it('takes an unlock only once its entry is on disk, and a failed append leaves the lock (rule 2)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.lock(threadId, run.id, []);
    const before = session();
    const isUnlock = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'unlock');
    const release = main.hold('project:appendLog', isUnlock);
    const unlocking = store.actions.unlock(threadId);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').some(isUnlock)).toBe(true); });
    expect(session()).toEqual(before);
    release(new Error('disk full'));
    await expect(unlocking).rejects.toThrow('disk full');
    expect(session()).toEqual(before);
  });

  it.each(['another project', 'no project'])('an estimate still waiting for the engine’s first answer with %s open since changes nothing there (5.11)', async (then) => {
    const threadId = await ready();
    // A file saved as another: both projects hold the estimand under one id.
    await store.actions.saveProject(false);
    const first = session().path;
    await store.actions.saveProject(true);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type) => type === 'applyPipeline', () => promise);
    const estimating = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The project was closed before this finished, so nothing was changed.');
    if (then === 'another project') await store.actions.openProject(first);
    else await store.actions.closeProject();
    const before = store.useSession();
    resolve(undefined);
    await estimating;
    expect(store.useSession()).toEqual(before);
    expect(engine.of('estimate')).toEqual([]);
  });

  it('a model fitted as another project opened on the same estimand is recorded in neither (5.11)', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    const first = session().path;
    await store.actions.saveProject(true);
    // The switch comes while the change queued before the run's is being saved, once the model is fitted.
    const release = main.hold('project:write', () => true);
    const renaming = store.actions.renameProject('Wages');
    const estimating = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The project was closed before this finished');
    const opening = store.actions.openProject(first);
    await vi.waitFor(() => { expect(main.sent('project:recordResults')).toHaveLength(1); });
    release();
    await Promise.all([renaming, estimating, opening]);
    expect(session().project.runs).toEqual([]);
  });

  it('a run chosen again as another project opened on the same estimand is logged again in neither (P2.2, 5.11)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.setPanel(file, { unit: 'exper', time: 'educ' });
    await store.actions.saveProject(false);
    const first = session().path;
    await store.actions.saveProject(true);
    const release = main.hold('project:write', () => true);
    const renaming = store.actions.renameProject('Wages');
    const estimating = expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('The project was closed before this finished');
    const opening = store.actions.openProject(first);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([renaming, estimating, opening]);
    expect(main.sent('project:appendLog').flatMap((sent) => types(sent.entries as LogEntry[])).filter((type) => type === 'run')).toHaveLength(1);
  });

  /** The project ready() leaves, a model being estimated in it that waits at the engine's request of this type. */
  async function estimatingAt(waits: string) {
    const threadId = await ready();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const asked = vi.fn(() => promise);
    engine.intercept((type) => type === waits, asked);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ']))).then(() => 'went through', (error: unknown) => (error as Error).message);
    await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); });
    return { estimating, answer: () => { resolve(undefined); } };
  }

  it.each([
    ['estimate', 'none'],
    ['estimate', 'another'],
    ['builtFromFocus', 'none'],
    ['builtFromFocus', 'another'],
  ])('an estimate whose project closed before the engine answered its %s, with %s open since, says so and changes nothing (5.11)', async (waits, since) => {
    const { estimating, answer } = await estimatingAt(waits);
    const { id } = session().project;
    if (since === 'none') await store.actions.closeProject();
    else await store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    answer();
    expect(await estimating).toBe('The project was closed before this finished, so nothing was changed.');
    expect(main.copies.get(id)?.project.runs).toEqual([]);
    expect(main.sent('project:appendLog').flatMap((sent) => types(sent.entries as LogEntry[]))).not.toContain('run');
  });

  it('an estimate that reopens a model, its project closed before the engine answered, says so and leaves nothing for the project’s next opening (5.11)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
    await store.actions.saveProject(false);
    const { path } = session();
    // Opened afresh, the app has asked the engine nothing yet.
    await crash();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const asked = vi.fn(() => promise);
    engine.intercept((type) => type === 'builtFromFocus', asked);
    const reopening = store.actions.estimate(threadId, draftOf(spec(['educ']))).then(() => 'went through', (error: unknown) => (error as Error).message);
    await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); });
    await store.actions.closeProject();
    resolve(undefined);
    expect(await reopening).toBe('The project was closed before this finished, so nothing was changed.');
    await store.actions.openProject(path);
    onModel(threadId);
    expect(store.shownRun(threadId)?.id).toBe(b.id);
    expect(b.id).not.toBe(a.id);
  });

  it('an estimate the engine gives no answer, its project closed meanwhile, says it was closed (5.11)', async () => {
    const threadId = await ready();
    const gate = Promise.withResolvers<undefined>();
    const asked = vi.fn(() => gate.promise);
    engine.intercept((type) => type === 'estimate', asked);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ']))).then(() => 'went through', (error: unknown) => (error as Error).message);
    await vi.waitFor(() => { expect(asked).toHaveBeenCalled(); });
    await store.actions.closeProject();
    gate.reject(new EngineError({ kind: 'stopped', message: 'No answer came.' }));
    expect(await estimating).toBe('The project was closed before this finished, so nothing was changed.');
  });

  it.each(['no project', 'another project'])('an estimate recorded as its project closes, with %s to open next, keeps the model and waits for the refits it asks for (5.11, rule 10)', async (then) => {
    const threadId = await ready();
    const { id } = session().project;
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    engine.observations(200);
    const isRun = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'run');
    const release = main.hold('project:appendLog', isRun);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper']))).then(() => 'went through', (error: unknown) => (error as Error).message);
    await vi.waitFor(() => { expect(main.sent('project:appendLog').filter(isRun)).toHaveLength(2); });
    const leaving = then === 'no project' ? store.actions.closeProject() : store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await leaving;
    expect(await estimating).toBe('went through');
    const { project, results } = main.copies.get(id) ?? {};
    expect(project?.runs.map((r) => (results?.[r.id] as { smallSample?: true }).smallSample)).toEqual([true, true]);
  });

  it('a refused row whose project closes for another before it is logged is in neither log (5.8)', async () => {
    const threadId = await ready();
    const opening = Promise.all([store.actions.closeProject(), store.actions.start({ question: 'Another question', dataset: wage1, groupId: null })]);
    await expect(store.actions.refuseRow(threadId, 'run', spec(['educ']), 'Too few clusters.')).rejects.toThrow('The project was closed before this finished');
    await opening;
    expect(main.sent('project:appendLog').flatMap((sent) => (sent as { entries: LogEntry[] }).entries).filter((e) => e.type === 'rowRefused')).toEqual([]);
  });

  it('a rename still waiting for the engine when another project opens on the same file changes nothing there (5.11)', async () => {
    await ready();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type) => type === 'applyPipeline', () => promise);
    const renaming = store.actions.renameColumn(file, 'educ', 'schooling').then(() => 'went through', (error: unknown) => (error as Error).message);
    await store.actions.start({ question: 'Another question', dataset: wage1, groupId: null });
    const before = session();
    resolve(undefined);
    expect(await renaming).toBe('The project was closed before this finished, so nothing was changed.');
    expect(session()).toEqual(before);
  });

  it.each([
    ['a Clean change', () => store.actions.changeClean(file, () => []), 'so nothing was changed'],
    ['a first data row', () => store.actions.setFirstRow(file, 3), 'so nothing was changed'],
    ['a panel declared', () => store.actions.setPanel(file, { unit: 'exper', time: null }), 'so nothing was changed'],
    ['a save', () => store.actions.saveProject(false), 'and every change to it is kept'],
  ])('%s asked for while its project closes says so (5.11)', async (_, ask, then) => {
    await ready();
    const closing = store.actions.closeProject();
    const asked = ask();
    await expect(asked).rejects.toThrow(`The project was closed before this finished, ${then}.`);
    await closing;
  });

  it('a test whose save fails shows all the same, the failure said (5.11)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    main.writesFail(new Error('disk full'));
    await expect(store.actions.runTest(run.id, { kind: 'reset' })).resolves.toMatchObject({ test: 'reset' });
    expect(session().project.runs[0]?.tests).toEqual([{ kind: 'reset' }]);
    expect(store.useFailure()).toContain('Ceteris couldn’t save the project: disk full');
  });

  it('a dataset added whose save fails opens all the same, the failure said (5.11)', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    main.writesFail(new Error('disk full'));
    await expect(store.actions.addDataset(wage1)).resolves.toBe(file);
    expect(store.useRoute()).toEqual({ screen: 'dataset', dataset: file, step: 'data' });
    expect(store.useFailure()).toContain('Ceteris couldn’t save the project: disk full');
  });

  it('a dataset added while its project is closing for another goes into neither (5.11)', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    await store.actions.saveProject(false);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type) => type === 'exportPython', () => promise);
    const starting = store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    const adding = expect(store.actions.addDataset(wage1)).resolves.toBeNull();
    await vi.waitFor(() => { expect(engine.of('loadDataset')).toHaveLength(1); });
    resolve(undefined);
    await Promise.all([starting, adding]);
    expect(session().project.datasets).toEqual([]);
    expect(main.sent('project:addData')).toEqual([]);
  });

  it('a dataset whose bytes are still being kept when another project opens lands in the one it was added to, and moves nothing in the other (5.11)', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    const first = session().project.id;
    const held = main.hold('project:addData', (input) => input.hash === file);
    const adding = store.actions.addDataset(wage1);
    await vi.waitFor(() => { expect(main.sent('project:addData').at(-1)?.hash).toBe(file); });
    const starting = store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    held();
    await expect(Promise.all([adding, starting])).resolves.toHaveLength(2);
    expect(main.copies.get(first)?.project.datasets.map((d) => d.meta.hash)).toEqual([sample, file]);
    expect(session().project.datasets).toEqual([]);
    expect(store.useRoute()).toMatchObject({ screen: 'estimand', threadId: session().project.threads[0]?.id });
  });

  it('a lock made while the small-sample rule switches on is refit under it before its look, so what it shows needs no engine after (rules 5, 10)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    engine.observations(200);
    // The estimate that switches the rule on is recorded before the lock's turn, its refits after.
    const isRun = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'run');
    const held = main.hold('project:appendLog', isRun);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await vi.waitFor(() => { expect(main.sent('project:appendLog').filter(isRun)).toHaveLength(2); });
    const locking = store.actions.lock(threadId, a, []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    held();
    const view = await locking;
    await estimating;
    expect(session().project.threads[0]?.smallSample).toBe(true);
    expect(view.coefs.find((c) => c.term === 'educ')).toMatchObject({ state: 'shown', hc3: { se: 0.03 } });
  });

  it('takes a change only once its entries are on disk, and a failed append leaves no trace', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const before = session();
    const release = main.hold('project:appendLog', isLock);
    const locked = store.actions.lock(threadId, run.id, []);
    await vi.waitFor(() => {
      expect(main.sent('project:appendLog').some(isLock)).toBe(true);
    });
    expect(session()).toEqual(before);
    release(new Error('disk full'));
    await expect(locked).rejects.toThrow('disk full');
    expect(session()).toEqual(before);

    await store.actions.noteRun(run.id, 'first try');
    const saved = main.copies.get(before.project.id);
    expect(saved?.project.threads[0]?.lockedRunId).toBeNull();
    expect(saved?.log).toEqual(session().log);
  });

  const isLook = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'look');
  const looksOf = (log: LogEntry[], runId: string) => log.flatMap((e) => (e.type === 'look' && e.runId === runId ? [e.at] : []));
  const UNLOGGED = 'Ceteris couldn’t write to this project’s log, so nothing was changed and no result was shown. Try again: disk full';
  const UNSAVED = 'The result shows and the project’s log has it, but Ceteris couldn’t save the project. It tries again with your next change and when the project closes: disk full';

  /** Starts act, whose look then can't be appended, and answers what the user reads. */
  async function unlogged(act: () => Promise<unknown>): Promise<string> {
    const asked = main.sent('project:appendLog').filter(isLook).length;
    const release = main.hold('project:appendLog', isLook);
    const acting = act();
    await vi.waitFor(() => {
      expect(main.sent('project:appendLog').filter(isLook)).toHaveLength(asked + 1);
    });
    release(new Error('disk full'));
    return acting.then(() => 'went through', (error: unknown) => (error as Error).message);
  }

  /** The estimand with A estimated, and locked when B is to be its row, then B, whose look is the one under test. */
  async function lockOrPromote(action: 'lock' | 'promote') {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    if (action === 'promote') await store.actions.lock(threadId, a, []);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    return { threadId, a, b, act: () => (action === 'lock' ? store.actions.lock(threadId, b, []) : store.actions.promote(threadId, a, b)) };
  }
  /** The change the action made: B's lock, or B's row under A. */
  const landed = (threadId: string, project: Project) => {
    const { lockedRunId, robustness } = threadOf(project, threadId);
    return { lockedRunId, rows: Object.values(robustness).flatMap((rows) => rows.map((r) => r.runId)) };
  };

  it.each(['lock', 'promote'] as const)('a %s whose look can’t be logged leaves no lock, no row and no trace of either, says so, and tried again logs one look (rule 5)', async (action) => {
    const { threadId, a, b, act } = await lockOrPromote(action);
    const before = session();
    const kept = structuredClone(main.copies.get(before.project.id));
    const said = await unlogged(act);
    expect(landed(threadId, session().project)).toEqual(landed(threadId, before.project));
    expect(session()).toEqual(before);
    expect(said).toBe(UNLOGGED);
    expect(main.copies.get(before.project.id)).toEqual(kept);
    expect(await store.actions.runView(b)).toMatchObject({ visibility: 'hidden' });
    await act();
    expect(landed(threadId, session().project)).toEqual(action === 'lock' ? { lockedRunId: b, rows: [] } : { lockedRunId: a, rows: [b] });
    expect(looksOf(session().log, b)).toEqual([lookTime]);
    expect(await store.actions.runView(b)).toMatchObject({ visibility: 'revealed' });
  });

  it.each(['lock', 'promote'] as const)('a %s whose project write fails shows its result, saying the project isn’t saved, and tried again logs no second look (rule 5)', async (action) => {
    const { threadId, a, b, act } = await lockOrPromote(action);
    main.writesFail(new Error('disk full'));
    await act();
    expect(store.useFailure()).toBe(UNSAVED);
    const done = action === 'lock' ? { lockedRunId: b, rows: [] } : { lockedRunId: a, rows: [b] };
    expect(landed(threadId, session().project)).toEqual(done);
    expect(session().project.runs.find((r) => r.id === b)?.lookedAt).toBe(lookTime);
    expect(await store.actions.runView(b)).toMatchObject({ visibility: 'revealed' });

    lookNow = '2026-12-12T15:05:00.000Z';
    await act();
    expect(looksOf(session().log, b)).toEqual([lookTime]);
    // The next change saves it all.
    main.writesFail(null);
    await store.actions.noteRun(b, 'a note');
    const kept = main.copies.get(session().project.id);
    expect(kept?.project).toEqual(session().project);
    expect(kept?.log).toEqual(session().log);
    expect(landed(threadId, kept?.project ?? session().project)).toEqual(done);
  });

  describe('a notice that something failed (section 10)', () => {
    /** Runs act as a step does, its notice raised when its write to the log fails. */
    async function failing(act: () => Promise<unknown>) {
      const asked = main.sent('project:appendLog').length;
      const release = main.hold('project:appendLog', () => true);
      const acting = act().catch(store.actions.fail);
      await vi.waitFor(() => { expect(main.sent('project:appendLog')).toHaveLength(asked + 1); });
      release(new Error('disk full'));
      await acting;
      expect(store.useFailure()).toContain('disk full');
    }

    it.each(['lock', 'promote', 'estimate', 'alternative'] as const)('is left to the screen that asked when the log refuses the %s', async (action) => {
      const threadId = await ready();
      const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
      const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
      if (action === 'promote' || action === 'alternative') await store.actions.lock(threadId, a, []);
      const asked = main.sent('project:appendLog').length;
      const release = main.hold('project:appendLog', () => true);
      const hc3 = { ...spec(['educ']), se: 'HC3' as const };
      const acting = {
        lock: () => store.actions.lock(threadId, b, []),
        promote: () => store.actions.promote(threadId, a, b),
        estimate: () => store.actions.estimate(threadId, draftOf(hc3)),
        alternative: () => store.actions.estimateAlternative(threadId, a, hc3),
      }[action]().then(() => 'went through', (error: unknown) => (error as Error).message);
      await vi.waitFor(() => { expect(main.sent('project:appendLog')).toHaveLength(asked + 1); });
      release(new Error('disk full'));
      expect(await acting).toContain('disk full');
      expect(store.useFailure()).toBeNull();
    });

    it.each(['view', 'test', 'helper'] as const)('is left to the screen that asked when a run’s %s gets no answer', async (what) => {
      const threadId = await ready();
      const { id } = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run;
      await store.actions.lock(threadId, id, []);
      // Restored, the run has to be fitted again.
      if (what === 'view') await crashAndRestore();
      engine.intercept((type) => type === { view: 'estimate', test: 'runTest', helper: 'helper' }[what], () => Promise.reject(new EngineError({ kind: 'internal', message: 'No answer.' })));
      const act = {
        view: () => store.actions.runView(id),
        test: () => store.actions.runTest(id, { kind: 'reset' }),
        helper: () => store.actions.runHelper(id, { kind: 'logs', term: 'exper' }),
      }[what];
      await expect(act()).rejects.toThrow('No answer.');
      expect(store.useFailure()).toBeNull();
    });

    it.each(['lock', 'promote', 'estimate'] as const)('goes once the %s it is about goes through on another try', async (action) => {
      const threadId = await ready();
      const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
      const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
      if (action === 'promote') await store.actions.lock(threadId, a, []);
      const act = () =>
        action === 'lock' ? store.actions.lock(threadId, b, []) : action === 'promote' ? store.actions.promote(threadId, a, b) : store.actions.estimate(threadId, draftOf({ ...spec(['educ']), se: 'HC3' }));
      await failing(act);
      await act();
      expect(store.useFailure()).toBeNull();
    });

    it('goes once another model of the estimand is locked in place of the one that failed, whose result now shows', async () => {
      const { threadId, a, act } = await lockOrPromote('lock');
      await failing(act);
      await store.actions.lock(threadId, a, []);
      expect(store.useFailure()).toBeNull();
    });

    it('stays when what went through is something else, until dismissed', async () => {
      const { threadId, act } = await lockOrPromote('lock');
      await failing(() => store.actions.newEstimand('Another?', null));
      await act();
      await store.actions.estimate(threadId, draftOf({ ...spec(['educ']), se: 'HC3' }));
      expect(store.useFailure()).toBe('Ceteris couldn’t write to this project’s log, so nothing was changed. Try again: disk full');
      store.actions.dismissFailure();
      expect(store.useFailure()).toBeNull();
    });

    it('stays when the same step goes through for another estimand, model or row, or another step does for the same one', async () => {
      const threadId = await ready();
      const run = async (thread: string, ...regressors: string[]) => (await store.actions.estimate(thread, draftOf(spec(regressors)))).run.id;
      const [a, b, c] = [await run(threadId, 'educ'), await run(threadId, 'educ', 'exper'), await run(threadId, 'exper')];
      const { estimand, dataset } = threadOf(session().project, threadId);
      await store.actions.newEstimand('Another?', dataset);
      const other = session().project.threads.at(-1)?.id ?? '';
      await store.actions.editEstimand(other, { ...estimand, text: 'Another?' });
      const theirs = await run(other, 'educ');

      await failing(() => store.actions.estimate(threadId, draftOf({ ...spec(['educ']), se: 'HC3' })));
      await run(other, 'educ', 'exper');
      expect(store.useFailure()).not.toBeNull();

      await failing(() => store.actions.lock(threadId, a, []));
      await store.actions.lock(other, theirs, []);
      await store.actions.estimate(threadId, draftOf(spec(['educ'])));
      expect(store.useFailure()).not.toBeNull();

      await store.actions.lock(threadId, a, []);
      expect(store.useFailure()).toBeNull();
      await failing(() => store.actions.promote(threadId, a, b));
      await store.actions.promote(threadId, a, c);
      expect(store.useFailure()).not.toBeNull();
      await store.actions.lock(threadId, c, []);
      await store.actions.promote(threadId, c, b);
      expect(store.useFailure()).not.toBeNull();
    });

    it('that a quit couldn’t save the project goes once the project is saved', async () => {
      const threadId = await ready();
      main.writesFail(new Error('disk full'));
      await store.actions.editEstimand(threadId, { unit: 'worker' }).catch(() => undefined);
      main.emit('app:closeRequested');
      await vi.waitFor(() => { expect(store.useFailure()).toContain('so they are lost'); });
      main.writesFail(null);
      await store.actions.editEstimand(threadId, { reading: 'association' });
      expect(store.useFailure()).toBeNull();
    });

    it('stays while the project still isn’t saved, though the same model is estimated again, and goes with the save that has it', async () => {
      const threadId = await ready();
      main.writesFail(new Error('disk full'));
      const estimate = () => store.actions.estimate(threadId, draftOf(spec(['educ'])));
      await estimate().catch(store.actions.fail);
      main.writesFail(null);
      expect(await estimate()).toMatchObject({ reopened: true });
      expect(store.useFailure()).toBe('Ceteris couldn’t save the project: disk full. Your change is still here, and Ceteris tries again with your next change and when the project closes.');
      await store.actions.noteRun(session().project.runs[0]?.id ?? '', 'a note');
      expect(store.useFailure()).toBeNull();
    });

    it.each(['the next change', 'closing the project'])('that a lock’s project wasn’t saved goes once %s saves it', async (how) => {
      const { b, act } = await lockOrPromote('lock');
      main.writesFail(new Error('disk full'));
      await act();
      expect(store.useFailure()).toBe(UNSAVED);
      main.writesFail(null);
      await (how === 'the next change' ? store.actions.noteRun(b, 'a note') : store.actions.closeProject());
      expect(store.useFailure()).toBeNull();
    });
  });

  it.each(['lock', 'promote'] as const)('a %s asked for twice at once logs one look and one change', async (action) => {
    const { threadId, b, act } = await lockOrPromote(action);
    const logged = session().log.length;
    await Promise.all([act(), act()]);
    expect(types(session().log.slice(logged))).toEqual([action === 'lock' ? 'lock' : 'robustness', 'look']);
    expect(looksOf(session().log, b)).toHaveLength(1);
    expect(landed(threadId, session().project).rows.length).toBe(action === 'lock' ? 0 : 1);
  });

  it.each(['lock', 'promote'] as const)('switching project while a %s waits for its look keeps its own error, and the new project gets nothing of it', async (action) => {
    const { act } = await lockOrPromote(action);
    let opening: Promise<void> | undefined;
    const said = await unlogged(() => {
      const acting = act();
      opening = vi.waitFor(() => { expect(main.sent('project:appendLog').filter(isLook)).toHaveLength(action === 'lock' ? 1 : 2); }).then(() => store.actions.start({ question: 'Another question', dataset: null, groupId: null }));
      return acting;
    });
    await opening;
    expect(said).toBe(UNLOGGED);
    expect(session().project.runs).toEqual([]);
    expect(types(session().log)).toEqual(['estimandCreated']);
    expect(main.copies.get(session().project.id)?.log).toEqual(session().log);
  });

  it.each(['lock', 'promote'] as const)('a %s still waiting its turn when the project closes is dropped, and says so', async (action) => {
    const { b, act } = await lockOrPromote(action);
    const { id } = session().project;
    // Its turn comes once the close queued before it is done.
    const held = main.hold('project:write', () => true);
    const closing = store.actions.closeProject();
    const acting = act().then(() => 'went through', (error: unknown) => (error as Error).message);
    await vi.waitFor(() => { expect(main.sent('project:write').length).toBeGreaterThan(0); });
    await new Promise((resolve) => setTimeout(resolve, 10));
    held();
    await closing;
    expect(await acting).toBe('The project was closed before this finished, so nothing was changed.');
    expect(looksOf(main.copies.get(id)?.log ?? [], b)).toEqual([]);
    expect(store.useSession()).toBeNull();
  });

  /** What the log and lock log say about the estimand, for comparing before and after a failed switch. */
  const reading = (threadId: string, runIds: string[]) => {
    const { log, project } = session();
    const thread = threadOf(project, threadId);
    const lockedAt = thread.lockedRunId === null ? undefined : lastLock(thread, thread.lockedRunId)?.at;
    return {
      label: modelLabel(log, threadId),
      marking: estimandMarking(log, threadId),
      whySwitch: runIds.map((runId) => asksWhySwitch(log, threadId, runId)),
      lockedRunId: thread.lockedRunId,
      lockLog: thread.lockLog,
      // The log and the lock log agree on when the reported model was locked.
      agrees: threadLog(log, threadId).findLast((e) => e.type === 'lock')?.at === lockedAt,
    };
  };

  /** Locks runId while its look's append fails, as a switch whose result can't be shown. */
  const failedLock = async (threadId: string, runId: string) => {
    expect(await unlogged(() => store.actions.lock(threadId, runId, [], 'exper drives wages'))).toBe(UNLOGGED);
  };

  async function reopen() {
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path);
  }

  it('a failed switch leaves the label, the lock and its time as they were, in the session and after a reopen (rule 2)', async () => {
    const threadId = await ready();
    const x = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'tenure'])))).run.id;
    await store.actions.lock(threadId, x, []);
    await store.actions.unlock(threadId);
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, [], 'tenure is a bad control');
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    const before = reading(threadId, [x, a, b]);
    expect(before).toMatchObject({ label: { kind: 'chosen-after', looked: 1, of: 2 }, lockedRunId: a, agrees: true });
    await failedLock(threadId, b);
    expect(reading(threadId, [x, a, b])).toEqual(before);
    await reopen();
    expect(reading(threadId, [x, a, b])).toEqual(before);
  });

  /** The app crashed: nothing closed the project, and the next run restores its working copy as main left it. */
  async function crashAndRestore() {
    const { id } = session().project;
    vi.resetModules();
    store = await import('./index');
    await store.actions.restoreProject(id);
  }
  const lockOf = (threadId: string) => threadOf(session().project, threadId).lockedRunId;

  it('a lock whose own write failed restores after a crash locked, as the log says (rule 2)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    main.writesFail(new Error('disk full'));
    await store.actions.lock(threadId, a, []);
    main.writesFail(null);
    expect(threadOf(main.copies.get(session().project.id)?.project ?? session().project, threadId).lockedRunId).toBeNull();
    await crashAndRestore();
    expect(lockOf(threadId)).toBe(a);
    expect(threadOf(session().project, threadId)).toMatchObject(locks(session().log, threadId));
  });

  it('an estimand the project has under the small-sample rule stays under it, though its log doesn’t say which run switched it on (rule 10)', async () => {
    const threadId = await ready();
    engine.observations(200);
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    for (const entry of main.copies.get(session().project.id)?.log ?? []) if (entry.type === 'run') delete entry.smallSample;
    await crashAndRestore();
    expect(session().log.some((e) => e.type === 'run' && e.smallSample)).toBe(false);
    expect(threadOf(session().project, threadId).smallSample).toBe(true);
  });

  it('a run chosen again on a panel, whose own write failed, restores after a crash as asked for there (P2.2)', async () => {
    const threadId = await ready();
    const model = draftOf(spec(['educ']));
    await store.actions.estimate(threadId, model);
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const panel = { unit: 'exper', time: null };
    await store.actions.setPanel(file, panel);
    main.writesFail(new Error('disk full'));
    await store.actions.estimate(threadId, model);
    main.writesFail(null);
    expect(main.copies.get(session().project.id)?.project.runs[0]?.panel).toBeNull();
    await crashAndRestore();
    expect(session().project.runs.map((r) => r.panel)).toEqual([panel, null]);
  });

  it('a row whose own project write failed restores after a crash with the others, as the log says (rule 2, 5.8)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const row = await store.actions.estimateAlternative(threadId, a, { ...spec(['educ']), se: 'HC0' }, true);
    if (!row) throw new Error('no row');
    await store.actions.promote(threadId, a, row.id, true);
    main.writesFail(new Error('disk full'));
    await store.actions.promote(threadId, a, b);
    // The user made the app's row theirs, and one more row's run never reached the project.
    await store.actions.promote(threadId, a, row.id);
    const lost = await store.actions.estimateAlternative(threadId, a, spec(['educ', 'tenure']));
    await store.actions.promote(threadId, a, lost?.id ?? '');
    main.writesFail(null);
    expect(threadOf(session().project, threadId).robustness[a]).toHaveLength(3);
    await crashAndRestore();
    expect(threadOf(session().project, threadId).robustness).toEqual({ [a]: [{ runId: row.id }, { runId: b }] });
  });

  it('a lock restored from the log after a crash has its Result and Robustness steps, and the route reaches them (4.2)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    main.writesFail(new Error('disk full'));
    await store.actions.lock(threadId, a, []);
    main.writesFail(null);
    await crashAndRestore();
    expect(threadOf(session().project, threadId).reached).toEqual(expect.arrayContaining(['result', 'robustness']));
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'robustness' });
  });

  it('a lock taken off again, neither saved, restores after a crash unlocked and adds no step (4.2)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    const { reached } = threadOf(session().project, threadId);
    main.writesFail(new Error('disk full'));
    await store.actions.lock(threadId, a, []);
    await expect(store.actions.unlock(threadId)).rejects.toThrow('disk full');
    main.writesFail(null);
    await crashAndRestore();
    expect(types(session().log).slice(-3)).toEqual(['lock', 'look', 'unlock']);
    expect(lockOf(threadId)).toBeNull();
    expect(threadOf(session().project, threadId).reached).toEqual(reached);
  });

  it('an estimand not locked restores after a crash with the steps it reached and no more', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { reached } = threadOf(session().project, threadId);
    await crashAndRestore();
    expect(threadOf(session().project, threadId).reached).toEqual(reached);
  });

  it('an unlock whose write failed restores after a crash unlocked, as the log says (rule 2)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const release = main.hold('project:write', (input) => threadOf(input.project as Project, threadId).lockedRunId === null);
    const unlocking = store.actions.unlock(threadId);
    await vi.waitFor(() => {
      expect(types(main.copies.get(session().project.id)?.log ?? []).at(-1)).toBe('unlock');
    });
    release(new Error('disk full'));
    await expect(unlocking).rejects.toThrow('disk full');
    expect(threadOf(main.copies.get(session().project.id)?.project ?? session().project, threadId).lockedRunId).toBe(a);
    await crashAndRestore();
    expect(lockOf(threadId)).toBeNull();
    expect(threadOf(session().project, threadId)).toMatchObject(locks(session().log, threadId));
  });

  it('reopens no lock on a run the project lost when every write failed, says so once, and the quit message says the changes are lost (rules 2, 6)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    main.writesFail(new Error('disk full'));
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const b = session().log.findLast((e) => e.type === 'run')?.runId ?? '';
    await store.actions.lock(threadId, b, [], 'exper drives wages');
    expect(store.useFailure()).toBe(UNSAVED);
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe('Ceteris couldn’t save the project: disk full. Quit again to leave it: the changes since Ceteris last saved this project aren’t in its working copy, so they are lost.');
    });
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    main.writesFail(null);
    const kept = main.copies.get(session().project.id);
    expect(kept?.log.some((e) => e.type === 'lock' && e.runId === b)).toBe(true);
    expect(kept?.project.runs.map((r) => r.id)).toEqual([a]);
    await crashAndRestore();
    expect(lockOf(threadId)).toBeNull();
    expect(store.shownRun(threadId)?.id).toBe(a);
    const warning = 'The last changes before Ceteris failed to save this project weren’t kept: 1 model estimated then is in its log but not in the project. Estimate the model again on Model to have it back.';
    expect(session().warnings).toEqual([warning]);
    await crashAndRestore();
    expect(session().warnings).toEqual([warning]);
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await crashAndRestore();
    expect(session().warnings).toEqual([]);
  });

  it('lists the answers on Check saved under a bare name when the project opens, until each is given again (5.6)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: 'south' } }));
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-proxy', status: 'reasoned', answers: { proxy: 'IQ' } }));
    await crashAndRestore();
    const asks = (list: string) => `“${session().project.threads[0]?.estimand.text ?? ''}”: these answers on Check were saved under a name alone, so they can’t be matched to your data: ${list}. Answer them again on Check, then mark each card as reasoned through.`;
    expect(session().warnings).toEqual([asks('the grouping column (south), the proxy column (IQ)')]);
    await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'south' } } }));
    await crashAndRestore();
    expect(session().warnings).toEqual([asks('the proxy column (IQ)')]);
    await store.actions.setCard(threadId, () => ({ card: 'mlr4-proxy', status: 'reasoned', answers: { proxy: null } }));
    await crashAndRestore();
    expect(session().warnings).toEqual([]);
    await store.actions.setCard(threadId, () => ({ card: 'iv2', status: 'reasoned', answers: { groups: 'south' } }));
    await store.actions.setCard(threadId, () => ({ card: 'fe4-measurement', status: 'reasoned', answers: { recorded: { educ: 'rounded' } } }));
    await store.actions.setCard(threadId, () => ({ card: 'fe4-bad', status: 'reasoned', answers: { controls: { exper: { channel: 'maybe' } } } }));
    await crashAndRestore();
    expect(session().warnings).toEqual([asks('the grouping column in 2SLS.2 (south), how variables were recorded in FE.4 or RE.4 (educ), the questions about controls in FE.4 or RE.4 (exper)')]);
  });

  it('counts a lost row the app filled in under a lock only the log has, and no longer once it is unlocked (5.8, 5.11)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    main.writesFail(new Error('disk full'));
    await store.actions.lock(threadId, a, []);
    await store.actions.estimateAlternative(threadId, a, { ...spec(['educ']), se: 'HC2' }, true);
    const row = session().log.findLast((e) => e.type === 'run')?.runId ?? '';
    await store.actions.promote(threadId, a, row, true);
    main.writesFail(null);
    await crashAndRestore();
    expect(lockOf(threadId)).toBe(a);
    expect(session().warnings).toEqual(['The last changes before Ceteris failed to save this project weren’t kept: 1 standard robustness row is in its log but not in the project. Robustness fills the row in again when you open it.']);
    await store.actions.unlock(threadId);
    await crashAndRestore();
    expect(session().warnings).toEqual([]);
  });

  /** Leaves the run fitted with its hidden columns unjudged, then releases one, so only its reveal asks for them, and gets no answer. */
  async function viewUnanswered(threadId: string, runId: string, kind: 'cancelled' | 'internal') {
    await crashAndRestore();
    engine.intercept((type, payload) => type === 'builtFromFocus' && (payload.released as string[]).length === 0, () => Promise.reject(new EngineError({ kind, message: 'No answer.' })));
    await expect(store.actions.runView(runId)).rejects.toThrow('No answer.');
    await store.actions.release(threadId, 'exper', true);
  }

  it.each([
    ['lock', 'cancelled'],
    ['lock', 'internal'],
    ['promote', 'cancelled'],
    ['promote', 'internal'],
  ] as const)('a %s whose result the engine leaves unanswered (%s) says why and changes nothing, and tried again logs one look (rules 5, 6)', async (action, kind) => {
    const { threadId, a, b, act } = await lockOrPromote(action);
    await viewUnanswered(threadId, b, kind);
    const before = session();
    await expect(act()).rejects.toThrow(/^No answer\.$/);
    expect(session()).toEqual(before);
    expect(main.copies.get(before.project.id)?.log).toEqual(before.log);

    engine.intercept(() => false, () => Promise.resolve());
    await act();
    expect(landed(threadId, session().project)).toEqual(action === 'lock' ? { lockedRunId: b, rows: [] } : { lockedRunId: a, rows: [b] });
    expect(looksOf(session().log, b)).toEqual([lookTime]);
    expect(session().project.runs.find((r) => r.id === b)?.lookedAt).toBe(lookTime);
  });

  it('a failed switch from a pre-specified model leaves it pre-specified, in the session and after a reopen', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    const before = reading(threadId, [a, b]);
    expect(before).toMatchObject({ label: { kind: 'pre-specified' }, lockedRunId: a, agrees: true });
    await failedLock(threadId, b);
    expect(reading(threadId, [a, b])).toEqual(before);
    await reopen();
    expect(reading(threadId, [a, b])).toEqual(before);
  });

  it('a failed lock with nothing locked before leaves nothing locked, and the next lock reads as if it never happened', async () => {
    const threadId = await ready();
    const x = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'tenure'])))).run.id;
    await store.actions.lock(threadId, x, []);
    await store.actions.unlock(threadId);
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    const before = reading(threadId, [x, a, b]);
    expect(before).toMatchObject({ label: null, lockedRunId: null });
    await failedLock(threadId, b);
    expect(reading(threadId, [x, a, b])).toEqual(before);
    await reopen();
    expect(reading(threadId, [x, a, b])).toEqual(before);
    await store.actions.lock(threadId, a, []);
    expect(modelLabel(session().log, threadId)).toEqual({ kind: 'chosen-after', looked: 1, of: 3 });
  });

  it('a failed lock leaves a relock of the same run queued behind it, the project and the log agreeing (rule 2)', async () => {
    const threadId = await ready();
    const a = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    await store.actions.lock(threadId, a, []);
    const b = (await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).run.id;
    const release = main.hold('project:appendLog', isLook);
    const first = store.actions.lock(threadId, b, []);
    await vi.waitFor(() => {
      expect(main.sent('project:appendLog').filter(isLook)).toHaveLength(2);
    });
    // Queued behind the first lock's look: an unlock, then B locked again.
    const unlocking = store.actions.unlock(threadId);
    const again = store.actions.lock(threadId, b, []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release(new Error('disk full'));
    await expect(first).rejects.toThrow('disk full');
    await unlocking;
    await expect(again).resolves.toMatchObject({ visibility: 'revealed' });
    const agree = () => {
      const { lockedRunId, lockLog } = threadOf(session().project, threadId);
      expect({ lockedRunId, lockLog }).toEqual(locks(session().log, threadId));
      expect(lockedRunId).toBe(b);
    };
    agree();
    await reopen();
    agree();
  });

  it('a relock after a failed project write logs no second look, and lookedAt stays that look’s time (rules 5, 6)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    main.writesFail(new Error('disk full'));
    await store.actions.lock(threadId, run.id, []);
    main.writesFail(null);
    lookNow = '2026-12-12T15:05:00.000Z';
    await store.actions.unlock(threadId);
    await store.actions.lock(threadId, run.id, []);
    const looks = session().log.flatMap((e) => (e.type === 'look' && e.runId === run.id ? [e.at] : []));
    expect(looks).toEqual([lookTime]);
    const lookedAt = () => session().project.runs.find((r) => r.id === run.id)?.lookedAt;
    expect(lookedAt()).toBe(lookTime);
    await reopen();
    expect(lookedAt()).toBe(lookTime);
  });

  it('writes each change’s own project, never one holding a later change whose entries aren’t appended yet', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const release = main.hold('project:write', () => true);
    const carded = store.actions.setCard(threadId, () => ({ card: 'ovb', status: 'not-checked', answers: {} }));
    await vi.waitFor(() => {
      expect(main.sent('project:write').some((input) => (input.project as Project).threads[0]?.cards.length === 1)).toBe(true);
    });
    const noted = store.actions.noteRun(run.id, 'first try');
    const locked = store.actions.lock(threadId, run.id, []);
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([carded, noted, locked]);
    const calls = main.calls();
    const appended = calls.findIndex((c) => c.channel === 'project:appendLog' && isLock(c.input));
    const written = calls.findIndex((c) => c.channel === 'project:write' && (c.input.project as Project).threads[0]?.lockedRunId === run.id);
    expect(appended).toBeGreaterThan(-1);
    expect(written).toBeGreaterThan(appended);
  });
});

describe('quitting', () => {
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('closes the open project as Close does, writing its file with the session’s log, then lets the app quit (5.11)', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { log, path } = session();
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    const order = main.calls().map((c) => c.channel);
    expect(order.lastIndexOf('project:close')).toBeLessThan(order.indexOf('app:quit'));
    expect(main.files.get(path ?? '')?.log).toEqual(log);
    expect(store.useSession()).toBeNull();
  });

  it('keeps a project with no file: closing asks nothing, and its working copy stays for the sidebar', async () => {
    await ready();
    const { project } = session();
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    expect(main.copies.get(project.id)?.project).toEqual(project);
    expect(main.sent('project:save')).toEqual([]);
  });

  it('waits for every change to reach the working copy before closing, so a quit right after an edit loses nothing', async () => {
    await ready();
    const release = main.hold('project:write', () => true);
    const renaming = store.actions.renameProject('Edited just before quitting');
    main.emit('app:closeRequested');
    await settle();
    expect(main.sent('project:close')).toEqual([]);
    expect(main.sent('app:quit')).toEqual([]);
    release();
    await renaming;
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    const order = main.calls().map((c) => c.channel);
    expect(order.lastIndexOf('project:write')).toBeLessThan(order.indexOf('project:close'));
    expect([...main.copies.values()][0]?.project.name).toBe('Edited just before quitting');
  });

  const lostWords = 'Ceteris couldn’t save the project: disk full. Quit again to leave it: the changes since Ceteris last saved this project aren’t in its working copy, so they are lost.';
  const keptWords = 'Ceteris couldn’t save the project: disk full. Quit again to leave it: Ceteris keeps your work and offers it back when it next opens.';

  it('says the work is kept when only the quit’s own write fails after every autosave went through (5.11)', async () => {
    await ready();
    await store.actions.renameProject('Saved');
    main.writesFail(new Error('disk full'));
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe(keptWords);
    });
  });

  it('says the changes are lost when a write this session failed and none went through since', async () => {
    await ready();
    main.writesFail(new Error('disk full'));
    await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe(lostWords);
    });
  });

  it('says the work is kept when a write this session failed but a later one went through', async () => {
    await ready();
    main.writesFail(new Error('disk full'));
    await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
    main.writesFail(null);
    await store.actions.renameProject('Saved');
    main.writesFail(new Error('disk full'));
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe(keptWords);
    });
  });

  it('closes a project with no file without waiting on the engine, which its close needs nothing from', async () => {
    await ready();
    engine.intercept((type) => type === 'exportPython', () => new Promise(() => undefined));
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    expect(main.sent('project:close')).toMatchObject([{ file: null }]);
    expect(engine.of('exportPython')).toEqual([]);
  });

  const stalledWords =
    'Ceteris has waited 20 seconds for earlier work to finish (the engine, or a Save dialog still open), so this project isn’t closed yet. Ceteris quits once it is; quit again to leave now: Ceteris keeps every change it saved and offers it back when it next opens; a change still waiting then is lost.';

  /** A linked project whose close waits on an engine that hasn't answered for 20 seconds; answer() lets the engine go on. */
  async function stalledQuit() {
    await ready();
    await store.actions.saveProject(false);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    engine.intercept((type) => type === 'exportPython', () => promise);
    vi.useFakeTimers();
    main.emit('app:closeRequested');
    await vi.advanceTimersByTimeAsync(20_000);
    expect(store.useFailure()).toBe(stalledWords);
    expect(main.sent('app:quit')).toEqual([]);
    return () => {
      engine.intercept(() => false, () => Promise.resolve());
      resolve(undefined);
    };
  }

  it('says a Save dialog left open holds the quit as the engine would, past 20 seconds, and quits once the save is done', async () => {
    await ready();
    const release = main.hold('project:save', () => true);
    const saving = store.actions.saveProject(true);
    vi.useFakeTimers();
    try {
      main.emit('app:closeRequested');
      await vi.advanceTimersByTimeAsync(20_000);
      expect(store.useFailure()).toBe(stalledWords);
      expect(main.sent('app:quit')).toEqual([]);
      release();
      await vi.advanceTimersByTimeAsync(0);
      await saving;
      expect(main.sent('project:close')).toHaveLength(1);
      expect(main.sent('app:quit')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('quits once a close that outlasted the 20 seconds is done, its file written, as the student asked', async () => {
    try {
      const answer = await stalledQuit();
      const { log, path } = session();
      answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(main.sent('project:close')).toHaveLength(1);
      expect(main.sent('app:quit')).toHaveLength(1);
      expect(main.files.get(path ?? '')?.log).toEqual(log);
      expect(store.useSession()).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('stays open saying why when a close that outlasted the 20 seconds then can’t write its file', async () => {
    try {
      const answer = await stalledQuit();
      main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: the disk is full.'));
      answer();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.useFailure()).toBe('Ceteris couldn’t write returns.ctrs: the disk is full. Quit again to leave it: Ceteris keeps your work and offers it back when it next opens.');
      expect(main.sent('app:quit')).toEqual([]);
      expect(store.useSession()).not.toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes again when quit is asked after a late close failed, and quits with the file written', async () => {
    try {
      const answer = await stalledQuit();
      main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: the disk is full.'));
      answer();
      await vi.advanceTimersByTimeAsync(0);
      main.closeFails(null);
      const { log, path } = session();
      main.emit('app:closeRequested');
      await vi.advanceTimersByTimeAsync(0);
      expect(main.sent('project:close')).toHaveLength(2);
      expect(main.sent('app:quit')).toHaveLength(1);
      expect(main.files.get(path ?? '')?.log).toEqual(log);
    } finally {
      vi.useRealTimers();
    }
  });

  it('waits 20 seconds at most for an engine that doesn’t answer, then stays open saying so, and quits at once when asked again', async () => {
    await ready();
    await store.actions.saveProject(false);
    const { project, path } = session();
    const file = structuredClone(main.files.get(path ?? ''));
    engine.intercept((type) => type === 'exportPython', () => new Promise(() => undefined));
    vi.useFakeTimers();
    try {
      main.emit('app:closeRequested');
      await vi.advanceTimersByTimeAsync(19_999);
      expect(store.useFailure()).toBeNull();
      await vi.advanceTimersByTimeAsync(1);
      expect(store.useFailure()).toBe(
        stalledWords,
      );
      expect(main.sent('app:quit')).toEqual([]);
      main.emit('app:closeRequested');
      await vi.advanceTimersByTimeAsync(0);
      expect(main.sent('app:quit')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
    expect(main.sent('project:close')).toEqual([]);
    expect(main.files.get(path ?? '')).toEqual(file);
    expect(main.copies.get(project.id)?.project).toEqual(session().project);
  });

  it('closes once when quit is asked twice in a row, and quits', async () => {
    await ready();
    main.emit('app:closeRequested');
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit').length).toBeGreaterThan(0);
    });
    await settle();
    expect(main.sent('project:close')).toHaveLength(1);
    expect(store.useFailure()).toBeNull();
  });

  it('stays open and says why when the file can’t be written, and quits keeping the working copy when asked again', async () => {
    await ready();
    main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: the disk is full.'));
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure() ?? '').toMatch(/couldn’t write returns\.ctrs: the disk is full\. Quit again to leave it/);
    });
    expect(main.sent('app:quit')).toEqual([]);
    expect(store.useSession()).not.toBeNull();
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    expect(main.copies.size).toBe(1);
  });

  it('says why again when a later quit can’t write its file, after a close went through in between', async () => {
    await ready();
    const full = new Error('Ceteris couldn’t write returns.ctrs: the disk is full.');
    main.closeFails(full);
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure() ?? '').toMatch(/Quit again to leave it/);
    });
    store.actions.dismissFailure();
    main.closeFails(null);
    await store.actions.closeProject();

    await ready();
    main.closeFails(full);
    main.emit('app:closeRequested');
    await vi.waitFor(() => {
      expect(store.useFailure() ?? '').toMatch(/Quit again to leave it/);
    });
    await settle();
    expect(main.sent('app:quit')).toEqual([]);
    expect(store.useSession()).not.toBeNull();
  });

  describe('leaves nothing unsaved behind without the user’s word (5.11)', () => {
    const full = new Error('Ceteris couldn’t write returns.ctrs: the disk is full.');
    const quits = async () => {
      main.emit('app:closeRequested');
      await settle();
      return main.sent('app:quit').length > 0;
    };

    it('says a change made since a failed quit would be lost before a later quit loses it', async () => {
      await ready();
      main.closeFails(full);
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toContain('Ceteris keeps your work');
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toBe(lostWords);
      expect(await quits()).toBe(true);
    });

    it('says so again when a change made since it last said so couldn’t be saved either', async () => {
      await ready();
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      expect(await quits()).toBe(false);
      await expect(store.actions.renameProject('Unsaved too')).rejects.toThrow('disk full');
      store.actions.dismissFailure();
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toBe(lostWords);
      expect(await quits()).toBe(true);
    });

    it.each(['a change', 'what it said was unsaved'])('says again why the file can’t be written once a save of %s has gone through since', async (saved) => {
      const threadId = await ready();
      const edited = () => store.actions.editEstimand(threadId, { unit: 'worker' });
      if (saved !== 'a change') {
        main.writesFail(new Error('disk full'));
        await expect(edited()).rejects.toThrow('disk full');
      }
      main.closeFails(full);
      expect(await quits()).toBe(false);
      main.writesFail(null);
      await edited();
      store.actions.dismissFailure();
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toContain('Ceteris keeps your work');
      expect(await quits()).toBe(true);
    });

    it('says the work is kept when the quit itself saved what an autosave couldn’t, and only the file can’t be written', async () => {
      await ready();
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      main.writesFail(null);
      main.closeFails(full);
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toBe('Ceteris couldn’t write returns.ctrs: the disk is full. Quit again to leave it: Ceteris keeps your work and offers it back when it next opens.');
      expect([...main.copies.values()][0]?.project.name).toBe('Unsaved');
    });

    it('says the work is kept, not lost as it last said, when asking again saves it and only the file can’t be written', async () => {
      await ready();
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toBe(lostWords);
      main.writesFail(null);
      main.closeFails(full);
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toContain('Ceteris keeps your work');
      expect(await quits()).toBe(true);
    });

    it('waits for an edit made while the quit asked again was closing, and says why it stays open', async () => {
      await ready();
      main.closeFails(full);
      expect(await quits()).toBe(false);
      const release = main.hold('project:close', () => true);
      main.emit('app:closeRequested');
      await vi.waitFor(() => { expect(main.sent('project:close')).toHaveLength(2); });
      const editing = store.actions.renameProject('Typed meanwhile');
      store.actions.dismissFailure();
      release(full);
      await editing;
      await settle();
      expect(main.sent('app:quit')).toEqual([]);
      expect(store.useFailure()).toContain('Quit again to leave it');
      expect([...main.copies.values()][0]?.project.name).toBe('Typed meanwhile');
    });

    it('says why when a close it said it was waiting for then fails, though an earlier quit had failed the same way', async () => {
      await ready();
      await store.actions.saveProject(false);
      main.closeFails(full);
      expect(await quits()).toBe(false);
      const { promise, resolve } = Promise.withResolvers<undefined>();
      engine.intercept((type) => type === 'exportPython', () => promise);
      vi.useFakeTimers();
      try {
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(20_000);
        expect(store.useFailure()).toBe(stalledWords);
        resolve(undefined);
        await vi.advanceTimersByTimeAsync(0);
        expect(main.sent('app:quit')).toEqual([]);
        expect(store.useFailure()).toContain('Quit again to leave it');
      } finally {
        vi.useRealTimers();
      }
    });

    it('says so when the app itself can’t quit', async () => {
      await ready();
      const release = main.hold('app:quit', () => true);
      expect(await quits()).toBe(true);
      release(new Error('The app is busy.'));
      await settle();
      expect(store.useFailure()).toBe('The app is busy.');
    });

    it('has nothing left to say 20 seconds after a quit that failed, and the next one closes the project again', async () => {
      await ready();
      vi.useFakeTimers();
      try {
        main.closeFails(full);
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(0);
        store.actions.dismissFailure();
        await vi.advanceTimersByTimeAsync(20_000);
        expect(store.useFailure()).toBeNull();
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(0);
        expect(main.sent('project:close')).toHaveLength(2);
      } finally {
        vi.useRealTimers();
      }
    });

    it('answers a quit pressed twice at once with one warning, and quits only when asked after it', async () => {
      await ready();
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      main.emit('app:closeRequested');
      expect(await quits()).toBe(false);
      expect(store.useFailure()).toBe(lostWords);
      expect(await quits()).toBe(true);
    });

    it('says earlier work is still finishing though an earlier quit had failed, and that unsaved changes would be lost with it', async () => {
      const threadId = await ready();
      main.closeFails(full);
      expect(await quits()).toBe(false);
      main.closeFails(null);
      main.writesFail(new Error('disk full'));
      await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
      engine.intercept((type) => type === 'applyPipeline', () => new Promise(() => undefined));
      void store.actions.changeClean(threadOf(session().project, threadId).dataset ?? '', (clean) => clean);
      vi.useFakeTimers();
      try {
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(20_000);
        expect(main.sent('app:quit')).toEqual([]);
        expect(store.useFailure()).toBe(stalledWords.replace(/\.$/, ', and so are the changes Ceteris couldn’t save.'));
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(0);
        expect(main.sent('app:quit')).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });

    it('quits when asked again after a late close said that quitting again leaves it', async () => {
      try {
        const answer = await stalledQuit();
        main.closeFails(full);
        answer();
        await vi.advanceTimersByTimeAsync(0);
        expect(store.useFailure()).toContain('Quit again to leave it');
        expect(main.sent('app:quit')).toEqual([]);
        main.emit('app:closeRequested');
        await vi.advanceTimersByTimeAsync(0);
        expect(main.sent('app:quit')).toHaveLength(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  it('closes a project still starting when quit comes, with its dataset and question, before the app quits', async () => {
    expect(store.useSession()).toBeNull();
    const release = main.hold('project:create', () => true);
    const starting = store.actions.start({ question, dataset: wage1, groupId: null });
    await vi.waitFor(() => {
      expect(main.sent('project:create')).toHaveLength(1);
    });
    main.emit('app:closeRequested');
    await settle();
    expect(main.sent('app:quit')).toEqual([]);
    release();
    await starting;
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    const order = main.calls().map((c) => c.channel);
    expect(order.indexOf('project:close')).toBeGreaterThan(order.lastIndexOf('project:write'));
    expect(order.indexOf('project:close')).toBeLessThan(order.indexOf('app:quit'));
    const [kept] = [...main.copies.values()];
    expect(kept?.project.threads.map((t) => t.estimand.text)).toEqual([question]);
    expect(kept?.data.has(file)).toBe(true);
  });

  it('closes a project still opening when quit comes, before the app quits', async () => {
    await ready();
    await store.actions.saveProject(false);
    const { project, path } = session();
    await store.actions.closeProject();
    const release = main.hold('project:open', () => true);
    const opening = store.actions.openProject(path);
    await vi.waitFor(() => {
      expect(main.sent('project:open')).toHaveLength(1);
    });
    const before = main.calls().length;
    main.emit('app:closeRequested');
    await settle();
    expect(main.sent('app:quit')).toEqual([]);
    release();
    await opening;
    await vi.waitFor(() => {
      expect(main.sent('app:quit')).toHaveLength(1);
    });
    const after = main.calls().slice(before).filter((c) => ['project:close', 'app:quit'].includes(c.channel));
    expect(after.map((c) => c.channel)).toEqual(['project:close', 'app:quit']);
    expect(after[0]?.input).toMatchObject({ projectId: project.id });
  });

  it('renames the project by its id once its queued close is done, so the rename is never dropped', async () => {
    await ready();
    const { project } = session();
    const release = main.hold('project:close', () => true);
    const closing = store.actions.closeProject();
    const renaming = store.actions.renameProject('Renamed while closing');
    await settle();
    release();
    await closing;
    await expect(renaming).resolves.toBeUndefined();
    expect(main.sent('project:rename')).toEqual([{ projectId: project.id, name: 'Renamed while closing' }]);
    expect(main.copies.get(project.id)?.project.name).toBe('Renamed while closing');
  });

  it('opens a project with no file from its row through its working copy, at the step it closed on', async () => {
    const threadId = await ready();
    store.actions.navigate({ screen: 'estimand', threadId, step: 'estimand' });
    const { project } = session();
    await store.actions.closeProject();
    await store.actions.openListed({ id: project.id, path: null });
    expect(main.sent('project:restore')).toEqual([{ projectId: project.id }]);
    expect(main.sent('project:open')).toEqual([]);
    expect(session().project).toEqual(project);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
  });

  /** Closing as Close does, or as a quit does. */
  const closings = {
    close: () => store.actions.closeProject(),
    quit: async () => {
      main.emit('app:closeRequested');
      await vi.waitFor(() => {
        expect(main.sent('app:quit')).toHaveLength(1);
      });
    },
  };

  for (const [how, closeIt] of Object.entries(closings)) {
    it(`a run whose project write failed after its log entry is in the project once it reopens, after a ${how} (rule 6)`, async () => {
      const threadId = await ready();
      await store.actions.saveProject(false);
      const { path } = session();
      const release = main.hold('project:write', (input) => (input.project as Project).runs.length > 0);
      const estimating = store.actions.estimate(threadId, draftOf(spec(['educ'])));
      await vi.waitFor(() => {
        expect(main.sent('project:write').some((input) => (input.project as Project).runs.length > 0)).toBe(true);
      });
      release(new Error('disk full'));
      await estimating;
      expect(store.useFailure()).toContain('disk full');
      const runId = session().log.findLast((e) => e.type === 'run')?.runId;
      await closeIt();
      await store.actions.openProject(path);
      expect(session().project.runs.map((r) => r.id)).toEqual([runId]);
    });

    it(`a rename whose project write failed reopens under the new name, after a ${how}`, async () => {
      await ready();
      await store.actions.saveProject(false);
      const { path } = session();
      const release = main.hold('project:write', (input) => (input.project as Project).name === 'Renamed');
      const renaming = store.actions.renameProject('Renamed');
      await vi.waitFor(() => {
        expect(main.sent('project:write').some((input) => (input.project as Project).name === 'Renamed')).toBe(true);
      });
      release(new Error('disk full'));
      await expect(renaming).rejects.toThrow('disk full');
      await closeIt();
      await store.actions.openProject(path);
      expect(session().project.name).toBe('Renamed');
    });
  }

  it('keeps the project open, saying why, when its close can’t write the working copy, and closes nothing', async () => {
    await ready();
    const { project } = session();
    const release = main.hold('project:write', () => true);
    const closing = store.actions.closeProject();
    await vi.waitFor(() => {
      expect(main.sent('project:write').length).toBeGreaterThan(0);
    });
    release(new Error('The disk is full.'));
    await expect(closing).rejects.toThrow('The disk is full.');
    expect(main.sent('project:close')).toEqual([]);
    expect(session().project).toEqual(project);
  });

  it('keeps the project open when Close can’t write its file', async () => {
    await ready();
    main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: its folder is gone.'));
    await expect(store.actions.closeProject()).rejects.toThrow('its folder is gone');
    expect(store.useSession()).not.toBeNull();
    main.closeFails(null);
    await store.actions.closeProject();
    expect(store.useSession()).toBeNull();
  });
});

describe('saving after an autosave failed (5.11)', () => {
  /** A saved project whose new name reached neither its working copy nor its file. */
  async function unsaved() {
    await ready();
    await store.actions.saveProject(false);
    main.writesFail(new Error('disk full'));
    await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('disk full');
    return session().path ?? '';
  }
  const writes = {
    Save: () => store.actions.saveProject(false),
    'Save As': () => store.actions.saveProject(true),
    'the replication package': () => store.actions.exportPackage(() => Promise.resolve('<html></html>')),
  };
  const written = (how: keyof typeof writes) => (how === 'the replication package' ? main.packaged() : main.files.get(session().path ?? ''))?.project.name;

  it.each(Object.keys(writes) as (keyof typeof writes)[])('%s holds the project as it is on screen', async (how) => {
    await unsaved();
    main.writesFail(null);
    await writes[how]();
    expect(written(how)).toBe('Unsaved');
    expect(store.useFailure()).toBeNull();
  });

  it.each(Object.keys(writes) as (keyof typeof writes)[])('%s says it wrote nothing when the project still can’t be saved, and keeps the change', async (how) => {
    const file = await unsaved();
    const before = main.calls().length;
    await expect(writes[how]()).rejects.toThrow('Ceteris couldn’t save the project: disk full. No file was written, and your changes are still here.');
    expect(main.calls().slice(before).map((c) => c.channel)).toEqual(['project:write']);
    expect(main.files.get(file)?.project.name).toBe(question);
    expect(session().project.name).toBe('Unsaved');
  });

  it('Save writes the file from the working copy as it is when every autosave went through, whatever the disk does to another', async () => {
    await ready();
    await store.actions.renameProject('Saved');
    main.writesFail(new Error('disk full'));
    await store.actions.saveProject(false);
    expect(main.files.get(session().path ?? '')?.project.name).toBe('Saved');
  });

  it('the replication package holds only the project its report came from', async () => {
    await ready();
    const switching = Promise.all([store.actions.closeProject(), store.actions.start({ question: 'Another question', dataset: wage1, groupId: null })]);
    const packaging = store.actions.exportPackage(() => Promise.resolve('<html></html>')).catch((error: unknown) => (error as Error).message);
    await switching;
    expect(await packaging).toContain('no longer open');
    expect(main.packaged()).toBeNull();
  });

  it('the replication package holds a change still being made when it is asked for in its script and report, as in its data', async () => {
    await ready();
    const renaming = store.actions.renameProject('Renamed');
    await store.actions.exportPackage(({ project }) => Promise.resolve(project.name));
    await renaming;
    expect(main.packaged()?.project.name).toBe('Renamed');
    expect(engine.of('exportPython').map((p) => (p.project as Project).name)).toEqual(['Renamed']);
    expect(main.sent('project:exportPackage').map((s) => s.report)).toEqual(['Renamed']);
  });

  it.each(['a new estimand', 'the question asked on another dataset', 'a new outcome after the first estimate'])('%s whose save fails opens all the same, so nobody makes it twice', async (made) => {
    const threadId = await ready();
    await store.actions.addDataset({ sample: 'wage1' });
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    main.writesFail(new Error('disk full'));
    const making =
      made === 'a new estimand' ? store.actions.newEstimand('Another?', file)
      : made === 'the question asked on another dataset' ? store.actions.askOnAnotherDataset(threadId, sample)
      : store.actions.editEstimand(threadId, { outcome: { column: 'exper' } });
    await expect(making).resolves.toBeUndefined();
    expect(session().project.threads).toHaveLength(2);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId: session().project.threads[1]?.id, step: 'estimand' });
    expect(store.useFailure()).toContain('Your change is still here');
  });


  it('a change whose autosave failed says it isn’t saved, and one the log couldn’t take that it wasn’t made', async () => {
    await ready();
    main.writesFail(new Error('the disk is full'));
    await expect(store.actions.renameProject('Unsaved')).rejects.toThrow('Ceteris couldn’t save the project: the disk is full. Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    main.writesFail(null);
    const asked = main.sent('project:appendLog').length;
    const release = main.hold('project:appendLog', () => true);
    const editing = expect(store.actions.newEstimand('Another?', null)).rejects.toThrow('Ceteris couldn’t write to this project’s log, so nothing was changed. Try again: the disk is full');
    await vi.waitFor(() => { expect(main.sent('project:appendLog')).toHaveLength(asked + 1); });
    release(new Error('the disk is full'));
    await editing;
  });
});

describe('removing the open project from the list, and deleting it', () => {
  it('closes it as Close does before it is removed from the list, and shows the start screen (4.1)', async () => {
    await ready();
    await store.actions.saveProject(false);
    const { project } = session();
    await store.actions.forgetProject(project.id);
    const order = main.calls().map((c) => c.channel);
    expect(order.lastIndexOf('project:close')).toBeGreaterThan(-1);
    expect(order.lastIndexOf('project:close')).toBeLessThan(order.indexOf('project:forget'));
    expect(store.useSession()).toBeNull();
    expect(store.useRoute()).toEqual({ screen: 'start', groupId: null });
  });

  it('asks before it closes anything: Cancel leaves it open as it was, and Delete closes it, then deletes it', async () => {
    await ready();
    const before = session();
    main.confirms(false);
    await store.actions.deleteProject(before.project.id);
    expect(store.useSession()).toBe(before);
    expect(main.sent('project:close')).toEqual([]);
    expect(main.sent('project:delete')).toEqual([]);

    main.confirms(true);
    await store.actions.deleteProject(before.project.id);
    const order = main.calls().map((c) => c.channel);
    expect(order.indexOf('project:close')).toBeLessThan(order.indexOf('project:delete'));
    expect(main.sent('project:delete')).toEqual([{ projectId: before.project.id }]);
    expect(store.useSession()).toBeNull();
  });

  it('keeps the project open and in the list when its close fails', async () => {
    await ready();
    const { project } = session();
    main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: the disk is full.'));
    await expect(store.actions.forgetProject(project.id)).rejects.toThrow('the disk is full');
    await expect(store.actions.deleteProject(project.id)).rejects.toThrow('the disk is full');
    expect([...main.sent('project:forget'), ...main.sent('project:delete')]).toEqual([]);
    expect(store.useSession()?.project.id).toBe(project.id);
  });
});

describe('archiving the open project', () => {
  it('closes it as Close does first, every change in its file, then archives it and shows the start screen (4.1)', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { project, path, log } = session();
    // An edit still on its way to the working copy when Archive is picked.
    const renaming = store.actions.renameProject('Archived mid-edit');
    await store.actions.archiveProject(project.id, true);
    await renaming;
    const order = main.calls().map((c) => c.channel);
    expect(order.lastIndexOf('project:close')).toBeLessThan(order.indexOf('project:archive'));
    expect(main.sent('project:archive')).toEqual([{ projectId: project.id, archived: true }]);
    expect(main.files.get(path ?? '')?.project.name).toBe('Archived mid-edit');
    expect(main.files.get(path ?? '')?.log).toEqual(log);
    expect(store.useSession()).toBeNull();
    expect(store.useRoute()).toEqual({ screen: 'start', groupId: null });
  });

  it('leaves it open when another project is archived', async () => {
    await ready();
    const { project } = session();
    await store.actions.closeProject();
    await store.actions.start({ question: 'Another question', dataset: null, groupId: null });
    const open = session();
    await store.actions.archiveProject(project.id, true);
    expect(main.sent('project:archive')).toEqual([{ projectId: project.id, archived: true }]);
    expect(store.useSession()).toBe(open);
  });

  it('leaves the project open and unarchived when its close fails, and says why', async () => {
    await ready();
    const { project } = session();
    main.groups.push({ id: 'g', name: 'Dissertation', projects: [], archived: false });
    await store.actions.moveToGroup(project.id, 'g');
    main.closeFails(new Error('Ceteris couldn’t write returns.ctrs: the disk is full.'));
    await expect(store.actions.archiveProject(project.id, true)).rejects.toThrow('the disk is full');
    await expect(store.actions.archiveGroup('g', true)).rejects.toThrow('the disk is full');
    expect(main.sent('project:archive')).toEqual([]);
    expect(main.sent('groups:archive')).toEqual([]);
    expect(store.useSession()?.project.id).toBe(project.id);
  });

  it.each(['project:archive', 'groups:archive'] as const)('waits for a project still opening, then closes it before %s', async (channel) => {
    await ready();
    await store.actions.saveProject(false);
    const { project, path } = session();
    main.groups.push({ id: 'g', name: 'Dissertation', projects: [project.id], archived: false });
    await store.actions.closeProject();
    const release = main.hold('project:open', () => true);
    const opening = store.actions.openProject(path);
    await vi.waitFor(() => {
      expect(main.sent('project:open')).toHaveLength(1);
    });
    const before = main.calls().length;
    const archiving = channel === 'project:archive' ? store.actions.archiveProject(project.id, true) : store.actions.archiveGroup('g', true);
    release();
    await Promise.all([opening, archiving]);
    const after = main.calls().slice(before).map((c) => c.channel).filter((c) => ['project:close', channel].includes(c));
    expect(after).toEqual(['project:close', channel]);
    expect(store.useSession()).toBeNull();
  });

  it('Archive group closes the open project by main’s own group list, even before the sidebar has caught up with a move', async () => {
    await ready();
    const { project } = session();
    // Filed in main, not yet in the renderer's cached groups, as right after a drag.
    main.groups.push({ id: 'g', name: 'Dissertation', projects: [project.id], archived: false });
    await store.actions.archiveGroup('g', true);
    const order = main.calls().map((c) => c.channel);
    expect(order.lastIndexOf('project:close')).toBeGreaterThan(-1);
    expect(order.lastIndexOf('project:close')).toBeLessThan(order.lastIndexOf('groups:archive'));
    expect(store.useSession()).toBeNull();
  });

  it('Archive group closes the open project when the group holds it, then archives the group', async () => {
    await ready();
    const { project } = session();
    main.groups.push({ id: 'g', name: 'Dissertation', projects: [], archived: false }, { id: 'k', name: 'Coursework', projects: [], archived: false });
    await store.actions.moveToGroup(project.id, 'g');
    await store.actions.archiveGroup('k', true);
    expect(store.useSession()).not.toBeNull();
    await store.actions.archiveGroup('g', true);
    const order = main.calls().map((c) => c.channel);
    expect(order.indexOf('project:close')).toBeGreaterThan(order.indexOf('groups:archive'));
    expect(order.lastIndexOf('project:close')).toBeLessThan(order.lastIndexOf('groups:archive'));
    expect(main.sent('groups:archive')).toEqual([{ groupId: 'k', archived: true }, { groupId: 'g', archived: true }]);
    expect(store.useSession()).toBeNull();
    expect(store.useRoute()).toEqual({ screen: 'start', groupId: null });
  });
});

describe('the library and settings', () => {
  it('shows a recent list main can’t read as a failure, with the list empty so the samples show', async () => {
    const fail = main.hold('project:recent', () => true);
    expect(store.useRecentProjects()).toBeNull();
    fail(new Error("Error invoking remote method 'project:recent': Error: The recent list is unreadable."));
    await vi.waitFor(() => {
      expect(store.useRecentProjects()).toEqual([]);
    });
    expect(store.useFailure()).toBe('The recent list is unreadable.');
  });

  const stored = { explanations: 'concise', tipsDone: ['press-plus'], updateDismissed: null, sidebarWidth: 300, projectViews: {} };

  it('a settings change made while they are still being read waits for them and lands on the stored settings', async () => {
    main.storesSettings(stored);
    const release = main.hold('settings:get', () => true);
    store.useTipsDone();
    const changes = [store.actions.setSettings({ explanations: 'detailed' }), store.actions.retireTip('drag-variable'), store.actions.setSettings({ sidebarWidth: 320 })];
    release();
    await expect(Promise.all(changes)).resolves.toEqual([undefined, undefined, undefined]);
    const both = { ...stored, explanations: 'detailed', sidebarWidth: 320 };
    expect(main.sent('settings:set').at(-1)).toEqual(both);
    expect(store.useSettings()).toEqual(both);
  });

  it('a settings change after a failed read reads them once more, and lands on them when that read goes through', async () => {
    main.storesSettings(stored);
    const fail = main.hold('settings:get', () => true);
    store.useTipsDone();
    fail(new Error('settings.json is unreadable.'));
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe('settings.json is unreadable.');
    });
    await expect(store.actions.setSettings({ explanations: 'detailed' })).resolves.toBeUndefined();
    expect(main.sent('settings:get')).toHaveLength(2);
    expect(main.sent('settings:set')).toEqual([{ ...stored, explanations: 'detailed' }]);
  });

  it('writes nothing over settings that stay unreadable when read again, saying so, and retires no tip', async () => {
    const fail = main.hold('settings:get', () => true);
    store.useTipsDone();
    fail(new Error('settings.json is unreadable.'));
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe('settings.json is unreadable.');
    });
    const failAgain = main.hold('settings:get', () => true);
    const change = store.actions.setSettings({ explanations: 'detailed' });
    await vi.waitFor(() => {
      expect(main.sent('settings:get')).toHaveLength(2);
    });
    failAgain(new Error('settings.json is unreadable.'));
    await expect(change).rejects.toThrow('Ceteris couldn’t read your settings, so it changed nothing: settings.json is unreadable.');
    await store.actions.retireTip('drag-variable');
    expect(main.sent('settings:set')).toEqual([]);
    expect(store.useSettings().explanations).toBe('concise');
  });

  const layout = { first: 'groups', sort: 'recent', folded: { groups: false, projects: false } };

  it('a sidebar change made while the layout is still being read waits for it, then saves and shows it', async () => {
    const release = main.hold('sidebar:get', () => true);
    store.useSidebarLayout();
    const change = store.actions.setSidebarLayout({ sort: 'name' });
    release();
    await expect(change).resolves.toBeUndefined();
    expect(main.sent('sidebar:set')).toEqual([{ ...layout, sort: 'name' }]);
    expect(store.useSidebarLayout()).toEqual({ ...layout, sort: 'name' });
  });

  it('writes nothing over a sidebar layout that stays unreadable when read again, saying so, and moves nothing on screen', async () => {
    const fail = main.hold('sidebar:get', () => true);
    const shown = store.useSidebarLayout();
    fail(new Error('sidebar.json is unreadable.'));
    await vi.waitFor(() => {
      expect(store.useFailure()).toBe('sidebar.json is unreadable.');
    });
    const failAgain = main.hold('sidebar:get', () => true);
    const flip = vi.fn((show: () => void) => { show(); });
    const change = store.actions.setSidebarLayout({ sort: 'name' }, flip);
    await vi.waitFor(() => {
      expect(main.sent('sidebar:get')).toHaveLength(2);
    });
    failAgain(new Error('sidebar.json is unreadable.'));
    await expect(change).rejects.toThrow('Ceteris couldn’t read your sidebar layout, so it changed nothing: sidebar.json is unreadable.');
    expect(flip).not.toHaveBeenCalled();
    expect(main.sent('sidebar:set')).toEqual([]);
    expect(store.useSidebarLayout()).toEqual(shown);
    // Read the third time, the next change goes through.
    await store.actions.setSidebarLayout({ sort: 'name' }, flip);
    expect(main.sent('sidebar:set')).toEqual([{ ...layout, sort: 'name' }]);
  });

  it('reads the settings even when another start-up read fails', async () => {
    const fail = main.hold('project:recoverable', () => true);
    store.useTipsDone();
    fail(new Error('A working copy is unreadable.'));
    await vi.waitFor(() => {
      expect(store.useTipsDone()).toEqual([]);
    });
    await store.actions.setSettings({ explanations: 'detailed' });
    expect(main.sent('settings:set')).toEqual([{ explanations: 'detailed', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews: {} }]);
  });

  describe('when a write of the settings fails', () => {
    const full = new Error('The disk is full.');
    /** Changes the sidebar’s width and then the explanations at once; fails: which of the two writes fail. */
    async function twice(...fails: [boolean, boolean]) {
      main.storesSettings(stored);
      store.useTipsDone();
      await vi.waitFor(() => {
        expect(store.useSettings()).toEqual(stored);
      });
      main.settingsWrites(...fails.map((fail) => (fail ? full : null)));
      const changes = await Promise.allSettled([store.actions.setSettings({ sidebarWidth: 320 }), store.actions.setSettings({ explanations: 'detailed' })]);
      expect(changes.map((c) => c.status === 'rejected')).toEqual(fails);
    }

    it('puts back what was on screen, and tells the caller', async () => {
      main.storesSettings(stored);
      main.settingsWrites(full);
      const change = store.actions.setSettings({ sidebarWidth: 320 });
      await expect(change).rejects.toThrow('The disk is full.');
      expect(store.useSettings()).toEqual(stored);
    });

    it('shows what a later change saved on top of it', async () => {
      await twice(true, false);
      expect(main.sent('settings:set').at(-1)).toEqual({ ...stored, sidebarWidth: 320, explanations: 'detailed' });
      expect(store.useSettings()).toEqual({ ...stored, sidebarWidth: 320, explanations: 'detailed' });
    });

    it('goes back to the change before it, which was saved', async () => {
      await twice(false, true);
      expect(store.useSettings()).toEqual({ ...stored, sidebarWidth: 320 });
    });

    it('goes back past an earlier change that wasn’t saved either', async () => {
      await twice(true, true);
      expect(store.useSettings()).toEqual(stored);
    });

    it('leaves a later change on screen while its own write is still to come', async () => {
      main.storesSettings(stored);
      store.useTipsDone();
      await vi.waitFor(() => {
        expect(store.useSettings()).toEqual(stored);
      });
      const release = main.hold('settings:set', (input) => input.explanations === 'detailed');
      main.settingsWrites(full);
      const first = store.actions.setSettings({ sidebarWidth: 320 });
      const second = store.actions.setSettings({ explanations: 'detailed' });
      await expect(first).rejects.toThrow('The disk is full.');
      expect(store.useSettings()).toEqual({ ...stored, sidebarWidth: 320, explanations: 'detailed' });
      release();
      await second;
    });
  });

  it('keeps every tip retired and the Explanations flip when they come close together, writing each tip once', async () => {
    expect(store.useTipsDone()).toBeNull();
    await vi.waitFor(() => {
      expect(store.useTipsDone()).toEqual([]);
    });
    const release = main.hold('settings:set', () => true);
    const writes = [
      store.actions.retireTip('drag-variable'),
      store.actions.setSettings({ explanations: 'detailed' }),
      store.actions.retireTip('press-plus'),
      store.actions.retireTip('drag-variable'),
    ];
    const both = { explanations: 'detailed', tipsDone: ['drag-variable', 'press-plus'], updateDismissed: null, sidebarWidth: 272, projectViews: {} };
    expect(store.useSettings()).toEqual(both);
    release();
    await Promise.all(writes);
    expect(main.sent('settings:set')).toHaveLength(3);
    expect(main.sent('settings:set').at(-1)).toEqual(both);
  });

  describe('views of projects the library no longer lists', () => {
    const view = { open: ['datasets'], last: {} };
    const listed = (id: string): RecentProject => ({ id, path: `/p/${id}.ctrs`, name: id, openedAt: '2026-12-13T10:00:00.000Z', createdAt: '2026-12-13T10:00:00.000Z', stage: 'datasets', datasets: [], estimands: [] });
    const withViews = (projectViews: Record<string, unknown>) => ({ explanations: 'concise', tipsDone: [], updateDismissed: null, sidebarWidth: 272, projectViews });
    const loaded = async () => {
      await vi.waitFor(() => {
        expect(store.useTipsDone()).toEqual([]);
        expect(store.useRecentProjects()).not.toBeNull();
      });
    };

    it('are dropped when the settings load, and a second look writes nothing', async () => {
      main.library.push(listed('a'), listed('b'));
      main.storesSettings(withViews({ a: view, b: view, gone: view, older: view }));
      store.useTipsDone();
      await loaded();
      await vi.waitFor(() => { expect(store.useSettings().projectViews).toEqual({ a: view, b: view }); });
      expect(main.sent('settings:set')).toHaveLength(1);
      await store.actions.moveToGroup('a', null);
      expect(main.sent('settings:set')).toHaveLength(1);
    });

    it('are dropped whenever the library changes, by Remove from list, Delete project or main replacing an entry', async () => {
      main.library.push(listed('a'), listed('b'), listed('c'));
      main.storesSettings(withViews({ a: view, b: view, c: view }));
      store.useTipsDone();
      await loaded();
      await store.actions.forgetProject('a');
      expect(store.useSettings().projectViews).toEqual({ b: view, c: view });
      await store.actions.deleteProject('b');
      expect(main.sent('settings:set').at(-1)?.projectViews).toEqual({ c: view });
      // Main drops an entry itself when another project opens from the same path.
      main.library.splice(0);
      await store.actions.moveToGroup('c', null);
      expect(store.useSettings().projectViews).toEqual({});
    });

    it('are kept when the library can’t be read', async () => {
      main.storesSettings(withViews({ a: view }));
      const fail = main.hold('project:recent', () => true);
      store.useTipsDone();
      fail(new Error('The recent list is unreadable.'));
      await vi.waitFor(() => { expect(store.useFailure()).toBe('The recent list is unreadable.'); });
      await vi.waitFor(() => { expect(store.useTipsDone()).toEqual([]); });
      expect(store.useSettings().projectViews).toEqual({ a: view });
      expect(main.sent('settings:set')).toHaveLength(0);
    });
  });

  it('builds a change from the settings as they are when it saves, so two views saved close together both stick', async () => {
    await vi.waitFor(() => {
      expect(store.useTipsDone()).toEqual([]);
    });
    const view = { open: ['datasets'], last: {} };
    await Promise.all(['a', 'b'].map((id) => store.actions.setSettings((now) => ({ projectViews: { ...now.projectViews, [id]: view } }))));
    expect(main.sent('settings:set').at(-1)?.projectViews).toEqual({ a: view, b: view });
  });

  it('tells what is kept only while a project is open when it closes or another opens, not on Save As', async () => {
    const closed = vi.fn();
    store.onProjectClosed(closed);
    await ready();
    await store.actions.saveProject(false);
    await store.actions.saveProject(true);
    expect(closed).not.toHaveBeenCalled();
    await store.actions.start({ question, dataset: null, groupId: null });
    expect(closed).toHaveBeenCalledOnce();
    await store.actions.closeProject();
    expect(closed).toHaveBeenCalledTimes(2);
  });
});

describe('saving and reopening', () => {
  it('saves with the scripts the engine gives, or a note for one it can’t, and reopens every run, looked-at runs still shown', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.saveProject(false);
    expect(main.sent('project:save')).toMatchObject([
      { as: false, analysis: { python: expect.stringContaining('# Ceteris couldn') as unknown, stata: '* analysis\n' }, versions: { pyodide: '314.0.8', pandas: '3.0.2', statsmodels: '0.14.6' } },
    ]);
    const { project, log, path } = session();
    expect(path).toBe(`/projects/${question}.ctrs`);

    await store.actions.closeProject();
    expect(store.useSession()).toBeNull();
    await store.actions.openProject(path);
    expect(main.sent('project:open')).toMatchObject([{ path, versions: { pandas: '3.0.2' } }]);
    expect(session()).toMatchObject({ project, log, path });
    const fits = engine.of('estimate').length;
    expect(await store.actions.runView(run.id)).toMatchObject({ visibility: 'revealed' });
    expect(engine.of('estimate')).toHaveLength(fits + 1);
  });

  it('builds the saved script in Save’s turn, from the project a change asked for just before it left', async () => {
    await ready();
    const renaming = store.actions.renameProject('Renamed just before saving');
    await store.actions.saveProject(false);
    await renaming;
    expect(engine.of('exportPython').map((p) => (p.project as Project).name)).toEqual(['Renamed just before saving']);
    expect(engine.of('exportStata').map((p) => (p.project as Project).name)).toEqual(['Renamed just before saving']);
  });

  it('still saves when the engine’s message spans lines, every line of it a comment, so no text of it runs as Python', async () => {
    await ready();
    engine.intercept((type) => type === 'exportPython', () => Promise.reject(new Error('first\r\nsecond\rthird\nprint("ran")')));
    await store.actions.saveProject(false);
    expect(main.sent('project:save')).toMatchObject([
      { analysis: { python: '# Ceteris couldn\'t write this script: first\n# second\n# third\n# print("ran")\n', helper: '# Ceteris couldn\'t write this script: first\n# second\n# third\n# print("ran")\n', stata: '* analysis\n' } },
    ]);
    expect(session().path).toBe(`/projects/${question}.ctrs`);
  });

  it('comments every line of the engine’s message in the do-file’s place, with nothing in it Stata would open a comment, go on to a new line or read a macro for', async () => {
    await ready();
    engine.intercept((type) => type === 'exportStata', () => Promise.reject(new Error('a /* b */ c\r\ndisplay "ran" ///\r`x\' ${y}\nerase z')));
    await store.actions.saveProject(false);
    expect(main.sent('project:save')).toMatchObject([
      { analysis: { stata: '* Ceteris couldn\'t write this script: a / * b * / c\n* display "ran" / / /\n* \'x\' $ {y}\n* erase z\n' } },
    ]);
  });

  it('reads a run’s first look from the log when the project was saved between the look and its lookedAt', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    const saved = main.files.get(path ?? '');
    if (!saved) throw new Error('not saved');
    saved.project.runs = saved.project.runs.map(({ lookedAt: _, ...r }) => r);
    await store.actions.openProject(path);
    expect(session().project.runs.find((r) => r.id === run.id)?.lookedAt).toBe(lookTime);
    expect(session().log.filter((e) => e.type === 'look')).toHaveLength(1);
    expect(await store.actions.runView(run.id)).toMatchObject({ visibility: 'revealed' });
  });

  it('carries on under the new file’s id after Save As to another file, the first file left as it was', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    const first = session();
    await store.actions.saveProject(true);
    expect(session().project.id).not.toBe(first.project.id);
    expect(session().path).not.toBe(first.path);
    expect(main.files.get(first.path ?? '')?.project.id).toBe(first.project.id);
    await store.actions.setCard(threadId, () => ({ card: 'ovb', status: 'reasoned', answers: {} }));
    expect(main.copies.get(session().project.id)?.project).toEqual(session().project);
  });

  it('reopens at the step open when it closed, or the furthest step reached once that step is no longer reached', async () => {
    const threadId = await ready();
    await store.actions.reach({ screen: 'estimand', threadId, step: 'model' });
    await store.actions.saveProject(false);
    const { path, project } = session();
    store.actions.navigate({ screen: 'dataset', dataset: file, step: 'data' });
    await store.actions.closeProject();
    expect(main.sent('project:close').at(-1)).toMatchObject({ place: { screen: 'dataset', dataset: file, step: 'data' } });
    await store.actions.openProject(path);
    expect(store.useRoute()).toEqual({ screen: 'dataset', dataset: file, step: 'data' });

    await store.actions.closeProject();
    main.places.set(project.id, { screen: 'estimand', threadId, step: 'result' });
    await store.actions.openProject(path);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'model' });
  });

  it('opens no step after the page while the page is not complete, by any route: a Next, the sidebar, Search or reopening (4.2, 5.4)', async () => {
    const threadId = await ready();
    await store.actions.reach({ screen: 'estimand', threadId, step: 'model' });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'model' });
    const page = threadOf(session().project, threadId).estimand;
    await store.actions.editEstimand(threadId, { ...page, focus: { column: 'exper' } });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
    store.actions.navigate({ screen: 'estimand', threadId, step: 'model' });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });

    await store.actions.saveProject(false);
    const { path, project } = session();
    await store.actions.closeProject();
    main.places.set(project.id, { screen: 'estimand', threadId, step: 'model' });
    await store.actions.openProject(path);
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
    await store.actions.closeProject();
    await store.actions.openProject(path, { place: { screen: 'estimand', threadId, step: 'model' } });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });

    await confirm(threadId);
    store.actions.navigate({ screen: 'estimand', threadId, step: 'model' });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'model' });
  });

  it('opens a project at the step Search asked for, and files an imported project in the picked group', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.closeProject();
    await store.actions.openProject(path, { groupId: 'g1', place: { screen: 'estimand', threadId, step: 'estimand' } });
    expect(main.sent('project:open').at(-1)).toMatchObject({ path, groupId: 'g1' });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId, step: 'estimand' });
  });

  it('opening a project with no file closes the open one first, its last change in its file, and a Close asked twice is one', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    const { id } = session().project;
    await expect(Promise.all([store.actions.closeProject(), store.actions.closeProject()])).resolves.toHaveLength(2);
    expect(main.sent('project:close')).toHaveLength(1);
    await ready();
    await store.actions.saveProject(false);
    const { path } = session();
    await store.actions.renameProject('Wages');
    await store.actions.restoreProject(id);
    expect(session().project.id).toBe(id);
    expect(main.files.get(path ?? '')?.project.name).toBe('Wages');
  });

  it('asks for the file before closing the open project, and leaves it open when the dialog is cancelled', async () => {
    await ready();
    const { project } = session();
    main.picks(null);
    await store.actions.openProject(null);
    expect(main.calls().map((c) => c.channel)).not.toContain('project:close');
    expect(session().project.id).toBe(project.id);

    await store.actions.saveProject(false);
    const { path } = session();
    main.picks(path);
    await store.actions.openProject(null, { groupId: 'g1' });
    const order = main.calls().map((c) => c.channel).filter((c) => ['project:pick', 'project:close', 'project:open'].includes(c));
    expect(order).toEqual(['project:pick', 'project:pick', 'project:close', 'project:open']);
    expect(main.sent('project:open').at(-1)).toMatchObject({ path, groupId: 'g1' });
  });

  it('opens files asked for back to back one at a time, each closed as File › Open closes it, the last one left open', async () => {
    const saved = async (text: string) => {
      await store.actions.start({ question: text, dataset: null, groupId: null });
      await store.actions.saveProject(false);
      const { project, path } = session();
      return { id: project.id, path: path ?? '' };
    };
    const a = await saved('First question?');
    const b = await saved('Second question?');
    const c = await saved('Third question?');
    await store.actions.closeProject();
    main.asks('ra', a.path);
    main.asks('rb', b.path);
    await Promise.all([store.actions.openRequested('ra'), store.actions.openProject(c.path), store.actions.openRequested('rb')]);
    expect(session().path).toBe(b.path);
    const order = main
      .calls()
      .filter((c) => ['app:openRequested', 'project:open', 'project:close'].includes(c.channel))
      .slice(-5)
      .map((c) => [c.channel, c.input.request ?? c.input.path ?? c.input.projectId]);
    expect(order).toEqual([
      ['app:openRequested', 'ra'],
      ['project:close', a.id],
      ['project:open', c.path],
      ['project:close', c.id],
      ['app:openRequested', 'rb'],
    ]);
    expect(main.copies.has(a.id)).toBe(false);
    expect(main.copies.has(c.id)).toBe(false);
  });

  it('opens a file asked for while a new project is being created only once that project is created and closed', async () => {
    await store.actions.start({ question: 'Asked for?', dataset: null, groupId: null });
    await store.actions.saveProject(false);
    const asked = session().path ?? '';
    await store.actions.closeProject();
    main.asks('rx', asked);
    const release = main.hold('project:create', () => true);
    const starting = store.actions.start({ question: 'New?', dataset: null, groupId: null });
    const opening = store.actions.openRequested('rx');
    await vi.waitFor(() => {
      expect(main.sent('project:create')).toHaveLength(2);
    });
    // The open has had its chance to run ahead of the create.
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    await Promise.all([starting, opening]);
    const created = (main.sent('project:create').at(-1)?.project as Project).id;
    const order = main
      .calls()
      .filter((c) => ['project:create', 'project:close', 'app:openRequested'].includes(c.channel))
      .slice(-3)
      .map((c) => [c.channel, c.input.request ?? c.input.projectId ?? (c.input.project as Project).id]);
    expect(order).toEqual([
      ['project:create', created],
      ['project:close', created],
      ['app:openRequested', 'rx'],
    ]);
    expect(session().path).toBe(asked);
  });

  it('leaves the project open and drops the request when it can’t close, saying why', async () => {
    await ready();
    await store.actions.saveProject(false);
    const open = session().project.id;
    main.closeFails(new Error('Ceteris couldn’t write the file: the disk is full.'));
    main.asks('r1', '/projects/other.ctrs');
    await expect(store.actions.openRequested('r1')).rejects.toThrow('the disk is full');
    expect(session().project.id).toBe(open);
    expect(main.sent('app:openRequested')).toEqual([]);
    expect(main.sent('app:openDropped')).toEqual([{ request: 'r1' }]);
    expect(main.requests.size).toBe(0);
  });

  it('keeps the warnings a project opened with dismissed on every step once the user dismisses them', async () => {
    const threadId = await ready();
    await store.actions.saveProject(false);
    const path = session().path;
    await store.actions.closeProject();
    main.warnsOnOpen(['This project was saved with pandas 3.1.0.']);
    await store.actions.openProject(path);
    expect(session().warnings).toEqual(['This project was saved with pandas 3.1.0.']);
    store.actions.dismissWarnings();
    store.actions.navigate({ screen: 'estimand', threadId, step: 'model' });
    expect(session().warnings).toEqual([]);
  });

  it('re-sends a dataset the engine lost from the project’s own bytes, a sample as the CSV it was', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    expect(await restore.dataset(sample)).toEqual({ type: 'loadDataset', payload: { name: 'WAGE1', format: 'csv', firstRow: 2, saved: { csv: READING.csv, rows: 1, columns: columns.map((c) => c.name) }, bytes } });
  });

  it('rebuilds any pipeline asked for this session once the engine has dropped its frame: the data as loaded and an older preview', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: null });
    engine.evicts();
    const preview = (clean: CleanBlock[]) => store.engine.request('applyPipeline', { dataset: file, firstRow: 2, csv: READING.csv, clean, terms: [] });
    const filter = (value: number): CleanBlock => ({ id: `f${String(value)}`, enabled: true, kind: 'filter', params: { column: 'educ', op: '>=', value } });
    const asLoaded = await preview([]);
    const older = await preview([filter(0)]);
    for (let value = 1; value <= 12; value++) await preview([filter(value)]);
    const rows = (frame: typeof older, positions?: number[]) =>
      store.engine.request('rows', { key: { dataset: file, pipeline: frame.pipelineHash, recipes: frame.recipeHash }, offset: 0, limit: 10, positions });
    await expect(rows(asLoaded, [0])).resolves.toMatchObject({ values: [[asLoaded.pipelineHash]] });
    await expect(rows(older)).resolves.toMatchObject({ values: [[older.pipelineHash]] });
    expect(engine.of('applyPipeline').slice(-2)).toEqual([
      { dataset: file, firstRow: 2, csv: READING.csv, clean: [], terms: [] },
      { dataset: file, firstRow: 2, csv: READING.csv, clean: [filter(0)], terms: [] },
    ]);
  });

  it('forgets the pipelines asked for longest ago, so the session’s memory of them stays small', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: null });
    const filter = (value: number): CleanBlock => ({ id: `f${String(value)}`, enabled: true, kind: 'filter', params: { column: 'educ', op: '>=', value } });
    const keys: FrameKey[] = [];
    for (let value = 0; value <= 48; value++) {
      const { pipelineHash, recipeHash } = await store.engine.request('applyPipeline', { dataset: file, firstRow: 2, csv: READING.csv, clean: [filter(value)], terms: [] });
      keys.push({ dataset: file, pipeline: pipelineHash, recipes: recipeHash });
    }
    const [oldest, next] = keys;
    if (!oldest || !next) throw new Error('No frames were asked for.');
    await expect(restore.pipeline(oldest)).rejects.toThrow('no longer holds');
    await expect(restore.pipeline(next)).resolves.toEqual({ firstRow: 2, csv: READING.csv, clean: [filter(1)], terms: [] });
  });
});

type Recorded = Record<string, { result: { coefs: { hc3?: unknown }[] }; tests: unknown[] }>;
const underRule = (recorded: Recorded[string] | undefined) => {
  expect(recorded?.result.coefs.every((c) => c.hc3 !== undefined)).toBe(true);
  expect(recorded?.tests).toEqual([{ request: { kind: 'reset' }, result: expect.objectContaining({ hc3: { statistic: 1000, df: [2, 520], p: 1000 } }) as unknown }]);
};
describe('on main’s own project handlers', () => {
  let userData: string;
  /** What a call waits for before main has it. */
  let before: (channel: Channel, input: unknown) => Promise<unknown>;
  beforeEach(async () => {
    before = () => Promise.resolve();
    userData = await mkdtemp(path.join(tmpdir(), 'ceteris-store-'));
    const { handlers } = projectFiles({ userData, window: () => null, version: '0.1.0' });
    const invoke = async (channel: Channel, input?: unknown) => {
      await before(channel, input);
      return channel in handlers ? call(handlers as never, channel, input) : main.api.invoke(channel, input as never);
    };
    vi.stubGlobal('window', { ceteris: { ...main.api, invoke } });
  });
  afterEach(() => rm(userData, { recursive: true, force: true }));

  it('saves and closes the project still open after a Save As that failed once its file was written (5.11)', async () => {
    await ready();
    const first = path.join(userData, 'returns.ctrs');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: first });
    await store.actions.saveProject(false);
    const { project } = session();
    // A folder where the list's temporary file goes makes every write of the list fail.
    const blocked = path.join(userData, '.projects.json.tmp');
    await mkdir(blocked);
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path.join(userData, 'again.ctrs') });
    await expect(store.actions.saveProject(true)).rejects.toThrow('Ceteris wrote again.ctrs, but couldn’t update its own records');
    await rmdir(blocked);
    expect(session()).toMatchObject({ project, path: first });

    await expect(store.actions.renameProject('Wages')).resolves.toBeUndefined();
    await store.actions.saveProject(false);
    await store.actions.closeProject();
    expect(store.useSession()).toBeNull();
    await store.actions.openProject(first);
    expect(session().project).toMatchObject({ id: project.id, name: 'Wages' });
  });

  it.each([
    ['still being added when Save As is pressed', 'project:addData'],
    ['added while Save As is being written', 'project:save'],
  ] as const)('a dataset %s is in the new file with its data', async (_, slow) => {
    await store.actions.start({ question, dataset: null, groupId: null });
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path.join(userData, 'first.ctrs') });
    await store.actions.saveProject(false);
    const slowly = vi.fn(() => new Promise((resolve) => setTimeout(resolve, 100)));
    before = (channel) => (channel === slow ? slowly() : Promise.resolve());
    const again = path.join(userData, 'again.ctrs');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: again });
    const add = () => expect(store.actions.addDataset(wage1)).resolves.toBe(file);
    const saveAs = () => expect(store.actions.saveProject(true)).resolves.toBeUndefined();
    const [first, second] = slow === 'project:addData' ? [add, saveAs] : [saveAs, add];
    const begun = first();
    await vi.waitFor(() => { expect(slowly).toHaveBeenCalled(); });
    await Promise.all([begun, second()]);
    await expect(store.actions.closeProject()).resolves.toBeUndefined();
    const saved = unzipSync(await readFile(again));
    expect(Object.keys(saved).some((name) => name.includes(file))).toBe(true);
  });

  /** A saved project with a model estimated, and Save As waiting on its dialog; saves: answers the dialog and waits for the file. */
  async function savingAs() {
    const threadId = await ready();
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: path.join(userData, 'first.ctrs') });
    await store.actions.saveProject(false);
    const run = (await store.actions.estimate(threadId, draftOf(spec(['educ'])))).run.id;
    const { promise, resolve } = Promise.withResolvers<{ canceled: boolean; filePath: string }>();
    dialog.showSaveDialog.mockClear();
    dialog.showSaveDialog.mockReturnValueOnce(promise);
    const again = path.join(userData, 'again.ctrs');
    const saved = store.actions.saveProject(true);
    await vi.waitFor(() => { expect(dialog.showSaveDialog).toHaveBeenCalled(); });
    const saves = async () => {
      resolve({ canceled: false, filePath: again });
      await saved;
    };
    return { threadId, run, saves, again };
  }
  const resultsIn = async (file: string) => JSON.parse(new TextDecoder().decode(unzipSync(await readFile(file))['results.json'])) as Record<string, { tests: unknown[] }>;

  it('a model and a test estimated while Save As waits on its dialog are in the new file with their results (5.11)', async () => {
    const { threadId, run, saves, again } = await savingAs();
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const testing = store.actions.runTest(run, { kind: 'reset' });
    await vi.waitFor(() => { expect(engine.of('runTest')).toHaveLength(1); });
    await saves();
    const { run: added } = await estimating;
    await testing;
    await store.actions.closeProject();
    const results = await resultsIn(again);
    expect(Object.keys(results)).toEqual([run, added.id]);
    expect(results[run]?.tests).toHaveLength(1);
  });

  it('data the engine asks for again while Save As waits on its dialog comes from the new project', async () => {
    const { saves } = await savingAs();
    const restored = restore.dataset(file);
    await saves();
    await expect(restored).resolves.toMatchObject({ payload: { name: 'wage1.csv', bytes: Buffer.from(bytes) } });
  });

  it('results recorded after a Save As that failed are kept in the project still open', async () => {
    const { threadId, saves } = await savingAs();
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    const blocked = path.join(userData, '.again.ctrs.tmp');
    await mkdir(blocked);
    await expect(saves()).rejects.toThrow('couldn’t write again.ctrs');
    const { run } = await estimating;
    const copy = path.join(userData, 'working', session().project.id, 'results.json');
    expect(Object.keys(JSON.parse(await readFile(copy, 'utf8')) as object)).toContain(run.id);
  });

  /** Every call that carries a dataset's file, a run's results or log entries fails as main words a full disk. */
  const refusing = (carries: 'bytes' | 'results' | 'entries') => (_channel: Channel, input: unknown) =>
    input instanceof Object && (carries in input || Object.values(input).some((v) => v instanceof Object && carries in v)) ? Promise.reject(new Error('the disk is full')) : Promise.resolve();

  it('a refused row the log can’t take is not in the open project’s log either (5.8)', async () => {
    const threadId = await ready();
    const { log } = session();
    before = (channel) => (channel === 'project:appendLog' ? Promise.reject(new Error('the disk is full')) : Promise.resolve());
    await expect(store.actions.refuseRow(threadId, 'run', spec(['educ']), 'Too few clusters.')).rejects.toThrow('the report won’t name the row it couldn’t add');
    expect(session().log).toEqual(log);
  });

  it.each([
    ['dataset', 'bytes', wage1],
    ['first log entries', 'entries', wage1],
    ['first log entry, of a question alone,', 'entries', null],
  ] as const)('a new project whose %s can’t be written isn’t made, says why, and started again is one project, whole (5.11)', async (_, carries, dataset) => {
    before = refusing(carries);
    await expect(store.actions.start({ question, dataset, groupId: null })).rejects.toThrow('Ceteris couldn’t start the project, so nothing was made. Try again: the disk is full');
    before = () => Promise.resolve();
    expect(store.useSession()).toBeNull();
    expect(store.useRoute()).toEqual({ screen: 'start', groupId: null });
    await expect(window.ceteris.invoke('project:recent')).resolves.toEqual([]);
    await store.actions.start({ question, dataset, groupId: null });
    const { project, log } = session();
    expect((await window.ceteris.invoke('project:recent')).map((r) => r.id)).toEqual([project.id]);
    await store.actions.closeProject();
    await store.actions.restoreProject(project.id);
    expect(session()).toMatchObject({ project, log });
    expect(types(log)).toEqual(dataset ? ['datasetAdded', 'estimandCreated'] : ['estimandCreated']);
  });

  it('a dataset or a model’s results that can’t be written say what wasn’t kept and why, and nothing is recorded (5.11)', async () => {
    const threadId = await ready();
    before = refusing('bytes');
    await expect(store.actions.addDataset({ sample: 'wage1' })).rejects.toThrow('Ceteris couldn’t keep a copy of wage1.csv in the project, so it wasn’t added. Try again: the disk is full');
    before = refusing('results');
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ'])))).rejects.toThrow('Ceteris couldn’t keep this model’s results in the project. Try again: the disk is full');
    expect(session().project).toMatchObject({ datasets: [{ meta: { hash: file } }], runs: [] });
  });

  it('a Save As that is cancelled leaves the project on its file, which its next close writes', async () => {
    await store.actions.start({ question, dataset: null, groupId: null });
    const first = path.join(userData, 'first.ctrs');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: first });
    await store.actions.saveProject(false);
    const { project } = session();
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: '' });
    await expect(store.actions.saveProject(true)).resolves.toBeUndefined();
    expect(session()).toMatchObject({ project: { id: project.id }, path: first });
    await store.actions.renameProject('Wages');
    await expect(store.actions.closeProject()).resolves.toBeUndefined();
    await store.actions.openProject(first);
    expect(session().project.name).toBe('Wages');
  });

  const working = async () => JSON.parse(await readFile(path.join(userData, 'working', session().project.id, 'results.json'), 'utf8')) as Recorded;

  it('refits the estimand’s earlier runs and runs their tests again under it, so no test predates the rule (5.11, rule 10)', async () => {
    const threadId = await ready();
    const { run: first } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.runTest(first.id, { kind: 'reset' });
    engine.observations(200);
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    underRule((await working())[first.id]);
  });

  it('refits the other runs when one refit fails, then reports the failure', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    const { run: second } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await store.actions.runTest(second.id, { kind: 'reset' });
    const onlyEduc = (payload: Record<string, unknown>) => (payload.spec as ModelSpec).regressors.join() === 'educ';
    engine.intercept((type, payload) => isRefit(type, payload) && onlyEduc(payload), () => Promise.reject(new Error('The engine stopped.')));
    engine.observations(200);
    await expect(store.actions.estimate(threadId, draftOf(spec(['exper'])))).rejects.toThrow('The engine stopped.');
    underRule((await working())[second.id]);
    // The model is in the project, so it shows, not the earlier one as it was before the rule.
    expect(store.shownRun(threadId)?.id).toBe(session().project.runs.at(-1)?.id);
  });

  it('the user’s Stop during the refits ends them all, and the model shows, said to be estimated (rule 10, section 8)', async () => {
    const threadId = await ready();
    for (const regressors of [['educ'], ['educ', 'exper']]) await store.actions.estimate(threadId, draftOf(spec(regressors)));
    let refits = 0;
    engine.intercept(isRefit, () => {
      refits += 1;
      return Promise.reject(new EngineError({ kind: 'cancelled', message: 'You stopped this.' }));
    });
    engine.observations(200);
    await expect(store.actions.estimate(threadId, draftOf(spec(['exper'])))).rejects.toThrow('The model is estimated, but not every model of this estimand is fitted again under the small-sample rule yet: each is when it is next shown. You stopped this.');
    expect(refits).toBe(1);
    expect(store.shownRun(threadId)?.id).toBe(session().project.runs.at(-1)?.id);
  });

  it('makes a close wait for the refits, so the saved file holds no test from before the rule', async () => {
    const threadId = await ready();
    const { run: first } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.runTest(first.id, { kind: 'reset' });
    const saved = path.join(userData, 'returns.ctrs');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await store.actions.saveProject(false);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    let refitting = false;
    engine.intercept(isRefit, () => {
      refitting = true;
      return promise;
    });
    engine.observations(200);
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await vi.waitFor(() => {
      expect(refitting).toBe(true);
    });
    const closing = store.actions.closeProject();
    await new Promise((settle) => setTimeout(settle, 20));
    resolve(undefined);
    await Promise.all([estimating, closing]);
    underRule((await resultsIn(saved) as Recorded)[first.id]);
  });

  /** A project saved to a file, with a model of enough rows and a test of it, then too few rows for the next. */
  async function beforeTheRule() {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, draftOf(spec(['educ'])));
    await store.actions.runTest(run.id, { kind: 'reset' });
    const saved = path.join(userData, 'returns.ctrs');
    dialog.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: saved });
    await store.actions.saveProject(false);
    engine.observations(200);
    return { threadId, first: run.id, saved };
  }
  const writesFail = () => {
    before = (channel) => (channel === 'project:write' ? Promise.reject(new Error('the disk is full')) : Promise.resolve());
  };
  const isRun = (channel: Channel, input: unknown) => channel === 'project:appendLog' && (input as { entries: LogEntry[] }).entries.some((e) => e.type === 'run');

  it('an estimate that switches the rule on but can’t be saved shows its model, and the file saved later holds no test from before the rule (5.11, rule 10)', async () => {
    const { threadId, first, saved } = await beforeTheRule();
    store.actions.showRun(threadId, first);
    writesFail();
    const { run, view } = await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(store.shownRun(threadId)?.id).toBe(run.id);
    expect(view.coefs.find((c) => c.term === 'const')).toMatchObject({ hc3: { se: 0.03 } });
    expect(store.useFailure()).toBe('Ceteris couldn’t save the project: the disk is full. Your change is still here, and Ceteris tries again with your next change and when the project closes.');
    before = () => Promise.resolve();
    await store.actions.closeProject();
    const results = (await resultsIn(saved)) as Recorded;
    expect(Object.keys(results)).toEqual([first, run.id]);
    underRule(results[first]);
  });

  it('a close asked for as the estimate that switches the rule on is recorded waits for the refits (5.11, rule 10)', async () => {
    const { threadId, first, saved } = await beforeTheRule();
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const held = vi.fn(() => promise);
    before = (channel, input) => (isRun(channel, input) ? held() : Promise.resolve());
    const estimating = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await vi.waitFor(() => { expect(held).toHaveBeenCalled(); });
    const closing = store.actions.closeProject();
    resolve(undefined);
    await expect(estimating).resolves.toMatchObject({ reopened: false });
    await closing;
    underRule(((await resultsIn(saved)) as Recorded)[first]);
  });

  /** The app crashed, and the next one opens the file. */
  async function crash(saved: string) {
    vi.resetModules();
    store = await import('./index');
    const { handlers } = projectFiles({ userData, window: () => null, version: '0.1.0' });
    vi.stubGlobal('window', { ceteris: { ...main.api, invoke: (channel: Channel, input?: unknown) => (channel in handlers ? call(handlers as never, channel, input) : main.api.invoke(channel, input as never)) } });
    await store.actions.openProject(saved);
  }

  it('a crash before the rule is saved reopens with it from the log, shows every model under it, and saves no test from before it (5.11, rule 10)', async () => {
    const { threadId, first, saved } = await beforeTheRule();
    writesFail();
    engine.intercept(isRefit, () => Promise.reject(new Error('The engine stopped.')));
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).rejects.toThrow('The engine stopped.');
    before = () => Promise.resolve();
    engine.intercept(() => false, () => Promise.resolve());

    await crash(saved);
    expect(threadOf(session().project, threadId).smallSample).toBe(true);
    // Saved at once, with nothing fitted: the stale entry stays out, and the recipe has the rule.
    await store.actions.saveProject(false);
    expect(((await resultsIn(saved)) as Recorded)[first]).toBeUndefined();
    expect((JSON.parse(new TextDecoder().decode(unzipSync(await readFile(saved))['recipe.json'])) as Project).threads[0]?.smallSample).toBe(true);
    expect((await store.actions.runView(first)).coefs.find((c) => c.term === 'const')).toMatchObject({ hc3: { se: 0.03 } });
    await store.actions.closeProject();
    underRule(((await resultsIn(saved)) as Recorded)[first]);
  });

  it.each<[string, Pick<ModelSpec, 'estimator'>]>([
    ['fixed effects', { estimator: { kind: 'fe', unit: 'exper' } }],
    ['random effects', { estimator: { kind: 're', unit: 'exper' } }],
    ['2SLS', { estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] } }],
  ])('a %s model on a declared panel switches the rule on though its save fails, for every model, and for good after a crash (P2.2, P2.3, rule 10)', async (_, by) => {
    const { threadId, first, saved } = await beforeTheRule();
    await store.actions.setPanel(file, { unit: 'exper', time: null });
    writesFail();
    const { run } = await store.actions.estimate(threadId, draftOf({ outcome: 'lwage', regressors: ['educ'], ...by, se: 'cluster', clusterBy: 'exper' }));
    expect(store.shownRun(threadId)?.id).toBe(run.id);
    before = () => Promise.resolve();
    await crash(saved);
    expect(session().project.datasets[0]?.panel).toEqual({ unit: 'exper', time: null });
    expect(threadOf(session().project, threadId).smallSample).toBe(true);
    await store.actions.saveProject(false);
    underRule(((await resultsIn(saved)) as Recorded)[first]);
  });

  it.each<[string, string[], string]>([
    ['outcome', ['lwage'], 'The outcome is no longer a number. Change its type back on Data.'],
    ['variable of interest', ['educ'], 'The variable of interest is no longer a number. Change its type back on Data.'],
    ['outcome and variable of interest', ['lwage', 'educ'], 'The outcome and variable of interest are no longer numbers. Change their types back on Data.'],
  ])('refuses a new estimate once the %s stops being a number on Data, and estimates again once changed back (5.4)', async (_, retyped, reason) => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));

    for (const column of retyped) await store.actions.setColumnType(file, column, { kind: 'categorical' });
    const calls = engine.requests.filter((r) => r.type === 'estimate').length;
    await expect(store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])))).rejects.toThrow(reason);
    expect(engine.requests.filter((r) => r.type === 'estimate')).toHaveLength(calls);
    expect(session().project.runs).toHaveLength(1);

    for (const column of retyped) await store.actions.setColumnType(file, column, { kind: 'numeric' });
    await store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    expect(session().project.runs).toHaveLength(2);
  });

  it('drops an in-flight estimate if the outcome stops being a number on Data before it lands (5.4)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, draftOf(spec(['educ'])));

    const paused = Promise.withResolvers<undefined>();
    const atEngine = Promise.withResolvers<undefined>();
    engine.intercept(
      (type) => type === 'estimate',
      async () => {
        atEngine.resolve(undefined);
        await paused.promise;
      },
    );
    const running = store.actions.estimate(threadId, draftOf(spec(['educ', 'exper'])));
    await atEngine.promise;
    await store.actions.setColumnType(file, 'lwage', { kind: 'categorical' });
    paused.resolve(undefined);
    await expect(running).rejects.toThrow('The outcome is no longer a number. Change its type back on Data. The model wasn’t kept.');
    expect(session().project.runs).toHaveLength(1);
  });
});
