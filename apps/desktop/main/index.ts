// Electron main: serves the app from app://ceteris/ under a strict CSP, refuses every other request, and answers IPC.
import { app, BrowserWindow, ClipboardItem, Menu, clipboard, dialog, nativeTheme, protocol, session, shell } from 'electron';
import { appendFileSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { askHandlers } from './asks';
import { pickDataset } from './dataset';
import { serve } from './ipc';
import { keepOffScreen, testHooks } from './hooks';
import { appMenu, command, holdMenuWhileReloading, menuListening, setExports } from './menu';
import { fileRequests, holdRequestsWhileReloading, launchPaths, receiveOpenFile } from './opening';
import { projectFiles } from './projects';
import { saveFile } from './save';
import { settingsFile } from './settings';
import { checkUpdate, openRelease } from './update';
import { MODE, bringForward, showWindow, windowOptions } from './window';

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

const hooks = testHooks(app.commandLine.hasSwitch('test-hooks'), process.env);
if (hooks.userData) app.setPath('userData', hooks.userData);
// Before any window exists, so the Dock never shows the app.
if (hooks.inactive) keepOffScreen(app, dialog, shell);
const { requestLog } = hooks;
if (requestLog) {
  const send = globalThis.fetch;
  globalThis.fetch = (input, init) => {
    const url = input instanceof Request ? input.url : String(input);
    appendFileSync(requestLog, `main ${JSON.stringify({ url, headers: init?.headers ?? null, body: init?.body ?? null })}\n`);
    return send(input, init);
  };
}

// The engine worker must keep full speed when the window is behind another app (SPEC §6).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } },
]);

let window: BrowserWindow | null = null;
// Set by app:quit, the renderer's word that its project is closed: nothing holds the quit after it.
let quitting = false;

/** While a project is open, a close or quit waits for the renderer to flush its changes and close it (5.11). */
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
    // Every step holds down to this size: the page scrolls, the bars stay pinned, nothing is cut off (section 10).
    minWidth: 1024,
    minHeight: 640,
    show: false,
    title: 'Ceteris',
    ...windowOptions(process.platform),
    webPreferences: {
      preload: path.join(import.meta.dirname, '../preload/index.cjs'),
      contextIsolation: true,
      sandbox: true,
      // Off macOS a renderer's spellchecker asks for hunspell dictionaries (SPEC §6).
      spellcheck: process.platform === 'darwin',
    },
  });
  const contents = window.webContents;
  holdMenuWhileReloading(contents);
  holdRequestsWhileReloading(contents, requests);
  contents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => {
    if (window) showWindow(window, hooks.inactive, process.platform);
  });
  window.on('close', hold);
  window.on('closed', () => {
    window = null;
  });
  void window.loadURL(`${ORIGIN}index.html`);
}

const requests = fileRequests((given) => {
  command(window, given);
});
const requestAll = (argv: string[]) => {
  for (const file of launchPaths(argv, process.defaultApp)) void requests.request(file);
};
receiveOpenFile(app, requests);
// One app: a second launch, as Windows and Linux start one for a double-click, hands its files to this one and quits.
if (app.requestSingleInstanceLock()) requestAll(process.argv);
else app.quit();
app.on('second-instance', (_event, argv) => {
  requestAll(argv);
  if (window) bringForward(window, hooks.inactive);
});
app.on('window-all-closed', () => {
  app.quit();
});

void app.whenReady().then(async () => {
  nativeTheme.themeSource = MODE;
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

  const ses = session.defaultSession;
  // Off macOS the spellchecker fetches hunspell dictionaries from Chromium's CDN (SPEC §6); macOS uses the OS's own.
  if (process.platform !== 'darwin') {
    ses.setSpellCheckerEnabled(false);
    // Disabled, it still loads the languages Electron fills from the OS locale at each launch; with none it fetches nothing.
    ses.setSpellCheckerLanguages([]);
  }
  if (requestLog) {
    ses.on('spellcheck-dictionary-download-begin', (_event, language) => {
      appendFileSync(requestLog, `spellcheck-dictionary-download-begin ${language}\n`);
    });
  }
  // Main's own requests (Node's fetch, for the update check) don't pass through this filter.
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (requestLog) appendFileSync(requestLog, `${details.url.slice(0, 300)}\n`);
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
    'app:checkUpdate': async () => {
      const found = hooks.feed ? await checkUpdate(app.getVersion(), hooks.feed) : null;
      if (requestLog) appendFileSync(requestLog, `answered app:checkUpdate ${JSON.stringify(found)}\n`);
      return found;
    },
    'app:openUpdate': ({ url }) => openRelease(url, (page) => shell.openExternal(page)),
    'app:quit': () => {
      quitting = true;
      app.quit();
    },
    'app:listening': () => {
      menuListening(window);
      requests.listening();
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
    ...askHandlers({ userData, settings, projects }),
    'app:openRequested': ({ request, versions }) => projects.handlers['project:open']({ path: requests.take(request), groupId: null, versions }),
    'app:openDropped': ({ request }) => {
      requests.drop(request);
    },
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
