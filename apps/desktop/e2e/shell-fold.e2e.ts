// The top bar's order, the sidebar's two folding sections and the macOS title strip (SPEC 4.1, §6), on three projects
// seeded with the domain's own functions: one in a group with a run to check, two in no group.
import type { ColumnMeta, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, newEstimand, reach, recordRun, setCard, threadOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openFile, saveTo } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'Among full-time workers in the 1976 Current Population Survey, how much does one more year of schooling raise hourly wages once experience, tenure, occupation, industry and region are held fixed, and is that return any different for women?';
const empty = createHash('sha256').update('[]').digest('hex');
const mac = process.platform === 'darwin';

let dir: string;
let userData: string;
let ceteris: ElectronApplication;
let page: Page;

const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
const heading = (name: 'Groups' | 'Projects') => sidebar().getByRole('button', { name, exact: true });
const under = (section: 'groups' | 'projects') => sidebar().locator(`[data-section="${section}"] :is(.sess, .gh) .nm`);

async function start() {
  ({ ceteris, page } = await launch(userData));
  await page.setViewportSize({ width: 1512, height: 945 });
}

/** A saved project on WAGE1, closed: checked has an estimand with a run, so it opens on Check; otherwise it reached Summary. */
async function seed(id: string, name: string, groupId: string | null, checked: boolean) {
  const bytes = await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const names = new TextDecoder().decode(bytes).split('\n')[0]?.trim().split(',') ?? [];
  const numeric = new Set(['wage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);
  const columns = names.map((n): ColumnMeta => (n === 'lwage' ? { name: n, kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } } : { name: n, kind: numeric.has(n) ? 'numeric' : 'binary' }));
  const created = createProject({ id, name, track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const step = (change: { project: Project; entries: LogEntry[] }): Project => {
    entries.push(...change.entries);
    return change.project;
  };
  let project = step(addDataset(created, { dataset: { meta: { name: 'WAGE1', format: 'sample', rows: 526, hash, columns }, clean: [], terms: [], overlap: [], recipeHistory: [] }, now: at(1) }));
  project = reach(reach(project, { dataset: hash, step: 'clean' }), { dataset: hash, step: 'summary' });
  if (checked) {
    project = step(newEstimand(project, { threadId: 't1', text: question, dataset: hash, now: at(2) }));
    project = editEstimand(project, {
      threadId: 't1',
      estimand: { text: question, outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(3) } },
      now: at(0),
    }).project;
    const run = { id: 'A', threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ', 'exper', 'tenure'], se: 'HC1' as const }, pipelineHash: empty, recipeHash: empty, tests: [] };
    project = step(recordRun(project, { run, clean: [], terms: [], n: 526, now: at(4) }));
    project = reach(reach(setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')) }), { threadId: 't1', step: 'model' }), { threadId: 't1', step: 'check' });
  }
  await invoke(page, 'project:create', { project: created, groupId });
  await invoke(page, 'project:addData', { projectId: id, hash, name: 'wage1.csv', bytes: new Uint8Array(bytes) });
  await invoke(page, 'project:appendLog', { projectId: id, entries });
  await invoke(page, 'project:write', { project });
  const file = path.join(dir, `${id}.ctrs`);
  await saveTo(ceteris, file);
  await invoke(page, 'project:save', { projectId: id, as: false, analysis: '', versions });
  await invoke(page, 'project:close', { projectId: id, analysis: '', versions, place: null });
}

/** Opens a seeded project as a double-click on its file would. */
async function open(id: string) {
  await openFile(ceteris, path.join(dir, `${id}.ctrs`));
  await expect(sidebar().locator('.sess[aria-expanded]')).toContainText(id === 'wages' ? 'Returns to education' : 'House prices', { timeout: 60_000 });
}

async function shoot(name: string, part?: string) {
  for (const [width, height] of [[1512, 945], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    // A heading's chevron is still turning just after its fold.
    await page.waitForFunction(() => (globalThis as unknown as { document: { getAnimations(): { playState: string }[] } }).document.getAnimations().every((animation) => animation.playState !== 'running'));
    await (part ? page.locator(part) : page).screenshot({ path: path.join(shots, `fold-${name}-${String(width)}.png`) });
  }
  await page.setViewportSize({ width: 1512, height: 945 });
}

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-fold-'));
  userData = path.join(dir, 'user-data');
  await mkdir(shots, { recursive: true });
  await start();
  const group = await invoke(page, 'groups:create', { name: 'Dissertation' });
  await seed('wages', 'Returns to education', group.id, true);
  await seed('houses', 'House prices', null, false);
  await seed('crime', 'Crime and police', null, false);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('the top bar names the step first, then its place: the dataset on Summary, the question alone on Check', async () => {
  await open('houses');
  await sidebar().getByRole('button', { name: 'Summary' }).click();
  await expect(page.locator('.top')).toHaveText('SummaryDatasets · WAGE1');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Summary');
  await shoot('topbar-dataset', '.top');

  await open('wages');
  const bar = page.locator('.top');
  await expect(bar.getByRole('heading', { level: 1 })).toHaveText('Check', { timeout: 60_000 });
  await expect(bar).toHaveText(`Check${question}`);
  await expect(bar).not.toContainText(/Specify|Conclude/);
  // The question is cut to fit and the step's name is not; the coin keeps its place at the right end.
  const widths = await bar.evaluate((node) => {
    type Box = { scrollWidth: number; clientWidth: number; getBoundingClientRect(): { right: number } };
    const find = (selector: string) => (node as unknown as { querySelector(s: string): Box }).querySelector(selector);
    const [title, crumb, coin] = [find('h1'), find('.crumb'), find('.coin')];
    return { titleCut: title.scrollWidth > title.clientWidth, crumbCut: crumb.scrollWidth > crumb.clientWidth, coinRight: coin.getBoundingClientRect().right, barRight: (node as unknown as Box).getBoundingClientRect().right };
  });
  expect(widths.titleCut).toBe(false);
  expect(widths.crumbCut).toBe(true);
  expect(widths.coinRight).toBeLessThanOrEqual(widths.barRight);
  await shoot('topbar-estimand', '.top');
  await bar.locator('.crumb').hover();
  await expect(page.locator('.tip')).toHaveText(question);
});

test('a folded section shows only the open project, and opening another swaps the one shown without unfolding', async () => {
  await expect(under('groups')).toHaveText(['Dissertation', 'Returns to education']);
  await expect(under('projects')).toHaveText(['House prices', 'Crime and police']);

  await heading('Projects').click();
  await expect(heading('Projects')).toHaveAttribute('aria-expanded', 'false');
  await expect(under('projects')).toHaveCount(0);
  await heading('Groups').focus();
  await page.keyboard.press('Enter');
  await expect(heading('Groups')).toHaveAttribute('aria-expanded', 'false');
  await expect(under('groups')).toHaveText(['Dissertation', 'Returns to education']);
  await expect(sidebar().getByRole('button', { name: 'Check' })).toHaveAttribute('aria-current', 'page');
  await shoot('sidebar-folded-open-in-group', '.side');

  await open('houses');
  await expect(under('projects')).toHaveText(['House prices']);
  await expect(under('groups')).toHaveCount(0);
  await expect(heading('Groups')).toHaveAttribute('aria-expanded', 'false');
  await expect(heading('Projects')).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar().getByRole('button', { name: 'Datasets' })).toBeVisible();
  await shoot('sidebar-folded-open-loose', '.side');

  // The plus still starts a group, unfolding Groups to name it; Escape leaves the fold open and the other one shut.
  await heading('Groups').hover();
  await sidebar().getByRole('button', { name: 'New group' }).click();
  await expect(sidebar().getByRole('textbox', { name: 'Name the new group' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(under('groups')).toHaveText(['Dissertation', 'Returns to education']);
  await expect(heading('Projects')).toHaveAttribute('aria-expanded', 'false');
  await heading('Groups').click();
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).folded).toEqual({ groups: true, projects: true });
});

test('the folds are kept when the app is opened again, with nothing under either heading while no project is open', async () => {
  await ceteris.close();
  await start();
  await expect(heading('Groups')).toHaveAttribute('aria-expanded', 'false');
  await expect(heading('Projects')).toHaveAttribute('aria-expanded', 'false');
  await expect(sidebar().locator('.sess, .gh')).toHaveCount(0);
  await shoot('sidebar-both-folded-none-open', '.side');

  await heading('Projects').click();
  await expect(under('projects')).toHaveText(['House prices', 'Crime and police']);
  await heading('Groups').click();
  await expect(under('groups').first()).toHaveText('Dissertation');
});

test('inside the open project nothing folds by itself, each row opens its last step, and both come back after a restart', async () => {
  await open('wages');
  // Functions, since a restart gives a new page.
  const estimand = () => sidebar().getByRole('button', { name: /^Among full-time workers/ });
  const wage1 = () => sidebar().getByRole('button', { name: 'WAGE1', exact: true });
  const estimandArrow = () => sidebar().getByRole('button', { name: /^Steps of Among full-time workers/ });
  const wage1Arrow = () => sidebar().getByRole('button', { name: 'Steps of WAGE1', exact: true });
  const top = () => page.locator('.top').getByRole('heading', { level: 1 });
  await expect(top()).toHaveText('Check', { timeout: 60_000 });
  await expect(sidebar().getByRole('button', { name: 'Datasets' })).toHaveAttribute('aria-expanded', 'true');
  await expect(sidebar().getByRole('button', { name: 'Estimands' })).toHaveAttribute('aria-expanded', 'true');
  await expect(estimandArrow()).toHaveAttribute('aria-expanded', 'true');
  await expect(estimand().locator('xpath=../..').locator('.steps > .nav')).toHaveText(['Estimand', 'Model', 'Check']);
  await shoot('sidebar-both-sections-open', '.side');

  // Every arrow of a kind that folds takes the pointer itself: a click at its centre folds and unfolds, and the page stays.
  const arrowsOf = {
    dataset: () => sidebar().getByRole('button', { name: 'Steps of WAGE1', exact: true }),
    estimand: () => sidebar().getByRole('button', { name: /^Steps of Among full-time workers/ }),
    project: () => sidebar().locator('.sess[aria-expanded] .tw'),
    group: () => sidebar().getByRole('button', { name: 'Dissertation', exact: true }).locator('.tw'),
  };
  const expandedOf = {
    dataset: arrowsOf.dataset,
    estimand: arrowsOf.estimand,
    project: () => sidebar().locator('.sess[aria-expanded]'),
    group: () => sidebar().getByRole('button', { name: 'Dissertation', exact: true }),
  };
  for (const kind of ['dataset', 'estimand', 'project', 'group'] as const) {
    for (const after of kind === 'dataset' ? ['true', 'false'] : ['false', 'true']) {
      const box = await arrowsOf[kind]().boundingBox();
      if (!box) throw new Error(`The ${kind}'s arrow is not on screen.`);
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(expandedOf[kind](), kind).toHaveAttribute('aria-expanded', after);
      await expect(top()).toHaveText('Check');
    }
  }

  await wage1().click();
  await expect(top()).toHaveText('Data');
  await expect(estimandArrow()).toHaveAttribute('aria-expanded', 'true');
  await sidebar().getByRole('button', { name: 'Summary', exact: true }).click();
  await expect(top()).toHaveText('Summary');
  await estimand().click();
  await expect(top()).toHaveText('Check');
  await wage1().click();
  await expect(top()).toHaveText('Summary');
  await shoot('sidebar-dataset-and-estimand-open', '.side');
  // The estimand's arrow folds it from the dataset, and the page stays where it is.
  await estimandArrow().click();
  await expect(estimandArrow()).toHaveAttribute('aria-expanded', 'false');
  await expect(estimand().locator('xpath=../..').locator('.steps')).toHaveCount(0);
  await expect(top()).toHaveText('Summary');
  await shoot('sidebar-other-entry-folded', '.side');
  await shoot('other-entry-folded');
  await estimandArrow().click();
  await expect(estimandArrow()).toHaveAttribute('aria-expanded', 'true');
  await sidebar().getByRole('button', { name: 'Estimands' }).click();
  await expect(estimand()).toHaveCount(0);
  // Kept in the app's settings, by project, never in its file.
  await expect.poll(async () => (await invoke(page, 'settings:get')).projectViews.wages?.open).not.toContain('estimands');

  await ceteris.close();
  await start();
  await open('wages');
  await expect(top()).toHaveText('Summary', { timeout: 60_000 });
  await expect(sidebar().getByRole('button', { name: 'Estimands' })).toHaveAttribute('aria-expanded', 'false');
  await expect(wage1Arrow()).toHaveAttribute('aria-expanded', 'true');
  await sidebar().getByRole('button', { name: 'Estimands' }).click();
  await estimand().click();
  await expect(top()).toHaveText('Check');
});

test('the sidebar resizes from its edge between 220 and 420 points and keeps its width; the window stops at 1024 × 640', async () => {
  const handle = () => sidebar().getByRole('separator', { name: 'Resize the sidebar' });
  const width = () => sidebar().evaluate((side) => Math.round((side as unknown as { getBoundingClientRect(): Box }).getBoundingClientRect().width));
  await expect(handle()).toHaveAttribute('aria-valuenow', '272');
  const box = await handle().boundingBox();
  if (!box) throw new Error('The handle is not on screen.');
  const drag = async (by: number) => {
    // Away from the rows first, so no row's tooltip is open over the edge.
    await page.mouse.move(800, 400);
    await expect(page.locator('.tip')).toHaveCount(0);
    const from = await handle().boundingBox();
    if (!from) throw new Error('The handle is not on screen.');
    // A step's view transition covers the page until it ends; the edge takes the press once it is the handle again.
    await expect.poll(() => page.evaluate(({ x, y }) => (globalThis as unknown as { document: { elementFromPoint(x: number, y: number): { className: string } | null } }).document.elementFromPoint(x, y)?.className, { x: from.x + from.width / 2, y: from.y + 200 })).toBe('side-handle');
    await page.mouse.move(from.x + from.width / 2, from.y + 200);
    await page.mouse.down();
    await page.mouse.move(from.x + from.width / 2 + by, from.y + 200, { steps: 6 });
    await page.mouse.up();
  };
  await drag(80);
  await expect(handle()).toHaveAttribute('aria-valuenow', '352');
  expect(await width()).toBe(352);
  await shoot('sidebar-wide');
  await drag(400);
  await expect(handle()).toHaveAttribute('aria-valuenow', '420');
  await handle().focus();
  await page.keyboard.press('ArrowLeft');
  await expect(handle()).toHaveAttribute('aria-valuenow', '404');
  // Diagnostic for the Linux-only loss of this drag: the failure prints the width, the selection and the events seen.
  await page.evaluate(() => {
    const g = globalThis as unknown as { log: string[]; document: { querySelector(s: string): unknown; addEventListener(t: string, f: (e: { target: { className?: string; nodeName: string }; pointerType?: string; buttons?: number }) => void, capture: boolean): void } };
    g.log = [];
    const handle = g.document.querySelector('.side-handle');
    for (const type of ['pointerdown', 'pointermove', 'pointerup', 'pointercancel', 'lostpointercapture', 'mousedown', 'mouseup', 'dragstart', 'selectstart', 'dblclick'])
      g.document.addEventListener(type, (e) => {
        const name = `${type}${e.target === handle ? '' : `@${e.target.className || e.target.nodeName}`}${e.buttons === undefined ? '' : `:${String(e.buttons)}`}`;
        if (g.log.at(-1) !== name) g.log.push(name);
      }, true);
  });
  await handle().dblclick();
  await expect(handle()).toHaveAttribute('aria-valuenow', '272');
  const selection = await page.evaluate(() => {
    const s = (globalThis as unknown as { getSelection(): { type: string; toString(): string } }).getSelection();
    return `${s.type}:${JSON.stringify(s.toString().slice(0, 20))}`;
  });
  await drag(-400);
  await expect
    .poll(async () => `${String(await handle().getAttribute('aria-valuenow'))} ${selection} ${await page.evaluate(() => (globalThis as unknown as { log: string[] }).log.join(' '))}`)
    .toMatch(/^220 /);
  await shoot('sidebar-narrow');
  await handle().focus();
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(handle()).toHaveAttribute('aria-valuenow', '252');
  await expect.poll(async () => (await invoke(page, 'settings:get')).sidebarWidth).toBe(252);

  await ceteris.close();
  await start();
  await expect(handle()).toHaveAttribute('aria-valuenow', '252');
  expect(await width()).toBe(252);
  await handle().dblclick();
  await expect.poll(async () => (await invoke(page, 'settings:get')).sidebarWidth).toBe(272);
  expect(await ceteris.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]?.getMinimumSize())).toEqual([1024, 640]);
});

test('at the smallest window a step scrolls and keeps its decision bar in view, and nothing runs off to the side', async () => {
  await open('wages');
  await expect(page.locator('.top').getByRole('heading', { level: 1 })).toHaveText('Check', { timeout: 60_000 });
  await page.setViewportSize({ width: 1024, height: 640 });
  const fits = () =>
    page.evaluate(() => {
      const window = globalThis as unknown as { innerWidth: number; innerHeight: number; document: { documentElement: { scrollWidth: number }; querySelector(s: string): { getBoundingClientRect(): { bottom: number; right: number } } | null } };
      const bar = window.document.querySelector('.decision-bar');
      return { wide: window.document.documentElement.scrollWidth <= window.innerWidth, bar: bar !== null && bar.getBoundingClientRect().bottom <= window.innerHeight && bar.getBoundingClientRect().right <= window.innerWidth };
    });
  expect(await fits()).toEqual({ wide: true, bar: true });
  await page.screenshot({ path: path.join(shots, 'fold-check-1024.png') });
  await page.setViewportSize({ width: 1512, height: 945 });
  // Check's work done, so opening another project next interrupts nothing.
  await expect(page.locator('.main .skeleton')).toHaveCount(0, { timeout: 60_000 });
});

type Box = { left: number; top: number; width: number; height: number };
type Element = { getBoundingClientRect(): Box; getAttribute(name: string): string | null; textContent: string };
type Window = {
  document: { querySelector(selector: string): Element | null; querySelectorAll(selector: string): Iterable<Element> };
  getComputedStyle(element: Element): { getPropertyValue(name: string): string };
  navigator: { windowControlsOverlay?: { getTitlebarAreaRect(): Box } };
};
/** The title strip, where the app starts under it, and every control that reaches into it. */
const frame = () =>
  page.evaluate(() => {
    const window = globalThis as unknown as Window;
    const box = (selector: string) => window.document.querySelector(selector)?.getBoundingClientRect();
    const strip = window.document.querySelector('.title-strip');
    if (!strip) throw new Error('The page has no title strip.');
    const { height } = strip.getBoundingClientRect();
    const controls = [...window.document.querySelectorAll(':is(button, a, input, select, textarea, [tabindex]):not([aria-hidden="true"])')];
    return {
      strip: height,
      nativeBar: window.navigator.windowControlsOverlay?.getTitlebarAreaRect().height ?? 0,
      region: window.getComputedStyle(strip).getPropertyValue('app-region'),
      title: strip.textContent,
      sidebarTop: box('.side')?.top,
      topBarTop: box('.top')?.top,
      markLeft: box('.brand-mark')?.left,
      scrimTop: box('.scrim')?.top,
      inStrip: controls.filter((control) => control.getBoundingClientRect().width > 0 && control.getBoundingClientRect().top < height).map((control) => control.getAttribute('aria-label') ?? control.textContent),
    };
  });

test('off macOS the window keeps its native frame: the page draws no title strip and the app starts at its top', async () => {
  test.skip(mac, 'macOS hides the title bar; the next test covers it');
  await open('houses');
  expect(await frame()).toMatchObject({ strip: 0, sidebarTop: 0, topBarTop: 0, markLeft: 18 });
});

test('on macOS a strip of the native title bar’s height drags the window and holds no control, and the app starts below it where it did', async () => {
  test.skip(!mac, 'only macOS hides the title bar');
  await open('houses');
  const windowed = await frame();
  // What macOS reports for the title bar it hid: 28px before macOS 26, taller since.
  const { nativeBar } = windowed;
  expect(nativeBar).toBeGreaterThanOrEqual(28);
  expect(windowed).toMatchObject({ strip: nativeBar, nativeBar, region: 'drag', title: 'Ceteris', sidebarTop: nativeBar, topBarTop: nativeBar, markLeft: 18, inStrip: [] });

  const coin = page.getByRole('button', { name: 'Detailed explanations' });
  await coin.click();
  await expect(coin).toHaveAttribute('aria-pressed', 'true');
  await coin.click();
  await expect(coin).toHaveAttribute('aria-pressed', 'false');
  await sidebar().getByRole('button', { name: 'Collapse sidebar' }).click();
  await page.getByRole('complementary', { name: 'Sidebar, collapsed' }).getByRole('button', { name: 'Expand sidebar' }).click();
  await sidebar().getByRole('button', { name: /^Search/ }).click();
  await expect(page.getByRole('dialog', { name: 'Search' })).toBeVisible();
  expect(await frame()).toMatchObject({ scrimTop: nativeBar, inStrip: [] });
  await page.keyboard.press('Escape');
  for (const [width, height] of [[1512, 945], [1280, 800]] as const) {
    await page.setViewportSize({ width, height });
    await page.screenshot({ path: path.join(shots, `fold-titlebar-${String(width)}.png`), clip: { x: 0, y: 0, width, height: 120 } });
  }
});

test('on macOS full screen takes the strip away with the traffic lights, as the native bar does, and leaving brings it back', async () => {
  test.skip(!mac, 'only macOS hides the title bar');
  // A page with a set viewport is never told its window went full screen, so this runs on a fresh launch.
  await ceteris.close();
  ({ ceteris, page } = await launch(userData));
  const { nativeBar } = await frame();
  await expect.poll(async () => (await frame()).sidebarTop).toBe(nativeBar);
  const entered = await ceteris.evaluate(({ BrowserWindow }) => {
    const window = BrowserWindow.getAllWindows()[0];
    return new Promise<boolean>((resolve) => {
      if (!window) {
        resolve(false);
        return;
      }
      const late = setTimeout(() => { resolve(false); }, 5000);
      window.once('enter-full-screen', () => { clearTimeout(late); resolve(true); });
      window.setFullScreen(true);
    });
  });
  test.skip(!entered, 'the window never entered full screen within 5 s (a locked screen or no window server), so there is nothing to check');
  await expect.poll(async () => (await frame()).strip, { timeout: 15_000 }).toBe(0);
  expect(await frame()).toMatchObject({ sidebarTop: 0, markLeft: 18 });
  await ceteris.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.setFullScreen(false); });
  await expect.poll(async () => (await frame()).strip, { timeout: 15_000 }).toBe(nativeBar);
});

test('on macOS a variable’s details card pushed up over the strip still takes its clicks there', async () => {
  test.skip(!mac, 'only macOS draws the strip');
  await open('wages');
  await sidebar().getByRole('button', { name: 'Model' }).click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.getByRole('group', { name: 'Variables not in the equation' }).getByRole('button', { name: /^female\./ }).click();
  const card = page.getByRole('dialog', { name: 'female, details' });
  await expect(card).toBeVisible();
  // Too short for the card beside its chip, so it shifts up to the window's edge.
  await page.setViewportSize({ width: 1280, height: 280 });
  const placed = () =>
    page.evaluate(() => {
      const window = globalThis as unknown as Window;
      const [strip, popup] = ['.title-strip', '.vcard'].map((selector) => window.document.querySelector(selector));
      if (!strip || !popup) throw new Error('The strip or the card is missing.');
      return { over: popup.getBoundingClientRect().top < strip.getBoundingClientRect().height, region: window.getComputedStyle(popup).getPropertyValue('app-region') };
    });
  await expect.poll(placed).toEqual({ over: true, region: 'no-drag' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1512, height: 945 });
});
