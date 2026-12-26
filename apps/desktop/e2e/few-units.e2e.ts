// The few-units warning (P2-6) on WAGEPAN, through the UI alone: a test that a few of the 545 workers identify carries it,
// on Model for a control and on Result and in the report for the variable of interest, and one that hundreds identify doesn't.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample, pickVariable, type Launched } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
const warning = (units: number) => `Only ${String(units)} units identify this term: clustered SEs tend to be too small with few units.`;
let dir: string;
let app: Launched;
let page: Page;

async function shoot(name: string) {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.locator('.tl-few').first().scrollIntoViewIfNeeded();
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

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-few-'));
  app = await launch(dir);
  page = app.page;
});

test.afterAll(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a test of a product that is 1 for two workers says so beside its statistics on Model, and one of married doesn’t', async () => {
  await openSample(app, 'wagepan');
  await press('Set as panel');
  await expect(page.locator('.ds-rowsare').getByRole('status')).toHaveText('545 units · 8 periods · balanced', { timeout: 60_000 });
  await press('Next: Clean');
  await press('Next: Summary');
  await press('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill('How do wages differ for Hispanic workers?');
  await press('Outcome: choose a variable');
  await pickVariable(page, 'lwage');
  await press('Variable of interest: choose a variable');
  await pickVariable(page, 'hisp');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await press('No others');
  await press('Next: Model');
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
