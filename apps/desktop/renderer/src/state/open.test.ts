// @vitest-environment jsdom
// What belongs to one open project: work begun in it lands in it or nowhere (5.11).
import type { AppEvent, Channel, CleanBlock, FrameKey, TermRecipe } from '@ceteris/contracts';
import type { Restore } from '@ceteris/engine-bridge';
import { draftOf } from '@ceteris/project';
import { beforeEach, expect, test, vi } from 'vitest';
import { engine, hash, MAIN, ready, setUp, state } from '../workflows/regression/result/fake.test-util';

type Payload = Record<string, unknown>;
const CLOSED = 'The project was closed before this finished, so nothing was changed.';
const other = 'e'.repeat(64);

let store: typeof import('./index');
let restore: Restore;
let sent: { channel: Channel; input: Payload }[];
let emit: (event: AppEvent) => void;
/** What the next engine request or main call of a type waits for. */
const gates = new Map<string, Promise<void>>();

/** Holds the next request or call of this type; reached: once it is asked. */
function hold(type: string) {
  const gate = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  gates.set(type, Object.assign(gate.promise, { reached }));
  return { reached: reached.promise, release: () => { gate.resolve(undefined); }, fail: gate.reject };
}
async function held(type: string) {
  const gate = gates.get(type) as (Promise<undefined> & { reached: { resolve(value: undefined): void } }) | undefined;
  gates.delete(type);
  gate?.reached.resolve(undefined);
  await gate;
}

function answer(type: string, payload: Payload): unknown {
  if (type === 'compareRows') return { share: 0.5 };
  const said = engine(type, payload);
  return type === 'loadDataset' && payload.name === 'other.csv' ? { ...(said as object), name: 'other.csv', hash: other } : said;
}

// The hooks read the store as a screen would, outside React.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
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
      ({ restore } = options);
      const request = async (type: string, payload: Payload) => {
        await held(type);
        return answer(type, payload);
      };
      return new bridge.Bridge({ ...options, engine: { request, cancel: () => undefined } as never });
    },
  };
});

let kit: Awaited<ReturnType<typeof setUp>>;
beforeEach(async () => {
  gates.clear();
  sent = [];
  kit = await setUp();
  ({ store } = kit);
  const main = window.ceteris as unknown as { invoke(channel: Channel, input?: unknown): Promise<unknown> };
  const listeners = new Map<AppEvent, () => void>();
  emit = (event) => listeners.get(event)?.();
  vi.stubGlobal('ceteris', {
    ...main,
    on: (event: AppEvent, listener: () => void) => {
      listeners.set(event, listener);
      return () => listeners.delete(event);
    },
    async invoke(channel: Channel, input: Payload) {
      sent.push({ channel, input });
      await held(channel);
      if (channel === 'project:save') return { path: '/projects/as.ctrs', projectId: `${input.projectId as string}-as` };
      return main.invoke(channel, input);
    },
  });
});

const wage1 = (name = 'wage1.csv') => ({ file: { name, format: 'csv' as const, bytes: new Uint8Array([1]) } });
const asked = (type: string) => state.asked.filter((r) => r.type === type).map((r) => r.payload);
const said = (work: Promise<unknown>) => work.then(() => 'went through', (error: unknown) => (error as Error).message);
const project = () => {
  const session = store.useSession();
  if (!session) throw new Error('none open');
  return session.project;
};

test('a dataset still being read when another project that holds the same file opens moves nothing there', async () => {
  await store.actions.start({ question: 'First', dataset: null, groupId: null });
  const reading = hold('loadDataset');
  const adding = store.actions.addDataset(wage1());
  await reading.reached;
  await store.actions.start({ question: 'Second', dataset: wage1(), groupId: null });
  const route = { screen: 'estimand' as const, threadId: project().threads[0]?.id ?? '', step: 'estimand' as const };
  store.actions.navigate(route);
  reading.release();
  expect(await adding).toBeNull();
  expect(store.useRoute()).toEqual(route);
});

test('a dataset whose rows were still compared when its project closed is dropped at once, not in the next project’s turn', async () => {
  await ready(kit);
  const comparing = hold('compareRows');
  const adding = store.actions.addDataset(wage1('other.csv'));
  await comparing.reached;
  await store.actions.closeProject();
  const creating = hold('project:create');
  const starting = store.actions.start({ question: 'Second', dataset: null, groupId: null });
  await creating.reached;
  comparing.release();
  expect(await Promise.race([adding, new Promise((resolve) => setTimeout(resolve, 50, 'still waiting'))])).toBeNull();
  creating.release();
  await starting;
  expect(project().datasets).toEqual([]);
});

