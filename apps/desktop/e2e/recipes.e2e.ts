// Loaded columns built from others, through the real UI on WAGE1 (5.1, rule 5): the Data step shows expersq as the
// square of exper, Model hides it with exper before the lock, and the builder offers it instead of a copy.
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch } from './support';

// Untracked: each state at both window sizes (SPEC section 10).
const shots = path.join(import.meta.dirname, 'screenshots');

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const size = (width: number, height: number) => page.setViewportSize({ width, height });
async function shot(name: string) {
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, `recipes-${name}-1512.png`) });
  await size(1280, 800);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shots, `recipes-${name}-1280.png`) });
  await size(1512, 945);
  await page.waitForTimeout(150);
}
const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
const tray = () => page.getByRole('group', { name: 'Variables not in the equation' });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-recipes-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  // Closing at the end answers Don't save.
  await ceteris.evaluate(({ dialog }) => {
    Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: 1, checkboxChecked: false }) });
  });
  await size(1512, 945);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Data shows the recipes WAGE1’s columns were found to have', async () => {
  await page.getByRole('textbox', { name: /Research question/ }).fill('How does experience raise wages?');
  await page.getByRole('button', { name: 'WAGE1' }).click();
  await expect(page.locator('.crumb')).toHaveText('Datasets · WAGE1', { timeout: 60_000 });
  await expect(page.getByRole('combobox', { name: 'What expersq is built from' })).toHaveText(/Square of/, { timeout: 60_000 });
  await expect(page.getByRole('combobox', { name: 'expersq is built from, column 1' })).toHaveText(/exper/);
  await expect(page.getByRole('combobox', { name: 'What educ is built from' })).toHaveCount(0);
  await page.getByRole('row', { name: /^educ / }).hover();
  await expect(page.getByRole('button', { name: 'Name what educ is built from' })).toBeVisible();
  await shot('data');
  await page.getByRole('row', { name: /^expersq / }).scrollIntoViewIfNeeded();
  await shot('data-expersq');
});

test('with exper as the variable of interest, the loaded expersq is hidden before the lock and the builder offers it', async () => {
  await sidebar().getByRole('button', { name: 'Estimands' }).click();
  await sidebar().getByRole('button', { name: 'New estimand, being written' }).click();
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
  await page.getByRole('menuitem', { name: /^lwage( |$)/ }).click();
  await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
  await page.getByRole('menuitem', { name: /^exper( |$)/ }).click();
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await page.getByRole('textbox', { name: /Why/ }).fill('Experience builds skills employers pay for.');
  await page.getByRole('button', { name: 'No others' }).click();
  await page.getByRole('button', { name: 'Next: Model' }).click();
  await expect(page.locator('.top-title')).toHaveText('Model', { timeout: 60_000 });

  for (const name of ['educ', 'expersq']) {
    await tray().getByRole('button', { name: `${name}. Enter adds it to the equation` }).focus();
    await page.keyboard.press('Enter');
  }
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  const table = page.locator('.res-table');
  await expect(table).toBeVisible({ timeout: 60_000 });
  const expersq = table.getByRole('row', { name: /^expersq / }).getByRole('cell');
  await expect(expersq.nth(0)).toHaveText('shows at the lock');
  await expect(expersq.nth(1)).toHaveText(/^\d/);
  await expect(expersq.nth(2)).toHaveText('');
  await expect(table.getByRole('row', { name: /^educ / })).toContainText(/\d/);
  await expect(page.locator('.res-foot')).not.toContainText('R-squared');
  await shot('model-hidden');

  await page.getByRole('button', { name: 'Build a new variable' }).click();
  const builder = page.getByRole('dialog', { name: 'New variable' });
  await builder.getByRole('tab', { name: 'Power' }).click();
  await builder.getByRole('combobox', { name: 'Variable to raise to the power' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('option', { name: /^exper( |$)/ }).click();
  await expect(builder.getByRole('status')).toHaveText('Already exists as expersq');
  await expect(builder.getByRole('textbox', { name: 'Name' })).toHaveCount(0);
  await shot('builder-exists');
  await builder.getByRole('button', { name: 'Add to tray' }).click();
  await expect(builder).toHaveCount(0);
  await expect(tray().getByRole('button', { name: /^expersq_2/ })).toHaveCount(0);
});
