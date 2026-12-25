import { menuCommand, type MenuCommand } from '@ceteris/contracts';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeAll, expect, test, vi } from 'vitest';
import { launchPaths } from './opening';

vi.mock('electron', () => ({ Menu: { buildFromTemplate: (template: unknown) => template, getApplicationMenu: () => null } }));

let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-opening-'));
  await writeFile(path.join(dir, 'wages.ctrs'), 'zip');
  await writeFile(path.join(dir, 'prices.CTRS'), 'zip');
  await writeFile(path.join(dir, 'wages.csv'), 'a,b');
  await mkdir(path.join(dir, 'folder.ctrs'));
});

/** Fresh menu and opening modules wired as main wires them, the renderer's page as an emitter, and what reached it. */
async function harness() {
  vi.resetModules();
  const menu = await import('./menu');
  const opening = await import('./opening');
  const sent: MenuCommand[] = [];
  let breaks = 0;
  const contents = Object.assign(new EventEmitter(), {
    send: (_channel: string, given: unknown) => {
      if (breaks-- > 0) throw new Error('Object has been destroyed');
      sent.push(menuCommand.parse(given));
    },
  });
  const window = { webContents: contents } as never;
  menu.holdMenuWhileReloading(contents as never);
  const requests = opening.fileRequests((given) => {
    menu.command(window, given);
  });
  opening.holdRequestsWhileReloading(contents as never, requests);
  const listen = () => {
    menu.menuListening(window);
    requests.listening();
  };
  /** The next count sends throw, as webContents.send does on a destroyed page. */
  const breakSends = (count: number) => {
    breaks = count;
  };
  const requested = () => sent.flatMap((c) => (c.command === 'openRequested' ? [c.request] : []));
  /** The page is replaced, and the new one listens. */
  const reloaded = (event: string) => {
    contents.emit(event);
    contents.emit('did-navigate');
    listen();
  };
  return { opening, requests, sent, contents, listen, reloaded, breakSends, requested };
}
const unknown = 'That file was already opened, or was never asked for.';

test('a .ctrs file that exists is sent as a request, which gives back its path once', async () => {
  const { requests, sent, listen } = await harness();
  listen();
  await requests.request(path.join(dir, 'wages.ctrs'));
  await requests.request(path.join(dir, 'prices.CTRS'));
  expect(sent.map((c) => c.command)).toEqual(['openRequested', 'openRequested']);
  const [first, second] = sent.map((c) => (c.command === 'openRequested' ? c.request : ''));
  expect(requests.take(first ?? '')).toBe(path.join(dir, 'wages.ctrs'));
  expect(requests.take(second ?? '')).toBe(path.join(dir, 'prices.CTRS'));
  expect(() => requests.take(first ?? '')).toThrow(unknown);
  expect(() => requests.take('made-up')).toThrow(unknown);
});

test('a forged or reused request opens nothing while a real one waits, which still opens once', async () => {
  const { requests, listen, requested } = await harness();
  listen();
  await requests.request(path.join(dir, 'wages.ctrs'));
  await requests.request(path.join(dir, 'prices.CTRS'));
  const [first, second] = requested();
  expect(requests.take(first ?? '')).toBe(path.join(dir, 'wages.ctrs'));
  expect(() => requests.take('made-up')).toThrow(unknown);
  expect(() => requests.take(first ?? '')).toThrow(unknown);
  expect(requests.take(second ?? '')).toBe(path.join(dir, 'prices.CTRS'));
  expect(() => requests.take(second ?? '')).toThrow(unknown);
});

test('a send that throws doesn’t stop the files asked for after it', async () => {
  const { requests, listen, breakSends, requested } = await harness();
  listen();
  breakSends(1);
  await Promise.allSettled([requests.request(path.join(dir, 'gone.ctrs')), requests.request(path.join(dir, 'wages.ctrs'))]);
  expect(requested().map((r) => requests.take(r))).toEqual([path.join(dir, 'wages.ctrs')]);
});

test('a request the page was sent but never took reaches the reloaded page once, and is gone once taken', async () => {
  const { requests, reloaded, listen, requested } = await harness();
  listen();
  await requests.request(path.join(dir, 'wages.ctrs'));
  const [first] = requested();
  reloaded('did-start-loading');
  listen();
  expect(requested()).toEqual([first, first]);
  expect(requests.take(first ?? '')).toBe(path.join(dir, 'wages.ctrs'));
  reloaded('render-process-gone');
  expect(requested()).toEqual([first, first]);
  expect(() => requests.take(first ?? '')).toThrow(unknown);
});

