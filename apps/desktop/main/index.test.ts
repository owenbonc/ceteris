// The wiring in index.ts, over a faked Electron: how the app's own window shows, by default and under the hook, and what
// the handlers it serves do about the asks of Claude.
import { DEFAULT_SETTINGS, type AskLine, type Channel, type ChannelInput, type ChannelOutput } from '@ceteris/contracts';
import { createProject } from '@ceteris/project';
import { mkdtempSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { folderWith, KEY, requests } from './asks/asks.test-util';

const electron = vi.hoisted(() => {
  const listeners = new Map<string, (...args: unknown[]) => void>();
  type Window = { calls: string[]; ready: () => void; options: { webPreferences: { spellcheck?: boolean } } };
  const state = {
    switches: new Set<string>(),
    userData: '',
    dockHidden: false,
    windows: [] as Window[],
    spellchecker: [] as unknown[][],
    sent: [] as unknown[],
    serve: undefined as ((event: unknown, name: string, input: unknown) => Promise<unknown>) | undefined,
  };
  class BrowserWindow {
    calls: string[] = [];
    ready = () => {};
    webContents = { on() {}, setWindowOpenHandler() {}, send: (_channel: string, given: unknown) => state.sent.push(given), isCrashed: () => false };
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
    ipcMain: {
      handle(_channel: string, listener: NonNullable<typeof state.serve>) {
        state.serve = listener;
      },
    },
    safeStorage: { isEncryptionAvailable: () => false },
    dialog: {},
  };
  return { module, listeners, state };
});
vi.mock('electron', () => ({ ...electron.module, default: electron.module }));
/** Every line kept of an ask, in order: asks.jsonl and the instructions are other modules', which these tests don't need. */
const kept = vi.hoisted(() => [] as unknown[]);
vi.mock(import('./projects/asks'), async (original) => ({
  ...(await original()),
  asksFiles: () => ({
    append: (_projectId: string, lines: unknown[]) => Promise.resolve(void kept.push(...lines)),
    read: () => Promise.resolve([]),
  }),
}));
vi.mock(import('@ceteris/project'), async (original) => ({ ...(await original()), instructionsFor: () => 'Do it.' }));

const argv = process.argv;
const platform = process.platform;
const onPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, 'platform', { value });

beforeEach(() => {
  vi.resetModules();
  electron.listeners.clear();
  Object.assign(electron.state, { switches: new Set(), dockHidden: false, userData: mkdtempSync(path.join(tmpdir(), 'ceteris-index-')), windows: [], spellchecker: [], sent: [], serve: undefined });
  kept.length = 0;
  process.argv = ['electron'];
  vi.stubEnv('CETERIS_USER_DATA', electron.state.userData);
});

