// What a report shows, read through the store's run actions: every run as its masked view, with the tests run on it,
// so a run not looked at carries no hidden number into the report or its file (rule 5).
import type { LogEntry, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { threadOf, type ReportedResult } from '@ceteris/project';
import { actions } from '../../state';
import { judgedIn, readings, readsIn, unread, type Judged, type Readings, type TestItem } from '../../workflows/regression/shared';
import { focusName } from '../history/runs';

/** failed: why the engine gave no answer for its numbers, or with a view for a test on it, which the report has in their place (5.10). */
export type RunData = { run: Run; number: number; tests: TestItem[] } & ({ view: RunView; failed?: string } | { view?: undefined; failed: string });
/** Its readings are the reported model's; judged: what Robustness judges that model and each of its rows by, by run id (5.8). */
export type EstimandData = Readings & { thread: Thread; runs: RunData[]; judged: ReadonlyMap<string, Judged> };
/** reported: each locked estimand's result, for the chance line (5.10). */
export type ReportData = { project: Project; log: LogEntry[]; version: string; estimands: EstimandData[]; reported: ReportedResult[] };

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
  for (const request of run.tests) {
    try {
      tests.push({ request, view: await actions.runTest(run.id, request) });
    } catch (error) {
      if (reported) throw error;
      failed ??= reasonOf(error);
    }
  }
  return { run, number, view, tests, ...(failed !== null && { failed }) };
}

// An estimand's runs are asked for one at a time, since one that stops the engine fails every request that waits (section 8).
async function estimandData(project: Project, thread: Thread): Promise<EstimandData> {
  const runs: RunData[] = [];
  for (const run of project.runs.filter((r) => r.threadId === thread.id)) runs.push(await runData(run, runs.length + 1, run.id === thread.lockedRunId));
  const main = runs.find(({ run }) => run.id === thread.lockedRunId);
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const focus = main && focusName(project, thread, main.run);
  if (!main || !dataset || !focus) return { thread, runs, helpers: [], refused: [], binary: new Set(), level: (term) => term, judged: new Map() };
  const read = await readings(project, dataset, main.run, focus, main.view);
  const rows = new Set([main.run.id, ...(thread.robustness[main.run.id] ?? []).map((row) => row.runId)]);
  const judged = new Map<string, Judged>();
  for (const { run, view, failed } of runs.filter((r) => rows.has(r.run.id))) {
    const by = view ? await judgedIn(project, dataset, run, focusName(project, thread, run), view).catch((error: unknown) => unread(run, reasonOf(error))) : unread(run, failed);
    if (by) judged.set(run.id, by);
  }
  return { thread, runs, ...read, judged };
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
  const { version } = await window.ceteris.invoke('app:info');
  return { project, log, version, estimands, reported: await reported(project) };
}
