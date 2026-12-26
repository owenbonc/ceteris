// Data, Clean and Summary on the real app: WAGE1 from the File menu through all three steps, then a synthetic survey
// file with every health problem (criteria 2 and 3), added with the Datasets heading's plus.
import type { OpenedProject } from '@ceteris/contracts';
import { addDataset, createProject, lock } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openFile, openSample, pickVariable, saveTo } from './support';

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

// A column name far longer than any cell can show, with missing values so Clean offers a Drop missing block on it.
const LONG = 'gap_in_the_reported_number_of_hours_worked_per_week_in_the_main_job_last_year_in_total';
const long = [`${LONG},y`, ...Array.from({ length: 20 }, (_, i) => `${i % 4 === 0 ? '' : String(1 + i)},${String(i)}`)].join('\n');

// Past the target size of 100,000 rows, so it loads with the speed warning and its grid must scroll to its last row.
const big = ['x,y,z', ...Array.from({ length: 120_000 }, (_, i) => `${String(i)},${String((i * 7) % 1000)},${String(i % 3)}`)].join('\n');

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-datasets-'));
  await mkdir(shots, { recursive: true });
  await writeFile(path.join(dir, 'survey.csv'), survey);
  await writeFile(path.join(dir, 'big.csv'), big);
  await writeFile(path.join(dir, 'long.csv'), long);
  await writeFile(path.join(dir, 'headers.csv'), 'wage,educ\n');
  await copyFile(path.join(import.meta.dirname, '../../../engine/tests/fixtures/synthetic.xls'), path.join(dir, 'synthetic.xls'));
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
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

  await page.getByRole('switch', { name: 'Filter: wage < 20' }).click();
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
  // The correlation table starts with the first six number columns, and the user's choice replaces them (5.3).
  const columns = page.getByRole('button', { name: 'Columns to correlate' });
  await expect(columns).toContainText('6 columns');
  await expect(page.locator('.su-corr tbody tr')).toHaveCount(6);
  await columns.click();
  await page.getByRole('menuitemcheckbox', { name: 'wage', exact: true }).click();
  await page.keyboard.press('Escape');
  await expect(page.locator('.su-corr tbody tr')).toHaveCount(5);
  await shoot('summary');
  await page.getByRole('button', { name: 'Scatter plot of any pair' }).click();
  await expect(page.getByText(/Raw correlation/)).toBeVisible();
  await expect(page.getByRole('img', { name: /^Scatter plot of/ })).toBeVisible();
  await shoot('summary-pair');
});

const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });

const fileMenu = (label: string) =>
  ceteris.evaluate(({ Menu }, item) => {
    const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === item);
    if (!found) throw new Error(`The File menu has no ${item}.`);
    (found.click as () => void)();
  }, label);

/** The saved project as main reads it, opened and closed again without the window seeing it. */
async function saved(file: string, change?: (opened: OpenedProject) => Promise<void>): Promise<OpenedProject> {
  const opened = await invoke(page, 'project:open', { path: file, groupId: null, versions });
  await change?.(opened);
  await invoke(page, 'project:close', { projectId: opened.project.id, file: { analysis: { python: '', stata: '' }, versions }, place: null });
  return opened;
}

const reopen = async (file: string) => {
  await openFile(ceteris, file);
  await expect(sidebar().getByRole('button', { name: 'Datasets', exact: true })).toBeVisible({ timeout: 60_000 });
};

// A section folds by its heading; a dataset's entry by its arrow, which comes after the project's row of the same name.
const unfold = async (label: string) => {
  const arrow = sidebar().getByRole('button', { name: `Steps of ${label}`, exact: true });
  const button = (await arrow.count()) > 0 ? arrow : sidebar().getByRole('button', { name: label, exact: true }).last();
  if ((await button.getAttribute('aria-expanded')) !== 'true') await button.click();
};
const toDataset = async (name: string, step: string) => {
  await unfold('Datasets');
  await unfold(name);
  await sidebar().getByRole('button', { name: step, exact: true }).first().click();
};

