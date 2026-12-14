// The --test-hooks switch (SPEC §6): it only redirects the data folder, the request log and the update feed.
import { LATEST } from './update';

/** feed: the release feed to check, or null for no check at all. */
export type Hooks = { userData: string | undefined; requestLog: string | undefined; feed: string | null };

/** The harness's redirects, read from env only under the switch. */
export function testHooks(enabled: boolean, env: Record<string, string | undefined>): Hooks {
  if (!enabled) return { userData: undefined, requestLog: undefined, feed: LATEST };
  return { userData: env.CETERIS_USER_DATA || undefined, requestLog: env.CETERIS_REQUEST_LOG || undefined, feed: env.CETERIS_UPDATE_FEED || null };
}
