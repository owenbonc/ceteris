// The few-units warnings (P2-6) on WAGEPAN, through the UI alone. A test that a few of the 545 workers identify carries its
// own, on Model for a control and on Result and in the report for the variable of interest, and one that hundreds identify
// doesn't. With 25 workers left, clustered SEs carry theirs on Model, in Compare, on Result, Robustness and Check's cards, and
// in the report.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample, pickVariable, viewAll, type Launched } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
const warning = (units: number) => `Only ${String(units)} units identify this term, so this clustered test tends to reject too often.`;
let dir: string;
let app: Launched;
let page: Page;

async function shoot(name: string, at = '.tl-few') {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.locator(at).first().scrollIntoViewIfNeeded();
    await page.screenshot({ path: path.join(shots, `few-${name}-${String(width)}.png`) });
    expect(await page.evaluate<number>('document.documentElement.scrollWidth - innerWidth')).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
async function add(name: string) {
  await page.getByRole('button', { name: `${name}. Enter adds it to the equation`, exact: true }).focus();
  await page.keyboard.press('Enter');
}
const item = (term: string) => page.locator('.tl-item').filter({ hasText: `Is ${term} different from 0?` });
async function testOf(term: string) {
  await page.getByRole('button', { name: 'New test', exact: true }).first().click();
  const builder = page.getByRole('dialog', { name: 'New test' });
  await builder.getByRole('radio', { name: /different from a value/ }).click();
  await builder.getByRole('combobox', { name: 'Coefficient' }).click();
  await page.getByRole('option', { name: term, exact: true }).click();
  await builder.getByRole('button', { name: 'Run test' }).click();
  await expect(item(term)).toBeVisible({ timeout: 60_000 });
}

/** WAGEPAN as its panel, its rows kept by keep, up to Model for lwage on focus. */
async function toModel(question: string, focus: string, keep: () => Promise<void> = () => Promise.resolve()) {
  await openSample(app, 'wagepan');
  await press('Set as panel');
  await expect(page.locator('.ds-rowsare').getByRole('status')).toHaveText('545 units · 8 periods · balanced', { timeout: 60_000 });
  await press('Next: Clean');
  await keep();
  await press('Next: Summary');
  await press('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill(question);
  await press('Outcome: choose a variable');
  await pickVariable(page, 'lwage');
  await press('Variable of interest: choose a variable');
  await pickVariable(page, focus);
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await press('No others');
  await press('Next: Model');
}

const FEW_WORKERS = 'Only 25 units: clustered SEs tend to be too small with under 40.';

async function open() {
  await mkdir(shots, { recursive: true });
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-few-'));
  app = await launch(dir);
  page = app.page;
}
async function close() {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
}

test.describe('all 545 workers', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(open);
  test.afterAll(close);

  test('a test of a product that is 1 for two workers says so beside its statistics on Model, and one of married doesn’t', async () => {
    await toModel('How do wages differ for Hispanic workers?', 'hisp');
    const builder = page.getByRole('dialog', { name: 'New variable' });
    for (const first of ['hisp', 'black']) {
      await press('Build a new variable');
      await builder.getByRole('tab', { name: 'Interaction' }).click();
      for (const [label, name] of [['First variable', first], ['Second variable', 'min']] as const) {
        await builder.getByRole('combobox', { name: label }).click();
        // The list grows in from its picker and settles first.
        await page.waitForTimeout(300);
        await page.getByRole('option', { name: new RegExp(`^${name}( |$)`) }).click();
      }
      await builder.getByRole('button', { name: 'Add to tray' }).click();
      await expect(builder).toHaveCount(0);
    }
    for (const name of ['married', 'black', 'min', 'hisp_min', 'black_min']) await add(name);
    await press('Choose estimator');
    await page.getByRole('menuitemradio', { name: /^Pooled OLS/ }).click();
    await press('Estimate');
    await expect(page.locator('.res-table').first()).toBeVisible({ timeout: 60_000 });
    await testOf('black_min');
    await testOf('married');
    await expect(item('black_min')).toContainText(warning(2));
    await expect(page.locator('.tl-few')).toHaveCount(1);
    await shoot('model');
  });

  test('Result and the report carry it beside a test of hisp’s own product', async () => {
    await page.getByRole('button', { name: /Next: Check/ }).click();
    await press('Lock and see result');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
    await expect(page.locator('.result-headline')).toBeVisible({ timeout: 60_000 });
    await testOf('hisp_min');
    await expect(item('hisp_min')).toContainText(warning(4));
    await shoot('result');
    await page.getByRole('button', { name: /Next: Robustness/ }).click();
    await press('Next: Report');
    await expect(page.locator('.rep-col .tl-item').filter({ hasText: 'Is hisp_min different from 0?' })).toContainText(warning(4), { timeout: 120_000 });
    await shoot('report');
  });
});

test.describe('25 workers', () => {
  test.describe.configure({ mode: 'serial' });
  test.beforeAll(open);
  test.afterAll(close);

  test('with 25 workers left, clustered SEs warn on Model and in Compare, and a test that fewer identify in its own words', async () => {
    await toModel('Does a union raise wages?', 'union', async () => {
      await press('Add a block');
      await page.getByRole('menuitem', { name: /^Filter/ }).click();
      await page.getByRole('combobox', { name: 'Column', exact: true }).click();
      await page.getByRole('option', { name: 'nr', exact: true }).click();
      await page.getByRole('combobox', { name: 'Comparison' }).click();
      await page.getByRole('option', { name: '<', exact: true }).click();
      await page.getByRole('textbox', { name: 'Value' }).fill('470');
      await press('Add block');
      await expect(page.locator('.cl-used')).toHaveText('200');
    });
    await add('exper');
    await press('Choose estimator');
    await page.getByRole('menuitemradio', { name: /^Pooled OLS/ }).click();
    await press('Estimate');
    await expect(page.locator('.res-few')).toHaveText(FEW_WORKERS, { timeout: 60_000 });
    // The fit counts them by the same word.
    await expect(page.locator('.res-fit')).toContainText(/Units − 1 \(df for t\)\s*24/);
    await add('poorhlth');
    await press('Estimate');
    const history = page.getByRole('region', { name: 'History' });
    for (const run of ['Compare Run 1', 'Compare Run 2']) await history.getByRole('checkbox', { name: run }).check({ timeout: 60_000 });
    await testOf('poorhlth');
    await expect(page.locator('.tl-few')).toContainText(warning(3));
    await shoot('under-40-model', '.res-few');

    // Both warnings are read out, and Why beside the test's answers the keyboard.
    await expect(page.getByRole('main')).toMatchAriaSnapshot(`- text: "/${FEW_WORKERS}/"`);
    const why = page.locator('.tl-few').getByRole('button', { name: /^Why: / });
    await item('poorhlth').getByRole('button').last().focus();
    await expect(why).toBeFocused();

    await history.getByRole('button', { name: 'Compare' }).click();
    const compare = page.locator('.cmp-card');
    await expect(compare.getByRole('row', { name: /^SE type/ })).toContainText('only 25 units', { timeout: 60_000 });
    await expect(compare.getByText('Clustered SEs tend to be too small with under 40 units.')).toBeVisible();
    await compare.getByRole('button', { name: 'Test the difference', exact: true }).click();
    await compare.getByRole('button', { name: "Test Run 2's extra terms" }).click();
    await expect(compare.locator('.tl-few')).toContainText(warning(3), { timeout: 60_000 });
    await shoot('under-40-compare', '.cmp-card .tl-few');
    await compare.getByRole('button', { name: 'Close comparison' }).click();
  });

  test('Result’s reading and table and the report warn of the 25 workers', async () => {
    await page.getByRole('button', { name: /Next: Check/ }).click();
    await press('Lock and see result');
    await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
    await expect(page.locator('.result-warn')).toContainText('Few units: with only 25, the clustered SEs tend to be too small, so the p value and interval may look surer than they are', { timeout: 60_000 });
    await expect(page.locator('.res-few')).toHaveText(FEW_WORKERS);
    await shoot('under-40-result', '.result-warn');
    await page.getByRole('button', { name: /Next: Robustness/ }).click();
    const rows = page.locator('.rob-table tbody tr');
    await expect(rows.filter({ hasText: /^Estimator: fixed effects/ })).toContainText('only 25 units', { timeout: 120_000 });
    await expect(page.getByRole('row', { name: 'Adding a row' })).toHaveCount(0, { timeout: 120_000 });
    await expect(rows.filter({ hasText: 'clustered by nr' })).toHaveCount(await page.locator('.rob-table .res-few').count());
    await expect(page.getByText('Clustered SEs tend to be too small with under 40 units.')).toBeVisible();
    await shoot('under-40-robustness', '.rob-table .res-few');
    await page.setViewportSize({ width: 1024, height: 700 });
    expect(await page.evaluate<number>("document.querySelector('.rob-scroll').scrollWidth - document.querySelector('.rob-scroll').clientWidth")).toBeLessThanOrEqual(0);
    await page.setViewportSize({ width: 1280, height: 800 });
    await press('Next: Report');
    await expect(page.locator('.rep-robust .res-few').first()).toHaveText('only 25 units', { timeout: 120_000 });
    await shoot('under-40-report-robustness', '.rep-robust .res-few');
    await expect(page.locator('.rep-col .res-few').first()).toHaveText(FEW_WORKERS, { timeout: 120_000 });
    await expect(page.locator('.rep-col .res-fit').first()).toContainText(/Units − 1 \(df for t\)\s*24/);
    await shoot('under-40-report', '.rep-col .res-few');
  });

  test('a fixed effects model’s FE.5 card, which the clustered SEs handle, warns of the 25 workers too', async () => {
    await page.locator('.steps').getByRole('button', { name: 'Model', exact: true }).click();
    await press('Estimator: pooled OLS. Change it');
    // Robustness has estimated this one already.
    await page.getByRole('menuitemradio', { name: /^Fixed effects/ }).click();
    // Check opens on the run Model shows, so its answer comes first.
    await expect(page.getByRole('button', { name: /^Estimator: fixed effects/ })).toBeVisible({ timeout: 60_000 });
    await page.getByRole('button', { name: /Next: Check/ }).click();
    await viewAll(page);
    await page.getByRole('button', { name: /FE\.5/ }).click();
    await expect(page.getByRole('dialog').locator('.res-few')).toHaveText(FEW_WORKERS);
    await shoot('under-40-check', '[role=dialog] .res-few');
    await page.keyboard.press('Escape');
  });

  test('with classical SEs and 200 rows, FE.7’s card and the engine’s own sentence in Detailed both rest the tests on normality', async () => {
    await page.locator('.steps').getByRole('button', { name: 'Model', exact: true }).click();
    await page.getByRole('button', { name: /^Standard error type/ }).click();
    await page.getByRole('menuitemradio', { name: /^Classical/ }).click();
    await expect(page.locator('.res-run')).toContainText(/classical/i, { timeout: 60_000 });
    await page.getByRole('button', { name: /Next: Check/ }).click();
    await viewAll(page);
    const card = page.locator('.check-item').filter({ hasText: 'FE.7' });
    await expect(card.locator('.check-found')).toContainText(/^Jarque-Bera p/, { timeout: 60_000 });
    await press('Detailed explanations');
    await card.click();
    const open = page.getByRole('dialog');
    await expect(open).toContainText('With classical SEs and 200 rows, the t and F tests rest on normality.');
    await expect(open).not.toContainText('inference rests on large-sample results');
    await expect(open).not.toContainText('Not needed');
  });
});
