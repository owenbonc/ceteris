// A panel whose unit, variables and SEs all carry long names, from Data to the report, in a short window and at 200% zoom:
// the numbers, the rows and the equation stay in view, no step scrolls sideways, and a press never drops keyboard focus.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { brokenWords, launch, pickVariable, viewAll, type Launched } from './support';

const shots = path.join(import.meta.dirname, 'screenshots');
const UNIT = 'household_identifier_assigned_at_the_first_interview';
const TIME = 'survey_wave_calendar_year';
const Y = 'log_of_average_hourly_earnings_in_1976_dollars';
const X = 'years_of_completed_schooling_including_vocational_training';
const CONTROLS = ['غير_أبيض', 'שנות_ניסיון', '已婚', 'distance_to_the_nearest_four_year_college_in_kilometres', 'years_of_potential_labour_market_experience'];
const SIZES = { wide: [1512, 945], short: [1280, 800], narrow: [1024, 700], zoomed: [640, 400] } as const;
let dir: string;
let app: Launched;
let page: Page;

/** 60 households over 5 waves, some interviews and cells missing; the same rows every time. */
function survey(): string {
  let seed = 7;
  const draw = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
  const rows = [[UNIT, TIME, Y, X, ...CONTROLS].join(',')];
  for (let unit = 0; unit < 60; unit++) {
    const fixed = draw();
    for (let wave = 0; wave < 5; wave++) {
      if (wave > 0 && draw() < 0.1) continue;
      const controls = [Math.round(draw()), 10 * draw(), Math.round(draw()), 30 * draw(), 20 * draw()];
      const x = 10 + 4 * draw() + 2 * fixed;
      const y = 1 + 0.08 * x + 0.02 * (controls[1] ?? 0) + fixed + draw();
      rows.push([`HH-${String(unit)}-northwind`, 1976 + wave, y.toFixed(4), draw() < 0.04 ? '' : x.toFixed(3), ...controls.map((c) => c.toFixed(2))].join(','));
    }
  }
  return rows.join('\n');
}

async function at(size: keyof typeof SIZES, name?: string) {
  const [width, height] = SIZES[size];
  await page.setViewportSize({ width, height });
  await page.waitForTimeout(300);
  if (name) await page.screenshot({ path: path.join(shots, `panel-names-${name}-${size}.png`) });
}
const press = (name: string) => page.getByRole('button', { name, exact: true }).click();
/** A right-to-left name sits between invisible marks. */
async function add(name: string) {
  await page.getByRole('group', { name: 'Variables not in the equation' }).getByRole('button', { name: new RegExp(`^\\u2068?${name}\\u2069?\\. Enter adds it to the equation$`) }).focus();
  await page.keyboard.press('Enter');
}
async function choose(label: string | RegExp, option: string) {
  // The list before may still be fading out, with the same names in it.
  await expect(page.getByRole('option').filter({ visible: true })).toHaveCount(0);
  await page.getByRole('combobox', { name: label }).click();
  await page.getByRole('option', { name: option, exact: true }).filter({ visible: true }).click();
}
/** What scrolls sideways or runs past the step's side. */
const sideways = () =>
  page.evaluate<string[]>(`[...document.querySelectorAll('html, main, .step-body, .rep-scroll')].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className || el.tagName)`);
/** How much of the elements a selector finds is out of sight inside its own scroll or cut, the most of them. */
const hidden = (selector: string, side: 'Width' | 'Height') =>
  page.locator(selector).evaluateAll((all: Record<string, number>[], s) => Math.max(...all.map((el) => (el[`scroll${s}`] ?? 0) - (el[`client${s}`] ?? 0))), side);
const inside = () => page.evaluate<string>(`document.activeElement.closest('.res-card, .work, [role="dialog"]')?.getAttribute('aria-label') ?? document.activeElement.tagName`);

test.describe.configure({ mode: 'serial' });
test.beforeAll(async () => {
  await mkdir(shots, { recursive: true });
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-panel-names-'));
  const file = path.join(dir, 'survey.csv');
  await writeFile(file, survey());
  app = await launch(path.join(dir, 'user-data'));
  page = app.page;
  await app.ceteris.evaluate(({ dialog }, chosen) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [chosen] }) });
  }, file);
});
test.afterAll(async () => {
  await app.ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Data’s panel line fits at 200% zoom', async () => {
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await press('Start');
  await choose('Rows are', 'the same units over time');
  await choose(/^Unit:/, UNIT);
  await choose(/^Time:/, TIME);
  await expect(page.locator('.ds-rowsare').getByRole('status')).toContainText('60 units', { timeout: 60_000 });
  await at('zoomed', '1-data');
  expect(await sideways()).toEqual([]);
  await at('short');
});

