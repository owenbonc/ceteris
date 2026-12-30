// What every e2e suite needs: launching the built app on a throwaway settings folder, calling main as the store does,
// answering the save dialog, and starting a project from a bundled sample through the File menu.
import type { Channel, ChannelInput, ChannelOutput, CeterisApi, SampleName } from '@ceteris/contracts';
import { _electron as electron, expect, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import path from 'node:path';

type PageGlobal = typeof globalThis & { ceteris: CeterisApi };
export type Launched = { ceteris: ElectronApplication; page: Page };

export const packaged = path.join(
  import.meta.dirname,
  '../release',
  { darwin: `mac${process.arch === 'arm64' ? '-arm64' : ''}/Ceteris.app/Contents/MacOS/Ceteris`, win32: 'win-unpacked/Ceteris.exe' }[process.platform as string] ??
    `linux${process.arch === 'arm64' ? '-arm64' : ''}-unpacked/ceteris`,
);

/** The opt-in for the tests that must show a full-screen window, take the keyboard or use the system clipboard (SPEC §6). */
export const intrusive = process.env.CETERIS_E2E_INTRUSIVE === '1';
export const intrusiveOnly = 'it takes the screen, the keyboard or the clipboard, so it runs only with CETERIS_E2E_INTRUSIVE=1';

/** In a default run, a test reaching the system clipboard or full screen fails instead of touching the person at the machine. */
const refuseIntrusion = (ceteris: ElectronApplication) =>
  ceteris.evaluate(({ BrowserWindow, clipboard }, reason) => {
    const refuse = (what: string) => () => {
      throw new Error(`A test reached ${what}: ${reason}.`);
    };
    for (const [name, value] of Object.entries(clipboard)) if (typeof value === 'function') Object.assign(clipboard, { [name]: refuse(`clipboard.${name}`) });
    Object.assign(BrowserWindow.prototype, { setFullScreen: refuse('full screen') });
  }, intrusiveOnly);

/**
 * The packaged app under --test-hooks, its settings in userData, kept off the keyboard of whoever is using the machine
 * and its native dialogs off the screen, its window and Dock icon too on macOS (CETERIS_INACTIVE); env adds harness hooks such as CETERIS_REQUEST_LOG and
 * CETERIS_UPDATE_FEED. Without a feed it makes no update check, so no test reaches the real one. files: what the
 * operating system passes a launch for a double-click on Windows and Linux.
 */
export async function start(userData: string, env: Record<string, string> = {}, files: string[] = []): Promise<ElectronApplication> {
  const ceteris = await electron.launch({ executablePath: packaged, args: ['--test-hooks', ...files], env: { ...process.env, CETERIS_USER_DATA: userData, CETERIS_INACTIVE: '1', ...env } });
  // Playwright's evaluate reads main's performance global, which stays undefined, and every page request fails, if it is
  // read while Node loads it for main's first request: so nothing evaluates in main until main has served its page.
  await (await ceteris.firstWindow()).waitForURL('app://ceteris/index.html', { waitUntil: 'commit' });
  if (!intrusive) await refuseIntrusion(ceteris);
  return ceteris;
}

export async function launch(userData: string, env: Record<string, string> = {}, files: string[] = []): Promise<Launched> {
  const ceteris = await start(userData, env, files);
  const page = await ceteris.firstWindow();
  await page.waitForFunction(() => 'ceteris' in globalThis);
  return { ceteris, page };
}

/** Through the preload, as the store calls main; bytes cross as a plain array because evaluate serialises JSON-like values. */
export const invoke = <C extends Channel>(page: Page, channel: C, input?: ChannelInput<C>) =>
  page.evaluate(
    ([name, value, data]) => {
      const call = [name, data ? { ...(value as object), bytes: new Uint8Array(data) } : value] as Parameters<CeterisApi['invoke']>;
      return (globalThis as PageGlobal).ceteris.invoke(...call);
    },
    [channel, input, input && typeof input === 'object' && 'bytes' in input ? [...input.bytes] : null] as const,
  ) as Promise<ChannelOutput<C>>;

/** Picks the column `name` from the open variable menu, returning once that menu has closed, so the next menu opened is the only one. */
export async function pickVariable(page: Page, name: string): Promise<void> {
  const item = page.getByRole('menuitem', { name: new RegExp(`^${name}( |$)`) });
  const menu = page.getByRole('menu').filter({ has: item });
  await expect(menu).toBeVisible();
  await item.click();
  await expect(menu).toHaveCount(0);
}

/** Presses 10 px off the centre of a tick box or radio button, down and to the right: inside a target 24 px across, outside the 13 px drawn. */
export async function pressNear(page: Page, box: Locator): Promise<void> {
  // The mouse itself waits for nothing: a step still changing covers the page. A trial click also scrolls the box into view.
  await box.locator('..').click({ trial: true });
  const drawn = await box.boundingBox();
  if (!drawn) throw new Error('The box is not on screen.');
  await page.mouse.click(drawn.x + drawn.width / 2 + 10, drawn.y + drawn.height / 2 + 10);
}

/** Asks the app to open file as macOS does for a double-click on it, through main's own check and hold. */
export const openFile = (ceteris: ElectronApplication, file: string) =>
  ceteris.evaluate(({ app }, target) => {
    app.emit('open-file', { preventDefault: () => undefined }, target);
  }, file);

/** The next save dialog answers with file. */
export const saveTo = (ceteris: ElectronApplication, file: string) =>
  ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showSaveDialog: () => Promise.resolve({ canceled: false, filePath: target }) });
  }, file);

