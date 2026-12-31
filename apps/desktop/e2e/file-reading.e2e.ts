// How a file is read, on the real app (5.1, 5.2): a title above the names, an id and codes kept as text, a column with no
// name and a repeated one, and European amounts read as numbers in Clean.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openFile, saveTo } from './support';

// Untracked, at the smallest window and below it.
const shots = path.join(import.meta.dirname, 'screenshots');

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
const errors: string[] = [];

const survey = [
  'Survey 2019;;;;;',
  'zip;pay;share;id;;pay',
  ...Array.from({ length: 40 }, (_, i) => [i % 4 ? String(10 + i) : `00${String(i)}`, `1.${String(200 + i)},5`, `${String(i)}%`, i % 9 ? `12345678901234567${String(10 + i)}` : '', String(i % 7), String(i)].join(';')),
].join('\n');

async function shoot(name: string) {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `file-reading-${name}-${String(width)}.png`) });
  }
}

const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const fileMenu = (label: string) =>
  ceteris.evaluate(({ Menu }, item) => {
    const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === item);
    if (!found) throw new Error(`The File menu has no ${item}.`);
    (found.click as () => void)();
  }, label);
const row = () => page.getByLabel('First data row');
const notes = () => page.getByRole('list', { name: 'How the file was read' });
const next = (label: string) => page.getByRole('button', { name: label, exact: true }).click();

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-file-reading-'));
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(dir, 'survey.csv'), survey);
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Data flags names that landed in the data, and reads the file again from the row the user sets', async () => {
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [target] }) });
  }, path.join(dir, 'survey.csv'));
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await expect(row()).toHaveValue('2', { timeout: 60_000 });
  await expect(notes()).toContainText('5 columns have no name of their own in the file');
  await shoot('title');
  await row().fill('3');
  await row().press('Enter');
  await expect(page.getByText('40 rows × 6 columns')).toBeVisible();
  await expect(row()).toHaveValue('3');
  await expect(notes()).toContainText('the empty name is now Unnamed: 4, a repeated pay is now pay.1');
  await expect(notes()).toContainText('zip: kept as text, since it has leading zeros');
  await expect(notes()).toContainText('id: kept as text to keep every digit');
  await expect(notes()).toContainText('pay and share look like numbers but hold text');
  await expect(page.getByRole('region', { name: /as loaded$/ })).toContainText('1234567890123456711');
  await shoot('data');
  // The variables end inside their own card, never over the Preview under it.
  for (const [width, height] of [[1512, 945], [1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    const [card, table] = await Promise.all([page.locator('.ds-vars').boundingBox(), page.locator('.ds-vars > .ds-scroll').boundingBox()]);
    if (!card || !table) throw new Error('The variables are not on screen.');
    expect(table.y + table.height).toBeLessThanOrEqual(card.y + card.height);
  }
});

test('Read as number refuses what doesn’t fit the way it is told, and reads the column once it does', async () => {
  await page.getByRole('button', { name: 'Read as number' }).click();
  await page.getByRole('button', { name: 'Remove share' }).click();
  await page.getByRole('combobox', { name: 'Decimal mark' }).click();
  await page.getByRole('option', { name: 'Point, 1.5' }).click();
  await expect(page.getByText(/40 of the 40 values in pay are not written that way, such as '1.200,5'/)).toBeVisible();
  await shoot('refused');
  await page.getByRole('combobox', { name: 'Decimal mark' }).click();
  await page.getByRole('option', { name: 'Comma, 1,5' }).click();
  await page.getByRole('combobox', { name: 'Thousands separator' }).click();
  await page.getByRole('option', { name: 'Point, 1.234' }).click();
  await expect(page.getByRole('region', { name: 'Rows after the change' })).toContainText('1200.5');
  await page.getByRole('button', { name: 'Add block' }).click();
  await expect(page.locator('.cl-flow')).toContainText('pay, decimal comma, points for thousands · 40 values read');
  await shoot('clean');
  // Detailed's introduction takes a row of its own, side by side and stacked: no card runs over another.
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  for (const [width, height] of [[1512, 945], [1280, 800], [800, 700]] as const) {
    await page.setViewportSize({ width, height });
    const [intro, left, right] = await Promise.all(['> .teach', '> .cl-left', '> :last-child'].map((part) => page.locator(`.cl-step ${part}`).boundingBox()));
    if (!intro || !left || !right) throw new Error('Clean is not on screen.');
    expect(left.y).toBeGreaterThanOrEqual(intro.y + intro.height);
    if (width === 800) expect(right.y).toBeGreaterThanOrEqual(left.y + left.height);
    else expect(right.y).toBe(left.y);
  }
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await next('Back');
  await expect(page.getByRole('combobox', { name: 'Type of pay', exact: true })).toHaveText(/numeric/);
  await expect(page.getByText('· can’t change now, since Clean has a step')).toBeVisible();
  await expect(notes()).toContainText('share looks like numbers but holds text');
  await shoot('fixed');
});

test('a saved project reopens as it was read, and its log names what reading changed', async () => {
  const file = path.join(dir, 'survey.ctrs');
  await saveTo(ceteris, file);
  await fileMenu('Save');
  await expect.poll(() => invoke(page, 'project:recent').then((recent) => recent.some((r) => r.path === file))).toBe(true);
  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await openFile(ceteris, file);
  await expect(page.getByText('· can’t change now, since Clean has a step')).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('region', { name: /as loaded$/ })).toContainText('1234567890123456711');
  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const { project, log } = await invoke(page, 'project:open', { path: file, groupId: null, versions });
  await invoke(page, 'project:close', { projectId: project.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  expect(project.datasets[0]?.meta.reading.csv).toEqual({ separator: ';', encoding: 'utf-8-sig' });
  const [added, reread] = log;
  expect(added).toMatchObject({ type: 'datasetAdded', firstRow: 2 });
  expect(reread).toMatchObject({ type: 'datasetReread', firstRow: 3, renamed: [{ column: 'Unnamed: 4', was: '' }, { column: 'pay.1', was: 'pay' }] });
  expect(errors).toEqual([]);
});
