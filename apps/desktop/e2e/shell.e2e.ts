import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openSample, saveTo } from './support';

// Untracked: what the screens look like at Owen's full screen and at the smallest window (SPEC section 10).
const shots = path.join(import.meta.dirname, 'screenshots');

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
const errors: string[] = [];

// The viewport, not the window: a window this tall doesn't fit a screen with a title bar and menu bar.
const size = (width: number, height: number) => page.setViewportSize({ width, height });

type Root = { document: { documentElement: { matches: (selector: string) => boolean } } };
// A screenshot waits for the step's cross-fade to end, so it shows one screen.
async function shot(name: string) {
  await page.waitForFunction(() => !(globalThis as unknown as Root).document.documentElement.matches(':active-view-transition'));
  await page.screenshot({ path: path.join(shots, `${name}.png`) });
}
/** Clicks File › label in the app menu, as the user does. */
const file = (label: string) =>
  ceteris.evaluate(({ Menu }, item) => {
    const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === item);
    if (!found) throw new Error(`The File menu has no ${item}.`);
    // Electron types click loosely; the menu's handlers ignore their arguments.
    (found.click as () => void)();
  }, label);
const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-shell-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await size(1512, 945);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('the first launch shows the composer and the sample chips, and the sidebar only its two empty sections', async () => {
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'WAGE1' })).toBeVisible();
  await expect(sidebar().getByRole('heading')).toHaveText(['Groups', 'Projects']);
  await expect(sidebar().locator('.sess, .gh')).toHaveCount(0);
  expect(await page.evaluate(() => {
    const window = globalThis as unknown as { innerHeight: number; document: { documentElement: { scrollHeight: number } } };
    return window.document.documentElement.scrollHeight <= window.innerHeight;
  })).toBe(true);
  await shot('start-first-1512');
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-new-on-start-1512.png') });
  await size(1280, 800);
  await shot('start-first-1280');
  await size(1512, 945);
});

test('a question with a sample lands on Data with the estimand started, and the tree shows what was reached', async () => {
  await page.getByRole('textbox', { name: /Research question/ }).fill('What is the effect of education on wages?');
  await page.getByRole('button', { name: 'WAGE1' }).click();
  await expect(page.locator('.crumb')).toHaveText('Datasets · WAGE1', { timeout: 60_000 });
  await expect(page.getByRole('heading', { name: 'Data', level: 1 })).toBeVisible();
  const side = sidebar();
  // Named after its question; the estimand's own row stays a skeleton until its page is complete.
  await expect(side.getByRole('button', { name: 'What is the effect of education on wages?', exact: true })).toHaveCount(1);
  // Both sections are open, whichever one the user is in.
  await expect(side.getByRole('button', { name: 'Estimands' })).toHaveAttribute('aria-expanded', 'true');
  await expect(side.getByRole('button', { name: 'New estimand, being written' })).toBeVisible();
  await expect(side.getByRole('button', { name: 'Data', exact: true })).toHaveAttribute('aria-current', 'page');
  await shot('data-step-1512');
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-new-off-start-1512.png') });
  await size(1280, 800);
  await shot('data-step-1280');
  await size(1512, 945);
});

test('a group is created from the Groups heading’s plus, and dragging the project onto it files it there', async () => {
  await sidebar().getByRole('button', { name: 'Groups' }).hover();
  await sidebar().getByRole('button', { name: 'New group' }).click();
  const name = page.getByRole('textbox', { name: 'Name the new group' });
  await expect(name).toBeFocused();
  await name.fill('Dissertation');
  await name.press('Enter');
  const group = sidebar().getByRole('button', { name: 'Dissertation', exact: true });
  await expect(group).toBeVisible();
  await shot('sidebar-group-1512');

  const project = sidebar().getByRole('button', { name: 'What is the effect of education on wages?', exact: true });
  const from = await project.boundingBox();
  const to = await group.boundingBox();
  if (!from || !to) throw new Error('The rows are not on screen.');
  await page.mouse.move(from.x + 40, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 44, from.y + from.height / 2 - 6, { steps: 3 });
  await page.mouse.move(to.x + 60, to.y + to.height / 2, { steps: 8 });
  await page.mouse.move(to.x + 64, to.y + to.height / 2, { steps: 2 });
  await expect(page.locator('.drop-target')).toHaveCount(1);
  await expect(page.locator('.lift')).toBeVisible();
  await shot('sidebar-drag-1512');
  await page.mouse.up();
  // dnd-kit swallows clicks for 50ms after a drop, so a click that ends the drag doesn't also open the row.
  await page.waitForTimeout(100);
  await expect(page.locator('.lift')).toHaveCount(0);
  await expect.poll(async () => (await invoke(page, 'groups:list'))[0]?.projects).toHaveLength(1);
  await expect(sidebar().locator('[data-section="projects"] .sess')).toHaveCount(0);
  await shot('sidebar-filed-1512');
});