test.each([
  ['applyPipeline', 1],
  ['panelShape', 2],
])('a fixed effects model whose project closed before the engine answered its %s says so and asks the engine nothing more', async (type, shapes) => {
  const threadId = await ready(kit);
  await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
  const waiting = hold(type);
  const estimating = said(store.actions.estimate(threadId, draftOf({ ...MAIN, estimator: { kind: 'fe', unit: 'nr' }, se: 'cluster', clusterBy: 'nr' })));
  await waiting.reached;
  await store.actions.closeProject();
  waiting.release();
  expect(await estimating).toBe(CLOSED);
  // One of them is the panel's own, as it was declared.
  expect(asked('panelShape')).toHaveLength(shapes);
  expect(asked('estimate')).toEqual([]);
});

test('a lock whose project closed before the engine said what it hides says so, and logs no look', async () => {
  const threadId = await ready(kit);
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  state.opens = { project: project(), path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };
  await store.actions.openProject('/projects/wages.ctrs');
  const hiding = hold('builtFromFocus');
  const locking = said(store.actions.lock(threadId, run.id, []));
  await hiding.reached;
  await store.actions.closeProject();
  hiding.release();
  expect(await locking).toBe(CLOSED);
  expect(state.log.filter((e) => e.type === 'look' || e.type === 'lock')).toEqual([]);
});

test('a row refused as its project closed is said until the same row is recorded in it again', async () => {
  const threadId = await ready(kit);
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  await store.actions.lock(threadId, run.id, []);
  state.opens = { project: project(), path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };
  const refuse = () => store.actions.refuseRow(threadId, run.id, { ...MAIN, se: 'HC3' }, 'Too few rows.');
  const closing = store.actions.closeProject();
  await refuse().catch(store.actions.fail);
  await closing;
  expect(store.useFailure()).toBe(CLOSED);
  await store.actions.openProject('/projects/wages.ctrs');
  expect(store.useFailure()).toBe(CLOSED);
  await refuse();
  expect(store.useFailure()).toBeNull();
});

/** The project as it stands, opened from its file. */
async function reopen() {
  state.opens = { project: project(), path: '/projects/wages.ctrs', log: [...state.log], warnings: [], place: null };
  await store.actions.openProject('/projects/wages.ctrs');
}

const FE = { ...MAIN, estimator: { kind: 'fe' as const, unit: 'nr' }, se: 'cluster' as const, clusterBy: 'nr' };

test.each([0, 1])('a fixed effects row whose project closed and opened again before the engine answered its panelShape, finding %i repeats, says so and is no part of the project', async (repeats) => {
  const threadId = await ready(kit);
  await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  await store.actions.lock(threadId, run.id, []);
  state.repeats = repeats;
  const waiting = hold('panelShape');
  const adding = said(store.actions.estimateAlternative(threadId, run.id, FE, true));
  await waiting.reached;
  const [before, logged, fits] = [project(), [...state.log], asked('estimate').length];
  await reopen();
  waiting.release();
  expect(await adding).toBe(CLOSED);
  expect(state.log).toEqual(logged);
  expect(project().runs).toEqual(before.runs);
  expect(asked('estimate')).toHaveLength(fits);
});

test('a row whose project closed as its fit ended says so', async () => {
  const threadId = await ready(kit);
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  await store.actions.lock(threadId, run.id, []);
  await reopen();
  const hiding = hold('builtFromFocus');
  const adding = said(store.actions.estimateAlternative(threadId, run.id, { ...MAIN, se: 'HC0' }, true));
  await hiding.reached;
  await store.actions.closeProject();
  hiding.release();
  expect(await adding).toBe(CLOSED);
});

const TEST = { kind: 'joint' as const, terms: ['educ', 'exper'] };

test.each([
  ['closed before the engine answered', 'runTest', () => store.actions.closeProject()],
  ['closed and opened again before the engine answered', 'runTest', reopen],
  ['closed as its answer was kept', 'project:recordResults', () => store.actions.closeProject()],
])('a test whose project was %s says so and is no part of the project', async (_, step, leave) => {
  const threadId = await ready(kit);
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  const testing = hold(step);
  const answering = said(store.actions.runTest(run.id, TEST));
  await testing.reached;
  await leave();
  testing.release();
  expect(await answering).toBe(CLOSED);
  expect(state.written?.runs.map((r) => r.tests)).toEqual([[]]);
});

