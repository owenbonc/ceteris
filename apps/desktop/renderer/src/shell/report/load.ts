// What a report shows, read through the store's run actions: every run as its masked view, with the tests run on it,
// so a run not looked at carries no hidden number into the report or its file (rule 5).
import type { LogEntry, Project, Run, RunView, Thread } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { columnRecipes, threadOf, type ReportedResult } from '@ceteris/project';
import { actions } from '../../state';
import { atDummyValues, helperRequests, levelOf, type HelperItem, type TestItem } from '../../workflows/regression/shared';
import { focusName } from '../history/runs';

export type RunData = { run: Run; number: number; view: RunView; tests: TestItem[] };
/**
 * helpers: the reported model's interpretation helpers; refused: those the engine refused, with why; binary: its 0/1
 * regressors, as the engine found them, which they read as groups; level: a term before its log, which a 1 percent
 * reading is of.
 */
export type EstimandData = {
  thread: Thread;
  runs: RunData[];
  helpers: HelperItem[];
  refused: { term: string; why: string }[];
  binary: ReadonlySet<string>;
  level: (term: string) => string;
};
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
  if (!locked || !dataset || !focus) return { thread, runs, helpers: [], refused: [], binary: new Set(), level: (term) => term };
  const clean = project.pipelines[locked.pipelineHash] ?? dataset.clean;
  const recipes = project.recipes[locked.recipeHash] ?? dataset.terms;
  const view = runs.find((r) => r.run.id === locked.id)?.view;
  const binary = new Set(view?.binary);
  const loaded = columnRecipes(dataset.meta.columns, clean);
  const requests = atDummyValues(helperRequests(locked.spec, recipes, loaded, focus, view?.gap), binary);
  const refused: EstimandData['refused'] = [];
  const helpers = await Promise.all(
    requests.map(async (request): Promise<HelperItem[]> => {
      try {
        return [{ request, view: await actions.runHelper(locked.id, request) }];
      } catch (error) {
        // A reading the engine refuses is left out with its reason; a failure of the engine itself still stops the report.
        if (!(error instanceof EngineError) || error.failure.kind !== 'bad-request') throw error;
        refused.push({ term: request.term, why: error.message });
        return [];
      }
    }),
  );
  return { thread, runs, helpers: helpers.flat(), refused, binary, level: (term) => levelOf(term, recipes, loaded) };
}

async function reported(project: Project): Promise<ReportedResult[]> {
  const results = await Promise.all(
    project.threads.map(async (thread): Promise<ReportedResult[]> => {
      const run = project.runs.find((r) => r.id === thread.lockedRunId);
      const focus = run && focusName(project, thread, run);
      if (!run || !focus) return [];
      const coef = (await actions.runView(run.id)).coefs.find((c) => c.term === focus);
      return coef?.state === 'shown' ? [{ threadId: thread.id, outcome: run.spec.outcome, focus, significant: 'conclusion' in coef ? coef.conclusion.significant : null }] : [];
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
