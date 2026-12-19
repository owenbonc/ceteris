// The window wiring in index.ts, over a faked Electron: how the app's own window shows, by default and under the hook.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const electron = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  const state = { switches: new Set<string>(), userData: '', windows: [] as { calls: string[]; ready: () => void }[] };
  class BrowserWindow {
    calls: string[] = [];
    ready = () => {};
    webContents = { on() {}, setWindowOpenHandler() {}, send() {}, isCrashed: () => false };
    constructor() {
      state.windows.push(this);
    }
    once(event: string, listener: () => void) {
      if (event === 'ready-to-show') this.ready = listener;
    }
    on() {}
    loadURL = () => Promise.resolve();
    show = () => this.calls.push('show');
    showInactive = () => this.calls.push('showInactive');
    focus = () => this.calls.push('focus');
    restore = () => this.calls.push('restore');
    isMinimized = () => false;
  }
  const app = {
    isPackaged: false,
    commandLine: { hasSwitch: (name: string) => state.switches.has(name), appendSwitch() {} },
    setPath(_name: string, value: string) {
      state.userData = value;
    },
    getPath: () => state.userData,
    getVersion: () => '0.0.0',
    requestSingleInstanceLock: () => true,
    on(event: string, listener: (...args: unknown[]) => void) {
      listeners.set(event, listener);
    },
    quit() {},
    whenReady: () => Promise.resolve(),
  };
  const module = {
    app,
    BrowserWindow,
    ClipboardItem: vi.fn(),
    Menu: { buildFromTemplate: () => ({}), setApplicationMenu() {} },
    clipboard: { write() {} },
    nativeTheme: {},
    protocol: { registerSchemesAsPrivileged() {}, handle() {} },
    session: { defaultSession: { webRequest: { onBeforeRequest() {} }, setPermissionRequestHandler() {} } },
    shell: { openExternal: () => Promise.resolve() },
    ipcMain: { handle() {} },
    dialog: {},
  };
  return { module, listeners, state };
});
vi.mock('electron', () => ({ ...electron.module, default: electron.module }));

const argv = process.argv;

beforeEach(() => {
  vi.resetModules();
  electron.listeners.clear();
  Object.assign(electron.state, { switches: new Set(), userData: mkdtempSync(path.join(tmpdir(), 'ceteris-index-')), windows: [] });
  process.argv = ['electron'];
  vi.stubEnv('CETERIS_USER_DATA', electron.state.userData);
});

afterEach(() => {
  process.argv = argv;
  vi.unstubAllEnvs();
});

/** Starts the app as index.ts does, shows its window, then hands it a second launch: the calls the window received. */
async function launch(): Promise<string[]> {
  await import('./index');
  const window = await vi.waitFor(() => {
    const [opened] = electron.state.windows;
    if (!opened) throw new Error('No window yet.');
    return opened;
  });
  window.ready();
  electron.listeners.get('second-instance')?.({}, ['electron']);
  return window.calls;
}

test('by default the window shows in front, and a second launch focuses it', async () => {
  expect(await launch()).toEqual(['show', 'focus']);
});

test('under --test-hooks without CETERIS_INACTIVE the window still shows in front', async () => {
  electron.state.switches.add('test-hooks');
  expect(await launch()).toEqual(['show', 'focus']);
});

test('under --test-hooks with CETERIS_INACTIVE the window shows inactive and is never focused', async () => {
  electron.state.switches.add('test-hooks');
  vi.stubEnv('CETERIS_INACTIVE', '1');
  expect(await launch()).toEqual(['showInactive']);
});

test('CETERIS_INACTIVE without --test-hooks changes nothing', async () => {
  vi.stubEnv('CETERIS_INACTIVE', '1');
  expect(await launch()).toEqual(['show', 'focus']);
});
