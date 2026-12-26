// What Model, Check and Result each read of the run on screen through the store.
import type { Run, TestRequest } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { sameValue } from '@ceteris/project';
import { useEffect, useRef, useState } from 'react';
import { actions, plainMessage } from '../../../state';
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

/** One of a run's tests that has no answer: why, or null while it waits; retry: asks for it again, alone. */
export type UnansweredTest = { request: TestRequest; view?: undefined; failed: string | null; retry: () => void };
export type ListedTest = TestItem | UnansweredTest;

/**
 * The restriction tests already run on the run, each answered by the bridge from what it holds; again once its look
 * reveals them. With them, what runs another on it and lists it: under its own run alone, whichever is shown by then (5.5).
 */
export function useRunTests(run: Run | null): [ListedTest[], (request: TestRequest) => Promise<void>] {
  const [listed, setListed] = useState<{ runId: string; tests: ListedTest[] } | null>(null);
  const list = (runId: string, test: ListedTest) => {
    setListed((now) => {
      if (now?.runId !== runId) return now;
      const at = now.tests.findIndex((t) => sameValue(t.request, test.request));
      // Asked again on the step meanwhile, it has its answer.
      if (!test.view && now.tests[at]?.view) return now;
      return { runId, tests: at === -1 ? [...now.tests, test] : now.tests.with(at, test) };
    });
  };
  // One at a time, since one that stops the engine fails every request that waits (section 8).
  const turn = useRef<Promise<unknown>>(Promise.resolve());
  /** The user's Stop, which ends every test that waits its turn, whichever run's (section 8). */
  const stopped = useRef<EngineError | null>(null);
  useEffect(() => {
    if (!run) return;
    let live = true;
    stopped.current = null;
    const unanswered = (request: TestRequest, failed: string | null): UnansweredTest => ({
      request,
      failed,
      retry: () => {
        stopped.current = null;
        ask(request);
      },
    });
    const answer = async (request: TestRequest): Promise<ListedTest> => {
      try {
        if (stopped.current) throw stopped.current;
        return { request, view: await actions.runTest(run.id, request) };
      } catch (error) {
        if (error instanceof EngineError && error.failure.kind === 'cancelled') stopped.current = error;
        return unanswered(request, plainMessage(error));
      }
    };
    const ask = (request: TestRequest) => {
      list(run.id, unanswered(request, null));
      turn.current = turn.current
        .then(() => (live ? answer(request) : null))
        .then((test) => {
          if (test && live) list(run.id, test);
        });
    };
    setListed({ runId: run.id, tests: [] });
    for (const request of run.tests.filter(isRestrictionTest)) ask(request);
    return () => {
      live = false;
    };
    // The run's own tests are fixed when it is shown; a test added on the step joins the list as it runs.
  }, [run?.id, run?.lookedAt]);
  const runTest = async (request: TestRequest) => {
    if (!run) return;
    list(run.id, { request, view: await actions.runTest(run.id, request) });
  };
  return [run && listed?.runId === run.id ? listed.tests : [], runTest];
}
