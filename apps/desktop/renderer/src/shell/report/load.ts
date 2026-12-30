// What a report shows, read through the store's run actions: every run as its masked view, with the tests run on it,
// so a run not looked at carries no hidden number into the report or its file (rule 5).
import type { Dataset, LogEntry, Panel, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { frameOf, panelNow, reportsHausman, threadOf, type ReportedResult } from '@ceteris/project';
import { actions, engine } from '../../state';
import { judgedIn, readings, readsIn, unread, type Judged, type Readings, type TestItem } from '../../workflows/regression/shared';
import { askPanel, type PanelAnswer } from '../../workflows/regression/robustness/alternatives';
import { shapeWords } from '../datasets/logic';
import { focusName } from '../history/runs';
import { blocksOf, type RunBlock } from './blocks';

/** failed: why the engine gave no answer for its numbers, or with a view for a test on it, which the report has in their place (5.10). */
export type RunData = { run: Run; number: number; tests: TestItem[] } & ({ view: RunView; failed?: string } | { view?: undefined; failed: string });
/**
 * Its readings are the reported model's; judged: what Robustness judges that model and each of its rows by (5.8), and
 * the same of each run in a block (5.10), by run id; panel: what the reported model's panel lets Robustness's estimator
 * rows hold (P2.2), or why it can't be read.
 */
export type EstimandData = Readings & {
  thread: Thread;
  runs: RunData[];
  blocks: (RunBlock | RunData)[];
  judged: ReadonlyMap<string, Judged>;
  panel: { answer?: PanelAnswer; unread?: string };
};
/** A dataset's declared panel in its columns' names now; shape: its units, periods and balance in words, or why they can't be read. */
export type PanelData = Panel & { shape: string };
/** reported: each locked estimand's result, for the chance line (5.10); panels: the declared ones, by dataset. */
export type ReportData = { project: Project; log: LogEntry[]; version: string; estimands: EstimandData[]; reported: ReportedResult[]; panels: Partial<Record<string, PanelData>> };

/** The Hausman test of a fixed or random effects model whose Check never ran it (P2.2), or the engine's reason it has none. */
async function printedHausman(run: Run): Promise<TestItem[]> {
  const request = reportsHausman(run);
  if (!request) return [];
  try {
    return [{ request, view: await actions.readTest(run.id, request) }];
  } catch (error) {
    if (!(error instanceof EngineError) || !['nothing-to-compare', 'bad-request'].includes(error.failure.kind)) throw error;
    return [{ request, view: { state: 'shown', test: 'hausman', unavailable: error.message } }];
  }
}

/** Why the engine gave no answer; anything else is thrown on, and so is the user's Stop, which ends the report. */
function reasonOf(error: unknown): string {
  if (!(error instanceof EngineError) || error.failure.kind === 'cancelled') throw error;
  return error.message;
}

async function runData(run: Run, number: number, reported: boolean): Promise<RunData> {
  const tests: TestItem[] = [];
  let view: RunView;
  try {
    view = await actions.runView(run.id);
  } catch (error) {
    if (reported) throw error;
    return { run, number, tests, failed: reasonOf(error) };
  }
  let failed: string | null = null;
  const asks = [...run.tests.map((request) => async () => [{ request, view: await actions.runTest(run.id, request) }]), () => printedHausman(run)];
  for (const ask of asks) {
    try {
      tests.push(...(await ask()));
    } catch (error) {
      if (reported) throw error;
      failed ??= reasonOf(error);
    }
  }
  return { run, number, view, tests, ...(failed !== null && { failed }) };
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
    const { key } = await engine.frame({ ...dataset, terms: [] });
    const shape = await engine.request('panelShape', { key, panel });
    return [[hash, { ...panel, shape: shapeWords(shape) }]];
  } catch (error) {
    return [[hash, { ...panel, shape: unreadPanel(error) }]];
  }
}

// An estimand's runs are asked for one at a time, since one that stops the engine fails every request that waits (section 8).
async function estimandData(project: Project, thread: Thread): Promise<EstimandData> {
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const runs: RunData[] = [];
  const judged = new Map<string, Judged>();
  const unlocked = { thread, runs, helpers: [], refused: [], binary: new Set<string>(), level: (term: string) => term, judged, blocks: [], panel: {} };
  if (!dataset) return unlocked;
  for (const run of project.runs.filter((r) => r.threadId === thread.id)) runs.push(await runData(run, runs.length + 1, run.id === thread.lockedRunId));
  const main = runs.find(({ run }) => run.id === thread.lockedRunId);
  const focus = main && focusName(project, thread, main.run);
  const read = main && focus && (await readings(project, dataset, main.run, focus, main.view));
  const blocks = blocksOf(project, runs);
  const inBlocks = blocks.flatMap((item) => ('runs' in item ? item.runs.map(({ run }) => run.id) : []));
  const rows = new Set([...(main ? [main.run.id, ...(thread.robustness[main.run.id] ?? []).map((row) => row.runId)] : []), ...inBlocks]);
  for (const { run, view, failed } of runs.filter((r) => rows.has(r.run.id))) {
    const by = view ? await judgedIn(project, dataset, run, focusName(project, thread, run), view).catch((error: unknown) => unread(run, reasonOf(error))) : unread(run, failed);
    if (by) judged.set(run.id, by);
  }
  return read ? { ...unlocked, ...read, blocks, panel: await panelRows(project, dataset, main.run) } : { ...unlocked, blocks };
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
  const estimands: EstimandData[] = [];
  for (const id of threadIds) estimands.push(await estimandData(project, threadOf(project, id)));
  const panels: [string, PanelData][] = [];
  for (const dataset of project.datasets) panels.push(...(await panelData(dataset)));
  const { version } = await window.ceteris.invoke('app:info');
  return { project, log, version, estimands, reported: await reported(project), panels: Object.fromEntries(panels) };
}
