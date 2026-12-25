// What Model, Check and Result each read of the run on screen through the store.
import type { Run } from '@ceteris/contracts';
import { useCallback, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { actions } from '../../../state';
import { isRestrictionTest } from './hypothesis';
import type { TestItem } from './tests';

/** Raises a load's failure as a notice, but not once the component that asked is gone: the next step has nothing to do with it. */
export function useFail(): (error: unknown) => void {
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  return useCallback((error) => {
    if (here.current) actions.fail(error);
  }, []);
}

/**
 * The run's hidden set (rule 5) as the bridge masks it, columns the engine finds built from the variable of interest
 * included (5.1); recorded, the set its recipes give, until the engine has answered.
 */
export function useHidden(run: Run | null, recorded: Set<string>): Set<string> {
  const [found, setFound] = useState<{ runId: string; hidden: Set<string> } | null>(null);
  const known = [...recorded].sort().join('\n');
  const fail = useFail();
  useEffect(() => {
    if (!run) return;
    let live = true;
    actions.hidden(run.id).then((hidden) => {
      if (live) setFound({ runId: run.id, hidden });
    }, fail);
    return () => {
      live = false;
    };
  }, [run?.id, known]);
  return run && found?.runId === run.id ? found.hidden : recorded;
}

/** The restriction tests already run on the run, each answered by the bridge from what it holds; again once its look reveals them. */
export function useRunTests(run: Run | null): [TestItem[], Dispatch<SetStateAction<TestItem[]>>] {
  const [tests, setTests] = useState<TestItem[]>([]);
  const fail = useFail();
  useEffect(() => {
    setTests([]);
    if (!run) return;
    let live = true;
    Promise.all(run.tests.filter(isRestrictionTest).map(async (request) => ({ request, view: await actions.runTest(run.id, request) }))).then((done) => {
      if (live) setTests(done);
    }, fail);
    return () => {
      live = false;
    };
    // The run's own tests are fixed when it is shown; a test added on the step joins the list as it runs.
  }, [run?.id, run?.lookedAt]);
  return [tests, setTests];
}
