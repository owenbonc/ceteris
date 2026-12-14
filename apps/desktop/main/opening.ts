// Project files the operating system asks Ceteris to open (a double-click, 5.11): main checks each path and keeps it, and
// the renderer gets only a request id to open it by.
import type { MenuCommand } from '@ceteris/contracts';
import { randomUUID } from 'node:crypto';
import { stat } from 'node:fs/promises';
import path from 'node:path';

/** Why file can't be opened as a project, or null when it can. */
async function unopenable(file: string): Promise<string | null> {
  if (!path.isAbsolute(file)) return 'it isn’t a full path to a file';
  if (path.extname(file).toLowerCase() !== '.ctrs') return 'it isn’t a Ceteris project (.ctrs)';
  const found = await stat(file).catch(() => null);
  if (!found) return 'it doesn’t exist';
  if (!found.isFile()) return 'it isn’t a file';
  return null;
}

/** The files a launch asks for: its arguments after the app (after Electron and the app under a default app), less switches. */
export const launchPaths = (argv: string[], defaultApp: boolean): string[] => argv.slice(defaultApp ? 2 : 1).filter((arg) => !arg.startsWith('-'));

/** send: gives the renderer a command, held until it listens. */
export function fileRequests(send: (given: MenuCommand) => void) {
  const waiting = new Map<string, string>();
  // Checks take turns, so the renderer hears of the files in the order they were asked for.
  let turn = Promise.resolve();
  return {
    request(file: string): Promise<void> {
      turn = turn.then(async () => {
        const why = await unopenable(file);
        if (why) {
          send({ command: 'openFailed', message: `Ceteris couldn’t open “${path.basename(file)}”: ${why}.` });
          return;
        }
        const request = randomUUID();
        waiting.set(request, file);
        send({ command: 'openRequested', request });
      });
      return turn;
    },
    /** The path a request was sent with; each request gives it once. */
    take(request: string): string {
      const file = waiting.get(request);
      if (file === undefined) throw new Error('That file was already opened.');
      waiting.delete(request);
      return file;
    },
  };
}
