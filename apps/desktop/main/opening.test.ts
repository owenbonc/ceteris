import { menuCommand, type MenuCommand } from '@ceteris/contracts';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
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

/** Fresh menu and opening modules, the renderer's page as an emitter, and what reached it. */
async function harness() {
  vi.resetModules();
  const menu = await import('./menu');
  const { fileRequests } = await import('./opening');
  const sent: MenuCommand[] = [];
  const contents = Object.assign(new EventEmitter(), {
    send: (_channel: string, given: unknown) => {
      sent.push(menuCommand.parse(given));
    },
  });
  const window = { webContents: contents } as never;
  menu.holdMenuWhileReloading(contents as never);
  const requests = fileRequests((given) => {
    menu.command(window, given);
  });
  const listen = () => {
    menu.menuListening(window);
  };
  return { requests, sent, contents, listen };
}

test('a .ctrs file that exists is sent as a request, which gives back its path once', async () => {
  const { requests, sent, listen } = await harness();
  listen();
  await requests.request(path.join(dir, 'wages.ctrs'));
  await requests.request(path.join(dir, 'prices.CTRS'));
  expect(sent.map((c) => c.command)).toEqual(['openRequested', 'openRequested']);
  const [first, second] = sent.map((c) => (c.command === 'openRequested' ? c.request : ''));
  expect(requests.take(first ?? '')).toBe(path.join(dir, 'wages.ctrs'));
  expect(requests.take(second ?? '')).toBe(path.join(dir, 'prices.CTRS'));
  expect(() => requests.take(first ?? '')).toThrow('That file was already opened.');
  expect(() => requests.take('made-up')).toThrow('That file was already opened.');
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

test('files asked for before the renderer listens wait for it, then arrive once, in the order asked', async () => {
  const { requests, sent, listen } = await harness();
  await Promise.all([requests.request(path.join(dir, 'prices.CTRS')), requests.request(path.join(dir, 'wages.csv')), requests.request(path.join(dir, 'wages.ctrs'))]);
  expect(sent).toEqual([]);
  listen();
  listen();
  expect(sent.map((c) => c.command)).toEqual(['openRequested', 'openFailed', 'openRequested']);
  const paths = sent.flatMap((c) => (c.command === 'openRequested' ? [requests.take(c.request)] : []));
  expect(paths).toEqual([path.join(dir, 'prices.CTRS'), path.join(dir, 'wages.ctrs')]);
});

test('a file asked for while the page reloads waits for the new page to listen', async () => {
  const { requests, sent, contents, listen } = await harness();
  listen();
  contents.emit('did-start-loading');
  await requests.request(path.join(dir, 'wages.ctrs'));
  expect(sent).toEqual([]);
  listen();
  expect(sent.map((c) => c.command)).toEqual(['openRequested']);
});

test('the paths in a launch are its arguments after the app, without switches', () => {
  expect(launchPaths(['/Applications/Ceteris', '--test-hooks', '/a/b.ctrs', '-psn_0_1', 'c.txt'], false)).toEqual(['/a/b.ctrs', 'c.txt']);
  expect(launchPaths(['electron', 'out/main/index.js', '/a/b.ctrs'], true)).toEqual(['/a/b.ctrs']);
  expect(launchPaths(['/Applications/Ceteris'], false)).toEqual([]);
});
