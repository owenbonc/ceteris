// The asks of Claude in the packaged app (P3.10, P3.12): answered from recordings, and, with nothing recorded, what main
// would send Anthropic, caught before it leaves. No test here reaches the network.
import { DEFAULT_SETTINGS, type ChannelInput } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { expect, test } from '@playwright/test';
import { cp, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch } from './support';

const KEY = 'sk-ant-fake-0123456789-WXYZ';
const recordings = path.join(import.meta.dirname, 'recordings');
const decoys = {
  ANTHROPIC_API_KEY: 'decoy-key',
  ANTHROPIC_AUTH_TOKEN: 'decoy-token',
  // Nothing listens there, so a request that followed it would fail the key check.
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:9',
  ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer decoy-header',
};
const estimand: ChannelInput<'ask:send'>['request'] = {
  job: 'estimand',
  dataset: { rows: 526 },
  columns: [
    { id: 'c1', name: 'wage', type: 'numeric' },
    { id: 'c2', name: 'educ', type: 'numeric' },
  ],
  estimand: { question: 'What is the effect of education on wages?', outcome: null, focus: null, unit: null, reading: null },
};

let dir: string;
test.beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-asks-'));
});
test.afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

test('an ask is answered from the recordings and kept in asks.jsonl, and the key is in no file', async () => {
  const folder = path.join(dir, 'recordings');
  await cp(recordings, folder, { recursive: true });
  const userData = path.join(dir, 'user-data');
  const log = path.join(dir, 'requests.log');
  const { ceteris, page } = await launch(userData, { ...decoys, CETERIS_AGENT_FIXTURES: folder, CETERIS_REQUEST_LOG: log });
  try {
    expect(await invoke(page, 'key:save', { key: KEY })).toEqual({ result: 'saved', lastFour: 'WXYZ' });
    await invoke(page, 'settings:set', { ...DEFAULT_SETTINGS, autofill: true });
    await invoke(page, 'project:create', { project: createProject({ id: 'asked', name: 'Asked', track: 'data-first', now: new Date().toISOString() }), groupId: null });
    const ask = (id: string) => invoke(page, 'ask:send', { projectId: 'asked', id, automatic: false, dataset: 'a'.repeat(64), threadId: 't1', request: estimand });

    expect(await ask('a1')).toMatchObject({ how: 'answered', answer: { job: 'estimand', focus: { columns: ['c2'] } } });
    // The next one ends as the recording put in the job's place does.
    await cp(path.join(recordings, 'endings/refusal.json'), path.join(folder, 'estimand.json'));
    expect(await ask('a2')).toMatchObject({ how: 'declined' });

    const lines = (await readFile(path.join(userData, 'working/asked/asks.jsonl'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toMatchObject([
      { type: 'sent', id: 'a1', job: 'estimand', model: DEFAULT_SETTINGS.model, sent: estimand },
      { type: 'ended', id: 'a1', ended: { how: 'answered' } },
      { type: 'sent', id: 'a2' },
      { type: 'ended', id: 'a2', ended: { how: 'declined' } },
    ]);
  } finally {
    // The renderer never opened it, so quitting would wait for a close that doesn't come.
    await invoke(page, 'project:close', { projectId: 'asked', file: null, place: null });
    await ceteris.close();
  }
  // Main asked no address for anything, the decoys' included.
  expect((await readFile(log, 'utf8')).split('\n').filter((line) => line.startsWith('main '))).toEqual([]);
  await expectNowhere(dir, KEY);
});

test('with nothing recorded the key check goes to api.anthropic.com with the key given, whatever the environment says', async () => {
  const log = path.join(dir, 'requests.log');
  const { ceteris, page } = await launch(path.join(dir, 'user-data'), { ...decoys, CETERIS_REQUEST_LOG: log });
  try {
    const left = await ceteris.evaluateHandle(({ safeStorage }) => {
      // A keychain, since CI has none.
      const flip = (bytes: Buffer) => Buffer.from(bytes.map((byte) => byte ^ 0xa5));
      Object.assign(safeStorage, {
        isEncryptionAvailable: () => true,
        getSelectedStorageBackend: () => 'gnome_libsecret',
        encryptString: (text: string) => flip(Buffer.from(text)),
        decryptString: (bytes: Buffer) => flip(bytes).toString(),
      });
      // What Node's fetch hands its requests to: it answers each as Anthropic does, and none leaves.
      type Request = { origin: string | URL; path: string; headers: Record<string, string> | string[] };
      type Handler = { onConnect(abort: () => void): void; onHeaders(status: number, headers: Buffer[], resume: () => void, text: string): void; onData(data: Buffer): void; onComplete(trailers: Buffer[]): void };
      const requests: { url: string; headers: Request['headers'] }[] = [];
      Object.assign(globalThis, {
        [Symbol.for('undici.globalDispatcher.1')]: {
          dispatch({ origin, path: to, headers }: Request, handler: Handler) {
            requests.push({ url: String(origin) + to, headers });
            handler.onConnect(() => undefined);
            handler.onHeaders(200, [Buffer.from('content-type'), Buffer.from('application/json')], () => undefined, 'OK');
            handler.onData(Buffer.from(JSON.stringify({ data: [{ type: 'model', id: 'claude-sonnet-5-6' }], has_more: false })));
            handler.onComplete([]);
            return true;
          },
        },
      });
      return requests;
    });
    // First an address that can't exist, so a catch that has stopped working never lets the key check out.
    expect(await ceteris.evaluate(async () => (await fetch('https://caught.invalid/')).status)).toBe(200);
    expect(await invoke(page, 'key:save', { key: KEY })).toEqual({ result: 'saved', lastFour: 'WXYZ' });
    expect(await invoke(page, 'key:status')).toEqual({ lastFour: 'WXYZ' });

    const requests = await left.jsonValue();
    expect(requests.map(({ url }) => url)).toEqual(['https://caught.invalid/', 'https://api.anthropic.com/v1/models']);
    expect(JSON.stringify(requests)).toContain(`Bearer ${KEY}`);
    expect(JSON.stringify(requests)).not.toContain('decoy');
    // The log saw the request, without its credential.
    expect(await readFile(log, 'utf8')).toContain('main {"url":"https://api.anthropic.com/v1/models"');
    await expectNowhere(dir, KEY);

    await invoke(page, 'key:forget');
    expect(await invoke(page, 'key:status')).toEqual({ lastFour: null });
    expect(await readdir(path.join(dir, 'user-data'))).not.toContain('anthropic-key');
  } finally {
    await ceteris.close();
  }
});

/** No file under folder, the app's own logs and storage included, holds text. */
async function expectNowhere(folder: string, text: string): Promise<void> {
  const files = (await readdir(folder, { recursive: true, withFileTypes: true })).filter((entry) => entry.isFile());
  expect(files.length).toBeGreaterThan(0);
  const holding: string[] = [];
  for (const { parentPath, name } of files) if ((await readFile(path.join(parentPath, name))).includes(text)) holding.push(name);
  expect(holding).toEqual([]);
}
