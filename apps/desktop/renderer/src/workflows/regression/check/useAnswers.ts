// Everything Check asks the engine about a run.
import type { CleanBlock, Dataset, DiagnoseResult, Run, RunView, TermRecipe, TestRequest } from '@ceteris/contracts';
import { hausmanOf, readAs } from '@ceteris/project';
import { useEffect, useState } from 'react';
import { actions, engine, failureKind, plainMessage } from '../../../state';
import { testsOf, type Diagnosed, type Failed, type Tests } from './cards';

type DiagnosePayload = Parameters<typeof engine.request<'diagnose'>>[1];
let lastDiagnose: { asked: string; answer: Promise<DiagnoseResult> } | null = null;

/**
 * The run's plots and tables, asked once while Check keeps showing that run: a request is keyed by its content (section
 * 8), so coming back from another step gets the answer already here instead of the wait again. One that failed is
 * asked again.
 */
function diagnoseOnce(payload: DiagnosePayload): Promise<DiagnoseResult> {
  const asked = JSON.stringify(payload);
  if (lastDiagnose?.asked !== asked) {
    const answer = engine.request('diagnose', payload);
    lastDiagnose = { asked, answer };
    answer.catch(() => {
      if (lastDiagnose?.answer === answer) lastDiagnose = null;
    });
  }
  return lastDiagnose.answer;
}

/**
 * What the engine answers about a run on Check: the view, masked until the reveal, the tests its cards read, the plots
 * and tables, and the rows left after its Clean pipeline.
 */
export function useAnswers(run: Run, dataset: Dataset, clean: CleanBlock[], recipes: TermRecipe[], smallSample: boolean) {
  const [view, setView] = useState<RunView | null>(null);
  const [viewFailed, setViewFailed] = useState<Failed | null>(null);
  const [tests, setTests] = useState<Tests>({});
  const [diagnosed, setDiagnosed] = useState<Diagnosed>(null);
  const [cleaned, setCleaned] = useState<number | null>(null);

  useEffect(() => {
    let live = true;
    const kinds = testsOf(run.spec.estimator);
    setView(null);
    setViewFailed(null);
    setTests({});
    const key = { dataset: dataset.meta.hash, pipeline: run.pipelineHash, recipes: run.recipeHash };
    // The view first, so the bridge holds the run before the tests ask for it.
    void actions
      .runView(run.id)
      .then(async (next) => {
        if (!live) return;
        setView(next);
        await Promise.all(
          kinds.map(async (kind) => {
            const request: TestRequest = kind === 'hausman' ? hausmanOf(run) : { kind };
            const test = await actions.runTest(run.id, request).catch((error: unknown) => ({
              state: 'failed' as const,
              message: plainMessage(error),
              kind: failureKind(error),
            }));
            if (live) setTests((done) => ({ ...done, [kind]: test }));
          }),
        );
      })
      .catch((error: unknown) => {
        // Once the user has left, the next step has nothing to do with this failure.
        if (!live) return;
        const failed: Failed = { state: 'failed', message: plainMessage(error) };
        setViewFailed(failed);
        setTests(Object.fromEntries(kinds.map((kind) => [kind, failed])));
        actions.fail(error);
      });
    diagnoseOnce({ key, spec: run.spec }).then(
      (next) => {
        if (live) setDiagnosed({ state: 'shown', ...next });
      },
      (error: unknown) => {
        if (live) setDiagnosed({ state: 'failed', message: plainMessage(error) });
      },
    );
    engine.request('applyPipeline', { ...readAs(dataset.meta), clean, terms: recipes }).then(
      (next) => {
        if (live) setCleaned(next.meta.rows);
      },
      (error: unknown) => {
        if (live) actions.fail(error);
      },
    );
    return () => {
      live = false;
    };
    // A run's spec and snapshots never change, and the step remounts for another run. The small-sample rule changes the
    // readings, so none from before it stays, but an open card or lock dialog does (5.6).
  }, [smallSample]);

  return { view, viewFailed, tests, diagnose: viewFailed ?? diagnosed, cleaned };
}