afterEach(() => {
  process.argv = argv;
  onPlatform(platform);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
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

/** Calls a channel as the app's page does. */
async function invoke<C extends Channel>(name: C, input?: ChannelInput<C>): Promise<ChannelOutput<C>> {
  if (!electron.state.serve) throw new Error('Nothing is served yet.');
  return (await electron.state.serve({ senderFrame: { url: 'app://ceteris/index.html' } }, name, input)) as ChannelOutput<C>;
}

describe('the asks of Claude, through the handlers main serves', () => {
  const versions = { pyodide: '1', python: '3', numpy: '2', scipy: '1', pandas: '3', statsmodels: '0', patsy: '1' };
  // Main writes real files on the way, on a machine that may be busy.
  const SLOWLY = { timeout: 10_000 };
  const analysis = { python: '', stata: '' };
  const file = () => path.join(electron.state.userData, 'p1.ctrs');
  const project = (id: string) => createProject({ id, name: id, track: 'data-first', now: new Date().toISOString() });

  /** The app with a key saved and project p1 open, over recordings in which Anthropic never answers. */
  async function start() {
    electron.state.switches.add('test-hooks');
    vi.stubEnv('CETERIS_AGENT_FIXTURES', await folderWith('endings/silent'));
    await launch();
    // After the launch, since the inactive hook answers every dialog with a failure.
    Object.assign(electron.module.dialog, { showSaveDialog: () => Promise.resolve({ canceled: false, filePath: file() }) });
    expect(await invoke('key:save', { key: KEY })).toMatchObject({ result: 'saved' });
    await invoke('settings:set', { ...DEFAULT_SETTINGS, autofill: true });
    await invoke('project:create', { project: project('p1'), groupId: null });
  }
  /** Leaves p1's ask under way; outcome: how it ends. */
  async function ask() {
    const outcome = invoke('ask:send', { projectId: 'p1', id: 'a1', automatic: false, dataset: 'a'.repeat(64), threadId: 't1', request: requests.estimand });
    await vi.waitFor(() => {
      expect(kept).toHaveLength(1);
    }, SLOWLY);
    return { outcome };
  }
  const endings = () => (kept as AskLine[]).map((line) => (line.type === 'ended' ? line.ended.how : line.type));

  test.each([
    ['its close', () => invoke('project:close', { projectId: 'p1', file: null, place: null })],
    ['its switch going off', () => invoke('project:write', { project: { ...project('p1'), ai: false } })],
    ['Save As', () => invoke('project:save', { projectId: 'p1', as: true, analysis, versions })],
    ['another project created', () => invoke('project:create', { project: project('p2'), groupId: null })],
    ['a project restored', () => invoke('project:restore', { projectId: 'p1' })],
  ])('%s ends the one under way, its ending kept', async (_, change) => {
    await start();
    const { outcome } = await ask();
    await change();
    expect(endings()).toEqual(['sent', 'stopped']);
    expect(await outcome).toMatchObject({ how: 'stopped' });
  });

  test('a file the operating system asks to open ends the one under way, its ending kept', async () => {
    await start();
    await invoke('project:save', { projectId: 'p1', as: false, analysis, versions });
    const { outcome } = await ask();
    await invoke('app:listening');
    electron.listeners.get('second-instance')?.({}, ['electron', file()]);
    const request = await vi.waitFor(() => {
      const [asked] = electron.state.sent as { request: string }[];
      if (!asked) throw new Error('Not asked for yet.');
      return asked.request;
    }, SLOWLY);
    await invoke('app:openRequested', { request, versions });
    expect(endings()).toEqual(['sent', 'stopped']);
    expect(await outcome).toMatchObject({ how: 'stopped' });
  });

  test('under --test-hooks with recordings the key is held in memory, checked with no request and written nowhere', async () => {
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    electron.state.switches.add('test-hooks');
    vi.stubEnv('CETERIS_AGENT_FIXTURES', await folderWith('estimand'));
    await launch();
    expect(await invoke('key:save', { key: KEY })).toEqual({ result: 'saved', lastFour: 'WXYZ' });
    expect(await invoke('key:status')).toEqual({ lastFour: 'WXYZ' });
    expect(await readdir(electron.state.userData)).not.toContain('anthropic-key');
    expect(fetch).not.toHaveBeenCalled();
  });

  test('without --test-hooks the recordings are ignored: the key needs the keychain, which here there is none of', async () => {
    vi.stubEnv('CETERIS_AGENT_FIXTURES', await folderWith('estimand'));
    await launch();
    expect(await invoke('key:save', { key: KEY })).toEqual({ result: 'noKeychain' });
  });
});

test('the request log keeps main’s own requests without their credentials', async () => {
  vi.stubGlobal('fetch', () => Promise.resolve(new Response()));
  const log = path.join(electron.state.userData, 'requests.log');
  electron.state.switches.add('test-hooks');
  vi.stubEnv('CETERIS_REQUEST_LOG', log);
  await launch();
  await fetch('https://api.anthropic.com/v1/models', { headers: { authorization: `Bearer ${KEY}` } });
  const logged = await readFile(log, 'utf8');
  expect(logged).toContain('main {"url":"https://api.anthropic.com/v1/models"');
  expect(logged).not.toContain(KEY);
});