test('an estimand on WAGE1 leads Summary with its pair; after its look a Clean change asks rule 3’s question and is recorded', async () => {
  await next('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill('What is the return to a year of education?');
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
  await pickVariable(page, 'lwage');
  await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
  await pickVariable(page, 'educ');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();

  await toDataset('WAGE1', 'Summary');
  const lead = page.getByRole('region', { name: 'The outcome against the variable of interest' });
  await expect(lead.getByRole('combobox', { name: 'Vertical axis' })).toHaveText(/lwage/);
  await expect(lead.getByRole('combobox', { name: 'Horizontal axis' })).toHaveText(/educ/);
  await expect(lead).toContainText(/Raw correlation 0\.4/);
  // The correlation table starts with the pair, then the first number columns, six in all (5.3).
  await expect(page.locator('.su-corr tbody tr')).toHaveCount(6);
  await expect(page.locator('.su-corr tbody tr td:first-child').nth(0)).toHaveText('lwage');
  await expect(page.locator('.su-corr tbody tr td:first-child').nth(1)).toHaveText('educ');
  await shoot('summary-lead');

  await next('Next: Estimand');
  await page.getByRole('button', { name: 'No others' }).click();
  await page.getByRole('button', { name: 'Next: Model' }).click();
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await expect(page.locator('.res-table')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.res-pairs dd').first()).toHaveText('526');

  // A Clean change after a run: Model says so and estimates on the new data; the old data reopens its run (5.5).
  const toggleFilter = async () => {
    await toDataset('WAGE1', 'Clean');
    await page.getByRole('switch', { name: 'Filter: wage < 20' }).click();
    await unfold('Estimands');
    await sidebar().getByRole('button', { name: /^What is the return to a year of education\?/ }).click();
    await page.locator('.steps').getByRole('button', { name: 'Model', exact: true }).click();
  };
  await toggleFilter();
  await expect(page.getByText('Data changed since Run 1. Showing Run 1.')).toBeVisible();
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await expect(page.locator('.res-pairs dd').first()).toHaveText('520', { timeout: 60_000 });
  await expect(page.getByText(/changed since Run/)).toHaveCount(0);
  await toggleFilter();
  await expect(page.getByText('Data changed since Run 2. Showing Run 2.')).toBeVisible();
  await shoot('model-data-changed');
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await expect(page.locator('.res-pairs dd').first()).toHaveText('526', { timeout: 60_000 });
  await expect(page.locator('.res-run')).toHaveText(/^Run 1:/);
  await expect(page.getByText(/changed since Run/)).toHaveCount(0);

  // Locked and looked at as the store's lock records it, on the saved file, since Check's Lock lives in another worktree.
  const file = path.join(dir, 'wage1.ctrs');
  await saveTo(ceteris, file);
  await fileMenu('Save');
  await expect.poll(() => invoke(page, 'project:recent').then((recent) => recent.some((r) => r.path === file))).toBe(true);
  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await saved(file, async ({ project, log }) => {
    const [thread, run] = [project.threads[0], project.runs[0]];
    if (!thread || !run) throw new Error('The estimand has no run.');
    const at = new Date().toISOString();
    const locked = lock(project, { threadId: thread.id, runId: run.id, openCards: [], now: at, log });
    await invoke(page, 'project:appendLog', { projectId: project.id, entries: [...locked.entries, { type: 'look', at, runId: run.id, threadId: thread.id }] });
    await invoke(page, 'project:write', { project: locked.project });
    await invoke(page, 'project:save', { projectId: project.id, as: false, analysis: { python: '', stata: '' }, versions });
  });
  await reopen(file);

  // After the lock, a Rename of a column the run doesn't read says nothing on Model; one of a column it reads says Data
  // changed (5.5), and a new SE type estimates it under the new name.
  const renameTo = async (column: RegExp, name: string, blocks: number) => {
    await toDataset('WAGE1', 'Clean');
    await page.getByRole('button', { name: 'Add a block' }).click();
    await page.getByRole('menuitem', { name: /^Rename/ }).click();
    await page.getByRole('combobox', { name: 'Column to rename' }).click();
    await page.getByRole('option', { name: column }).click();
    await page.getByRole('textbox', { name: 'New name' }).fill(name);
    await page.getByRole('button', { name: 'Add block' }).click();
    await expect(pipeline().locator('.cl-block')).toHaveCount(blocks);
    await unfold('Estimands');
    await sidebar().getByRole('button', { name: /^What is the return to a year of education\?/ }).click();
    await page.locator('.steps').getByRole('button', { name: 'Model', exact: true }).click();
    await expect(page.locator('.res-run')).toHaveText(/^Run 1:/, { timeout: 60_000 });
  };
  await renameTo(/^tenure/, 'tenure_years', 2);
  await expect(page.getByText(/changed since Run/)).toHaveCount(0);
  await renameTo(/^educ/, 'schooling', 3);
  await expect(page.getByText('Data changed since Run 1. Showing Run 1.')).toBeVisible();
  await page.getByRole('button', { name: /^Standard error type: HC1/ }).click();
  await page.getByRole('menuitemradio', { name: /HC3/ }).click();
  // The new run joins History once the engine has estimated it.
  await expect(page.locator('.hist-name').filter({ hasText: 'HC3' })).toHaveText('SE: HC3; Renamed: educ → schooling', { timeout: 60_000 });

  await toDataset('WAGE1', 'Clean');
  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Drop duplicates/ }).click();
  await page.getByRole('button', { name: 'Add block' }).click();
  const question = page.getByRole('alertdialog');
  await expect(question).toContainText('the report will list this change as a sample change');
  await shoot('clean-rule3');
  await question.getByRole('button', { name: 'Apply change' }).click();
  await expect(pipeline().locator('.cl-block')).toHaveCount(4);

  await fileMenu('Save');
  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const { log } = await saved(file);
  const look = log.findIndex((e) => e.type === 'look');
  expect(log.slice(look)).toContainEqual(expect.objectContaining({ type: 'sampleChange', change: 'added', block: expect.objectContaining({ kind: 'dropDuplicates' }) }));
  await reopen(file);
  await toDataset('WAGE1', 'Data');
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
  // The first finding is selected, its rows beside the list (5.2).
  const rows = page.getByRole('region', { name: 'The selected finding’s rows' });
  await expect(rows).toContainText('hours missing');
  await expect(rows).toContainText('6 rows');
  await health.getByRole('button', { name: /income: −99 on 10 rows/ }).click();
  await expect(rows).toContainText('income = −99');
  await expect(rows).toContainText('10 rows · nearest other value 1,037');
  await expect(rows.locator('tbody tr').first()).toContainText('-99');
  await shoot('clean-health');

  await health.getByRole('listitem').filter({ hasText: '“None”' }).getByRole('button', { name: 'Mark as missing' }).click();
  await expect(health.getByRole('listitem').filter({ hasText: '“None”' })).toContainText('Mark as missing added');
  await expect(pipeline()).toContainText('status = “None” · 15 values changed');
  // The values it marks get their own Drop missing offer (criterion 3).
  const made = health.getByRole('listitem').filter({ hasText: 'status: 15 values made missing' });
  await expect(made.getByRole('button', { name: 'Drop missing' })).toBeVisible();
  await health.getByRole('button', { name: 'Drop duplicates' }).click();
  await expect(pipeline()).toContainText('exact repeats · drops 2');
  await health.getByRole('listitem').filter({ hasText: 'hours: 6 missing values' }).getByRole('button', { name: 'Drop missing' }).click();
  await expect(pipeline()).toContainText('hours · drops 6');
  await shoot('clean-handled');

  for (const name of ['Mark as missing', 'Drop duplicates', 'Drop missing']) await page.getByRole('button', { name: `Delete ${name}` }).click();
  await expect(pipeline().locator('.cl-block')).toHaveCount(0);
  await expect(pipeline().locator('.cl-used')).toHaveText('62');

  await next('Next: Summary');
  await expect(page.locator('.su-stats').getByRole('row', { name: /^income/ })).toBeVisible();
});

