// Panel data on WAGEPAN (P2.2), from declaring the panel to the locked result, through the UI alone: the suggestion, what
// never changes within a unit, the estimator with no default, fixed effects' refusals and their ways out, the file's own
// period dummies, the absorbed row, the fit's groups, Check's cards and the reading.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brokenWords, launch, openSample, pickVariable, viewAll, type Launched } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
let dir: string;
let app: Launched;
let page: Page;

/** The screen at the two sizes the panel screens are checked at. */
async function shoot(name: string) {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `panel-${name}-${String(width)}.png`) });
    // Nothing on a panel screen makes the window scroll sideways.
    expect(await page.evaluate<number>('document.documentElement.scrollWidth - innerWidth')).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
const tray = () => page.getByRole('group', { name: 'Variables not in the equation' });
async function add(name: string) {
  await tray().getByRole('button', { name: `${name}. Enter adds it to the equation` }).focus();
  await page.keyboard.press('Enter');
}
async function chooseEstimator(name: string) {
  await page.getByRole('button', { name: /^(Estimator: |Choose estimator)/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('menuitemradio', { name: new RegExp(`^${name}`) }).click();
}
const refusal = () => page.getByRole('group', { name: /so (fixed|random) effects can’t/ });
const cards = () => page.locator('.check-item');

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-panel-'));
  app = await launch(dir);
  page = app.page;
});

test.afterAll(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Data names the pair, sets nothing itself, and declares the panel from the keyboard', async () => {
  await openSample(app, 'wagepan');
  const line = page.locator('.ds-rowsare');
  await expect(line).toContainText('nr and year together identify every row', { timeout: 60_000 });
  await expect(page.getByRole('combobox', { name: 'Rows are' })).toHaveText('one per unit');
  await shoot('1-suggested');
  await page.getByRole('button', { name: 'Set as panel' }).focus();
  await page.keyboard.press('Enter');
  await expect(line.getByRole('status')).toHaveText('545 units · 8 periods · balanced', { timeout: 60_000 });
  await expect(page.getByRole('combobox', { name: 'Rows are' })).toHaveText('the same units over time');
  await shoot('1-declared');
  // WAGEPAN holds lwage without wage, so its type names what it is the log of, and the reading can speak in percent (5.1).
  await page.getByRole('combobox', { name: 'Type of lwage' }).click();
  await page.getByRole('option', { name: 'log', exact: true }).filter({ visible: true }).click();
  await page.getByRole('combobox', { name: 'lwage is the log of' }).click();
  await page.getByRole('option', { name: /^Not in this file/ }).filter({ visible: true }).click();
  await page.getByRole('textbox', { name: 'lwage is the log of' }).fill('wage');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('combobox', { name: 'lwage is the log of' })).toHaveText('wage');
});

test('Clean finds no repeats, and Summary says what never changes within nr', async () => {
  await press('Next: Clean');
  await expect(page.getByText(/repeat an nr and year/)).toHaveCount(0);
  await press('Next: Summary');
  const row = (name: string) => page.getByRole('row', { name: new RegExp(`^${name}\\b`) }).first();
  await expect(row('educ')).toContainText('never changes within nr', { timeout: 60_000 });
  await expect(row('union')).not.toContainText('never changes');
  await shoot('2-summary');
});

