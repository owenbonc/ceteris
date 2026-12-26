// What Model, Check and Result each read of the run on screen through the store.
import type { Run, TestRequest } from '@ceteris/contracts';
import { sameValue } from '@ceteris/project';
import { useEffect, useState } from 'react';
import { actions } from '../../../state';
import { isRestrictionTest } from './hypothesis';
import type { TestItem } from './tests';

/**
 * The run's hidden set (rule 5) as the bridge masks it, columns the engine finds built from the variable of interest
 * included (5.1); recorded, the set its recipes give, until the engine has answered.
 */
export function useHidden(run: Run | null, recorded: Set<string>): Set<string> {
  const [found, setFound] = useState<{ runId: string; hidden: Set<string> } | null>(null);
  const known = [...recorded].sort().join('\n');
  useEffect(() => {
    if (!run) return;
    let live = true;
    actions.hidden(run.id).then((hidden) => {
      if (live) setFound({ runId: run.id, hidden });
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
    return () => {
      live = false;
    };
  }, [run?.id, known]);
  return run && found?.runId === run.id ? found.hidden : recorded;
}

/**
 * The restriction tests already run on the run, each answered by the bridge from what it holds; again once its look
 * reveals them. With them, what runs another on it and lists it: under its own run alone, whichever is shown by then (5.5).
 */
export function useRunTests(run: Run | null): [TestItem[], (request: TestRequest) => Promise<void>] {
  const [listed, setListed] = useState<{ runId: string; tests: TestItem[] } | null>(null);
  useEffect(() => {
    if (!run) return;
    setListed({ runId: run.id, tests: [] });
    let live = true;
    Promise.all(run.tests.filter(isRestrictionTest).map(async (request) => ({ request, view: await actions.runTest(run.id, request) }))).then((done) => {
      // A test asked meanwhile may have joined the list already.
      if (live) setListed((now) => ({ runId: run.id, tests: [...done, ...(now?.tests ?? []).filter((t) => !done.some((d) => sameValue(d.request, t.request)))] }));
    }, (error: unknown) => {
      if (live) actions.fail(error);
    });
    return () => {
      live = false;
    };
    // The run's own tests are fixed when it is shown; a test added on the step joins the list as it runs.
  }, [run?.id, run?.lookedAt]);
  const runTest = async (request: TestRequest) => {
    if (!run) return;
    const view = await actions.runTest(run.id, request);
    setListed((now) => (now?.runId === run.id ? { ...now, tests: [...now.tests.filter((t) => !sameValue(t.request, request)), { request, view }] } : now));
  };
  return [run && listed?.runId === run.id ? listed.tests : [], runTest];
}