/** From now on main hands the clipboard's items to this list instead of the system clipboard. */
export const captureClipboard = (ceteris: ElectronApplication) =>
  ceteris.evaluateHandle(({ clipboard }) => {
    const written: Parameters<typeof clipboard.write>[0] = [];
    Object.assign(clipboard, { write: (items: typeof written) => { written.push(...items); } });
    return written;
  });

/**
 * File › Open Sample Dataset › name, as the user picks it: it starts a project on the sample, or adds the sample to the
 * open one, and lands on its Data step once the engine has read it.
 */
export async function openSample({ ceteris, page }: Launched, name: SampleName): Promise<void> {
  const label = name.toUpperCase();
  // The menu's command reaches only a shell already on screen, which listens for it.
  await expect(page.getByRole('main')).toBeVisible({ timeout: 60_000 });
  await ceteris.evaluate(({ Menu }, item) => {
    const file = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu;
    const samples = file?.items.find((m) => m.label === 'Open Sample Dataset')?.submenu;
    const sample = samples?.items.find((m) => m.label === item);
    if (!sample) throw new Error(`The File menu has no sample ${item}.`);
    // Electron types click loosely; the menu's handlers ignore their arguments.
    (sample.click as () => void)();
  }, label);
  await expect(page.getByRole('region', { name: `Rows of ${label} as loaded` })).toBeVisible({ timeout: 60_000 });
}

/** The words of the text a selector finds that wrap inside themselves, a letter or more on one line and the rest on another. */
export const brokenWords = (page: Page, selector: string) =>
  page.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].flatMap((root) => {
    const broken = [];
    for (const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT); walk.nextNode(); ) {
      for (const { 0: word, index } of walk.currentNode.data.matchAll(/\\S+/g)) {
        const range = document.createRange();
        range.setStart(walk.currentNode, index);
        range.setEnd(walk.currentNode, index + word.length);
        if (new Set([...range.getClientRects()].map((line) => Math.round(line.top))).size > 1) broken.push(word);
      }
    }
    return broken;
  })`);

/** The text of the sentences a selector finds that an ellipsis cuts, and the names in them that sit off the line of the words beside them. */
export const sentenceFaults = (page: Page, selector: string) =>
  page.evaluate<{ cut: string[]; offLine: string[] }>(`(() => {
    const sentences = [...document.querySelectorAll(${JSON.stringify(selector)})];
    const lines = (text) => {
      const range = document.createRange();
      range.selectNodeContents(text);
      return [...range.getClientRects()];
    };
    const texts = (el) => {
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const found = [];
      while (walker.nextNode()) found.push(walker.currentNode);
      return found;
    };
    const besideButOff = (a, b) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > a.height / 2 && Math.abs(a.bottom - b.bottom) > 1;
    return {
      cut: sentences.flatMap((el) => [...el.querySelectorAll('*')].filter((part) => part.scrollWidth > part.clientWidth && getComputedStyle(part).overflowX !== 'visible').map((part) => part.textContent)),
      offLine: sentences.flatMap((el) => {
        const words = [...el.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.data.trim()).flatMap(lines);
        return [...el.querySelectorAll('bdi')].filter((name) => texts(name).flatMap(lines).some((line) => words.some((word) => besideButOff(line, word)))).map((name) => name.textContent);
      }),
    };
  })()`);

/** What is wrong with the focused control's ring: that it has none, or each side a box around it cuts off, where the control itself shows. */
export const ringCuts = (page: Page) =>
  page.evaluate<string[]>(`(() => {
    if (document.activeElement === document.body || document.activeElement.hasAttribute('data-base-ui-focus-guard')) return [];
    const control = document.activeElement.getBoundingClientRect();
    const { outlineStyle, outlineWidth, outlineOffset } = getComputedStyle(document.activeElement);
    const ring = parseFloat(outlineWidth) + parseFloat(outlineOffset);
    const cuts = outlineStyle === 'none' ? ['no ring on ' + (document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent)] : [];
    for (let box = document.activeElement.parentElement; box; box = box.parentElement) {
      const { overflowX, overflowY, overflowClipMargin } = getComputedStyle(box);
      const margin = parseFloat(overflowClipMargin) || 0;
      const edge = box.getBoundingClientRect();
      const [left, top] = [edge.left + box.clientLeft, edge.top + box.clientTop];
      const sides = [
        ...(overflowX === 'visible' ? [] : [['left', control.left - left], ['right', left + box.clientWidth - control.right]]),
        ...(overflowY === 'visible' ? [] : [['top', control.top - top], ['bottom', top + box.clientHeight - control.bottom]]),
      ];
      for (const [side, room] of sides) if (room > -0.5 && room + margin < ring - 0.1) cuts.push(side + ' of ' + (document.activeElement.getAttribute('aria-label') ?? document.activeElement.textContent) + ' by ' + box.className);
    }
    return cuts;
  })()`);

/** Every card of Check in its group, in place of what needs the user (5.6); the choice stays while the project is open. */
export async function viewAll(page: Page): Promise<void> {
  const toggle = page.getByRole('button', { name: /^(View all assumptions|Show what needs you)$/ });
  await expect(toggle).toBeVisible({ timeout: 60_000 });
  if ((await toggle.textContent()) === 'View all assumptions') await toggle.click();
}