test('the sidebar collapses to the rail of actions and comes back as it was', async () => {
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  const rail = page.getByRole('complementary', { name: 'Sidebar, collapsed' });
  for (const label of ['Expand sidebar', 'New project', 'Import project', 'Search', 'Settings']) await expect(rail.getByRole('button', { name: label })).toBeVisible();
  await shot('rail-1512');
  await rail.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(sidebar().getByRole('button', { name: 'Dissertation', exact: true })).toBeVisible();
});

test('Settings switches the explanations, and Help has About with the engine, How to and every rule', async () => {
  await sidebar().getByRole('button', { name: 'Settings' }).click();
  const coin = page.getByRole('button', { name: 'Detailed explanations' }).first();
  await expect(coin).toHaveAttribute('aria-pressed', 'false');
  await coin.click();
  await expect(coin).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(async () => (await invoke(page, 'settings:get')).explanations).toBe('detailed');
  await coin.click();
  await shot('settings-1512');
  await page.getByRole('button', { name: 'About' }).click();
  await expect(page.getByText('Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6')).toBeVisible({ timeout: 60_000 });
  await shot('help-about-1512');
  await page.getByRole('button', { name: 'Read the full licence texts' }).click();
  const notices = page.getByRole('dialog', { name: 'Third-party notices' });
  await expect(notices).toContainText('statsmodels 0.14.6');
  await expect(notices).toContainText('Mozilla Public License Version 2.0');
  await expect(notices).toContainText('openblas (in scipy 1.18.0)');
  await page.waitForTimeout(400);
  await shot('help-notices-1512');
  const texts = notices.getByRole('region', { name: 'Licence texts' });
  await page.keyboard.press('Tab');
  await expect(texts).toBeFocused();
  await page.keyboard.press('PageDown');
  await expect.poll(() => texts.evaluate((element: { scrollTop: number }) => element.scrollTop)).toBeGreaterThan(0);
  await notices.getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'How to use Ceteris' }).click();
  await shot('help-howto-1512');
  await page.getByRole('button', { name: 'Why Ceteris works this way' }).click();
  await page.getByRole('button', { name: 'Contents' }).click();
  await expect(page.getByRole('menu')).toBeVisible();
  await page.waitForTimeout(250);
  await shot('help-why-contents-1512');
  await page.getByRole('menuitem', { name: 'Standard errors' }).click();
  await expect(page.getByRole('heading', { name: 'Standard errors' })).toBeFocused();
  await shot('help-why-1512');
  await size(1280, 800);
  await shot('help-why-1280');
  await size(1512, 945);
});

