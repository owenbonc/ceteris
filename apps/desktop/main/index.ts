// Electron main: serves the app from app://ceteris/ under a strict CSP, refuses every other request, and answers IPC.
import { app, BrowserWindow, ClipboardItem, Menu, clipboard, protocol, session, shell } from 'electron';
import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pickDataset } from './dataset';
import { serve } from './ipc';
import { appMenu, holdMenuWhileReloading, menuListening, setExports } from './menu';
import { projectFiles } from './projects';
import { saveFile } from './save';
import { settingsFile } from './settings';
import { checkUpdate, openRelease } from './update';

// Only the app's own origin, plus compiling WebAssembly for Pyodide: nothing inline, no eval, no other origin.
const CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "connect-src 'self'",
  "style-src 'self'",
  "img-src 'self'",
  "font-src 'self'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');
const ORIGIN = 'app://ceteris/';
const ROOT = app.isPackaged ? path.join(process.resourcesPath, 'web') : path.join(import.meta.dirname, '../web');
const MIME: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.mjs': 'text/javascript',
  '.css': 'text/css',
  '.wasm': 'application/wasm',
  '.json': 'application/json',
  '.zip': 'application/zip',
  '.whl': 'application/zip',
  '.woff2': 'font/woff2',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
};

// Test harness hooks, read only under --test-hooks: a throwaway settings folder, a file listing every request the
// session and main's fetch make, and a stub release feed. Under the switch with no feed there is no update check at all.
const testing = app.commandLine.hasSwitch('test-hooks');
const { CETERIS_USER_DATA, CETERIS_REQUEST_LOG, CETERIS_UPDATE_FEED } = testing ? process.env : {};
if (CETERIS_USER_DATA) app.setPath('userData', CETERIS_USER_DATA);
if (CETERIS_REQUEST_LOG) {
  const log = CETERIS_REQUEST_LOG;
  const send = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    appendFileSync(log, `main ${JSON.stringify({ url, headers: init?.headers ?? null, body: init?.body ?? null })}\n`);
    return send(input, init);
  };
}
const check = (version: string) => (!testing ? checkUpdate(version) : CETERIS_UPDATE_FEED ? checkUpdate(version, CETERIS_UPDATE_FEED) : null);

// The engine worker must keep full speed when the window is behind another app (SPEC §6).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } },
]);

let window: BrowserWindow | null = null;
// Set by app:quit, the renderer's word that its project is closed: nothing holds the quit after it.
let quitting = false;

/** While a project is open, a close or quit waits for the renderer to close it, which may ask to save (5.11). */
function holdFor(isOpen: () => boolean) {
  return (event: { preventDefault(): void }) => {
    if (quitting || !isOpen() || !window || window.webContents.isCrashed()) return;
    event.preventDefault();
    window.webContents.send('ceteris:app:closeRequested');
  };
}

function openWindow(hold: ReturnType<typeof holdFor>) {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    title: 'Ceteris',
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true },
  });
  const contents = window.webContents;
  holdMenuWhileReloading(contents);
  contents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
  window.on('close', hold);
  window.on('closed', () => {
    window = null;
  });
  void window.loadURL(`${ORIGIN}index.html`);
}

if (!app.requestSingleInstanceLock()) app.quit();
app.on('second-instance', () => {
  if (window?.isMinimized()) window.restore();
  window?.focus();
});
app.on('window-all-closed', () => {
  app.quit();
});

void app.whenReady().then(async () => {
  protocol.handle('app', async (request) => {
    const answer = (status: number, body: Uint8Array | string, type = 'text/plain') =>
      new Response(body, { status, headers: { 'content-type': type, 'content-security-policy': CSP } });
    const url = new URL(request.url);
    let file: string;
    try {
      file = path.join(ROOT, decodeURIComponent(url.pathname));
    } catch {
      return answer(400, 'Bad request');
    }
    if (url.host !== 'ceteris' || !file.startsWith(ROOT + path.sep)) return answer(404, 'Not found');
    const data = await readFile(file).catch(() => null);
    if (!data) return answer(404, 'Not found');
    return answer(200, data, MIME[path.extname(file)] ?? 'application/octet-stream');
  });

  // Main's own requests (Node's fetch, for the update check) don't pass through this filter.
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (CETERIS_REQUEST_LOG) appendFileSync(CETERIS_REQUEST_LOG, `${details.url.slice(0, 300)}\n`);
    callback({ cancel: !details.url.startsWith(ORIGIN) });
  });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });

  const userData = app.getPath('userData');
  const settings = settingsFile(userData);
  const projects = projectFiles({ userData, window: () => window, version: app.getVersion() });
  serve({
    'app:info': () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }),
    'app:checkUpdate': () => check(app.getVersion()),
    'app:openUpdate': ({ url }) => openRelease(url, (page) => shell.openExternal(page)),
    'app:quit': () => {
      quitting = true;
      app.quit();
    },
    'app:listening': () => {
      menuListening(window);
    },
    'settings:get': () => settings.get(),
    'settings:set': (value) => settings.set(value),
    'dataset:pick': () => (window ? pickDataset(window) : null),
    'menu:exports': (open) => {
      setExports(open);
    },
    'file:save': (input) => saveFile(window, input),
    'clipboard:table': ({ html, text }) => clipboard.write([new ClipboardItem({ 'text/html': html, 'text/plain': text })]),
    ...projects.handlers,
    'sidebar:set': async (layout) => {
      await projects.handlers['sidebar:set'](layout);
      Menu.setApplicationMenu(appMenu(() => window, layout));
    },
  });
  Menu.setApplicationMenu(appMenu(() => window, await projects.handlers['sidebar:get'](undefined)));
  const hold = holdFor(projects.isOpen);
  app.on('before-quit', hold);
  openWindow(hold);
});
