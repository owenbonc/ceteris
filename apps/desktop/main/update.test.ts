import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it } from 'vitest';
import { checkUpdate, openRelease } from './update';

const page = (tag: string) => `https://github.com/owenbonc/ceteris/releases/tag/${tag}`;
const release = (tag: string, extra: object = {}) => JSON.stringify({ tag_name: tag, html_url: page(tag), draft: false, prerelease: false, ...extra });

let server: Server | undefined;
let seen: { headers: IncomingHttpHeaders; body: string }[] = [];

/** A stub release feed answering every request with body and status. */
async function feed(body: string, status = 200): Promise<string> {
  server = createServer((request, response) => {
    let sent = '';
    request.on('data', (chunk: Buffer) => (sent += chunk.toString()));
    request.on('end', () => {
      seen.push({ headers: request.headers, body: sent });
      response.writeHead(status, { 'Content-Type': 'application/json' }).end(body);
    });
  });
  await new Promise<void>((resolve) => server?.listen(0, '127.0.0.1', resolve));
  return `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/repos/owenbonc/ceteris/releases/latest`;
}

afterEach(async () => {
  await new Promise((resolve) => {
    if (server) server.close(resolve);
    else resolve(undefined);
  });
  server = undefined;
  seen = [];
});

describe('checkUpdate', () => {
  it('answers a newer release with its version and page', async () => {
    expect(await checkUpdate('0.1.0', await feed(release('v0.10.0')))).toEqual({ version: '0.10.0', url: page('v0.10.0') });
  });

  it.each([
    ['the same release', release('v0.1.0')],
    ['an older release', release('v0.0.9')],
    ['a prerelease', release('v0.2.0', { prerelease: true })],
    ['a prerelease tag', release('v0.2.0-beta.1')],
    ['a draft', release('v0.2.0', { draft: true })],
    ['a page on another host', release('v0.2.0', { html_url: 'https://example.com/owenbonc/ceteris/releases/tag/v0.2.0' })],
    ['a page that climbs out of the releases', release('v0.2.0', { html_url: 'https://github.com/owenbonc/ceteris/releases/../../other/repo' })],
    ['a page over http', release('v0.2.0', { html_url: 'http://github.com/owenbonc/ceteris/releases/tag/v0.2.0' })],
    ['a page behind userinfo', release('v0.2.0', { html_url: 'https://github.com@evil.example/owenbonc/ceteris/releases/tag/v0.2.0' })],
    ['a page with credentials', release('v0.2.0', { html_url: 'https://user:pass@github.com/owenbonc/ceteris/releases/tag/v0.2.0' })],
    ['a page that isn\'t a URL', release('v0.2.0', { html_url: 'not a url' })],
    ['malformed JSON', '{"tag_name": '],
    ['an answer of the wrong shape', JSON.stringify({ message: 'Not Found' })],
  ])('answers null for %s', async (_, body) => {
    expect(await checkUpdate('0.1.0', await feed(body))).toBeNull();
  });

  it('answers null when rate limited', async () => {
    expect(await checkUpdate('0.1.0', await feed(JSON.stringify({ message: 'API rate limit exceeded' }), 403))).toBeNull();
  });

  it('answers null offline', async () => {
    const url = await feed(release('v9.0.0'));
    await new Promise((resolve) => server?.close(resolve));
    server = undefined;
    expect(await checkUpdate('0.1.0', url)).toBeNull();
  });

  it('sends nothing but the request, naming only the app and its version', async () => {
    await checkUpdate('0.1.0', await feed(release('v0.1.0')));
    expect(seen).toHaveLength(1);
    expect(seen[0]?.body).toBe('');
    expect(seen[0]?.headers['user-agent']).toBe('Ceteris/0.1.0');
    expect(seen[0]?.headers.cookie).toBeUndefined();
  });
});

describe('openRelease', () => {
  it('opens one of this repo’s release pages in the browser', async () => {
    const opened: string[] = [];
    await openRelease(page('v0.2.0'), (url) => { opened.push(url); return Promise.resolve(); });
    expect(opened).toEqual([page('v0.2.0')]);
  });

  // The parsed href is what a browser would load for either, so that is what opens, never the text as sent.
  it.each([
    ['backslashes', 'https://github.com\\owenbonc\\ceteris\\releases\\tag\\v0.2.0'],
    ['a mixed-case host', 'https://GitHub.COM/owenbonc/ceteris/releases/tag/v0.2.0'],
  ])('opens a page written with %s as its normalised form', async (_, url) => {
    const opened: string[] = [];
    await openRelease(url, (target) => { opened.push(target); return Promise.resolve(); });
    expect(opened).toEqual([page('v0.2.0')]);
  });

  it.each([
    ['http', 'http://github.com/owenbonc/ceteris/releases/tag/v0.2.0'],
    ['another host', 'https://example.com/owenbonc/ceteris/releases/tag/v0.2.0'],
    ['a look-alike host', 'https://github.com.evil.example/owenbonc/ceteris/releases/tag/v0.2.0'],
    ['another repo', 'https://github.com/owenbonc/other/releases/tag/v0.2.0'],
    ['a path that climbs out of the releases', 'https://github.com/owenbonc/ceteris/releases/../../other/releases/x'],
    ['credentials', 'https://user:pass@github.com/owenbonc/ceteris/releases/tag/v0.2.0'],
    ['another port', 'https://github.com:8443/owenbonc/ceteris/releases/tag/v0.2.0'],
    ['javascript:', 'javascript:alert(1)//github.com/owenbonc/ceteris/releases/'],
    ['file:', 'file:///owenbonc/ceteris/releases/tag/v0.2.0'],
    ['not a URL', 'github.com/owenbonc/ceteris/releases/tag/v0.2.0'],
  ])('refuses %s and opens nothing', async (_, url) => {
    const opened: string[] = [];
    await expect(openRelease(url, (target) => { opened.push(target); return Promise.resolve(); })).rejects.toThrow('not a Ceteris release page');
    expect(opened).toEqual([]);
  });
});