test('coming back to the start screen keeps the typed question; a question alone asks for a dataset', async () => {
  await sidebar().getByRole('button', { name: 'New project', exact: true }).click();
  const box = page.getByRole('textbox', { name: /Research question/ });
  await box.fill('Does a smaller class raise test scores?');
  await sidebar().getByRole('button', { name: 'Settings' }).click();
  await sidebar().getByRole('button', { name: 'New project', exact: true }).click();
  await expect(box).toHaveValue('Does a smaller class raise test scores?');
  await expect(page.getByRole('main').getByRole('button', { name: 'WAGE1' })).toHaveCount(0);
  await shot('start-1512');
  await box.press('Enter');
  await expect(page.getByRole('heading', { name: 'Now pick a dataset' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('main').getByText('Does a smaller class raise test scores?')).toBeVisible();
  await shot('pick-dataset-1512');
});

test('a group’s plus starts a project filed in it: the start screen’s picker names it, and its menu offers No group', async () => {
  const row = sidebar().getByRole('button', { name: 'Dissertation', exact: true });
  await row.hover();
  await sidebar().getByRole('button', { name: 'New project in Dissertation' }).click();
  const picker = page.getByRole('button', { name: 'Group: Dissertation' });
  await expect(picker).toBeVisible();
  await expect(page.getByText('Your data never leaves this device')).toHaveCount(0);
  await shot('start-in-group-1512');
  await picker.click();
  await expect(page.getByRole('menuitem', { name: 'No group' })).toBeVisible();
  await page.waitForTimeout(250);
  await shot('start-picker-menu-1512');
  await size(1280, 800);
  await shot('start-picker-menu-1280');
  await size(1512, 945);
  await page.keyboard.press('Escape');
  await expect(picker).toBeFocused();
});

test('File › Open sample dataset adds the sample to the open project', async () => {
  await openSample({ ceteris, page }, 'hprice1');
  await shot('sample-added-1512');
  await expect(sidebar().getByRole('button', { name: 'Steps of HPRICE1', exact: true })).toHaveAttribute('aria-expanded', 'true');
  expect(errors).toEqual([]);
});

test('Save As to a new file keeps the screen where it was; closing the project forgets it', async () => {
  await sidebar().getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Why Ceteris works this way' }).click();
  // The e2e build has no DOM types: the page's own scroll and event are reached through globalThis.
  type Scroller = { scrollTop: number; dispatchEvent: (event: unknown) => void };
  await expect(page.getByRole('heading', { name: 'Standard errors' })).toBeAttached();
  const body = page.locator('.set-body');
  const scrolled = () => body.evaluate((node) => (node as unknown as Scroller).scrollTop);
  await body.evaluate((node) => {
    const scroller = node as unknown as Scroller;
    scroller.scrollTop = 600;
    scroller.dispatchEvent(new (globalThis as unknown as { Event: new (type: string) => unknown }).Event('scroll'));
  });
  const recent = async () => (await invoke(page, 'project:recent')).map((r) => r.path);
  const first = path.join(dir, 'class.ctrs');
  const second = path.join(dir, 'class again.ctrs');
  await saveTo(ceteris, first);
  await file('Save');
  await expect.poll(recent).toContain(first);
  await saveTo(ceteris, second);
  await file('Save As…');
  await expect.poll(recent).toContain(second);
  await expect.poll(scrolled).toBe(600);
  await page.getByRole('button', { name: 'General' }).click();
  await page.getByRole('button', { name: 'Why Ceteris works this way' }).click();
  await expect.poll(scrolled).toBe(600);

  await file('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [target] }) });
  }, second);
  await file('Import Project…');
  await expect(page.locator('.crumb')).toBeVisible({ timeout: 60_000 });
  await sidebar().getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Why Ceteris works this way' }).click();
  await expect(page.getByRole('heading', { name: 'Standard errors' })).toBeAttached();
  expect(await scrolled()).toBe(0);
});

test('Move to group › New group opens the folded Groups section, and the field hands focus back to the row', async () => {
  await sidebar().getByRole('button', { name: 'Groups' }).click();
  await expect(sidebar().getByRole('button', { name: 'Groups' })).toHaveAttribute('aria-expanded', 'false');
  const name = 'Does a smaller class raise test scores?';
  // Saved twice under one name: the open one is the row that folds its tree.
  const row = sidebar().getByRole('button', { name, exact: true, expanded: true });
  await row.hover();
  await row.locator('xpath=..').getByRole('button', { name: `${name}: project menu` }).click();
  // By key: under load the pointer's path to the submenu can close it on the way.
  await page.getByRole('menuitem', { name: 'Move to group' }).press('ArrowRight');
  await page.getByRole('menuitem', { name: 'New group' }).press('Enter');
  const field = page.getByRole('textbox', { name: 'Name the new group' });
  await expect(field).toBeFocused();
  await field.fill('Chapter 2');
  await field.press('Enter');
  await expect.poll(async () => (await invoke(page, 'groups:list')).find((g) => g.name === 'Chapter 2')?.projects).toHaveLength(1);
  await expect(row).toBeFocused();
});

test('renaming a group hands focus back to its row; collapsing the sidebar focuses Expand', async () => {
  const group = sidebar().getByRole('button', { name: 'Chapter 2', exact: true });
  await group.hover();
  await sidebar().getByRole('button', { name: 'Chapter 2: group menu, rename, archive or delete' }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: 'Rename the group Chapter 2' });
  await field.fill('Chapter two');
  await field.press('Enter');
  await expect(sidebar().getByRole('button', { name: 'Chapter two', exact: true })).toBeFocused();

  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Expand sidebar' })).toBeFocused();
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  await expect(page.getByRole('button', { name: 'Collapse sidebar' })).toBeFocused();
  expect(errors).toEqual([]);
});

