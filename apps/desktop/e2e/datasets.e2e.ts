// Data, Clean and Summary on the real app: WAGE1 from the File menu through all three steps, then a synthetic survey
// file with every health problem (criteria 2 and 3), added with the Datasets heading's plus.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample } from './support';

// Untracked: every state at Owen's full screen and at the smallest window (SPEC section 10).
const shots = path.join(import.meta.dirname, 'screenshots');

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
const errors: string[] = [];

type Root = { document: { documentElement: { matches: (selector: string) => boolean; scrollHeight: number } }; innerHeight: number };
/** Both window sizes, once the step's cross-fade has ended; at 1512 by 945 the page itself never scrolls. */
async function shoot(name: string) {
  for (const [width, height] of [
    [1512, 945],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction(() => !(globalThis as unknown as Root).document.documentElement.matches(':active-view-transition'));
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(shots, `datasets-${name}-${String(width)}.png`) });
    if (width === 1512) expect(await page.evaluate(() => (globalThis as unknown as Root).document.documentElement.scrollHeight <= (globalThis as unknown as Root).innerHeight)).toBe(true);
  }
  await page.setViewportSize({ width: 1512, height: 945 });
}

const next = (label: string) => page.getByRole('button', { name: label, exact: true }).click();
const pipeline = () => page.locator('.cl-flow');

// Every problem the health check looks for, with "None" a real category beside it (criteria 2 and 3).
const survey = [
  'id,income,hours,status,country',
  ...Array.from({ length: 60 }, (_, i) => {
    const income = i % 6 === 0 ? -99 : 1000 + i * 37;
    const hours = i % 10 === 3 ? '' : String(30 + (i % 15));
    const status = ['None', 'Employed', 'Retired', 'Student'][i % 4];
    return `${String(i + 1)},${String(income)},${hours},${String(status)},FR`;
  }),
  '60,3183,44,Student,FR',
  '60,3183,44,Student,FR',
].join('\n');

// Past the target size of 100,000 rows, so it loads with the speed warning and its grid must scroll to its last row.
const big = ['x,y,z', ...Array.from({ length: 120_000 }, (_, i) => `${String(i)},${String((i * 7) % 1000)},${String(i % 3)}`)].join('\n');

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-datasets-'));
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(dir, 'survey.csv'), survey);
  await writeFile(path.join(dir, 'big.csv'), big);
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  await ceteris.evaluate(({ dialog }) => {
    Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) });
  });
  await page.setViewportSize({ width: 1512, height: 945 });
});

/** The file the next file chooser answers with. */
const picks = (name: string) =>
  ceteris.evaluate(({ dialog }, file) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [file] }) });
  }, path.join(dir, name));

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Data shows WAGE1 with each column typed, lwage as the log of wage, and takes a source line', async () => {
  await openSample({ ceteris, page }, 'wage1');
  await expect(page.getByText('526 rows × 24 columns')).toBeVisible();
  await expect(page.getByRole('combobox', { name: 'Type of lwage' })).toHaveText(/log/);
  await expect(page.getByRole('combobox', { name: 'lwage is the log of' })).toHaveText(/wage/);
  await expect(page.getByRole('region', { name: /^Rows of .* as loaded/ }).locator('tbody tr').first()).toContainText('3.1');
  const source = page.getByRole('textbox', { name: /Where is this data from/ });
  await source.fill('Current Population Survey, 1976 (Wooldridge sample)');
  await source.press('Enter');
  await page.getByRole('textbox', { name: 'Description of educ' }).fill('years of education');
  await page.getByRole('textbox', { name: 'Description of educ' }).press('Enter');
  await shoot('data');
});

test('Clean on WAGE1: the health check passes, and a block is added, applied, turned off, moved and deleted', async () => {
  await next('Next: Clean');
  await expect(page.getByText(/0 missing values · no missing codes/)).toBeVisible();
  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Filter/ }).click();
  await page.getByRole('combobox', { name: 'Column', exact: true }).click();
  await page.getByRole('option', { name: 'wage', exact: true }).click();
  await page.getByRole('combobox', { name: 'Comparison' }).click();
  await page.getByRole('option', { name: '<', exact: true }).click();
  await page.getByRole('textbox', { name: 'Value' }).fill('20');
  await page.getByRole('button', { name: 'Add block' }).click();
  await expect(pipeline()).toContainText('wage < 20 · drops 6');
  await expect(pipeline().locator('.cl-used')).toHaveText('520');
  await shoot('clean-filter');

  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Drop duplicates/ }).click();
  await page.getByRole('button', { name: 'Add block' }).click();
  await expect(pipeline().locator('.cl-block')).toHaveCount(2);

  await page.getByRole('switch', { name: 'Filter on' }).click();
  await expect(pipeline()).toContainText('wage < 20 · off');
  await expect(pipeline().locator('.cl-used')).toHaveText('526');

  await page.getByRole('button', { name: /^Move Drop duplicates/ }).press('ArrowUp');
  await expect(pipeline().locator('.cl-block').first()).toContainText('Drop duplicates');
  await expect(page.getByRole('button', { name: /^Move Drop duplicates/ })).toBeFocused();

  await page.getByRole('button', { name: 'Delete Drop duplicates' }).click();
  await expect(pipeline().locator('.cl-block')).toHaveCount(1);
  await expect(pipeline()).toContainText('WAGE1, never changed');
  await shoot('clean');
});

