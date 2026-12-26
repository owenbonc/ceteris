import type { ClientOptions } from '@anthropic-ai/sdk';
import { askAnswer, askJob, type AskJob } from '@ceteris/contracts';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, test, vi } from 'vitest';
import { anthropicProvider } from './anthropic';
import { ENDINGS, folderWith, KEY, RECORDINGS, requests } from './asks.test-util';
import { recordedProvider } from './recorded';

type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown>; redirect: string };

/** What a recording holds, as the network would answer it; seen: every request, as it would have left. */
function network(name: string) {
  const seen: Sent[] = [];
  const fetch: ClientOptions['fetch'] = async (input, init) => {
    const request = new Request(input, init);
    seen.push({
      url: request.url,
      headers: Object.fromEntries(request.headers),
      body: JSON.parse((await request.text()) || '{}') as Record<string, unknown>,
      redirect: request.redirect,
    });
    const found = JSON.parse(await readFile(path.join(RECORDINGS, `${name}.json`), 'utf8')) as { status: number; body: unknown } | { network: string };
    if ('network' in found) throw new TypeError('fetch failed', { cause: new Error('getaddrinfo ENOTFOUND api.anthropic.com') });
    return Response.json(found.body, { status: found.status, headers: { 'retry-after-ms': '1' } });
  };
  return { fetch, seen };
}
const ask = (job: AskJob) => ({ key: KEY, model: 'claude-opus-5-6' as const, instructions: `Do ${job}.`, request: requests[job], signal: new AbortController().signal });
const only = <T>(items: T[]): T => {
  expect(items).toHaveLength(1);
  return items[0] as T;
};

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

test.each(askJob.options)('%s goes as one message with the job’s instructions, and its answer comes back validated', async (job) => {
  const { fetch, seen } = network(job);
  const ending = await anthropicProvider(fetch).answer(ask(job));
  expect(ending).toMatchObject({ how: 'answered', answer: { job } });
  expect(askAnswer.safeParse('answer' in ending && ending.answer).success).toBe(true);
  const { url, body, redirect } = only(seen);
  expect(url).toBe('https://api.anthropic.com/v1/messages');
  expect(redirect).toBe('error');
  // Nothing beside these: no tools, no thinking, no sampling, no fallback model.
  expect(body).toEqual({
    model: 'claude-opus-5-6',
    max_tokens: 16_000,
    system: `Do ${job}.`,
    messages: [{ role: 'user', content: JSON.stringify(requests[job]) }],
    output_config: { effort: ['columns', 'findings', 'estimand', 'questions'].includes(job) ? 'low' : 'medium', format: { type: 'json_schema', schema: expect.any(Object) as unknown } },
  });
});

test('no job’s answer schema has a keyword structured outputs could refuse', async () => {
  const keywords = new Set<string>();
  const walk = (schema: unknown): void => {
    if (Array.isArray(schema)) schema.forEach(walk);
    else if (typeof schema === 'object' && schema !== null)
      for (const [keyword, value] of Object.entries(schema)) {
        keywords.add(keyword);
        if (keyword === 'properties' || keyword === '$defs') Object.values(value as object).forEach(walk);
        else walk(value);
      }
  };
  for (const job of askJob.options) {
    const { fetch, seen } = network(job);
    await anthropicProvider(fetch).answer(ask(job));
    walk((only(seen).body.output_config as { format: { schema: unknown } }).format.schema);
  }
  expect([...keywords].sort()).toEqual(['$defs', '$ref', 'additionalProperties', 'anyOf', 'enum', 'items', 'properties', 'required', 'type']);
});

describe('with every ANTHROPIC_ variable the SDK reads set to a decoy (P3-4)', () => {
  const decoys = {
    ANTHROPIC_API_KEY: 'decoy-key',
    ANTHROPIC_AUTH_TOKEN: 'decoy-token',
    ANTHROPIC_BASE_URL: 'https://decoy.example',
    ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer decoy-header\nx-api-key: decoy-header\nx-decoy: decoy-header',
    ANTHROPIC_PROFILE: 'decoy-profile',
    ANTHROPIC_CONFIG_DIR: '/decoy',
    ANTHROPIC_IDENTITY_TOKEN: 'decoy-identity',
    ANTHROPIC_IDENTITY_TOKEN_FILE: '/decoy/identity',
    ANTHROPIC_FEDERATION_RULE_ID: 'decoy-rule',
    ANTHROPIC_ORGANIZATION_ID: 'decoy-organization',
    ANTHROPIC_SERVICE_ACCOUNT_ID: 'decoy-account',
    ANTHROPIC_WORKSPACE_ID: 'decoy-workspace',
    ANTHROPIC_SCOPE: 'decoy-scope',
    ANTHROPIC_WEBHOOK_SIGNING_KEY: 'decoy-webhook',
    ANTHROPIC_LOG: 'debug',
    ANTHROPIC_OPEN_TELEMETRY: 'true',
    ANTHROPIC_OPEN_TELEMETRY_TRACES_CONTENT_MODE: 'content',
  };

  test.each([
    ['the key check', 'models', '/v1/models', (fetch: ClientOptions['fetch']) => anthropicProvider(fetch).check(KEY)],
    ['an ask', 'estimand', '/v1/messages', (fetch: ClientOptions['fetch']) => anthropicProvider(fetch).answer(ask('estimand'))],
  ] as const)('%s still goes to api.anthropic.com with the saved key alone, and nothing is logged', async (_, name, pathname, send) => {
    for (const [variable, decoy] of Object.entries(decoys)) vi.stubEnv(variable, decoy);
    const logged = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation(() => undefined));
    const { fetch, seen } = network(name);
    await send(fetch);
    const request = only(seen);
    expect(request.url).toBe(`https://api.anthropic.com${pathname}`);
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(JSON.stringify(request)).not.toContain('decoy');
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });
});