test('the warning about answers saved under a name alone isolates a right-to-left name', async () => {
  const threadId = await ready(kit);
  await store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: 'منطقة' } }));
  state.opens = { project: project(), path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };
  await store.actions.openProject('/projects/wages.ctrs');
  expect(store.useSession()?.warnings).toEqual([expect.stringContaining('the grouping column (\u2068منطقة\u2069).')]);
});

test('a change asked for with no project open says so, and one asked for as the next is made stays out of it', async () => {
  expect(await said(store.actions.noteRun('run', 'a note'))).toBe('No project is open.');
  const creating = hold('project:create');
  const starting = store.actions.start({ question: 'First', dataset: null, groupId: null });
  await creating.reached;
  const noting = said(store.actions.noteRun('run', 'a note'));
  creating.release();
  await starting;
  expect(await noting).toBe(CLOSED);
});

test('a replication package asked for as its project closes says that none was saved', async () => {
  await ready(kit);
  const closing = store.actions.closeProject();
  expect(await said(store.actions.exportPackage(() => Promise.resolve('<html></html>')))).toBe('The project this package was asked of is no longer open, so no replication package was saved.');
  await closing;
});

test('a rename queued behind a Save As and a close renames the project the Save As made', async () => {
  await ready(kit);
  const { id } = project();
  await Promise.all([store.actions.saveProject(true), store.actions.closeProject(), store.actions.renameProject('Wages')]);
  expect(sent.filter((s) => s.channel === 'project:rename').map((s) => s.input)).toEqual([{ projectId: `${id}-as`, name: 'Wages' }]);
});

test('a quit whose close failed quits once a close asked for behind it has closed the project', async () => {
  await ready(kit);
  // The first hook read listens for the quit.
  expect(store.useSession()).not.toBeNull();
  const failing = hold('project:close');
  emit('app:closeRequested');
  await failing.reached;
  const closing = store.actions.closeProject();
  failing.fail(new Error('The disk is full.'));
  await closing;
  await vi.waitFor(() => {
    expect(sent.filter((s) => s.channel === 'app:quit')).toHaveLength(1);
  });
  expect(store.useFailure()).toBeNull();
});

test('each change that builds a frame asks for it on the recipes the project will hold, and the frame can be built again', async () => {
  await ready(kit);
  const terms: TermRecipe[] = [{ id: 'sq', name: 'tenuresq', kind: 'power', inputs: ['tenure'], params: { power: 2 } }];
  await store.actions.changeTerms(hash, () => terms);
  const mark: CleanBlock = { id: 'm', enabled: true, kind: 'markMissing', params: { columns: ['female'], values: ['NA'] } };
  const before = asked('applyPipeline').length;
  const cleaned = await store.actions.changeClean(hash, () => [mark]);
  const { reading } = project().datasets[0]?.meta ?? {};
  const read = { dataset: hash, firstRow: reading?.firstRow, csv: reading?.csv };
  expect(asked('applyPipeline').slice(before)).toEqual([{ ...read, clean: [mark], terms }, { ...read, clean: [], terms: [] }]);
  expect(Object.keys(cleaned).sort()).toEqual(['effects', 'meta', 'pipelineHash', 'recipeHash', 'warnings']);

  await store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
  expect(asked('applyPipeline').at(-1)).toEqual({ ...read, clean: [mark], terms });
  const key: FrameKey = { dataset: hash, pipeline: cleaned.pipelineHash, recipes: cleaned.recipeHash };
  expect(asked('panelShape').at(-1)).toEqual({ key, panel: { unit: 'nr', time: 'year' } });
  await expect(restore.pipeline(key)).resolves.toEqual({ firstRow: read.firstRow, csv: read.csv, clean: [mark], terms });

  await store.actions.renameColumn(hash, 'tenure', 'years');
  const { clean, terms: followed } = project().datasets[0] ?? {};
  expect(followed).toEqual([{ ...terms[0], inputs: ['years'] }]);
  expect(asked('applyPipeline').at(-1)).toEqual({ ...read, clean, terms: followed });
});