test('Summary on WAGE1 shows statistics, a distribution and correlations, and a scatter plot of any pair', async () => {
  await next('Next: Summary');
  const stats = page.locator('.su-stats');
  await expect(stats.getByRole('row', { name: /^educ/ })).toContainText('12.56');
  await expect(page.getByRole('img', { name: /^Histogram of/ })).toBeVisible();
  await expect(page.locator('.su-corr tbody tr').first()).toBeVisible();
  await shoot('summary');
  await page.getByRole('button', { name: 'Scatter plot of any pair' }).click();
  await expect(page.getByText(/Raw correlation/)).toBeVisible();
  await expect(page.getByRole('img', { name: /^Scatter plot of/ })).toBeVisible();
  await shoot('summary-pair');
});

test('a second dataset gets its own steps, its overlap, and a health check that lists every problem with its block', async () => {
  await picks('survey.csv');
  await page.getByRole('button', { name: 'Add dataset' }).press('Enter');
  await expect(page.locator('.crumb')).toHaveText('Datasets · survey.csv', { timeout: 60_000 });
  await expect(page.getByText(/its rows with WAGE1/)).toBeVisible();
  // "None" is a category, so it is no missing value as loaded (criterion 2).
  await expect(page.getByRole('row', { name: /^status/ }).locator('td').last()).toHaveText('0');
  await shoot('data-second');

  await next('Next: Clean');
  const health = page.getByRole('region', { name: 'Data health check' });
  await expect(health).toContainText('income: −99 on 10 rows');
  await expect(health).toContainText('status: “None” on 15 rows');
  await expect(health).toContainText('hours: 6 missing values');
  await expect(health).toContainText('2 duplicate rows');
  await expect(health).toContainText('country never varies');
  await shoot('clean-health');

  await health.getByRole('listitem').filter({ hasText: '“None”' }).getByRole('button', { name: 'Mark as missing' }).click();
  await expect(health.getByRole('listitem').filter({ hasText: '“None”' })).toContainText('Mark as missing added');
  await expect(pipeline()).toContainText('status = "None" · 15 values changed');
  await health.getByRole('button', { name: 'Drop duplicates' }).click();
  await expect(pipeline()).toContainText('exact repeats · drops 2');
  await health.getByRole('button', { name: 'Drop missing' }).click();
  await expect(pipeline()).toContainText('hours · drops 6');
  await shoot('clean-handled');

  for (const name of ['Mark as missing', 'Drop duplicates', 'Drop missing']) await page.getByRole('button', { name: `Delete ${name}` }).click();
  await expect(pipeline().locator('.cl-block')).toHaveCount(0);
  await expect(pipeline().locator('.cl-used')).toHaveText('62');

  await next('Next: Summary');
  await expect(page.locator('.su-stats').getByRole('row', { name: /^income/ })).toBeVisible();
});

test('a file past the target size shows the Data skeleton while it loads, then the speed warning, and its grid reaches its last row', async () => {
  await picks('big.csv');
  await page.getByRole('button', { name: 'Add dataset' }).press('Enter');
  await expect(page.locator('.ds-loading')).toBeVisible();
  await expect(page.locator('.ds-loading')).toContainText('Reading big.csv');
  await page.screenshot({ path: path.join(shots, 'datasets-loading-1512.png'), animations: 'disabled' });
  await expect(page.locator('.crumb')).toHaveText('Datasets · big.csv', { timeout: 60_000 });
  await expect(page.getByText(/past the target size of 100,000 rows by 50 columns \(120,000 by 3\)/)).toBeVisible();
  const grid = page.getByRole('region', { name: /^Rows of big\.csv as loaded/ });
  // The e2e files see no DOM types; the grid is a scrolling element.
  await grid.evaluate((node: { scrollTop: number; scrollHeight: number }) => {
    node.scrollTop = node.scrollHeight;
  });
  await expect(grid.locator('tbody tr').filter({ hasText: '120,000' })).toContainText('119999');
  await shoot('data-big');
  expect(errors).toEqual([]);
});
