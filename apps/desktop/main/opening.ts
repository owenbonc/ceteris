import type { MenuCommand } from '@ceteris/contracts';
import type { App, WebContents } from 'electron';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Why file can't be opened as a project, or null when it can. */
async function unopenable(file: string): Promise<string | null> {
  if (!path.isAbsolute(file)) return 'it isn’t a full path to a file';
  if (path.extname(file).toLowerCase() !== '.ctrs') return 'it isn’t a Ceteris project (.ctrs)';
  const found = await stat(file).catch(() => null);
  if (!found) return 'it doesn’t exist';
  if (!found.isFile()) return 'it isn’t a file';
  return null;
}

/** A file:// URI, as Linux's desktop entry passes, as its path; one that isn't a local path stays a URI, which no check passes. */
function local(file: string): string {
  if (!/^file:/i.test(file)) return file;
  try {
    return fileURLToPath(file);
  } catch {
    return file;
  }
}

/** The files a launch asks for: its arguments after the app (after Electron and the app under a default app), less switches. */
export const launchPaths = (argv: string[], defaultApp: boolean): string[] => argv.slice(defaultApp ? 2 : 1).filter((arg) => !arg.startsWith('-'));

/** send: gives the renderer a command, held until it listens. */
export function fileRequests(send: (given: MenuCommand) => void) {
  const waiting = new Map<string, string>();
  // The requests the listening page was sent; null while no page listens, so the next page gets every one still waiting.
  let sent: Set<string> | null = null;
  const offer = () => {
    if (!sent) return;
    for (const request of waiting.keys()) {
      if (sent.has(request)) continue;
      send({ command: 'openRequested', request });
      sent.add(request);
    }
  };
  // Checks take turns, so the renderer hears of the files in the order they were asked for.
  let turn = Promise.resolve();
  return {
    request(given: string): Promise<void> {
      turn = turn
        .then(async () => {
          const file = local(given);
          const why = await unopenable(file);
          if (why) {
            send({ command: 'openFailed', message: `Ceteris couldn’t open “${path.basename(file)}”: ${why}.` });
            return;
          }
          waiting.set(randomUUID(), file);
          offer();
        })
        .catch((error: unknown) => {
          console.error('Ceteris couldn’t pass on a file to open:', error);
        });
      return turn;
    },
    /** The page has subscribed: it is sent every request not yet sent to it. */
    listening(): void {
      sent ??= new Set();
      offer();
    },
    /** The page is gone: its requests not yet taken wait for the next one. */
    reloading(): void {
      sent = null;
    },
    /** The path a request was sent with; each request gives it once. */
    take(request: string): string {
      const file = waiting.get(request);
      if (file === undefined) throw new Error('That file was already opened, or was never asked for.');
      waiting.delete(request);
      return file;
    },
    /** The page won't open a request, because the open project couldn't close. */
    drop(request: string): void {
      waiting.delete(request);
    },
  };
}

type FileRequests = ReturnType<typeof fileRequests>;

/** A reloaded or crashed page never takes what it was sent, so its requests go to the next page. */
export function holdRequestsWhileReloading(contents: WebContents, requests: FileRequests): void {
  const hold = () => {
    requests.reloading();
  };
  contents.on('did-start-loading', hold);
  contents.on('render-process-gone', hold);
}

/** macOS hands a double-clicked file to the running app here, and to a starting one possibly before ready. */
export function receiveOpenFile(app: App, requests: FileRequests): void {
  app.on('open-file', (event, file) => {
    event.preventDefault();
    void requests.request(file);
  });
}
