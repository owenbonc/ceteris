import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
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
  // Closing an unsaved project asks Save, Don't save or Cancel: these tests answer Don't save.
  await ceteris.evaluate(({ dialog }) => {
    Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) });
  });
  await size(1512, 945);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('the first launch shows the composer and the sample chips, and nothing else in the sidebar', async () => {
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'WAGE1' })).toBeVisible();
  await expect(sidebar().getByRole('heading')).toHaveCount(0);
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
  await expect(side.getByRole('button', { name: 'New estimand, being written' })).toHaveCount(0);
  await side.getByRole('button', { name: 'Estimands' }).click();
  await expect(side.getByRole('button', { name: 'New estimand, being written' })).toBeVisible();
  await expect(side.getByRole('button', { name: 'Data', exact: true })).toHaveAttribute('aria-current', 'page');
  await shot('data-step-1512');
  await page.locator('.side').screenshot({ path: path.join(shots, 'sidebar-new-off-start-1512.png') });
  await size(1280, 800);
  await shot('data-step-1280');
  await size(1512, 945);
});

test('a group is created from New’s second button, and dragging the project onto it files it there', async () => {
  await sidebar().getByRole('button', { name: 'Import a project or start a group' }).click();
  await page.getByRole('menuitem', { name: 'New group' }).click();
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
  const groups = await invoke(page, 'groups:list');
  expect(groups[0]?.projects).toHaveLength(1);
  await expect(page.getByRole('heading', { name: 'Projects' })).toHaveCount(0);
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
  expect((await invoke(page, 'settings:get')).explanations).toBe('detailed');
  await coin.click();
  await shot('settings-1512');
  await page.getByRole('button', { name: 'About' }).click();
  await expect(page.getByText('Python 3.14.2, pandas 3.0.2, statsmodels 0.14.6')).toBeVisible({ timeout: 60_000 });
  await shot('help-about-1512');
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
  await expect(sidebar().locator('.stg', { hasText: 'HPRICE1' })).toHaveAttribute('aria-expanded', 'true');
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
  await sidebar().getByRole('button', { name: 'Chapter 2: group menu, rename or delete' }).click();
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
  const opened = (await invoke(page, 'project:recent')).find((r) => r.path === target);
  await expect.poll(async () => (await invoke(page, 'groups:list')).find((g) => g.name === 'Dissertation')?.projects).toContain(opened?.id);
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
  // The estimand opens in its project, on its page.
  await expect(sidebar().getByRole('button', { name: /^Does a smaller class raise test scores\? On HPRICE1/ })).toHaveAttribute('aria-current', 'page', { timeout: 60_000 });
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
  expect((await invoke(page, 'project:recent')).find((r) => r.path === first)?.name).toBe('House prices');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  expect(errors).toEqual([]);
});
