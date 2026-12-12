// Agent I: the update check, the only request that leaves the app in Phase 1 (SPEC §6).
import type { ChannelOutput } from '@ceteris/contracts';

/** The newer release and where to get it, or null when this is the latest. */
export function checkUpdate(_version: string): Promise<ChannelOutput<'app:checkUpdate'>> {
  return Promise.reject(new Error('not implemented: checkUpdate'));
}