test('a request the page drops, as when the open project couldn’t close, is gone and never sent again', async () => {
  const { requests, reloaded, listen, requested } = await harness();
  listen();
  await requests.request(path.join(dir, 'wages.ctrs'));
  const [first] = requested();
  requests.drop(first ?? '');
  reloaded('did-start-loading');
  expect(requested()).toEqual([first]);
  expect(() => requests.take(first ?? '')).toThrow(unknown);
});

test('a file macOS asks for before the app is ready waits for the page, and opens once', async () => {
  const { opening, requests, sent, listen } = await harness();
  const app = Object.assign(new EventEmitter(), { isReady: () => false });
  opening.receiveOpenFile(app as never, requests);
  const event = { preventDefault: vi.fn() };
  app.emit('open-file', event, path.join(dir, 'wages.ctrs'));
  expect(event.preventDefault).toHaveBeenCalled();
  await vi.waitFor(() => {
    listen();
    expect(sent).toHaveLength(1);
  });
  const [given] = sent;
  expect(requests.take(given?.command === 'openRequested' ? given.request : '')).toBe(path.join(dir, 'wages.ctrs'));
});

test('a file:// URI, as Linux passes one, opens as its path; another scheme or a broken URI opens nothing', async () => {
  const { requests, sent, listen, requested } = await harness();
  listen();
  const file = path.join(dir, 'wages.ctrs');
  await requests.request(pathToFileURL(file).href);
  expect(requested().map((r) => requests.take(r))).toEqual([file]);
  await requests.request(`https://example.org${pathToFileURL(file).pathname}`);
  await requests.request('file:///nowhere%2Fwages.ctrs');
  expect(sent.slice(1)).toEqual([
    { command: 'openFailed', message: 'Ceteris couldn’t open “wages.ctrs”: it isn’t a full path to a file.' },
    { command: 'openFailed', message: 'Ceteris couldn’t open “nowhere%2Fwages.ctrs”: it isn’t a full path to a file.' },
  ]);
});

test.each([
  ['wages.csv', 'Ceteris couldn’t open “wages.csv”: it isn’t a Ceteris project (.ctrs).'],
  ['gone.ctrs', 'Ceteris couldn’t open “gone.ctrs”: it doesn’t exist.'],
  ['folder.ctrs', 'Ceteris couldn’t open “folder.ctrs”: it isn’t a file.'],
])('%s opens nothing and says why', async (name, message) => {
  const { requests, sent, listen } = await harness();
  listen();
  await requests.request(path.join(dir, name));
  expect(sent).toEqual([{ command: 'openFailed', message }]);
});

test('a relative path opens nothing, even when it names a .ctrs file', async () => {
  const { requests, sent, listen } = await harness();
  listen();
  await requests.request('wages.ctrs');
  expect(sent).toEqual([{ command: 'openFailed', message: 'Ceteris couldn’t open “wages.ctrs”: it isn’t a full path to a file.' }]);
});

test('files asked for before the renderer listens wait for it, then arrive once, the files to open in the order asked', async () => {
  const { requests, sent, listen } = await harness();
  await Promise.all([requests.request(path.join(dir, 'prices.CTRS')), requests.request(path.join(dir, 'wages.csv')), requests.request(path.join(dir, 'wages.ctrs'))]);
  expect(sent).toEqual([]);
  listen();
  listen();
  expect(sent.map((c) => c.command)).toEqual(['openFailed', 'openRequested', 'openRequested']);
  const paths = sent.flatMap((c) => (c.command === 'openRequested' ? [requests.take(c.request)] : []));
  expect(paths).toEqual([path.join(dir, 'prices.CTRS'), path.join(dir, 'wages.ctrs')]);
});

test('a file asked for while the page reloads waits for the new page to listen', async () => {
  const { requests, sent, contents, listen } = await harness();
  listen();
  contents.emit('did-start-loading');
  await requests.request(path.join(dir, 'wages.ctrs'));
  // The old page's word that it listens, still on its way as the reload began.
  listen();
  expect(sent).toEqual([]);
  contents.emit('did-navigate');
  listen();
  expect(sent.map((c) => c.command)).toEqual(['openRequested']);
});

test('the paths in a launch are its arguments after the app, without switches', () => {
  expect(launchPaths(['/Applications/Ceteris', '--test-hooks', '/a/b.ctrs', '-psn_0_1', 'c.txt'], false)).toEqual(['/a/b.ctrs', 'c.txt']);
  expect(launchPaths(['electron', 'out/main/index.js', '/a/b.ctrs'], true)).toEqual(['/a/b.ctrs']);
  expect(launchPaths(['/Applications/Ceteris'], false)).toEqual([]);
});
