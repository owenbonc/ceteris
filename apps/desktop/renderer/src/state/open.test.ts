// @vitest-environment jsdom
// What belongs to one open project: work begun in it lands in it or nowhere (5.11).
import type { AppEvent, Channel, CleanBlock, FrameKey, TermRecipe } from '@ceteris/contracts';
import { EngineError, type Restore } from '@ceteris/engine-bridge';
import { confirmCard, draftOf, threadOf } from '@ceteris/project';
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

/** Called as a screen draws again. */
let drawn: () => void;

// The hooks read the store as a screen would, outside React.
vi.mock('react', async (original) => ({
  ...(await original<typeof import('react')>()),
  useSyncExternalStore: <T>(subscribe: (listener: () => void) => unknown, snapshot: () => T): T => {
    subscribe(() => { drawn(); });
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
  drawn = () => { /* no screen watched */ };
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
      if (channel === 'dataset:pick') return wage1('other.csv').file;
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

const TEST = { kind: 'joint' as const, terms: ['educ', 'exper'] };
const waits = {
  estimate: (threadId: string) => store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'HC3' })),
  lock: (threadId: string, runId: string) => store.actions.lock(threadId, runId, []),
  row: (threadId: string, runId: string) => store.actions.estimateAlternative(threadId, runId, { ...MAIN, se: 'HC0' }, true),
  test: (_: string, runId: string) => store.actions.runTest(runId, TEST),
  rename: () => store.actions.renameColumn(hash, 'tenure', 'years'),
};
const close = () => store.actions.closeProject();

test.each([
  ['estimate', 'closed', close, 'estimate'],
  ['estimate', 'closed', close, 'project:recordResults'],
  ['lock', 'closed', close, 'estimate'],
  ['row', 'closed', close, 'builtFromFocus'],
  ['row', 'closed and opened again', reopen, 'estimate'],
  ['test', 'closed', close, 'runTest'],
  ['test', 'closed', close, 'project:recordResults'],
  ['test', 'closed and opened again', reopen, 'runTest'],
  ['rename', 'closed and opened again', reopen, 'applyPipeline'],
] as const)('a %s whose project was %s says so, whether what it waited on was answered or failed, and changes nothing', async (work, _, leave, step) => {
  for (const settle of ['release', 'fail'] as const) {
    const threadId = await ready(kit);
    const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
    if (work === 'row') await store.actions.lock(threadId, run.id, []);
    // Opened again, the project has no answer kept from before.
    await reopen();
    const waiting = hold(step);
    const done = said(waits[work](threadId, run.id));
    await waiting.reached;
    const [before, logged] = [project(), [...state.log]];
    await leave();
    if (settle === 'fail') waiting.fail(new EngineError({ kind: 'stopped', message: 'The engine stopped.' }));
    else waiting.release();
    expect(await done, settle).toBe(CLOSED);
    expect(state.written, settle).toEqual(before);
    expect(state.log, settle).toEqual(logged);
  }
});

test.each(['release', 'fail'] as const)('a file chooser that answers (%s) once its project has closed and opened again adds nothing, and says so', async (settle) => {
  await ready(kit);
  const { addDatasetFromFile } = await import('../shell/Sidebar');
  const picking = hold('dataset:pick');
  const adding = said(addDatasetFromFile());
  await picking.reached;
  await reopen();
  if (settle === 'fail') picking.fail(new Error('no chooser'));
  else picking.release();
  expect(await adding).toBe(CLOSED);
  expect(store.useFailure()).toBe(CLOSED);
  expect(project().datasets.map((d) => d.meta.hash)).toEqual([hash]);
});

test('a chooser that fails with its project still open is said only where the file was asked for', async () => {
  await ready(kit);
  const { addDatasetFromFile } = await import('../shell/Sidebar');
  const picking = hold('dataset:pick');
  const adding = said(addDatasetFromFile());
  await picking.reached;
  picking.fail(new Error('no chooser'));
  expect(await adding).toBe('no chooser');
  expect(store.useFailure()).toBeNull();
});

test('a model fitted to be shown whose project closed meanwhile says so', async () => {
  const threadId = await ready(kit);
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  await reopen();
  const fitting = hold('estimate');
  const showing = said(store.actions.runView(run.id));
  await fitting.reached;
  await store.actions.closeProject();
  fitting.release();
  expect(await showing).toBe(CLOSED);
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

test('a quit whose close failed says nothing of it over the project opened since', async () => {
  await ready(kit);
  expect(store.useSession()).not.toBeNull();
  state.opens = { project: { ...project(), id: 'other' }, path: '/projects/other.ctrs', log: [], warnings: [], place: null };
  const failing = hold('project:close');
  emit('app:closeRequested');
  await failing.reached;
  const opening = store.actions.openProject('/projects/other.ctrs');
  await new Promise((resolve) => setTimeout(resolve));
  // Queued behind the opening's close, it renames the closed project by its id and holds the queue while the other opens.
  const renaming = hold('project:rename');
  const renamed = store.actions.renameProject('Wages');
  failing.fail(new Error('The disk is full.'));
  await renaming.reached;
  await opening;
  expect(project().id).toBe('other');
  renaming.release();
  await renamed;
  await vi.waitFor(() => {
    expect(sent.filter((s) => s.channel === 'app:quit')).toHaveLength(1);
  });
  expect(store.useFailure()).toBeNull();
});

test('a quit asked for while a project opens stays to say why that project couldn’t close', async () => {
  expect(store.useSession()).toBeNull();
  const creating = hold('project:create');
  const starting = store.actions.start({ question: 'First', dataset: null, groupId: null });
  await creating.reached;
  emit('app:closeRequested');
  const failing = hold('project:close');
  creating.release();
  await starting;
  await failing.reached;
  failing.fail(new Error('The disk is full.'));
  await vi.waitFor(() => {
    expect(store.useFailure() ?? '').toMatch(/^The disk is full\. Quit again to leave it/);
  });
  expect(sent.filter((s) => s.channel === 'app:quit')).toEqual([]);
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

/** An estimand whose page is done, so its steps open, with Check on screen; drew: each run its screens have drawn, in turn. */
async function onCheck() {
  const threadId = await ready(kit);
  await store.actions.setCard(threadId, () => confirmCard(threadOf(project(), threadId)));
  const go = (step: 'model' | 'check') => { store.actions.navigate({ screen: 'estimand', threadId, step }); };
  const drew: (string | null)[] = [];
  drawn = () => {
    const now = store.shownRun(threadId)?.id ?? null;
    if (drew.length === 0 || drew.at(-1) !== now) drew.push(now);
  };
  go('check');
  store.useRoute();
  const estimate = async (regressors: string[], changes: number | null = null) => (await store.actions.estimate(threadId, draftOf({ ...MAIN, regressors }), { changes })).run.id;
  return { threadId, go, drew, estimate, screen: () => [store.useShownRun(threadId)?.id ?? null, store.useReadyRun(threadId)?.id ?? null] };
}
const lockOf = (threadId: string) => threadOf(project(), threadId).lockedRunId;

test('the first run is on screen on Check from the moment the project has it, and the next waits beside it', async () => {
  const { estimate, screen } = await onCheck();
  expect(screen()).toEqual([null, null]);
  for (const regressors of [['educ'], ['educ', 'exper']]) {
    const writing = hold('project:write');
    const estimating = estimate(regressors);
    await writing.reached;
    expect(screen()).toEqual([project().runs[0]?.id, null]);
    writing.release();
    await estimating;
  }
  const [a, b] = project().runs.map((r) => r.id);
  expect(screen()).toEqual([a, b]);
});

test('Check draws one run through runs landing, a lock, one that comes off, a row and an unlock (rule 5)', async () => {
  const { threadId, go, drew, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  expect(screen()).toEqual([a, b]);
  await store.actions.lock(threadId, a, []);
  expect(store.useRoute()).toMatchObject({ step: 'result' });
  go('check');
  expect([lockOf(threadId), screen()]).toEqual([a, [a, b]]);
  const c = await estimate(['educ', 'tenure'], 0);
  expect([lockOf(threadId), screen()]).toEqual([null, [a, c]]);
  await store.actions.lock(threadId, a, []);
  const row = await store.actions.estimateAlternative(threadId, a, { ...MAIN, regressors: ['educ'], se: 'HC0' }, true);
  await store.actions.promote(threadId, a, row?.id ?? '', true);
  await store.actions.promote(threadId, a, b);
  await store.actions.unlock(threadId);
  expect([lockOf(threadId), screen()]).toEqual([null, [a, c]]);
  expect(drew).toEqual([null, a]);
  go('model');
  expect(screen()).toEqual([c, null]);
  expect(drew).toEqual([null, a, c]);
});

test('opened, a project shows the locked run, else the latest that is no robustness row, and neither moves as another is locked elsewhere or lands', async () => {
  const { threadId, go, drew, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  const c = await estimate(['educ', 'tenure']);
  await store.actions.lock(threadId, a, []);
  await store.actions.promote(threadId, a, c);
  store.actions.showRun(threadId, b);
  await reopen();
  expect(screen()).toEqual([a, null]);
  await store.actions.unlock(threadId);
  await reopen();
  expect(screen()).toEqual([b, null]);
  go('check');
  drew.length = 0;
  const d = await estimate(['educ', 'exper', 'tenure']);
  expect(screen()).toEqual([b, d]);
  expect(drew).toEqual([b]);
});

test('a project that lost runs shows the latest it still has, and one that lost them all the first to land since', async () => {
  const { threadId, go, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  await store.actions.lock(threadId, b, []);
  const lost = async (kept: string[]) => {
    const held = project();
    state.opens = { project: { ...held, runs: held.runs.filter((r) => kept.includes(r.id)) }, path: '/projects/wages.ctrs', log: [...state.log], warnings: [], place: null };
    await store.actions.openProject('/projects/wages.ctrs');
    go('check');
  };
  await lost([a]);
  expect([lockOf(threadId), screen()]).toEqual([null, [a, null]]);
  await lost([]);
  expect(screen()).toEqual([null, null]);
  const c = await estimate(['educ']);
  expect(screen()).toEqual([c, null]);
});

test('a lock the log refuses leaves the run on screen, and an unlock it refuses puts the locked one there', async () => {
  const { threadId, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  hold('project:appendLog').fail(new Error('disk full'));
  await expect(store.actions.lock(threadId, a, [])).rejects.toThrow('disk full');
  expect([lockOf(threadId), screen()]).toEqual([null, [a, b]]);
  await store.actions.lock(threadId, a, []);
  store.actions.showRun(threadId, b);
  hold('project:appendLog').fail(new Error('disk full'));
  await expect(store.actions.unlock(threadId)).rejects.toThrow('disk full');
  expect([lockOf(threadId), screen()]).toEqual([a, [a, null]]);
});

test('opened with every run a row of an earlier lock, a project shows the latest', async () => {
  const { threadId, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  for (const [locked, row] of [[a, b], [b, a]] as const) {
    await store.actions.lock(threadId, locked, []);
    await store.actions.promote(threadId, locked, row);
    await store.actions.unlock(threadId);
  }
  await reopen();
  expect(screen()).toEqual([b, null]);
});

test('a lock made while the user shows another run on Check leaves them there, on the run they showed (5.6)', async () => {
  const { threadId, estimate, screen } = await onCheck();
  const a = await estimate(['educ']);
  const b = await estimate(['educ', 'exper']);
  const logging = hold('project:appendLog');
  const locking = store.actions.lock(threadId, a, []);
  await logging.reached;
  store.actions.showRun(threadId, b);
  logging.release();
  await locking;
  expect([lockOf(threadId), screen()]).toEqual([a, [b, null]]);
  expect(store.useRoute()).toMatchObject({ step: 'check' });
});

test('an estimate that ends once another is asked for leaves what that one is doing', async () => {
  const { threadId, estimate } = await onCheck();
  const first = hold('estimate');
  const one = estimate(['educ']);
  await first.reached;
  const second = hold('estimate');
  const two = estimate(['educ', 'exper']);
  await second.reached;
  first.release();
  await one;
  expect(store.useEstimating(threadId)?.spec.regressors).toEqual(['educ', 'exper']);
  second.release();
  await two;
  expect(store.useEstimating(threadId)).toBeNull();
});

test('a test on a model not looked at yet leaves its result hidden, and logs no look (rule 5)', async () => {
  const { threadId } = await onCheck();
  const { run } = await store.actions.estimate(threadId, draftOf(MAIN));
  await store.actions.runTest(run.id, { kind: 'joint', terms: ['exper', 'tenure'] });
  expect(await store.actions.runView(run.id)).toMatchObject({ visibility: 'hidden' });
  expect(state.log.filter((e) => e.type === 'look')).toEqual([]);
});
