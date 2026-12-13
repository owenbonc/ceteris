// The update check, the only request that leaves the app in Phase 1 (SPEC §6).
import type { ChannelOutput } from '@ceteris/contracts';
import { z } from 'zod';

const LATEST = 'https://api.github.com/repos/owenbonc/ceteris/releases/latest';
// The notice links only to this repo's own release pages, whatever the feed says.
const PAGES = '/owenbonc/ceteris/releases/';
const release = z.object({ tag_name: z.string(), html_url: z.string(), draft: z.boolean(), prerelease: z.boolean() });

/** A stable release's x.y.z from a tag such as v1.2.3, or null for a prerelease or any other tag. */
function parts(tag: string): number[] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  return match ? match.slice(1).map(Number) : null;
}

function newer(a: number[], b: number[]): boolean {
  for (const [i, part] of a.entries()) if (part !== b[i]) return part > (b[i] ?? 0);
  return false;
}

/**
 * The newer release and its page, or null when this is the latest or the check fails (offline, rate limited, bad
 * answer): an update notice is never worth an error. Sends only the request, with a User-Agent naming the app and
 * version. feed: a stub release feed, for tests only.
 */
export async function checkUpdate(version: string, feed = LATEST): Promise<ChannelOutput<'app:checkUpdate'>> {
  try {
    const response = await fetch(feed, {
      headers: { Accept: 'application/vnd.github+json', 'User-Agent': `Ceteris/${version}` },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) return null;
    const latest = release.parse(await response.json());
    const [theirs, ours] = [parts(latest.tag_name), parts(version)];
    if (latest.draft || latest.prerelease || !theirs || !ours || !newer(theirs, ours)) return null;
    // Parsed, so `..` segments are resolved before the path is checked.
    const page = new URL(latest.html_url);
    if (page.protocol !== 'https:' || page.host !== 'github.com' || page.username || page.password || !page.pathname.startsWith(PAGES)) return null;
    return { version: theirs.join('.'), url: page.href };
  } catch {
    return null;
  }
}