test('Import project cancelled leaves the open project open', async () => {
  // Only the open project's row folds its tree, so only it carries aria-expanded.
  const open = sidebar().locator('.sess[aria-expanded]');
  await expect(open).toHaveCount(1);
  const before = await open.getAttribute('data-row');
  await ceteris.evaluate(({ dialog }) => {
    const shown = globalThis as { picks?: number };
    shown.picks = 0;
    Object.assign(dialog, {
      showOpenDialog: () => {
        shown.picks = (shown.picks ?? 0) + 1;
        return Promise.resolve({ canceled: true, filePaths: [] });
      },
    });
  });
  await file('Import Project…');
  await expect.poll(() => ceteris.evaluate(() => (globalThis as { picks?: number }).picks)).toBe(1);
  await expect(open).toHaveAttribute('data-row', before ?? '');
});

test('Import project on the start screen files the chosen file in the picked group', async () => {
  const target = path.join(dir, 'class again.ctrs');
  await file('Close Project');
  const picker = page.getByRole('button', { name: 'Group: No group' });
  await picker.click();
  await page.getByRole('menuitemradio', { name: 'Dissertation' }).click();
  await expect(page.getByRole('button', { name: 'Group: Dissertation' })).toBeVisible();
  await ceteris.evaluate(({ dialog }, chosen) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [chosen] }) });
  }, target);
  await page.getByRole('button', { name: 'Import project' }).click();
  await expect(page.locator('.crumb')).toBeVisible({ timeout: 60_000 });
  await expect
    .poll(async () => {
      const opened = (await invoke(page, 'project:recent')).find((r) => r.path === target);
      return opened !== undefined && (await invoke(page, 'groups:list')).find((g) => g.name === 'Dissertation')?.projects.includes(opened.id);
    })
    .toBe(true);
});

