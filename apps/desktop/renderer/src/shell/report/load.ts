// What a report shows, read through the store's run actions: every run as its masked view, with the tests run on it,
// so a run not looked at carries no hidden number into the report or its file (rule 5).
import type { Dataset, LogEntry, Panel, Project, Run, RunView, TestRequest, Thread } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { frameOf, panelNow, panelOf, readAs, threadOf, unitOf, type ReportedResult } from '@ceteris/project';
import { actions, engine } from '../../state';
import { judgedIn, readings, readsIn, type Judged, type Readings, type TestItem } from '../../workflows/regression/shared';
import { askPanel, type PanelAnswer } from '../../workflows/regression/robustness/alternatives';
import { shapeWords } from '../datasets/logic';
import { focusName } from '../history/runs';

export type RunData = { run: Run; number: number; view: RunView; tests: TestItem[] };
/**
 * Its readings are the reported model's; judged: what Robustness judges that model and each of its rows by, by run id
 * (5.8); panel: what the reported model's panel lets Robustness's estimator rows hold (P2.2), or why it can't be read.
 */
export type EstimandData = Readings & {
  thread: Thread;
  runs: RunData[];
  judged: ReadonlyMap<string, Judged>;
  panel: { answer?: PanelAnswer; unread?: string };
};
/** A dataset's declared panel in its columns' names now; shape: its units, periods and balance in words, or why they can't be read. */
export type PanelData = Panel & { shape: string };
/** reported: each locked estimand's result, for the chance line (5.10); panels: the declared ones, by dataset. */
export type ReportData = { project: Project; log: LogEntry[]; version: string; estimands: EstimandData[]; reported: ReportedResult[]; panels: Partial<Record<string, PanelData>> };

/** The Hausman test of a fixed or random effects model whose Check never ran it (P2.2), or the engine's reason it has none. */
async function hausmanOf(project: Project, dataset: Dataset, run: Run): Promise<TestItem[]> {
  if (unitOf(run.spec) === null || run.tests.some((test) => test.kind === 'hausman')) return [];
  const time = panelOf(frameOf(project, dataset, run), run.spec)?.time;
  const request: TestRequest = { kind: 'hausman', ...(time && { time }) };
  try {
    return [{ request, view: await actions.readTest(run.id, request) }];
  } catch (error) {
    if (!(error instanceof EngineError) || !['nothing-to-compare', 'bad-request'].includes(error.failure.kind)) throw error;
    return [{ request, view: { state: 'shown', test: 'hausman', unavailable: error.message } }];
  }
}

async function runData(project: Project, dataset: Dataset, run: Run, number: number): Promise<RunData> {
  const view = await actions.runView(run.id);
  const tests = await Promise.all(run.tests.map(async (request) => ({ request, view: await actions.runTest(run.id, request) })));
  return { run, number, view, tests: [...tests, ...(await hausmanOf(project, dataset, run))] };
}

/** The engine's reason for a panel it can't read, which the report prints; any other failure is the report's own. */
function unreadPanel(error: unknown): string {
  if (error instanceof EngineError && ['bad-request', 'not-a-time'].includes(error.failure.kind)) return error.message;
  throw error;
}

async function panelRows(project: Project, dataset: Dataset, run: Run): Promise<EstimandData['panel']> {
  const key = { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash };
  try {
    return { answer: await askPanel(engine, key, run.spec, panelNow(frameOf(project, dataset, run))) };
  } catch (error) {
    return { unread: unreadPanel(error) };
  }
}

async function panelData(dataset: Dataset): Promise<[string, PanelData][]> {
  const panel = panelNow(dataset);
  if (!panel) return [];
  const { hash } = dataset.meta;
  try {
    const { pipelineHash, recipeHash } = await engine.request('applyPipeline', { ...readAs(dataset.meta), clean: dataset.clean, terms: [] });
    const shape = await engine.request('panelShape', { key: { dataset: hash, pipeline: pipelineHash, recipes: recipeHash }, panel });
    return [[hash, { ...panel, shape: shapeWords(shape) }]];
  } catch (error) {
    return [[hash, { ...panel, shape: unreadPanel(error) }]];
  }
}

async function estimandData(project: Project, thread: Thread): Promise<EstimandData> {
  const own = project.runs.filter((r) => r.threadId === thread.id);
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const runs = dataset ? await Promise.all(own.map((run, i) => runData(project, dataset, run, i + 1))) : [];
  const locked = own.find((r) => r.id === thread.lockedRunId);
  const focus = locked && focusName(project, thread, locked);
  if (!locked || !dataset || !focus) return { thread, runs, helpers: [], refused: [], binary: new Set(), level: (term) => term, judged: new Map(), panel: {} };
  const view = runs.find((r) => r.run.id === locked.id)?.view;
  const rows = new Set([locked.id, ...(thread.robustness[locked.id] ?? []).map((row) => row.runId)]);
  const judged = await Promise.all(
    runs.filter(({ run }) => rows.has(run.id)).map(async (row) => [row.run.id, await judgedIn(project, dataset, row.run, focusName(project, thread, row.run), row.view)] as const),
  );
  return { thread, runs, ...(await readings(project, dataset, locked, focus, view)), judged: new Map(judged.flatMap(([id, by]) => (by ? [[id, by]] : []))), panel: await panelRows(project, dataset, locked) };
}

async function reported(project: Project): Promise<ReportedResult[]> {
  const results = await Promise.all(
    project.threads.map(async (thread): Promise<ReportedResult[]> => {
      const run = project.runs.find((r) => r.id === thread.lockedRunId);
      const focus = run && focusName(project, thread, run);
      const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
      if (!run || !focus || !dataset) return [];
      const view = await actions.runView(run.id);
      const coef = view.coefs.find((c) => c.term === focus);
      if (coef?.state !== 'shown') return [];
      // Read at 0 and at 1, it counts once, by its effect at 0 (5.10).
      const [read] = readsIn(coef, await readings(project, dataset, run, focus, view, ({ term }) => term === focus));
      return [{ threadId: thread.id, outcome: run.spec.outcome, focus, significant: read && 'conclusion' in read.effect ? read.effect.conclusion.significant : null }];
    }),
  );
  return results.flat();
}

/** threadIds: the estimands the report covers, one for an estimand's Report step, all for the project's report. */
export async function loadReport(project: Project, log: LogEntry[], threadIds: string[]): Promise<ReportData> {
  const [estimands, results, info, panels] = await Promise.all([
    Promise.all(threadIds.map((id) => estimandData(project, threadOf(project, id)))),
    reported(project),
    window.ceteris.invoke('app:info'),
    Promise.all(project.datasets.map(panelData)),
  ]);
  return { project, log, version: info.version, estimands, reported: results, panels: Object.fromEntries(panels.flat()) };
}
