// Instrumental variables on MROZ (P2.3), through the UI alone: naming the instruments by pointer and keyboard, the engine's
// refusal, the first stage before the lock and the reduced form only after it, Check's cards, and the reading.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample, pickVariable, type Launched } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
let dir: string;
let app: Launched;
let page: Page;

/** The screen at the two sizes the 2SLS screens are checked at. */
async function shoot(name: string) {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `iv-${name}-${String(width)}.png`) });
    expect(await page.evaluate<number>('document.documentElement.scrollWidth - innerWidth')).toBeLessThanOrEqual(0);
  }
  await page.setViewportSize({ width: 1280, height: 800 });
}

const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
const tray = () => page.getByRole('group', { name: 'Variables not in the equation' });
const row = () => page.getByRole('group', { name: 'Instruments for educ' });
async function add(name: string, to = 'the equation') {
  await tray().getByRole('button', { name: `${name}. Enter adds it to ${to}`, exact: true }).focus();
  await page.keyboard.press('Enter');
}

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-iv-'));
  app = await launch(dir);
  page = app.page;
});

test.afterAll(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a regressor gets its instruments from its details card, one dragged in and one from the keyboard (P2-14)', async () => {
  await openSample(app, 'mroz');
  await press('Next: Clean');
  await press('Next: Summary');
  await press('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill('What is the effect of education on wages?');
  await press('Outcome: choose a variable');
  await pickVariable(page, 'lwage');
  await press('Variable of interest: choose a variable');
  await pickVariable(page, 'educ');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('woman');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await press('No others');
  await press('Next: Model');
  for (const name of ['exper', 'expersq']) await add(name);
  await page.locator('.eq').first().getByRole('button', { name: /^educ, the variable of interest/ }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Use instruments for educ' })).toBeVisible();
  await shoot('1-card');
  await press('Use instruments for educ');
  await expect(row().getByRole('button', { name: /^Add an instrument for educ/ })).toBeFocused();
  await expect(row()).toHaveText('Instruments for educeduc=Drag a variable in+ exper + expersq');
  await expect(page.getByText('OLS until the row holds an instrument')).toBeVisible();
  await shoot('1-empty');
  await tray().getByRole('button', { name: /^motheduc\./ }).hover();
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 5 });
  const slot = await row().locator('.iv-slot').boundingBox();
  await page.mouse.move((slot?.x ?? 0) + 20, (slot?.y ?? 0) + 10, { steps: 10 });
  await page.mouse.up();
  await expect(row().getByRole('button', { name: /^motheduc\./ })).toBeVisible();
  await add('fatheduc', 'the instruments for educ');
  await expect(page.locator('.eq-act')).toContainText('2SLS');
  await shoot('1-two');
});

test('an instrument that gives the outcome away is refused in a line that takes focus, and its button takes it out', async () => {
  await add('wage', 'the instruments for educ');
  await press('Estimate');
  const refusal = page.getByRole('group', { name: /^wage can't be an instrument\. lwage is the log of wage/ });
  await expect(refusal).toBeFocused({ timeout: 60_000 });
  await shoot('1-refused');
  await page.keyboard.press('Tab');
  await page.keyboard.press('Enter');
  await expect(refusal).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toBeFocused();
});

test('the estimate is 2SLS, with educ’s result hidden (P2-15)', async () => {
  await page.keyboard.press('Enter');
  const table = page.locator('.res-table').first();
  await expect(table).toBeVisible({ timeout: 60_000 });
  await expect(table.getByRole('row', { name: /^exper\b/ })).toContainText('0.044');
  await expect(table.getByRole('row', { name: /^educ\b/ })).toContainText('0.033');
  await expect(page.locator('body')).not.toContainText('0.061');
  await shoot('2-results');
});