test('⌘K opens Search over the app; typing, the arrows and Enter open an estimand in its project; Escape hands focus back', async () => {
  await file('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const settings = sidebar().getByRole('button', { name: 'Settings' });
  await settings.focus();
  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  await expect(palette).toBeVisible();
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  // Search appears at once: neither it nor its scrim animates.
  type Animated = { getAnimations(): unknown[]; ownerDocument: { querySelector(selector: string): Animated | null } };
  expect(await palette.evaluate((el) => [el as unknown as Animated, (el as unknown as Animated).ownerDocument.querySelector('.pal-scrim')].map((e) => e?.getAnimations().length))).toEqual([0, 0]);
  await page.waitForTimeout(300);
  await shot('search-1512');
  await page.keyboard.press('Escape');
  await expect(palette).toHaveCount(0);
  await expect(settings).toBeFocused();

  const search = sidebar().getByRole('button', { name: /^Search/ });
  await search.click();
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await page.keyboard.type('smaller class');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('ArrowRight');
  await expect(palette.getByRole('tab', { selected: true })).toHaveText('Estimands');
  await expect(palette.getByRole('option').first()).toContainText('Does a smaller class raise test scores?');
  await page.waitForTimeout(200);
  await shot('search-estimands-1512');
  // The palette is modal, so the sidebar is out of the accessibility tree while it is open.
  await expect(page.locator('.search-row')).not.toHaveClass(/cur/);
  await page.keyboard.press('Enter');
  await expect(palette).toHaveCount(0);
  // The estimand opens in its project, on its page, the first step under its row.
  const opened = sidebar().getByRole('button', { name: /^Does a smaller class raise test scores\? On HPRICE1/ });
  await expect(opened.locator('xpath=ancestor::div[@class="ent"]').getByRole('button', { name: 'Estimand', exact: true })).toHaveAttribute('aria-current', 'page', { timeout: 60_000 });
  expect(errors).toEqual([]);
});

test('an unopened project shows its stage and dataset, and renames from its row without opening', async () => {
  // HPRICE1's project, saved and closed, is a project that isn't open.
  await file('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await openSample({ ceteris, page }, 'hprice1');
  const first = path.join(dir, 'houses.ctrs');
  await saveTo(ceteris, first);
  await file('Save');
  await expect.poll(async () => (await invoke(page, 'project:recent')).map((r) => r.path)).toContain(first);
  await file('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const name = (await invoke(page, 'project:recent')).find((r) => r.path === first)?.name ?? '';
  const row = sidebar().getByRole('button', { name, exact: true });
  await expect(row).toHaveAttribute('aria-description', 'In Datasets, on HPRICE1');
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-unopened-1512.png') });
  await row.hover();
  await row.locator('xpath=..').getByRole('button', { name: `${name}: project menu` }).click();
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const field = page.getByRole('textbox', { name: `Rename the project ${name}` });
  await field.fill('House prices');
  await field.press('Enter');
  await expect(sidebar().getByRole('button', { name: 'House prices', exact: true })).toBeFocused();
  await expect.poll(async () => (await invoke(page, 'project:recent')).find((r) => r.path === first)?.name).toBe('House prices');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  expect(errors).toEqual([]);
});

/** Hovers each control at a row's right end and gives its centre's x, to the half pixel. */
async function column() {
  const centre = async (target: ReturnType<Page['locator']>, hover?: ReturnType<Page['locator']>) => {
    await (hover ?? target).hover();
    await expect(target).toBeVisible();
    const box = await target.boundingBox();
    if (!box) throw new Error('Not on screen.');
    return Math.round((box.x + box.width / 2) * 2) / 2;
  };
  const side = sidebar();
  const group = side.locator('.gh').first();
  const project = side.locator('.sess').first();
  return {
    fold: await centre(side.getByRole('button', { name: 'Collapse sidebar' })),
    searchKey: await centre(side.locator('.search-key'), side.locator('.search-row')),
    headingPlus: await centre(side.getByRole('button', { name: 'New group' }), side.getByRole('button', { name: 'Groups' })),
    groupPlus: await centre(side.locator('.pgrp .gplus').first(), group),
    projectDots: await centre(project.locator('xpath=..').locator('.hv'), project),
    groupDots: await centre(side.locator('.ov-group').first(), group),
  };
}

test('the fold button, Search’s key, a heading’s plus and a row’s dots and plus line up in one column, at both sizes', async () => {
  for (const [width, height] of [
    [1512, 945],
    [1280, 800],
  ] as const) {
    await size(width, height);
    const x = await column();
    expect([x.searchKey, x.headingPlus, x.groupPlus, x.projectDots]).toEqual([x.fold, x.fold, x.fold, x.fold]);
    // A group's dots sit one 28px slot to the left of its plus.
    expect(x.groupDots).toBe(x.fold - 28);
  }
  await size(1512, 945);
  await page.mouse.move(800, 400);
});

test('the column holds while the list overflows and shows its scrollbar', async () => {
  const added = [];
  for (let i = 1; i < 24; i++) added.push(await invoke(page, 'groups:create', { name: `Seminar week ${String(i)}` }));
  // The last through the heading's plus, which reloads the list on screen.
  await sidebar().getByRole('button', { name: 'Groups' }).hover();
  await sidebar().getByRole('button', { name: 'New group' }).click();
  await page.getByRole('textbox', { name: 'Name the new group' }).fill('Seminar week 24');
  await page.getByRole('textbox', { name: 'Name the new group' }).press('Enter');
  await expect(sidebar().getByRole('button', { name: 'Seminar week 24', exact: true })).toBeVisible();
  const list = sidebar().getByRole('navigation', { name: 'Projects' });
  expect(await list.evaluate((node) => {
    const box = node as unknown as { scrollHeight: number; clientHeight: number };
    return box.scrollHeight > box.clientHeight;
  })).toBe(true);
  for (const [width, height] of [
    [1512, 945],
    [1280, 800],
  ] as const) {
    await size(width, height);
    const x = await column();
    expect([x.searchKey, x.headingPlus, x.groupPlus, x.projectDots]).toEqual([x.fold, x.fold, x.fold, x.fold]);
  }
  await size(1512, 945);
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-overflow-1512.png') });
  for (const group of added) await invoke(page, 'groups:delete', { groupId: group.id });
  const last = sidebar().getByRole('button', { name: 'Seminar week 24', exact: true });
  await last.hover();
  await sidebar().getByRole('button', { name: 'Seminar week 24: group menu, rename, archive or delete' }).click();
  await page.getByRole('menuitem', { name: /Delete group/ }).click();
  await page.getByRole('button', { name: 'Delete group' }).click();
  await expect(sidebar().getByRole('button', { name: 'Seminar week 1', exact: true })).toHaveCount(0);
  await page.mouse.move(800, 400);
});

test('Search’s key shows only while its row is hovered or has keyboard focus', async () => {
  const key = sidebar().locator('.search-key');
  const row = sidebar().locator('.search-row');
  await page.mouse.move(800, 400);
  await expect(key).toBeHidden();
  await row.hover();
  await expect(key).toBeVisible();
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-search-hover-1512.png') });
  await page.mouse.move(800, 400);
  await expect(key).toBeHidden();
  await sidebar().getByRole('button', { name: 'New project', exact: true }).focus();
  await page.keyboard.press('Tab');
  await expect(row).toBeFocused();
  await expect(key).toBeVisible();
  await expect(row).toHaveAttribute('aria-keyshortcuts', /^(Meta|Control)\+K$/);
  await page.keyboard.press('Shift+Tab');
  await expect(key).toBeHidden();
});

test('the gap between the sections is larger than between rows and smaller than after the top actions', async () => {
  // From a row's bottom edge to the next heading's words, as the eye reads the gap.
  const gaps = await page.evaluate(() => {
    type Box = { top: number; bottom: number };
    type El = { getBoundingClientRect: () => Box; firstChild: unknown };
    type Doc = {
      querySelector: (s: string) => El | null;
      querySelectorAll: (s: string) => ArrayLike<El>;
      createRange: () => { selectNodeContents: (n: unknown) => void; getBoundingClientRect: () => Box };
    };
    const doc = (globalThis as unknown as { document: Doc }).document;
    const words = (heading: El) => {
      const range = doc.createRange();
      range.selectNodeContents(heading.firstChild);
      return range.getBoundingClientRect().top;
    };
    const headings = Array.from(doc.querySelectorAll('.side-sec .sech'));
    const sections = Array.from(doc.querySelectorAll('.side-sec'));
    // Two groups' rows, side by side in the Groups section.
    const rows = Array.from(doc.querySelectorAll('[data-section="groups"] .psec > .pgrp'));
    const search = doc.querySelector('.search-row');
    const [first, second] = headings;
    const [a, b] = rows;
    if (!first || !second || !search || !a || !b || !sections[0]) throw new Error('The sidebar is not as expected.');
    return {
      rows: b.getBoundingClientRect().top - a.getBoundingClientRect().bottom,
      sections: words(second) - sections[0].getBoundingClientRect().bottom,
      actions: words(first) - search.getBoundingClientRect().bottom,
    };
  });
  console.log(`Sidebar gaps: rows ${String(gaps.rows)}px, sections ${String(gaps.sections)}px, after the top actions ${String(gaps.actions)}px`);
  expect(gaps.rows).toBeLessThan(gaps.sections);
  expect(gaps.sections).toBeLessThan(gaps.actions);
});

test('the sidebar’s menu opens on a right-click; Sort by follows the pointer into its submenu; a row’s right-click opens its own menu', async () => {
  const list = sidebar().getByRole('navigation', { name: 'Projects' });
  const box = await list.boundingBox();
  if (!box) throw new Error('The list is not on screen.');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height - 20, { button: 'right' });
  const menu = page.getByRole('menu', { name: 'Sidebar menu' });
  await expect(menu).toBeVisible();
  await expect(menu.getByRole('menuitem')).toHaveText(['New project', 'New group', 'Sort by', 'Move Groups below Projects', 'Collapse all', 'Expand all']);
  await page.waitForTimeout(250);
  await shot('sidebar-menu-1512');
  // A real pointer crosses from the item to its submenu without the submenu closing under it.
  const sort = menu.getByRole('menuitem', { name: 'Sort by' });
  await sort.hover();
  const name = page.getByRole('menuitemradio', { name: 'Name' });
  await expect(name).toBeVisible();
  await expect(page.getByRole('menuitemradio', { name: 'Recent' })).toHaveAttribute('aria-checked', 'true');
  const from = await sort.boundingBox();
  const to = await name.boundingBox();
  if (!from || !to) throw new Error('The submenu is not on screen.');
  await page.mouse.move(from.x + from.width - 8, from.y + from.height / 2);
  await page.mouse.move(to.x + 20, to.y + to.height / 2, { steps: 12 });
  await page.waitForTimeout(250);
  await shot('sidebar-menu-sort-1512');
  await expect(name).toBeVisible();
  await page.mouse.click(to.x + 20, to.y + to.height / 2);
  await expect(menu).toHaveCount(0);
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).sort).toBe('name');

  const row = sidebar().locator('.sess').first();
  await row.click({ button: 'right' });
  await expect(page.getByRole('menu', { name: 'Project menu' })).toBeVisible();
  await expect(page.getByRole('menu', { name: 'Sidebar menu' })).toHaveCount(0);
  await page.waitForTimeout(250);
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-row-menu-1512.png') });
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);

  // From the keyboard: Shift+F10 on a focused heading.
  await sidebar().getByRole('button', { name: 'Groups' }).focus();
  await page.keyboard.press('Shift+F10');
  await expect(menu).toBeVisible();
  await size(1280, 800);
  await page.waitForTimeout(250);
  await shot('sidebar-menu-1280');
  await size(1512, 945);
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  expect(errors).toEqual([]);
});