describe('each ending of P3.10’s table', () => {
  test.each(ENDINGS)('%s', async (name, ending) => {
    const { fetch, seen } = network(`endings/${name}`);
    expect(await anthropicProvider(fetch).answer(ask('estimand'))).toEqual(ending);
    // The SDK's own two retries, only where another try can help.
    expect(seen).toHaveLength(['429', 'spending-limit', '529', 'offline'].includes(name) ? 3 : 1);
  });

  test.each([
    ['a stop before the answer ended, though the JSON reads', { stop_reason: 'max_tokens' }, { how: 'unreadable', reason: 'cutOff' }],
    ['a value outside the schema', { content: [{ type: 'text', text: '{"terms":[{"form":"cube","column":"c1","reason":"","confidence":"low"}]}' }] }, { how: 'unreadable', reason: 'schema' }],
    ['a field the schema doesn’t have', { content: [{ type: 'text', text: '{"terms":[],"estimate":0.08}' }] }, { how: 'unreadable', reason: 'schema' }],
    ['no text', { content: [] }, { how: 'unreadable', reason: 'schema' }],
    ['a response that isn’t a message', { usage: null }, { how: 'failed', reason: 'busy' }],
  ])('%s', async (_, change, ending) => {
    const { body } = JSON.parse(await readFile(path.join(RECORDINGS, 'terms.json'), 'utf8')) as { body: object };
    const fetch = () => Promise.resolve(Response.json({ ...body, ...change }));
    expect(await anthropicProvider(fetch).answer(ask('terms'))).toMatchObject(ending);
  });

  test('a request Anthropic calls malformed is a fault in the app', async () => {
    const fetch = () => Promise.resolve(Response.json({ type: 'error', error: { type: 'invalid_request_error', message: 'bad' } }, { status: 400 }));
    expect(await anthropicProvider(fetch).answer(ask('terms'))).toEqual({ how: 'failed', reason: 'fault' });
  });
});

describe('the key check', () => {
  test('asks which models the key can use, and carries nothing else', async () => {
    const { fetch, seen } = network('models');
    expect(await anthropicProvider(fetch).check(KEY)).toBe('accepted');
    expect(only(seen)).toMatchObject({ url: 'https://api.anthropic.com/v1/models', body: {} });
  });

  test.each([
    ['endings/401', 'notRecognised'],
    ['endings/403', 'notRecognised'],
    ['endings/429', 'unreachable'],
    ['endings/529', 'unreachable'],
    ['endings/offline', 'unreachable'],
  ])('%s: %s', async (name, found) => {
    expect(await anthropicProvider(network(name).fetch).check(KEY)).toBe(found);
  });

  test('a page some network puts in Anthropic’s place accepts no key', async () => {
    const fetch = () => Promise.resolve(new Response('<html>Sign in to the Wi-Fi</html>', { headers: { 'content-type': 'text/html' } }));
    expect(await anthropicProvider(fetch).check(KEY)).toBe('unreachable');
  });
});

test('a key no header can hold is never quoted by what goes wrong', async () => {
  const written: string[] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) vi.spyOn(console, level).mockImplementation((...args) => void written.push(args.map(String).join(' ')));
  const bad = 'sk-ant-fake\n0123-WXYZ';
  // What makes this a trap: the constructor's own message holds the value.
  expect(() => new Headers({ authorization: `Bearer ${bad}` })).toThrow('0123-WXYZ');
  const { fetch, seen } = network('terms');
  const provider = anthropicProvider(fetch);
  expect(await provider.check(bad)).toBe('unreachable');
  expect(await provider.answer({ ...ask('terms'), key: bad })).toEqual({ how: 'failed', reason: 'fault' });
  expect(seen).toEqual([]);
  expect(written).toEqual([]);
});

describe('the recorded answers', () => {
  test('answer the key check and an ask of each job, with no request to the network', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const provider = recordedProvider(RECORDINGS);
    expect(await provider.check(KEY)).toBe('accepted');
    for (const job of askJob.options) expect(await provider.answer(ask(job))).toMatchObject({ how: 'answered', answer: { job } });
    expect(fetch).not.toHaveBeenCalled();
  });

  test('a silent network answers only once the ask is stopped', async () => {
    const stop = new AbortController();
    const answer = recordedProvider(await folderWith('endings/silent')).answer({ ...ask('estimand'), signal: stop.signal });
    await expect(Promise.race([answer, new Promise((resolve) => setTimeout(resolve, 50, 'waiting'))])).resolves.toBe('waiting');
    stop.abort();
    await answer;
  });
});