test('the estimator starts unchosen, and Estimate waits for the choice', async () => {
  await press('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill('What is the effect of union membership on wages?');
  await press('Outcome: choose a variable');
  await pickVariable(page, 'lwage');
  await press('Variable of interest: choose a variable');
  await pickVariable(page, 'union');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await press('No others');
  await press('Next: Model');
  for (const name of ['married', 'expersq', 'educ', 'exper', 'year, 7 dummies']) await add(name);
  const estimate = page.getByRole('button', { name: 'Estimate', exact: true });
  await expect(estimate).toBeDisabled();
  await estimate.hover();
  await expect(page.getByText('Choose an estimator first')).toBeVisible();
  await shoot('3-unchosen');
  await page.getByRole('button', { name: 'Choose estimator' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('menuitemradio')).toHaveCount(3);
  await shoot('3-menu');
  await page.keyboard.press('Escape');
  await chooseEstimator('Fixed effects');
  await expect(estimate).toBeEnabled();
});

test('fixed effects refuses educ and exper by name, focus lands on the line, and each button does what it says', async () => {
  await press('Estimate');
  await expect(refusal()).toBeFocused({ timeout: 60_000 });
  await expect(refusal()).toContainText('educ never changes within nr, so fixed effects can’t estimate it.');
  await expect(refusal()).toContainText('Within nr, exper moves one for one with the period dummies, so fixed effects can’t tell them apart.');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.eq .term-refused')).toHaveCount(2);
  // The marks' room is counted in the fold, so no name in the equation is cut.
  expect(await page.locator('.eq').first().locator('.nm').evaluateAll((names) => names.filter((name) => (name as unknown as { scrollWidth: number; clientWidth: number }).scrollWidth > (name as unknown as { clientWidth: number }).clientWidth).length)).toBe(0);
  await shoot('4-refused');
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Leave educ out' })).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(refusal()).not.toContainText('educ');
  await expect(refusal()).toBeFocused();
  await press('Leave exper out');
  await expect(refusal()).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toBeFocused();
});

test('the table ends with the absorbed units, and the fit waits for the lock', async () => {
  await page.keyboard.press('Enter');
  const table = page.locator('.res-table').first();
  await expect(table).toBeVisible({ timeout: 60_000 });
  await expect(table.getByRole('row').last()).toHaveText(/unit effects \(nr\)\s*545 absorbed, no constant/);
  await expect(table).not.toContainText('constant (');
  const sample = page.getByRole('group', { name: 'Sample', exact: true });
  await expect(sample).toContainText('Rows per unit: fewest');
  await expect(sample).toContainText('4,360');
  await expect(sample).toContainText('544');
  await expect(page.getByRole('group', { name: 'Fit', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Estimator: fixed effects/ })).toBeVisible();
  await shoot('5-hidden');
});

test('SEs cluster by a column above nr, and one that changes within it is refused at the top of the equation’s card', async () => {
  const chip = page.getByRole('button', { name: /^Standard error type/ });
  const clusterBy = async (name: string) => {
    await chip.click();
    await page.getByRole('menuitem', { name: 'Cluster by' }).click();
    await page.getByRole('menu', { name: 'Cluster by' }).getByRole('menuitem', { name, exact: true }).click();
  };
  const sample = page.getByRole('group', { name: 'Sample', exact: true });
  await chip.click();
  await page.getByRole('menuitem', { name: 'Cluster by' }).click();
  await expect(page.getByRole('menu', { name: 'Cluster by' })).toBeVisible();
  await shoot('5-cluster-menu');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menu')).toHaveCount(0);
  await clusterBy('educ');
  await expect(chip).toHaveText('SE: cluster (educ)', { timeout: 60_000 });
  await expect(sample).toContainText(/Clusters − 1 \(df for t\)\s*12/);
  await clusterBy('south');
  await expect(page.locator('.eq-card')).toContainText('SEs of fixed and random effects can\'t be clustered by south here, because it changes within nr.', { timeout: 60_000 });
  await expect(chip).toHaveText('SE: cluster (educ)');
  await shoot('5-cluster-refused');
  await chip.click();
  await page.getByRole('menuitemradio', { name: /^Clustered by nr/ }).click();
  await expect(chip).toHaveText('SE: cluster (nr)', { timeout: 60_000 });
  await expect(sample).toContainText(/Units − 1 \(df for t\)\s*544/);
});

test('the builder opens on the period dummies, all in the file', async () => {
  await press('Build a new variable');
  const builder = page.getByRole('dialog', { name: 'New variable' });
  await builder.getByRole('tab', { name: 'Dummies' }).click();
  await expect(builder).toContainText('7 dummies · set year · all in the file', { timeout: 60_000 });
  await expect(builder.getByRole('row').nth(1)).toHaveText(/year = 1980\s*Base group\s*545/);
  await expect(builder.getByRole('row').last()).toHaveText(/year = 1987\s*d87\s*in the file\s*545/);
  await shoot('6-builder');
  await page.keyboard.press('Escape');
  await expect(builder).toHaveCount(0);
});

test('Check shows fixed effects’ cards, with the robust Hausman test and no MLR card', async () => {
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await viewAll(page);
  await expect(cards().filter({ hasText: 'FE.3 Variation over time' })).toContainText('highest VIF', { timeout: 60_000 });
  await expect(cards().filter({ hasText: 'Fixed or random effects' })).toContainText('Consistent with fixed effects', { timeout: 60_000 });
  await expect(cards()).toHaveCount(8);
  await expect(page.locator('.check-list')).not.toContainText(/MLR|RESET|didn't finish/);
  await shoot('8-check-fe');
  await cards().filter({ hasText: 'Fixed or random effects' }).focus();
  await page.keyboard.press('Enter');
  const card = page.getByRole('dialog');
  await expect(card.getByRole('row').nth(1)).toHaveText(/^Robust.*F\(3, 544\) = 11\.11\s*< 0\.001/);
  await expect(card).toContainText('Leaves out the period dummies, which are the same for every nr in a year.');
  await shoot('8-hausman-fe');
  await page.keyboard.press('ArrowDown');
  await expect(card).toContainText('FE.2 Random sampling');
  await expect(card).toContainText('Yes, by nr, the panel’s unit');
  await shoot('8-fe2');
  await page.keyboard.press('ArrowDown');
  await expect(card.getByRole('tab')).toHaveText(['Omitted variables', 'Measurement error', 'Bad controls', 'Feedback', 'Lagged outcome']);
  await card.getByRole('tab', { name: 'Feedback' }).click();
  await shoot('8-fe4-feedback');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('the locked result reads for the same nr over time, and the fit has its groups', async () => {
  await press('Lock and see result');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  // Wooldridge's Table 14.2: 0.080 on union, so 8.33 percent.
  await expect(page.locator('.result-headline')).toHaveText('+8.33% wage for union = 1 against union = 0, for the same nr over time, other things equal · p < 0.001', { timeout: 60_000 });
  await expect(page.locator('.result-spec .chip')).toHaveText(['Fixed effects', 'clustered by nr', 'Pre-specified']);
  await expect(page.getByRole('group', { name: 'Fit', exact: true })).toContainText(/R-squared \(within\)\s*0\.1806.*F\(10, 544\)\s*46\.59/);
  await shoot('7-result');
});

test('random effects from the results estimates at once, and its rejection reads violated', async () => {
  await page.locator('.steps').getByRole('button', { name: 'Model', exact: true }).click();
  await expect(page.locator('.res-table').first()).toBeVisible({ timeout: 60_000 });
  await chooseEstimator('Random effects');
  await expect(page.getByRole('button', { name: /^Estimator: random effects/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.res-table').first()).toContainText('constant');
  await expect(page.getByRole('group', { name: 'Fit', exact: true })).toHaveCount(0);
  // Wooldridge's Table 14.2: what fixed effects refused, random effects estimates.
  for (const name of ['educ', 'black', 'hisp', 'exper']) await add(name);
  await press('Estimate');
  await expect(page.locator('.res-table').first()).toContainText('educ', { timeout: 60_000 });
  await shoot('5-random-effects');
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await viewAll(page);
  await expect(cards().filter({ hasText: 'Fixed or random effects' })).toContainText('Rejects: the estimates differ', { timeout: 60_000 });
  await expect(cards()).toHaveCount(7);
  await cards().filter({ hasText: 'Fixed or random effects' }).click();
  // P2-7's published check, on expersq, married and union.
  await expect(page.getByRole('dialog').getByRole('row').nth(1)).toHaveText(/F\(3, 544\) = 9\.96\s*< 0\.001/);
  await expect(page.getByRole('dialog').getByRole('row').nth(2)).toHaveText(/χ²\(3\) = 28\.12\s*< 0\.001/);
  await expect(page.getByRole('dialog')).toContainText('Evidence that what is fixed about each nr is related to a regressor');
  await shoot('8-hausman-re');
  const detailed = page.getByRole('button', { name: 'Detailed explanations' });
  await page.keyboard.press('Escape');
  await detailed.click();
  await cards().filter({ hasText: 'Fixed or random effects' }).click();
  await expect(page.locator('.hausman')).toBeVisible();
  for (const [width, height] of [[1512, 945], [1280, 800], [1024, 700], [640, 400]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `panel-8-hausman-detailed-${String(width)}.png`) });
    expect.soft(await brokenWords(page, '.hausman'), `${String(width)} px wide`).toEqual([]);
    expect.soft(await page.evaluate<number>(`(({ scrollWidth, clientWidth }) => scrollWidth - clientWidth)(document.querySelector('.peek-main'))`), `${String(width)} px wide: sideways`).toBeLessThanOrEqual(0);
  }
  // A screen reader still gets a table of four columns where what a test assumes is under its name.
  await expect(page.locator('.hausman').getByRole('columnheader')).toHaveText(['Test', 'Assumes', 'Statistic', 'p']);
  await expect(page.locator('.hausman').getByRole('row').nth(2).getByRole('cell')).toHaveCount(4);
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.keyboard.press('Escape');
  await detailed.click();
});

const rowsUnder = () => page.locator('.rob-table tbody tr');

test('Robustness fills in the other estimators under a locked random effects model, naming what fixed effects leaves out (P2-10)', async () => {
  await press('Lock and see result');
  const dialog = page.getByRole('alertdialog');
  await dialog.getByRole('textbox').fill('The question is about educ too, which fixed effects can’t estimate.');
  await dialog.getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.result-headline')).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: /Next: Robustness/ }).click();
  await expect(rowsUnder()).toHaveCount(4, { timeout: 120_000 });
  await expect(rowsUnder().locator('th .nm')).toHaveText(['Main result (locked)', 'SE: classical', /^Estimator: fixed effects; Without educ, black, hisp, exper$/, 'Estimator: pooled OLS']);
  // Wooldridge's Table 14.2 on union: random effects 0.106, fixed effects 0.080, pooled OLS 0.182.
  for (const [i, estimate] of [[0, '0.106'], [1, '0.106'], [2, '0.080'], [3, '0.182']] as const) await expect(rowsUnder().nth(i)).toContainText(estimate);
  await expect(page.locator('.rob-refused')).toHaveCount(0);
  await shoot('9-robustness');
});

test('the report names the panel, each model’s estimator and both Hausman tests (P2-11)', async () => {
  await press('Next: Report');
  await expect(page.locator('.rep-col')).toContainText('Panel: nr over year · 545 units · 8 periods · balanced', { timeout: 60_000 });
  await expect(page.locator('.rep-col')).toContainText(/lwage on .* · random effects by nr/);
  await expect(page.locator('.rep-col')).toContainText('SE type: clustered by nr');
  const hausman = page.locator('.rep-col .tl-item').filter({ hasText: '(Hausman)' }).first();
  await expect(hausman).toContainText('F(3, 544) = 9.96');
  await expect(hausman).toContainText('χ²(3) = 28.12');
  await expect(page.locator('.rep-models-table')).toContainText('Fixed effects');
  await expect(page.locator('.rep-models-table')).toContainText('Pooled OLS');
  await shoot('10-report');
  await hausman.scrollIntoViewIfNeeded();
  await shoot('10-report-hausman');
  await page.locator('.rep-models-table').scrollIntoViewIfNeeded();
  await shoot('10-report-models');
  // The tests' names keep their words whole in the narrow window.
  await page.setViewportSize({ width: 1024, height: 700 });
  expect(
    await page.locator('.rep-models-table td.rep-names').filter({ hasText: 'Hausman' }).first().evaluate((cell) => {
      const { document } = globalThis as unknown as { document: { createRange(): { setStart(node: unknown, at: number): void; setEnd(node: unknown, at: number): void; getClientRects(): { length: number } } } };
      const text = (cell as unknown as { firstChild: { data: string } }).firstChild;
      const range = document.createRange();
      const at = text.data.indexOf('Hausman');
      range.setStart(text, at);
      range.setEnd(text, at + 'Hausman'.length);
      return range.getClientRects().length;
    }),
  ).toBe(1);
  await page.setViewportSize({ width: 1280, height: 800 });
});