test('an .xls file loads its first sheet with its error and empty cells missing and “None” kept as text (5.1)', async () => {
  await picks('synthetic.xls');
  await page.getByRole('button', { name: 'Add dataset' }).press('Enter');
  await expect(page.locator('.crumb')).toHaveText('Datasets · synthetic.xls', { timeout: 60_000 });
  await expect(page.getByText('6 rows × 6 columns')).toBeVisible();
  for (const [column, missing] of [['note', '1'], ['ratio', '2'], ['region', '0']] as const) {
    await expect(page.getByRole('row', { name: new RegExp(`^${column}`) }).locator('td').last()).toHaveText(missing);
  }
});

test('a CSV with column names but no rows is refused, saying what is empty, and adds no dataset (5.1)', async () => {
  await picks('headers.csv');
  await page.getByRole('button', { name: 'Add dataset' }).press('Enter');
  const refused = page.getByRole('alert').filter({ hasText: 'The CSV file has column names but no rows.' });
  await expect(refused).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.crumb')).toHaveText('Datasets · synthetic.xls');
  await expect(page.getByRole('complementary', { name: 'Sidebar', exact: true }).getByText('headers.csv')).toHaveCount(0);
  await refused.getByRole('button', { name: 'Dismiss' }).click();
  await expect(refused).toHaveCount(0);
});

