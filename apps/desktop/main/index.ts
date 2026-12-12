// Electron main: serves the app from app://ceteris/ under a strict CSP, refuses every other request, and answers IPC.
import { app, BrowserWindow, net, protocol, session } from 'electron';
import { appendFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { pickDataset } from './dataset';
import { serve } from './ipc';
import { projectHandlers } from './projects';
import { settingsFile } from './settings';
import { checkUpdate } from './update';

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

// Test harness hooks, unset in normal use: a throwaway settings folder, and a file listing every request the session makes.
const { CETERIS_USER_DATA, CETERIS_REQUEST_LOG } = process.env;
if (CETERIS_USER_DATA) app.setPath('userData', CETERIS_USER_DATA);

// The engine worker must keep full speed when the window is behind another app (SPEC §6).
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, codeCache: true } },
]);

let window: BrowserWindow | null = null;

function openWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    show: false,
    title: 'Ceteris',
    webPreferences: { preload: path.join(import.meta.dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true },
  });
  const contents = window.webContents;
  contents.on('will-navigate', (event) => {
    event.preventDefault();
  });
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  window.once('ready-to-show', () => window?.show());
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

void app.whenReady().then(() => {
  protocol.handle('app', async (request) => {
    const url = new URL(request.url);
    const file = path.join(ROOT, decodeURIComponent(url.pathname));
    if (url.host !== 'ceteris' || !file.startsWith(ROOT + path.sep)) return new Response('Not found', { status: 404 });
    const response = await net.fetch(pathToFileURL(file).href).catch(() => null);
    if (!response?.ok) return new Response('Not found', { status: 404 });
    return new Response(response.body, {
      headers: { 'content-type': MIME[path.extname(file)] ?? 'application/octet-stream', 'content-security-policy': CSP },
    });
  });

  // The protocol handler's own file:// reads of the bundle pass through this filter too.
  const bundle = `${pathToFileURL(ROOT).href}/`;
  const ses = session.defaultSession;
  ses.webRequest.onBeforeRequest((details, callback) => {
    if (CETERIS_REQUEST_LOG) appendFileSync(CETERIS_REQUEST_LOG, `${details.url.slice(0, 300)}\n`);
    callback({ cancel: !details.url.startsWith(ORIGIN) && !details.url.startsWith(bundle) });
  });
  ses.setPermissionRequestHandler((_contents, _permission, callback) => {
    callback(false);
  });

  const userData = app.getPath('userData');
  const settings = settingsFile(userData);
  serve({
    'app:info': () => ({
      version: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
    }),
    'app:checkUpdate': () => checkUpdate(app.getVersion()),
    'settings:get': () => settings.get(),
    'settings:set': (value) => settings.set(value),
    'dataset:pick': () => (window ? pickDataset(window) : null),
    ...projectHandlers({ userData, window: () => window }),
  });
  openWindow();
});
