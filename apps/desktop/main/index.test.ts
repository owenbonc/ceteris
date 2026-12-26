// The window wiring in index.ts, over a faked Electron: how the app's own window shows, by default and under the hook.
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';

const electron = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  type Window = { calls: string[]; ready: () => void; options: { webPreferences: { spellcheck?: boolean } } };
  const state = { switches: new Set<string>(), userData: '', dockHidden: false, windows: [] as Window[], spellchecker: [] as unknown[][] };
  class BrowserWindow {
    calls: string[] = [];
    ready = () => {};
    webContents = { on() {}, setWindowOpenHandler() {}, send() {}, isCrashed: () => false };
    constructor(readonly options: Window['options']) {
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
    dock: {
      // Hidden only counts before a window exists, or the Dock would show the app while it opens.
      hide() {
        state.dockHidden = state.windows.length === 0;
      },
    },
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
    session: {
      defaultSession: {
        webRequest: { onBeforeRequest() {} },
        setPermissionRequestHandler() {},
        setSpellCheckerEnabled: (enable: boolean) => state.spellchecker.push(['enabled', enable]),
        setSpellCheckerLanguages: (languages: string[]) => state.spellchecker.push(['languages', languages]),
        on() {},
      },
    },
    shell: { openExternal: () => Promise.resolve() },
    ipcMain: { handle() {} },
    safeStorage: {},
    dialog: {},
  };
  return { module, listeners, state };
});
vi.mock('electron', () => ({ ...electron.module, default: electron.module }));

const argv = process.argv;
const platform = process.platform;
const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });

beforeEach(() => {
  vi.resetModules();
  electron.listeners.clear();
  Object.assign(electron.state, { switches: new Set(), dockHidden: false, userData: mkdtempSync(path.join(tmpdir(), 'ceteris-index-')), windows: [], spellchecker: [] });
  process.argv = ['electron'];
  vi.stubEnv('CETERIS_USER_DATA', electron.state.userData);
});

afterEach(() => {
  process.argv = argv;
  onPlatform(platform);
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

test('by default the window shows in front, a second launch focuses it, and the Dock shows the app', async () => {
  expect(await launch()).toEqual(['show', 'focus']);
  expect(electron.state.dockHidden).toBe(false);
});

test('under --test-hooks without CETERIS_INACTIVE the window still shows in front', async () => {
  electron.state.switches.add('test-hooks');
  expect(await launch()).toEqual(['show', 'focus']);
  expect(electron.state.dockHidden).toBe(false);
});

test('under --test-hooks with CETERIS_INACTIVE on macOS the window is never shown or focused, and the Dock is hidden before it exists', async () => {
  onPlatform('darwin');
  electron.state.switches.add('test-hooks');
  vi.stubEnv('CETERIS_INACTIVE', '1');
  expect(await launch()).toEqual([]);
  expect(electron.state.dockHidden).toBe(true);
});

test('under --test-hooks with CETERIS_INACTIVE on Linux the window shows without taking the keyboard and is never focused', async () => {
  onPlatform('linux');
  electron.state.switches.add('test-hooks');
  vi.stubEnv('CETERIS_INACTIVE', '1');
  expect(await launch()).toEqual(['showInactive']);
});

test('CETERIS_INACTIVE without --test-hooks changes nothing', async () => {
  vi.stubEnv('CETERIS_INACTIVE', '1');
  expect(await launch()).toEqual(['show', 'focus']);
  expect(electron.state.dockHidden).toBe(false);
});

test('off macOS the session spellchecks no languages and the window not at all, so no dictionary download begins', async () => {
  onPlatform('linux');
  await launch();
  expect(electron.state.spellchecker).toEqual([['enabled', false], ['languages', []]]);
  expect(electron.state.windows[0]?.options.webPreferences.spellcheck).toBe(false);
});

test('on macOS the OS spellchecker stays on, its session untouched', async () => {
  onPlatform('darwin');
  await launch();
  expect(electron.state.spellchecker).toEqual([]);
  expect(electron.state.windows[0]?.options.webPreferences.spellcheck).toBe(true);
});
