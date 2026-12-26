// The --test-hooks switch (SPEC §6): it only redirects the data folder, the request log, the update feed and the asks
// of Claude, and can keep the app off the screen and away from the keyboard.
import type { App, Dialog, Shell } from 'electron';
import { LATEST } from './update';

/**
 * feed: the release feed to check, or null for no check at all; recordings: the folder of recorded answers that stands in
 * for Anthropic (P3.12); inactive: the app stays off the screen (keepOffScreen).
 */
export type Hooks = { userData: string | undefined; requestLog: string | undefined; feed: string | null; recordings: string | undefined; inactive: boolean };

/** The harness's redirects, read from env only under the switch. */
export function testHooks(enabled: boolean, env: Record<string, string | undefined>): Hooks {
  if (!enabled) return { userData: undefined, requestLog: undefined, feed: LATEST, recordings: undefined, inactive: false };
  return {
    userData: env.CETERIS_USER_DATA || undefined,
    requestLog: env.CETERIS_REQUEST_LOG || undefined,
    feed: env.CETERIS_UPDATE_FEED || null,
    recordings: env.CETERIS_AGENT_FIXTURES || undefined,
    inactive: Boolean(env.CETERIS_INACTIVE),
  };
}

const CREDENTIALS = ['authorization', 'x-api-key'];

/** One request of main's own as the request log keeps it, without the headers that carry a credential (rule 9). */
export function loggedRequest(input: string | URL | Request, init?: RequestInit): string {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  const headers = [...new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined))].filter(([name]) => !CREDENTIALS.includes(name));
  return `main ${JSON.stringify({ url, headers: Object.fromEntries(headers), body: init?.body ?? null })}\n`;
}

/**
 * Under the inactive hook nothing reaches the person at the machine: no Dock icon, and a native dialog, Finder or the
 * browser that a test hasn't answered fails it instead of appearing. A test answers the ones it reaches by replacing them.
 */
export function keepOffScreen(app: Pick<App, 'dock'>, dialog: Dialog, shell: Shell): void {
  app.dock?.hide();
  const fail = (what: string) => () => {
    const message = `A test reached ${what} without answering it: --test-hooks keeps it off the screen.`;
    console.error(message);
    throw new Error(message);
  };
  const rejected = (what: string) => () => Promise.resolve().then(fail(what));
  Object.assign(dialog, {
    showOpenDialog: rejected('the open dialog'),
    showOpenDialogSync: fail('the open dialog'),
    showSaveDialog: rejected('the save dialog'),
    showSaveDialogSync: fail('the save dialog'),
    showMessageBox: rejected('a message box'),
    showMessageBoxSync: fail('a message box'),
    showCertificateTrustDialog: rejected('the certificate trust dialog'),
    // Electron's own dialog for an uncaught main-process error calls this; the harness keeps the app's output.
    showErrorBox: (title: string, content: string) => {
      console.error(`${title}\n${content}`);
    },
  } satisfies Partial<Dialog>);
  Object.assign(shell, { openExternal: rejected('the browser'), showItemInFolder: fail('Finder') } satisfies Partial<Shell>);
}
