// Instrumental variables on MROZ (P2.3), through the UI alone: naming the instruments by pointer and keyboard, the engine's
// refusal, the first stage before the lock and the reduced form only after it, Check's cards, and the reading.
import { expect, test, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { launch, openSample, pickVariable, ringCuts, saveTo, sentenceFaults, viewAll, type Launched } from './support';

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
    // Each stage's tables stay inside its card, which under the results is as wide as they are.
    expect(await page.evaluate<string[]>(`[...document.querySelectorAll('.stage')].flatMap((stage) => {
      const edge = stage.getBoundingClientRect().right - 17;
      return [...stage.querySelectorAll('table')].filter((table) => table.getBoundingClientRect().right > edge).map((table) => table.textContent);
    })`)).toEqual([]);
    // Beside a first stage the table shows whole, and the step scrolls (P2.3).
    expect(await page.evaluate<number>(`document.querySelector('.stage') ? Math.max(0, ...[...document.querySelectorAll('.model-results .res-scroll')].map((table) => table.scrollHeight - table.clientHeight)) : 0`)).toBe(0);
    expect(await page.evaluate<boolean>(`(() => {
      const [results, side] = document.querySelector('.model-results')?.children ?? [];
      return !side || side.offsetTop === results.offsetTop || side.offsetWidth === results.offsetWidth;
    })()`)).toBe(true);
    expect(await page.evaluate<string[]>(`(() => {
      const cards = [...document.querySelectorAll('.step-body .card')].filter((card) => !card.parentElement.closest('.card')).map((card) => card.getBoundingClientRect());
      return cards.flatMap((a, i) => cards.slice(i + 1).filter((b) => a.left < b.right - 1 && b.left < a.right - 1 && a.top < b.bottom - 1 && b.top < a.bottom - 1).map((b) => 'cards overlap at ' + Math.round(b.top)));
    })()`)).toEqual([]);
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
  // Its 22 variables are one Tab stop on the way to Next, and the arrow keys move between them (section 10).
  const grid = page.getByRole('grid', { name: 'Variables' });
  await expect(grid.getByRole('gridcell')).toHaveCount(4 * 22, { timeout: 60_000 });
  await page.getByRole('button', { name: 'Search columns' }).focus();
  await page.keyboard.press('Tab');
  await expect(grid.getByRole('combobox').first()).toBeFocused();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByRole('combobox', { name: 'Type of hours' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('region', { name: 'Rows of MROZ as loaded' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Next: Clean' })).toBeFocused();
  // A field that closes as it is left never pulls the focus back from where it was going.
  const hours = page.getByRole('combobox', { name: 'Type of hours' });
  const says = page.getByRole('textbox', { name: 'Description of kidslt6' });
  const chooseOption = async (name: RegExp) => { await page.getByRole('option', { name }).click(); };
  await hours.click();
  await chooseOption(/^log/);
  await page.getByRole('combobox', { name: 'hours is the log of' }).click();
  await chooseOption(/^Not in this file/);
  await expect(page.getByRole('textbox', { name: 'hours is the log of' })).toBeFocused();
  await says.click();
  await page.waitForTimeout(300);
  await expect(says).toBeFocused();
  await grid.getByRole('button', { name: 'Keep the type it had' }).click();
  // Letters meant for a description change no type.
  await expect(hours).toHaveText('numeric');
  await says.press('Enter');
  await expect(page.getByRole('combobox', { name: 'Type of kidslt6' })).toBeFocused();
  const before = await page.getByRole('combobox', { name: 'Type of kidslt6' }).textContent();
  await page.keyboard.type('text');
  await expect(page.getByRole('combobox', { name: 'Type of kidslt6' })).toHaveText(before ?? '');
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
  // A short name has room beside its label, whose words are never cut for it (section 10).
  for (const [width, height] of [[1280, 820], [1024, 700], [1024, 640]] as const) {
    await page.setViewportSize({ width, height });
    expect.soft(await sentenceFaults(page, '.est-sign'), `at ${String(width)} × ${String(height)}`).toEqual({ cut: [], offLine: [] });
  }
  await page.setViewportSize({ width: 1280, height: 800 });
  await press('No others');
  await press('Next: Model');
  // The tray's variables are one Tab stop too: its section heads, one variable, + and search, then Estimate.
  await tray().getByRole('button', { name: /^Numeric/ }).focus();
  for (let i = 0; i < 6; i++) await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toBeFocused();
  // The arrow keys follow the rows as they wrap, and a variable Enter takes hands focus to the next.
  const order = await page.evaluate<string[]>(`[...document.querySelectorAll('.tray .var')].map((chip) => chip.title)`);
  const chip = (name: string | undefined) => tray().locator(`.var[title="${name ?? ''}"]`);
  await chip(order[0]).focus();
  await page.keyboard.press('ArrowDown');
  const [above, below] = await Promise.all([chip(order[0]).boundingBox(), tray().locator('.var:focus').boundingBox()]);
  expect(below?.y).toBeGreaterThan((above?.y ?? Infinity) + (above?.height ?? 0));
  await add('exper');
  await expect(chip(order[order.indexOf('exper') + 1])).toBeFocused();
  await add('expersq');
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

test('an instrument that gives the outcome away is refused as it is dropped, by pointer and by keyboard, and the row stays as it was', async () => {
  const chip = tray().getByRole('button', { name: /^wage[,.]/ });
  const refusal = page.getByRole('group', { name: /^wage can't be an instrument\. lwage is the log of wage/ });
  const refused = async () => {
    await expect(refusal).toBeVisible({ timeout: 60_000 });
    await expect(chip).toHaveAccessibleName('wage, refused as an instrument. Enter adds it to the instruments for educ');
    await expect(page.locator('.model-said')).toContainText("wage can't be an instrument.");
    await expect(row().getByRole('button', { name: /takes it out/ })).toHaveText(['motheduc', 'fatheduc']);
    // Nothing was estimated, so nothing of a first stage or a reduced form is there to read (rule 5).
    await expect(page.locator('body')).not.toContainText(/First stage|Reduced form|F\(/);
  };
  await chip.hover();
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 5 });
  const slot = await row().locator('.iv-slot').boundingBox();
  await page.mouse.move((slot?.x ?? 0) + 20, (slot?.y ?? 0) + 10, { steps: 10 });
  await page.mouse.up();
  await refused();
  await shoot('1-refused');
  await row().getByRole('button', { name: /^fatheduc/ }).focus();
  await page.keyboard.press('Delete');
  await expect(refusal).toHaveCount(0);
  await add('fatheduc', 'the instruments for educ');
  await chip.focus();
  await page.keyboard.press('Enter');
  await refused();
  await expect(chip).toBeFocused();
});

test('what the equation gains since is Estimate’s to refuse, in a line that takes focus, and its button takes it out', async () => {
  await page.locator('.eq').first().getByRole('button', { name: /^educ, the variable of interest/ }).focus();
  // The refusal, and its mark, stand until the model changes.
  await tray().getByRole('button', { name: 'wage, refused as an instrument. Enter adds it to the equation', exact: true }).focus();
  await page.keyboard.press('Enter');
  await press('Estimate');
  const refusal = page.getByRole('group', { name: /^wage can't stay in a model with instruments\./ });
  await expect(refusal).toBeFocused({ timeout: 60_000 });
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
  await page.locator('.spec-ask').first().focus();
  expect(await ringCuts(page)).toEqual([]);
  await shoot('2-results');
});

const card = (name: RegExp) => page.getByRole('region', { name });

test('the first stage shows beside the results before the lock, and nothing of the reduced form does (P2-16)', async () => {
  const first = card(/^First stage · F = 49\.53$/);
  await expect(first).toContainText('Do the instruments move educ? motheduc, fatheduc together');
  await expect(first).toContainText('F(2, 423) = 49.53');
  await expect(first).toContainText('F(2, 423) = 55.40');
  await expect(first).toContainText('Partial R-squared0.2076');
  await expect(page.getByText('Reduced form')).toHaveCount(0);
  await first.scrollIntoViewIfNeeded();
  await shoot('2-first-stage');
  await first.locator('.card-head').click({ position: { x: 60, y: 20 } });
  await expect(first.getByRole('table')).toHaveCount(0);
  await first.locator('.card-head').click({ position: { x: 60, y: 20 } });
  await expect(first.getByRole('table').first()).toBeVisible();
});

const item = (name: RegExp) => page.locator('.check-item').filter({ hasText: name });
const peek = () => page.locator('.check-peek');

const reason = 'Mothers’ schooling <b>could</b> set wages through "connections" & taste.';

test('Check has 2SLS’s own cards, each with its verdict (P2-17)', async () => {
  await press('Next: Check');
  await viewAll(page);
  await expect(item(/^2SLS\.3/)).toContainText('First-stage F 49.53', { timeout: 60_000 });
  await expect(item(/^OLS or 2SLS/)).toContainText('No evidence they differ', { timeout: 60_000 });
  await expect(item(/^2SLS\.4/)).toContainText('0 of 2 reasoned');
  await expect(page.locator('.check-list')).not.toContainText('MLR');
  await expect(page.locator('.check-list')).not.toContainText("didn't finish");
  await shoot('3-list');
  await item(/^OLS or 2SLS/).click();
  await expect(peek()).toContainText('F(1, 423) = 2.55');
  await expect(peek()).toContainText('0.111');
  await expect(peek()).toContainText('F(1, 423) = 2.79');
  await shoot('3-endogeneity');
  for (let i = 0; i < 2; i++) await page.keyboard.press('ArrowDown');
  await expect(peek()).toContainText('Strong enough by the rule of thumb of 10. The instruments move educ.');
  await shoot('3-relevance');
  await page.keyboard.press('ArrowDown');
  await expect(peek()).toContainText('χ²(1) = 0.44');
  await expect(peek()).toContainText('0.505');
  await shoot('3-exclusion');
  await peek().getByRole('radiogroup', { name: 'Does motheduc affect lwage only through educ?' }).getByRole('radio', { name: 'Unsure' }).click();
  const why = peek().getByRole('textbox', { name: 'Why? Does motheduc affect lwage only through educ?' });
  await why.fill(reason);
  // Every control of the card shows its whole focus ring, round to the first again (section 10).
  const cuts: string[] = [];
  for (let i = 0; i < 20; i++) {
    cuts.push(...(await ringCuts(page)));
    await page.keyboard.press('Tab');
  }
  expect(cuts).toEqual([]);
  await why.focus();
  await why.blur();
  await press('Mark as reasoned through');
  await expect(item(/^2SLS\.4/)).toContainText('2 of 2 reasoned');
  await page.keyboard.press('Escape');
  // Two clusters are too few for the equation, so Robustness can't add the row this asks for.
  await item(/^2SLS\.2/).click();
  await peek().getByRole('combobox', { name: 'Do observations come in groups? The grouping column' }).click();
  await page.getByRole('option', { name: 'city', exact: true }).click();
  await page.keyboard.press('Escape');
});

/** The first stage's and the reduced form's tables as drawn, by cell. */
const stages = (inside: string, root = 'document') =>
  page.evaluate<string[][][]>(`[...${root}.querySelectorAll('${inside} :is(.stage-table, .stage-strength) table')].map((table) => [...table.rows].map((row) => [...row.cells].map((cell) => cell.textContent)))`);
let onResult: string[][][] = [];

test('the lock names the open cards, and Result shows the first stage and the reduced form under the table', async () => {
  await press('Lock and see result');
  await expect(page.getByRole('alertdialog')).toContainText('2SLS.1 Linear in parameters');
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.result-headline')).toHaveText('+6.33% wage per one more educ · not significant at 5% (p = 0.066)', { timeout: 60_000 });
  await expect(page.locator('.result-spec')).toContainText('lwage on educ, exper, expersq · instruments: motheduc, fatheduc');
  await expect(page.locator('.result-spec .chip')).toHaveText(['2SLS', 'HC1', 'Pre-specified']);
  await shoot('4-result');
  await expect(card(/^First stage · F = 49\.53$/).getByRole('columnheader', { name: '[95% conf. interval]' })).toBeVisible();
  await expect(card(/^Reduced form · F\(2, 423\) = 1\.70$/)).toBeVisible();
  await card(/^First stage/).getByText('Partial R-squared').scrollIntoViewIfNeeded();
  await shoot('4-stages');
  onResult = await stages('.stage');
  expect(onResult).toHaveLength(3);
});

test('a new test’s builder shows the whole of a test against a value, over cards shorter than it (5.7)', async () => {
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await press('New test');
    const builder = page.getByRole('dialog', { name: 'New test' });
    await expect(builder.getByRole('textbox', { name: 'Value' })).toBeInViewport({ ratio: 1 });
    await expect(builder.getByRole('button', { name: 'Run test' })).toBeInViewport({ ratio: 1 });
    expect(await builder.locator('.tb-body').evaluate((body: { scrollHeight: number; clientHeight: number }) => body.scrollHeight - body.clientHeight)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1280, height: 800 });
});

test('Robustness has the classical SEs and OLS beside 2SLS, and the report names the instruments (P2-11, P2-21)', async () => {
  await page.getByRole('button', { name: /Next: Robustness/ }).click();
  const rows = page.locator('.rob-table tbody tr');
  await expect(rows).toHaveCount(3, { timeout: 120_000 });
  await expect(rows.locator('th .nm')).toHaveText(['Main result (locked)', 'SE: classical', 'Estimator: OLS']);
  // Wooldridge's Example 15.5: 0.061 by 2SLS, where OLS gives 0.107.
  for (const [i, estimate] of [[0, '0.061'], [1, '0.061'], [2, '0.107']] as const) await expect(rows.nth(i)).toContainText(estimate);
  const refused = page.locator('.rob-refused');
  await expect(refused).toHaveText(/^Couldn’t add SE: clustered by city: .*cluster/);
  const why = (await refused.innerText()).replace(/\s*Retry$/, '');
  await shoot('5-robustness');
  await press('Next: Report');
  await expect(page.locator('.rep-col')).toContainText('lwage on educ, exper, expersq · instruments: motheduc, fatheduc · 2SLS', { timeout: 60_000 });
  await expect(page.locator('.rep-col')).toContainText('SE type: HC1');
  await expect(page.locator('.rep-models-table')).toContainText('OLS');
  await shoot('5-report');
  // The first stage and the reduced form read as they do on Result, cell for cell (P2-30).
  const section = (heading: RegExp) => page.locator('.rep-sec').filter({ has: page.getByRole('heading', { name: heading }) });
  expect(await stages('.rep-col')).toEqual(onResult);
  await expect(section(/^First stage · F = 49\.53$/)).toContainText('Partial R-squared0.2076');
  await expect(section(/^Reduced form · F\(2, 423\) = 1\.70$/)).toBeVisible();
  await expect(section(/^Reasoning for the instruments/).locator('li p')).toHaveText([
    `Does motheduc affect lwage only through educ? Unsure · “${reason}”`,
    'Is motheduc unrelated to what the model leaves out, such as ability? Not answered',
    'Does fatheduc affect lwage only through educ? Not answered',
    'Is fatheduc unrelated to what the model leaves out, such as ability? Not answered',
  ]);
  await expect(section(/^Robustness$/)).toContainText(why);
  await section(/^First stage/).scrollIntoViewIfNeeded();
  await shoot('5-report-stages');
  await section(/^Robustness$/).scrollIntoViewIfNeeded();
  await shoot('5-report-reasons');

  const file = path.join(dir, 'report.html');
  await saveTo(app.ceteris, file);
  await press('Export HTML');
  await expect(page.getByText(/^Saved to .*report\.html/)).toBeVisible();
  expect(await stages('main.display', `new DOMParser().parseFromString(${JSON.stringify(await readFile(file, 'utf8'))}, 'text/html')`)).toEqual(onResult);

  // Reopened from its file by an app that never filled Robustness in, the report still names the refused row.
  const project = path.join(dir, 'mroz.ctrs');
  await saveTo(app.ceteris, project);
  await app.ceteris.evaluate(({ Menu }) => {
    const items = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items;
    (items?.find((m) => m.label.startsWith('Save As'))?.click as () => void)();
  });
  await expect.poll(() => readFile(project).then((bytes) => bytes.length, () => 0), { timeout: 60_000 }).toBeGreaterThan(0);
  await app.ceteris.close();
  app = await launch(path.join(dir, 'fresh'), {}, [project]);
  page = app.page;
  await expect(section(/^Robustness$/)).toContainText(why, { timeout: 120_000 });
});