type Box = { scrollWidth: number; clientWidth: number };
const whole = (node: Box) => node.scrollWidth <= node.clientWidth;
/** At both sizes: the region never scrolls sideways, and then the step's own check holds. */
async function fits(region: string, check: () => Promise<void> = () => Promise.resolve()) {
  for (const [width, height] of [
    [1512, 945],
    [1280, 800],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(250);
    expect(await page.locator(region).first().evaluate(whole)).toBe(true);
    await check();
  }
  await page.setViewportSize({ width: 1512, height: 945 });
}

test('a log of a long-named column ends in an ellipsis with its full name in a tooltip, and Description and Missing stay in view', async () => {
  await picks('long.csv');
  await page.getByRole('button', { name: 'Add dataset' }).press('Enter');
  await expect(page.locator('.crumb')).toHaveText('Datasets · long.csv', { timeout: 60_000 });
  await page.getByRole('combobox', { name: 'Type of y' }).click();
  await page.getByRole('option', { name: 'log', exact: true }).click();
  await page.getByRole('combobox', { name: 'y is the log of' }).click();
  await page.getByRole('option', { name: LONG }).click();
  const of = page.getByRole('combobox', { name: 'y is the log of' });
  await expect(of).toHaveAttribute('title', LONG);
  await fits('.ds-vars .ds-scroll', async () => {
    expect((await page.getByRole('textbox', { name: 'Description of y' }).boundingBox())?.width ?? 0).toBeGreaterThanOrEqual(120);
    // The type itself is never the part cut short.
    expect(await page.getByRole('combobox', { name: 'Type of y' }).locator('.nm').evaluate(whole)).toBe(true);
  });
  await shoot('data-long-log');

  await next('Next: Clean');
  await page.getByRole('region', { name: 'Data health check' }).getByRole('button', { name: 'Drop missing' }).click();
  await pipeline().getByRole('button', { name: /^Drop missing/ }).click();
  await expect(page.getByRole('button', { name: `Remove ${LONG}` })).toBeVisible();
  await fits('.main .step-body');
  await shoot('clean-long-log');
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

test('a project with a Recode values block opens with the values it changed counted, its new values in the grid and nothing to apply (P3.8)', async () => {
  // main holds one open project, so the seed below would close the one the other tests' window shows.
  await ceteris.close();
  ({ ceteris, page } = await launch(path.join(dir, 'recoded-data')));
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1512, height: 945 });
  const at = '2026-12-13T00:00:00.000Z';
  const bytes = Buffer.from(['id,grade', ...Array.from({ length: 40 }, (_, i) => `${String(i)},${['one', '2', '3'][i % 3] ?? ''}`)].join('\n'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const created = createProject({ id: 'recoded', name: 'Recoded', track: 'data-first', now: at });
  const recode = { id: 'c1', enabled: true, kind: 'recode' as const, params: { column: 'grade', map: [{ from: 'one', to: 1 }, { from: '3', to: '2' }] } };
  const meta = { name: 'grades.csv', format: 'csv' as const, rows: 40, hash, columns: [{ name: 'id', kind: 'numeric' as const }, { name: 'grade', kind: 'categorical' as const }] };
  const { project, entries } = addDataset(created, { dataset: { meta, clean: [recode], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at });
  await invoke(page, 'project:create', { project: created, groupId: null });
  await invoke(page, 'project:addData', { projectId: 'recoded', hash, name: 'grades.csv', bytes: new Uint8Array(bytes) });
  await invoke(page, 'project:appendLog', { projectId: 'recoded', entries });
  await invoke(page, 'project:write', { project });
  await saveTo(ceteris, path.join(dir, 'recoded.ctrs'));
  await invoke(page, 'project:save', { projectId: 'recoded', as: false, analysis: { python: '', stata: '' }, versions });
  await invoke(page, 'project:close', { projectId: 'recoded', file: { analysis: { python: '', stata: '' }, versions }, place: null });
  await reopen(path.join(dir, 'recoded.ctrs'));

  await toDataset('grades.csv', 'Data');
  await next('Next: Clean');
  await expect(pipeline()).toContainText('grade: “one” → 1, “3” → “2” · 27 values changed');
  await expect(pipeline().locator('.cl-used')).toHaveText('40');
  await pipeline().getByRole('button', { name: /^Recode values/ }).click();
  const rows = page.getByRole('region', { name: 'Rows after Recode values' });
  await expect(rows.locator('tbody tr').first().locator('td').last()).toHaveText('1');
  await expect(page.getByRole('button', { name: 'Apply change' })).toHaveCount(0);
  await shoot('clean-recode');
  expect(errors).toEqual([]);
});
