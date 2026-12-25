// Open engine requests for the Datasets steps (rule 5 hides nothing here): each answer is kept by its payload, so a step
// that comes back shows its last answer at once while the same request runs again (stale-while-revalidate).
import type { CleanBlock, DatasetMeta, FrameKey, TermRecipe } from '@ceteris/contracts';
import { wentUnanswered, type OpenRequest } from '@ceteris/engine-bridge';
import { readAs } from '@ceteris/project';
import { useEffect, useLayoutEffect, useState } from 'react';
import { engine, plainMessage } from '../../state';

type Payload<T extends OpenRequest> = Parameters<typeof engine.request<T>>[1];
type Result<T extends OpenRequest> = Awaited<ReturnType<typeof engine.request<T>>>;
export type Failure = { message: string; unanswered: boolean };
export const failureOf = (error: unknown): Failure => ({ message: plainMessage(error), unanswered: wentUnanswered(error) });
export type Answer<T> = { data: T | null; error: Failure | null };

// A Stop or a crash ends every waiting request on the step at once, so one press asks for them all again.
const unanswered = new Set<() => void>();
export function askAgain(): void {
  for (const ask of [...unanswered]) ask();
}
export function useAskedAgain(failure: Failure | null, again: () => void): void {
  // Before paint, so the button never shows before its press would ask.
  useLayoutEffect(() => {
    if (!failure?.unanswered) return;
    unanswered.add(again);
    return () => {
      unanswered.delete(again);
    };
  }, [failure]);
}

// The last 16 answers, newest last: scatter answers hold up to 100,000 points a pair.
const kept = new Map<string, unknown>();
function keep(key: string, data: unknown): void {
  kept.delete(key);
  kept.set(key, data);
  for (const old of kept.keys()) if (kept.size > 16) kept.delete(old);
}

/** The engine's answer to the request, null while it runs; payload null asks nothing yet. */
export function useRequest<T extends OpenRequest>(type: T, payload: Payload<T> | null): Answer<Result<T>> {
  const key = payload === null ? null : `${type}:${JSON.stringify(payload)}`;
  const [answer, setAnswer] = useState<Answer<Result<T>> & { key: string | null }>(() => ({ key, data: key === null ? null : ((kept.get(key) as Result<T> | undefined) ?? null), error: null }));
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (key === null || payload === null) return;
    let live = true;
    engine.request(type, payload).then(
      (data) => {
        keep(key, data);
        if (live) setAnswer({ key, data: data as Result<T>, error: null });
      },
      (error: unknown) => {
        if (live) setAnswer({ key, data: null, error: failureOf(error) });
      },
    );
    return () => {
      live = false;
    };
    // The key stands for the payload.
  }, [type, key, asks]);
  useAskedAgain(answer.key === key ? answer.error : null, () => {
    setAnswer({ key, data: null, error: null });
    setAsks((n) => n + 1);
  });
  if (answer.key === key) return answer;
  return { data: key === null ? null : ((kept.get(key) as Result<T> | undefined) ?? null), error: null };
}

/** The frame a pipeline builds from the dataset: its key for rows, the health check and summaries, and the block effects. */
export function usePipeline(meta: DatasetMeta | undefined, clean: CleanBlock[], terms: TermRecipe[]): Answer<Result<'applyPipeline'> & { key: FrameKey }> {
  const { data, error } = useRequest('applyPipeline', meta ? { ...readAs(meta), clean, terms } : null);
  return { data: data && meta ? { ...data, key: { dataset: meta.hash, pipeline: data.pipelineHash, recipes: data.recipeHash } } : null, error };
}

const AS_LOADED: never[] = [];
/** The dataset as loaded, before Clean and built terms. */
export const useAsLoaded = (meta: DatasetMeta | undefined) => usePipeline(meta, AS_LOADED, AS_LOADED);
