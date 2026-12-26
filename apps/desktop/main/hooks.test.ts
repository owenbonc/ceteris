import type { App, Certificate, Dialog, Shell } from 'electron';
import { expect, test, vi } from 'vitest';
import { keepOffScreen, loggedRequest, testHooks } from './hooks';
import { LATEST } from './update';

const env = { CETERIS_USER_DATA: '/tmp/data', CETERIS_REQUEST_LOG: '/tmp/requests.log', CETERIS_UPDATE_FEED: 'http://127.0.0.1:1/feed', CETERIS_AGENT_FIXTURES: '/tmp/recordings', CETERIS_INACTIVE: '1' };

test('without --test-hooks every harness variable is ignored and the check asks the real feed', () => {
  expect(testHooks(false, env)).toEqual({ userData: undefined, requestLog: undefined, feed: LATEST, recordings: undefined, inactive: false });
});

test('under --test-hooks the variables redirect the data folder, the request log, the feed and the asks, and keep windows inactive', () => {
  expect(testHooks(true, env)).toEqual({
    userData: '/tmp/data',
    requestLog: '/tmp/requests.log',
    feed: 'http://127.0.0.1:1/feed',
    recordings: '/tmp/recordings',
    inactive: true,
  });
});

test('under --test-hooks windows activate as usual unless CETERIS_INACTIVE is set', () => {
  expect(testHooks(true, {}).inactive).toBe(false);
  expect(testHooks(true, { CETERIS_INACTIVE: '' }).inactive).toBe(false);
});

test('under --test-hooks with no feed, or an empty one, there is no update check', () => {
  expect(testHooks(true, {}).feed).toBeNull();
  expect(testHooks(true, { CETERIS_UPDATE_FEED: '' }).feed).toBeNull();
});

const url = 'https://api.anthropic.com/v1/messages';
const headers = { 'X-Api-Key': 'fake-key', Authorization: 'Bearer fake-key', 'Content-Type': 'application/json' };
test.each<[string, Parameters<typeof loggedRequest>]>([
  ['a plain object', [url, { headers, body: '{}' }]],
  ['Headers', [new URL(url), { headers: new Headers(headers), body: '{}' }]],
  ['an array', [url, { headers: Object.entries(headers), body: '{}' }]],
  ['a Request’s own', [new Request(url, { headers }), { body: '{}' }]],
])('the request log keeps a request without its credentials, its headers given as %s', (_, request) => {
  expect(loggedRequest(...request)).toBe(`main ${JSON.stringify({ url, headers: { 'content-type': 'application/json' }, body: '{}' })}\n`);
});

test('keepOffScreen hides the Dock icon, and every native dialog, Finder and the browser fail until a test answers them', async () => {
  const dock = { hide: vi.fn() };
  const dialog = {} as Dialog;
  const shell = {} as Shell;
  const quiet = vi.spyOn(console, 'error').mockImplementation(() => undefined);
  keepOffScreen({ dock } as unknown as Pick<App, 'dock'>, dialog, shell);
  expect(dock.hide).toHaveBeenCalledOnce();
  await expect(dialog.showOpenDialog({})).rejects.toThrow('the open dialog without answering it');
  await expect(dialog.showSaveDialog({})).rejects.toThrow('the save dialog without answering it');
  await expect(dialog.showMessageBox({ message: '' })).rejects.toThrow('a message box without answering it');
  expect(() => dialog.showOpenDialogSync({})).toThrow('the open dialog without answering it');
  expect(() => dialog.showSaveDialogSync({})).toThrow('the save dialog without answering it');
  expect(() => dialog.showMessageBoxSync({ message: '' })).toThrow('a message box without answering it');
  await expect(dialog.showCertificateTrustDialog({ certificate: {} as Certificate, message: '' })).rejects.toThrow('the certificate trust dialog without answering it');
  await expect(shell.openExternal('https://example.com')).rejects.toThrow('the browser without answering it');
  expect(() => {
    shell.showItemInFolder('/tmp/a.ctrs');
  }).toThrow('Finder without answering it');
  dialog.showErrorBox('Uncaught', 'boom');
  expect(quiet).toHaveBeenLastCalledWith('Uncaught\nboom');
  quiet.mockRestore();
});

test('keepOffScreen leaves a platform without a Dock alone', () => {
  expect(() => {
    keepOffScreen({ dock: undefined }, {} as Dialog, {} as Shell);
  }).not.toThrow();
});
