// What a report shows, read through the store's run actions: every run as its masked view, with the tests run on it,
// so a run not looked at carries no hidden number into the report or its file (rule 5).
import type { LogEntry, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { threadOf, type ReportedResult } from '@ceteris/project';
import { actions } from '../../state';
import { judgedIn, readings, readsIn, type Judged, type Readings, type TestItem } from '../../workflows/regression/shared';
import { focusName } from '../history/runs';

export type RunData = { run: Run; number: number; view: RunView; tests: TestItem[] };
/** Its readings are the reported model's; judged: what Robustness judges that model and each of its rows by, by run id (5.8). */
export type EstimandData = Readings & { thread: Thread; runs: RunData[]; judged: ReadonlyMap<string, Judged> };
/** reported: each locked estimand's result, for the chance line (5.10). */
export type ReportData = { project: Project; log: LogEntry[]; version: string; estimands: EstimandData[]; reported: ReportedResult[] };

async function runData(run: Run, number: number): Promise<RunData> {
  const view = await actions.runView(run.id);
  const tests = await Promise.all(run.tests.map(async (request) => ({ request, view: await actions.runTest(run.id, request) })));
  return { run, number, view, tests };
}

async function estimandData(project: Project, thread: Thread): Promise<EstimandData> {
  const own = project.runs.filter((r) => r.threadId === thread.id);
  const runs = await Promise.all(own.map((run, i) => runData(run, i + 1)));
  const locked = own.find((r) => r.id === thread.lockedRunId);
  const dataset = project.datasets.find((d) => d.meta.hash === thread.dataset);
  const focus = locked && focusName(project, thread, locked);
  if (!locked || !dataset || !focus) return { thread, runs, helpers: [], refused: [], binary: new Set(), level: (term) => term, judged: new Map() };
  const view = runs.find((r) => r.run.id === locked.id)?.view;
  const rows = new Set([locked.id, ...(thread.robustness[locked.id] ?? []).map((row) => row.runId)]);
  const judged = await Promise.all(
    runs.filter(({ run }) => rows.has(run.id)).map(async (row) => [row.run.id, await judgedIn(project, dataset, row.run, focusName(project, thread, row.run), row.view)] as const),
  );
  return { thread, runs, ...(await readings(project, dataset, locked, focus, view)), judged: new Map(judged.flatMap(([id, by]) => (by ? [[id, by]] : []))) };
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
  const [estimands, results, info] = await Promise.all([
    Promise.all(threadIds.map((id) => estimandData(project, threadOf(project, id)))),
    reported(project),
    window.ceteris.invoke('app:info'),
  ]);
  return { project, log, version: info.version, estimands, reported: results };
}