/** View › … in the app menu, as the user clicks it; labels is the path below View. */
const viewMenu = (...labels: string[]) =>
  ceteris.evaluate(({ Menu }, path) => {
    let items = Menu.getApplicationMenu()?.items.find((m) => m.label === 'View')?.submenu?.items;
    let found;
    for (const label of path) {
      found = items?.find((m) => m.label === label);
      items = found?.submenu?.items;
    }
    if (!found) throw new Error(`The View menu has no ${path.join(' › ')}.`);
    const checked = found.checked;
    (found.click as () => void)();
    return checked;
  }, labels);

test('the View menu sorts the sidebar too, and its tick follows a sort chosen in the sidebar’s menu', async () => {
  // Name was chosen from the sidebar's menu in the test before.
  expect(await viewMenu('Sort Sidebar By', 'Name')).toBe(true);
  await viewMenu('Sort Sidebar By', 'Date created');
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).sort).toBe('created');
  await viewMenu('Sort Sidebar By', 'Name');
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).sort).toBe('name');
  const names = await sidebar().locator('[data-section="projects"] .sess .nm').allTextContents();
  expect(names).toEqual(names.toSorted((a, b) => a.localeCompare(b)));
});

test('a heading drags its whole section as a block, the other slides past once its middle is passed, and Alt with the arrows swaps them back', async () => {
  const sections = () => sidebar().locator('[data-section]').evaluateAll((all) => all.map((s) => (s as unknown as { dataset: { section: string } }).dataset.section));
  expect(await sections()).toEqual(['groups', 'projects']);
  const heading = sidebar().getByRole('button', { name: 'Groups' });
  const from = await heading.boundingBox();
  const groups = await sidebar().locator('[data-section="groups"]').boundingBox();
  const to = await sidebar().locator('[data-section="projects"]').boundingBox();
  if (!from || !groups || !to) throw new Error('The sections are not on screen.');
  const middle = to.y + to.height / 2;
  await page.mouse.move(from.x + 20, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 24, from.y + from.height / 2 + 6, { steps: 3 });
  // The block lifts and follows; short of Projects' middle, Projects stays.
  await page.mouse.move(from.x + 24, from.y + from.height / 2 + (middle - groups.y - groups.height) - 12, { steps: 6 });
  await expect(page.locator('.side-sec.block-lift')).toHaveCount(1);
  await expect(page.locator('.side-sec.block-slide')).toHaveCSS('translate', 'none');
  await expect(page.locator('.lift')).toHaveCount(0);
  // Past it, Projects slides up into Groups' place.
  await page.mouse.move(from.x + 24, from.y + from.height / 2 + (middle - groups.y - groups.height) + 12, { steps: 4 });
  await expect(page.locator('.side-sec.block-slide')).not.toHaveCSS('translate', 'none');
  await page.waitForTimeout(200);
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-section-drag-1512.png') });
  await page.mouse.up();
  await expect.poll(sections).toEqual(['projects', 'groups']);
  await expect(page.locator('.block-lift, .block-slide')).toHaveCount(0);
  // Said once, by the sidebar's own live region and by nothing else on the page.
  await expect(sidebar().locator('.sr-said')).toHaveText('Groups moved below Projects.');
  await expect(page.getByText('Groups moved below Projects.', { exact: true })).toHaveCount(1);
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).first).toBe('projects');
  await page.mouse.move(800, 400);
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-projects-first-1512.png') });

  // Let go short of the middle, it goes back.
  const back = await heading.boundingBox();
  if (!back) throw new Error('The heading is not on screen.');
  await page.mouse.move(back.x + 20, back.y + back.height / 2);
  await page.mouse.down();
  await page.mouse.move(back.x + 24, back.y + back.height / 2 - 20, { steps: 4 });
  await page.mouse.up();
  await expect.poll(sections).toEqual(['projects', 'groups']);
  await expect(sidebar().locator('.sr-said')).toHaveText('Groups put back.');
  await expect(page.getByText('Groups put back.', { exact: true })).toHaveCount(1);

  await heading.focus();
  await page.keyboard.press('Alt+ArrowUp');
  await expect.poll(sections).toEqual(['groups', 'projects']);
  await expect(heading).toBeFocused();
  await expect(sidebar().locator('.sr-said')).toHaveText('Groups moved above Projects.');
  await expect(page.getByText('Groups moved above Projects.', { exact: true })).toHaveCount(1);
});

