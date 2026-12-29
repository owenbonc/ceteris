import type { ModelSpec } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import * as domain from '@ceteris/project';
import { set, state } from './store';

/** An error in the user's words: Electron wraps an error from main in its own, and the user needs only main's. */
export const plainMessage = (error: unknown): string =>
  (error instanceof Error ? error.message : String(error)).replace(/^Error invoking remote method '[^']+': (\w*Error: )?/, '');

/** What kind of answer the engine refused with; undefined when the error isn't the engine's. */
export const failureKind = (error: unknown) => (error instanceof EngineError ? error.failure.kind : undefined);

/** The attempt each error stopped, so that its notice goes once that goes through (section 10). */
export const attempts = new WeakMap<Error, string>();
/** An error worded anew carries the attempt of its cause. */
const attemptOf = (error: unknown): string | undefined => (error instanceof Error ? (attempts.get(error) ?? attemptOf(error.cause)) : undefined);

/** The attempt at an alternative to a locked model: a notice about its refusal goes once either is through. */
export const alternative = (lockedId: string, spec: ModelSpec): string => `alternative ${lockedId} ${JSON.stringify(spec)}`;
/** The model an estimate was asked for, which its notice names: the equation on screen may be another by then. */
export function askedFor({ outcome, regressors, estimator, ...se }: ModelSpec): string {
  const by =
    estimator.kind === 'ols' ? [] : [estimator.kind === '2sls' ? `2SLS, instruments for ${estimator.endogenous}: ${estimator.instruments.join(', ')}` : `${domain.estimatorName(estimator.kind, true)} by ${estimator.unit}`];
  return `${outcome} on ${regressors.join(', ')} (${[...by, se.se === 'cluster' ? `clustered by ${se.clusterBy}` : `${se.se} SEs`].join('; ')})`;
}

/** Runs job as an attempt; an error that a narrower attempt inside it has named keeps that name. */
export async function trying<T>(attempt: string, job: () => Promise<T>): Promise<T> {
  try {
    const done = await job();
    if (state.failure?.attempt === attempt) set({ failure: null });
    return done;
  } catch (error) {
    if (error instanceof Error && attemptOf(error) === undefined) attempts.set(error, attempt);
    throw error;
  }
}

/** Shows a failed action where the user is looking, until dismissed or its attempt goes through. */
export function fail(error: unknown): void {
  set({ failure: { message: plainMessage(error), attempt: attemptOf(error) } });
}

export const failureActions = {
  fail,

  dismissFailure: (): void => {
    set({ failure: null });
  },
};
