// The --test-hooks switch (SPEC §6): it only redirects the data folder, the request log and the update feed, and can keep
// the window from taking the keyboard.
import { LATEST } from './update';

/** feed: the release feed to check, or null for no check at all; inactive: windows show without activating the app. */
export type Hooks = { userData: string | undefined; requestLog: string | undefined; feed: string | null; inactive: boolean };

/** The harness's redirects, read from env only under the switch. */
export function testHooks(enabled: boolean, env: Record<string, string | undefined>): Hooks {
  if (!enabled) return { userData: undefined, requestLog: undefined, feed: LATEST, inactive: false };
  return {
    userData: env.CETERIS_USER_DATA || undefined,
    requestLog: env.CETERIS_REQUEST_LOG || undefined,
    feed: env.CETERIS_UPDATE_FEED || null,
    inactive: Boolean(env.CETERIS_INACTIVE),
  };
}
