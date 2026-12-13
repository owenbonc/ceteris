import { channels, type CeterisApi, type Channel, type LogEntry, type ModelSpec, type OpenedProject, type Project } from '@ceteris/contracts';
import type { Bridge, Restore } from '@ceteris/engine-bridge';
import { modelLabel } from '@ceteris/project';
import { beforeEach, describe, expect, it, vi } from 'vitest';

type BridgeOptions = ConstructorParameters<typeof Bridge>[0];

const file = 'a'.repeat(64);
const sample = 'e'.repeat(64);
const bytes = new TextEncoder().encode('wage,lwage,educ,exper\n3.10,1.131,11,2\n');
const columns = ['lwage', 'educ', 'exper'].map((name) => ({ name, kind: 'numeric' as const }));

/** The engine's far side: answers by request type, and keeps every request it got. */
function fakeEngine() {
  const requests: { type: string; payload: Record<string, unknown> }[] = [];
  let n = 526;
  const request = (type: string, payload: Record<string, unknown>): unknown => {
    requests.push({ type, payload });
    switch (type) {
      case 'init':
        return { versions: { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' }, loadMs: 1 };
      case 'loadDataset':
        return { name: payload.name, format: payload.format, rows: 1, hash: file, columns };
      case 'loadSample':
        return { meta: { name: 'WAGE1', format: 'sample', rows: 1, hash: sample, columns }, bytes };
      case 'compareRows':
        return { share: 0.94 };
      case 'applyPipeline':
        return { meta: { name: 'wage1.csv', format: 'csv', rows: 1, hash: payload.dataset, columns }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), warnings: [] };
      case 'estimate': {
        const spec = payload.spec as ModelSpec;
        const coefs = ['const', ...spec.regressors].map((term, i) => ({ term, estimate: 1000 + i, se: 0.01, classicalSe: 0.02, t: 1000, p: 1000, ci: [1000, 1001] }));
        return { n, df: n - coefs.length, rowsLost: {}, coefs, r2: 1000, adjR2: 1000, f: { stat: 1000, p: 1000, robust: true }, seType: spec.se, mde: payload.smallSample ? 0.03 : 0.02 };
      }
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
    engine: {
      request: (type: string, payload: Record<string, unknown>) => Promise.resolve().then(() => request(type, payload)),
      cancel: () => undefined,
    } as unknown as BridgeOptions['engine'],
  };
}

type Copy = { project: Project; log: LogEntry[]; data: Map<string, Uint8Array>; results: Record<string, unknown>; path: string | null };

/** The preload's API over an in-memory main: every input and answer parsed with the channel's own schemas. */
function fakeMain() {
  const copies = new Map<string, Copy>();
  const files = new Map<string, Copy>();
  const sent: { channel: Channel; input: unknown }[] = [];
  let held: { channel: Channel; when: (input: Record<string, unknown>) => boolean; until: Promise<undefined> } | undefined;
  const copy = (projectId: string) => {
    const found = copies.get(projectId);
    if (!found) throw new Error(`no working copy ${projectId}`);
    return found;
  };
  const answer = (channel: Channel, input: Record<string, unknown>): unknown => {
    switch (channel) {
      case 'settings:get':
        return { explanations: 'concise', tipsDone: [] };
      case 'project:recent':
      case 'groups:list':
      case 'project:recoverable':
        return [];
      case 'project:create': {
        const project = input.project as Project;
        copies.set(project.id, { project, log: [], data: new Map(), results: {}, path: null });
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
        copy((input.project as Project).id).project = input.project as Project;
        return undefined;
      case 'project:save':
      case 'project:close': {
        const saved = copy(input.projectId as string);
        saved.path ??= `/projects/${saved.project.name}.ctrs`;
        files.set(saved.path, structuredClone({ ...saved, analysis: input.analysis }));
        if (channel === 'project:close') copies.delete(saved.project.id);
        return channel === 'project:close' ? 'closed' : { path: saved.path };
      }
      case 'project:open': {
        const saved = files.get(input.path as string);
        if (!saved) return null;
        copies.set(saved.project.id, structuredClone(saved));
        return { project: saved.project, path: saved.path, log: saved.log, warnings: [] } satisfies OpenedProject;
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
    on: () => () => undefined,
  } as unknown as CeterisApi;
  return {
    api,
    copies,
    files,
    sent: (channel: Channel) => sent.filter((s) => s.channel === channel).map((s) => s.input),
    /** Holds the answers to matching calls until the returned function is called. */
    hold(channel: Channel, when: (input: Record<string, unknown>) => boolean) {
      const { promise, resolve } = Promise.withResolvers<undefined>();
      held = { channel, when, until: promise };
      return () => {
        held = undefined;
        resolve(undefined);
      };
    },
  };
}

let engine: ReturnType<typeof fakeEngine>;
let main: ReturnType<typeof fakeMain>;
let restore: Restore;
let store: typeof import('./index');

// The hooks read the store as a screen would, outside React.
vi.mock('react', () => ({
  useSyncExternalStore: <T>(subscribe: (listener: () => void) => unknown, snapshot: () => T): T => {
    subscribe(() => undefined);
    return snapshot();
  },
}));

vi.mock('@ceteris/engine-bridge', async (original) => {
  const bridge = await original<typeof import('@ceteris/engine-bridge')>();
  return {
    ...bridge,
    createBridge: (options: Parameters<typeof bridge.createBridge>[0]) => {
      restore = options.restore;
      return new bridge.Bridge({ ...options, engine: engine.engine });
    },
  };
});

beforeEach(async () => {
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
  return threadId;
}
const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, se: 'HC1' });
const types = (log: LogEntry[]) => log.map((e) => e.type);

describe('starting a project', () => {
  it('lands a dataset and a question on the Data step, the question started as the first estimand (4.1)', async () => {
    await store.actions.start({ question, dataset: wage1, groupId: 'g1' });
    const { project, log } = session();
    expect(main.sent('project:create')).toEqual([{ project: expect.objectContaining({ track: 'data-first', name: question }) as unknown, groupId: 'g1' }]);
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

  it('compares a second dataset’s rows with the project’s others, and keeps the same file once', async () => {
    await store.actions.start({ question: '', dataset: { sample: 'wage1' }, groupId: null });
    expect(session().project.name).toBe('WAGE1');
    await store.actions.addDataset(wage1);
    await store.actions.addDataset(wage1);
    expect(engine.of('compareRows')).toEqual([{ a: file, b: sample }]);
    expect(session().project.datasets.map((d) => d.overlap)).toEqual([[], [{ with: sample, share: 0.94 }]]);
  });
});

describe('runs', () => {
  it('records a new model as a run, and reopens it for the same spec with no new run and no new entry (5.10)', async () => {
    const threadId = await ready();
    const { run, view } = await store.actions.estimate(threadId, spec(['educ', 'exper']));
    expect(view).toMatchObject({ runId: run.id, visibility: 'hidden', fit: { state: 'hidden' } });
    expect(types(session().log).at(-1)).toBe('run');
    const before = session().log.length;
    const again = await store.actions.estimate(threadId, spec(['exper', 'educ']));
    expect(again.run).toEqual(run);
    expect(session().log).toHaveLength(before);
    expect(session().project.runs).toHaveLength(1);
    expect(main.copies.get(session().project.id)?.results).toHaveProperty(run.id);
  });

  it('turns on the HC3 rule once a run has under 250 observations, and refits under it (rule 10)', async () => {
    const threadId = await ready();
    engine.observations(200);
    const { view } = await store.actions.estimate(threadId, spec(['educ']));
    expect(session().project.threads[0]?.smallSample).toBe(true);
    expect(engine.of('estimate').map((p) => p.smallSample)).toEqual([false, true]);
    expect(view.mde).toBe(0.03);
  });

  it('starts a new estimand when the variable of interest changes after the first estimate (5.4)', async () => {
    const threadId = await ready();
    await store.actions.estimate(threadId, spec(['educ']));
    const { estimand } = session().project.threads[0] ?? {};
    if (!estimand) throw new Error('no estimand');
    await store.actions.editEstimand(threadId, { ...estimand, focus: { column: 'exper' } });
    const [first, second] = session().project.threads;
    expect(first?.estimand.focus).toEqual({ column: 'educ' });
    expect(second?.estimand).toMatchObject({ focus: { column: 'exper' }, expected: null });
    expect(store.useRoute()).toEqual({ screen: 'estimand', threadId: second?.id, step: 'estimand' });
    await expect(store.actions.editEstimand(threadId, { ...estimand, expected: { sign: '-', at: estimand.expected?.at ?? '' } })).rejects.toThrow('fixed');
  });
});

describe('locking', () => {
  it('logs the lock, then the look, and shows the result only once the look is on disk (rule 5)', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, spec(['educ', 'exper']));
    const isLook = (input: Record<string, unknown>) => (input.entries as LogEntry[]).some((e) => e.type === 'look');
    const release = main.hold('project:appendLog', isLook);
    let shown = false;
    const locked = store.actions.lock(threadId, run.id, ['mlr4']).then((view) => {
      shown = true;
      return view;
    });
    await vi.waitFor(() => {
      expect(main.sent('project:appendLog').some((input) => isLook(input as Record<string, unknown>))).toBe(true);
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
    expect(session().project.runs[0]?.lookedAt).toEqual(expect.any(String) as unknown);
    expect(modelLabel(session().log, threadId)).toEqual({ kind: 'pre-specified' });
  });
});

describe('saving and reopening', () => {
  it('saves with the script the engine gives, or a note when it can’t, and reopens every run, looked-at runs still shown', async () => {
    const threadId = await ready();
    const { run } = await store.actions.estimate(threadId, spec(['educ', 'exper']));
    await store.actions.lock(threadId, run.id, []);
    await store.actions.saveProject(false);
    expect(main.sent('project:save')).toMatchObject([{ as: false, analysis: expect.stringContaining('# Ceteris couldn') as unknown }]);
    const { project, log, path } = session();
    expect(path).toBe(`/projects/${question}.ctrs`);

    await store.actions.closeProject();
    expect(store.useSession()).toBeNull();
    await store.actions.openProject(path);
    expect(session()).toMatchObject({ project, log, path });
    const fits = engine.of('estimate').length;
    expect(await store.actions.runView(run.id)).toMatchObject({ visibility: 'revealed' });
    expect(engine.of('estimate')).toHaveLength(fits + 1);
  });

  it('re-sends a dataset the engine lost from the project’s own bytes, a sample as the CSV it was', async () => {
    await store.actions.start({ question, dataset: { sample: 'wage1' }, groupId: null });
    expect(await restore.dataset(sample)).toEqual({ type: 'loadDataset', payload: { name: 'WAGE1', format: 'csv', bytes } });
    const { project } = session();
    expect(await restore.pipeline({ dataset: sample, pipeline: 'b'.repeat(64), recipes: 'c'.repeat(64) })).toEqual({
      clean: project.datasets[0]?.clean,
      terms: project.datasets[0]?.terms,
    });
  });
});