test('Estimate takes focus to the results, which show four rows and their whole footer in a short window', async () => {
  await press('Next: Clean');
  await press('Next: Summary');
  await press('Next: Estimand');
  await page.getByRole('textbox', { name: 'Question' }).fill('Does schooling raise earnings?');
  await press('Outcome: choose a variable');
  await pickVariable(page, Y);
  await press('Variable of interest: choose a variable');
  await pickVariable(page, X);
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('household');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await press('No others');
  await press('Next: Model');
  await expect.poll(inside).toBe('Model');
  for (const name of CONTROLS) await add(name);
  await page.getByRole('button', { name: 'Choose estimator' }).click();
  await page.getByRole('menuitemradio', { name: /^Fixed effects/ }).click();
  await press('Estimate');
  await expect(page.locator('.res-foot')).toContainText('Units − 1', { timeout: 60_000 });
  await expect.poll(inside).toBe('Results');
  await expect(page.locator('.model-said')).toHaveText('Estimated Run 1.');
  for (const size of ['wide', 'short', 'narrow'] as const) {
    await at(size, '2-model');
    const spill = await page.evaluate<number>(`document.querySelector('.res-foot').getBoundingClientRect().bottom - document.querySelector('.res-card').getBoundingClientRect().bottom`);
    expect.soft(Math.max(spill, await hidden('.res-foot', 'Height')), `${size}: the footer`).toBeLessThanOrEqual(0);
    const rows = await page.evaluate<number>(`(() => {
      const box = document.querySelector('.res-scroll').getBoundingClientRect();
      return [...document.querySelectorAll('.res-scroll tr:not(:first-child), .res-scroll tbody tr')].filter((row, i, all) => all.indexOf(row) === i && row.getBoundingClientRect().bottom <= box.bottom + 1).length;
    })()`);
    expect.soft(rows, `${size}: rows in view`).toBeGreaterThanOrEqual(4);
  }
  expect.soft(await page.getByRole('rowheader', { name: /^unit effects/ }).evaluate((el: { scrollWidth: number; clientWidth: number }) => el.scrollWidth - el.clientWidth), 'the unit’s name').toBeLessThanOrEqual(0);
  await at('wide');
  expect.soft(await hidden('.step-body', 'Height'), 'the step at 1512 × 945').toBeLessThanOrEqual(0);
  await at('zoomed', '2-model');
  expect.soft(await sideways(), 'Model at 200%').toEqual([]);
  await at('short');
});

test('the SE menu wraps the unit’s name', async () => {
  await page.getByRole('button', { name: /^Standard error type/ }).click();
  await expect(page.getByRole('menuitemradio').first()).toBeVisible();
  expect(await hidden('.menu', 'Width')).toBeLessThanOrEqual(0);
  await page.keyboard.press('Escape');
});

test('Check’s bar keeps its numbers whole at 200% zoom, and the lock takes focus to Result', async () => {
  await press('Next: Check');
  await expect.poll(inside).toBe('Check');
  await expect(page.locator('.check-mde-rows dd').last()).toHaveText(/^\d\.\d{3}$/, { timeout: 60_000 });
  await at('zoomed', '3-check');
  // The SE whole, and the effect's number with it: its names, which come after, may be cut.
  const values = await page.locator('.check-mde-rows dd').evaluateAll((all: { scrollWidth: number; clientWidth: number }[]) => all.map((el) => [el.scrollWidth, el.clientWidth]));
  expect.soft((values[0]?.[1] ?? 0), 'the effect').toBeGreaterThan(200);
  expect.soft((values[1]?.[0] ?? 1), 'the SE').toBeLessThanOrEqual(values[1]?.[1] ?? 0);
  expect.soft(await sideways()).toEqual([]);
  await at('short');
  await press('Detailed explanations');
  await viewAll(page);
  await page.locator('.check-item').filter({ hasText: 'Fixed or random effects' }).click();
  await expect(page.locator('.hausman')).toBeVisible({ timeout: 60_000 });
  for (const size of ['short', 'narrow', 'zoomed'] as const) {
    await at(size, '3-hausman');
    // Only the unit's name, longer than its line, may break.
    expect.soft((await brokenWords(page, '.hausman')).filter((word) => word !== UNIT), `${size}: the Hausman card's table`).toEqual([]);
    expect.soft(await hidden('.peek-main', 'Width'), `${size}: the Hausman card`).toBeLessThanOrEqual(0);
  }
  await at('short');
  await page.keyboard.press('Escape');
  await press('Detailed explanations');
  await press('Lock and see result');
  await page.getByRole('alertdialog').getByRole('button', { name: /^Lock/ }).click();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });
  await expect.poll(inside).toBe('Result');
});

test('Result’s title keeps the equation and every chip inside its card', async () => {
  await expect(page.locator('.result-headline')).toBeVisible({ timeout: 60_000 });
  for (const size of ['short', 'narrow', 'zoomed'] as const) {
    await at(size, '4-result');
    const past = await page.evaluate<{ equation: number; out: number }>(`(() => {
      const spec = document.querySelector('.result-spec');
      const edge = spec.getBoundingClientRect().right + 1;
      return { equation: spec.querySelector('.nm').getBoundingClientRect().width, out: [...spec.children].filter((part) => part.getBoundingClientRect().right > edge).length };
    })()`);
    expect.soft(past.equation, `${size}: the equation`).toBeGreaterThan(120);
    expect.soft(past.out, `${size}: chips past the title`).toBe(0);
    expect.soft(await sideways(), size).toEqual([]);
  }
  await at('short');
});

test('Robustness shows its rows at 200% zoom, and every column at 1,024 px', async () => {
  await press('Next: Robustness');
  await expect.poll(inside).toBe('Robustness');
  await expect(page.locator('.rob-summary')).toContainText('alternative', { timeout: 60_000 });
  await at('narrow', '5-robustness');
  expect.soft(await hidden('.rob-scroll', 'Width'), 'columns at 1024').toBeLessThanOrEqual(0);
  await at('zoomed', '5-robustness');
  expect.soft(await hidden('.rob-scroll', 'Height'), 'rows at 200%').toBeLessThanOrEqual(0);
  expect.soft(await sideways()).toEqual([]);
  await at('short');
});

test('no table of the report scrolls sideways at 1,024 px, and at 200% zoom only the tables do', async () => {
  await press('Next: Report');
  await expect.poll(inside).toBe('Report');
  await expect(page.locator('.rep-models-table')).toBeVisible({ timeout: 60_000 });
  await at('narrow', '6-report');
  expect.soft(await hidden('.rep-table, .rep-scroll .res-scroll', 'Width')).toBeLessThanOrEqual(0);
  expect.soft(await sideways()).toEqual([]);
  await at('zoomed', '6-report');
  expect.soft(await sideways()).toEqual([]);
});