test('a project archived from its menu, the open one too, leaves the sidebar with its file untouched, shows under Archived, and comes back; so does a whole group', async () => {
  const target = path.join(dir, 'houses.ctrs');
  const untouched = async () => {
    const { ino, mtimeMs } = await stat(target);
    return { bytes: await readFile(target), ino, mtimeMs };
  };
  const before = await untouched();
  const row = sidebar().getByRole('button', { name: 'House prices', exact: true });
  await row.hover();
  await row.locator('xpath=..').getByRole('button', { name: 'House prices: project menu' }).click();
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  await expect(row).toHaveCount(0);

  await page.keyboard.press('ControlOrMeta+k');
  const palette = page.getByRole('dialog', { name: 'Search' });
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await expect(palette.getByRole('option', { name: /House prices/ })).toHaveCount(0);
  await page.keyboard.press('ArrowLeft');
  await expect(palette.getByRole('tab', { selected: true })).toHaveText('Archived');
  await expect(palette.getByRole('option')).toHaveText([/House prices/]);
  await page.waitForTimeout(250);
  await shot('search-archived-1512');
  await size(1280, 800);
  await shot('search-archived-1280');
  await size(1512, 945);
  await page.keyboard.press('Shift+Enter');
  await expect(palette.getByRole('option')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(row).toBeVisible();
  expect(await untouched()).toEqual(before);

  // Archived again, opening it from Archived brings it back too.
  await row.hover();
  await row.locator('xpath=..').getByRole('button', { name: 'House prices: project menu' }).click();
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  await expect(row).toHaveCount(0);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Enter');
  await expect(page.locator('.crumb')).toBeVisible({ timeout: 60_000 });
  await expect(sidebar().getByRole('button', { name: 'House prices', exact: true })).toBeVisible();
  await expect.poll(() => invoke(page, 'project:archived')).toEqual([]);

  // The open project archives too: it closes as Close does, writing its file, and the start screen shows.
  const open = sidebar().locator('.sess[aria-expanded]');
  await open.hover();
  await open.locator('xpath=..').locator('.hv').click();
  await page.getByRole('menuitem', { name: /^Archive/ }).click();
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await expect(row).toHaveCount(0);
  await expect.poll(() => invoke(page, 'project:archived')).toHaveLength(1);
  await expect.poll(() => invoke(page, 'project:recoverable')).toEqual([]);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await page.keyboard.press('Shift+Enter');
  await expect(palette.getByRole('option')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(row).toBeVisible();

  // Archive group takes the group and its projects out of the sidebar; Search lists them under Archived, by group.
  const chapter = sidebar().getByRole('button', { name: 'Chapter two', exact: true });
  const houses = (await invoke(page, 'project:recent')).find((r) => r.name === 'House prices');
  const chapterId = (await invoke(page, 'groups:list')).find((g) => g.name === 'Chapter two')?.id;
  await invoke(page, 'groups:move', { projectId: houses?.id ?? '', groupId: chapterId ?? '' });
  await chapter.hover();
  await sidebar().getByRole('button', { name: 'Chapter two: group menu, rename, archive or delete' }).click();
  await page.getByRole('menuitem', { name: /^Archive group/ }).click();
  await expect(chapter).toHaveCount(0);
  await expect.poll(async () => (await invoke(page, 'groups:list')).find((g) => g.name === 'Chapter two')?.archived).toBe(true);
  await page.keyboard.press('ControlOrMeta+k');
  await expect(palette.getByRole('combobox', { name: 'Search' })).toBeFocused();
  await page.keyboard.press('ArrowLeft');
  await expect(palette.getByRole('option')).toHaveText([/^Chapter two/, /^House prices.*Chapter two/]);
  await page.keyboard.press('Shift+Enter');
  await expect(palette.getByRole('option')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(chapter).toBeVisible();
  await expect(row).toBeVisible();
  await expect.poll(() => invoke(page, 'project:archived')).toEqual([]);
  expect(errors).toEqual([]);
});

test('the section order and sort survive a restart', async () => {
  // Base UI unmounts the Search in a flushSync whose effects hand focus back in the same task, so once it has gone nothing moves focus.
  await expect(page.getByRole('dialog', { name: 'Search' })).toHaveCount(0);
  const groups = sidebar().getByRole('button', { name: 'Groups' });
  await groups.focus();
  await expect(groups).toBeFocused();
  await groups.press('Alt+ArrowDown');
  await expect.poll(async () => (await invoke(page, 'sidebar:get')).first).toBe('projects');
  await file('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await ceteris.close();
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  await size(1512, 945);
  await expect(sidebar().locator('[data-section]').first()).toHaveAttribute('data-section', 'projects');
  expect(await invoke(page, 'sidebar:get')).toEqual({ first: 'projects', sort: 'name', folded: { groups: false, projects: false } });
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-after-restart-1512.png') });
});
