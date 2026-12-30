// Long names on Data, Clean, the Estimand page, Model, Result and Robustness: WAGE1's rows under descriptive column names, many
// alike up to their last word, with a one-letter, two capitalised and two non-Latin ones among them, at 1280 × 800 and 1024 × 700.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { ColumnMeta, LogEntry, Project, Run, TermRecipe } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, markLooked, newEstimand, reach, recordRun, setCard, threadOf, recipesOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, 'screenshots');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'What is the effect of education on wages?';
/** The engine's hash of a run's snapshot: its JSON with sorted keys. */
const hashOf = (snapshot: object[]) =>
  createHash('sha256')
    .update(JSON.stringify(snapshot, (_key, value: unknown) => (value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1))) : value)))
    .digest('hex');

const NAMES: Record<string, string> = {
  lwage: 'log_of_average_hourly_earnings_in_1976_dollars',
  educ: 'years_of_completed_schooling_including_vocational_training',
  exper: 'years_of_potential_labour_market_experience',
  expersq: 'years_of_potential_labour_market_experience_squared',
  tenure: 'years_with_the_current_employer_at_the_survey_date',
  tenursq: 'years_with_the_current_employer_at_the_survey_date_squared',
  female: 'f',
  married: '已婚',
  nonwhite: 'غير_أبيض',
  numdep: 'number_of_dependants_living_in_the_household',
  smsa: 'lives_in_a_standard_metropolitan_statistical_area',
  northcen: 'lives_in_census_region_of_the_united_states_north_central',
  south: 'lives_in_census_region_of_the_united_states_south',
  west: 'lives_in_census_region_of_the_united_states_west',
  construc: 'works_in_the_industry_classified_as_construction',
  ndurman: 'works_in_the_industry_classified_as_nondurables',
  trcommpu: 'works_in_the_industry_classified_as_transport',
  trade: 'works_in_the_industry_classified_as_trade',
  services: 'works_in_the_industry_classified_as_services',
  profserv: 'works_in_the_industry_classified_as_professional_services',
  profocc: 'HOUSEHOLDNO1',
  clerocc: 'HOUSEHOLDNO2',
  wage: 'average_hourly_earnings_in_1976_dollars',
  servocc: 'works_in_the_occupation_classified_as_service',
};
const named = (column: string) => NAMES[column] ?? column;
const Y = named('lwage');
const X = named('educ');
const CONTROLS = Object.keys(NAMES).slice(2).filter((column) => column !== 'wage').map(named);
const numeric = new Set(['wage', 'lwage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);

/** Two dummy sets named alike up to their year, over WAGE1's own short names, so the equation shows a chip for each. */
const SETS = ([['1976', 'female', 'married'], ['1980', 'nonwhite', 'smsa']] as const).map(([year, a, b]): TermRecipe => ({
  id: year,
  name: `household_type_and_place_of_residence_in_${year}`,
  kind: 'dummies',
  inputs: [a, b],
  params: {
    dummies: [[0, 1], [1, 0], [1, 1]].map((values) => ({ id: `${year}-${values.join('')}`, name: `household_type_and_place_of_residence_in_${year}_group_${values.join('')}`, values })),
    base: [0, 0],
  },
}));
const dummies = SETS.flatMap((set) => (set.kind === 'dummies' ? set.params.dummies.map((d) => d.name) : []));

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

/** A project locked on the full model, an earlier run without the last control in its History; rows: how many of WAGE1's; instruments: for schooling, which makes both 2SLS. */
async function seed(name: string, se: 'HC1' | 'classical', rows: number, product?: { of: [string, string]; name: string; focus: string }, sets: TermRecipe[] = [], instruments: string[] = []): Promise<string> {
  const named = (column: string) => (sets.length > 0 ? column : (NAMES[column] ?? column));
  const [Y, X] = [named('lwage'), named('educ')];
  const [head = '', ...body] = (await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'), 'utf8')).trim().split(/\r?\n/);
  const header = head.split(',').map((column) => column.replaceAll('"', ''));
  const lines = body.slice(0, rows).map((line) => {
    if (!product) return line;
    const cells = line.split(',');
    const [a, b] = product.of.map((column) => Number(cells[header.indexOf(column)]));
    return `${line},${String((a ?? 0) * (b ?? 0))}`;
  });
  const bytes = new TextEncoder().encode([[...header.map(named), ...(product ? [product.name] : [])].join(','), ...lines].join('\n'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const columns = header.map((column): ColumnMeta => ({ name: named(column), kind: numeric.has(column) ? 'numeric' : 'binary' }));
  if (product) {
    columns.push({ name: product.name, kind: 'numeric', recipe: { kind: 'interaction', inputs: [named(product.of[0]), named(product.of[1])], params: {} } });
    const outcome = columns.find((c) => c.name === Y);
    if (outcome) Object.assign(outcome, { kind: 'log', recipe: { kind: 'log', inputs: [named('wage')], params: {} } });
  }
  const focus = product?.focus ?? X;
  const regressors = [focus, ...[X, ...(sets.length > 0 ? ['exper', ...dummies] : CONTROLS), ...(product ? [product.name] : [])].filter((term) => term !== focus && !instruments.includes(term))];
  const created = createProject({ id: `long-names-${name}`, name: question, track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const step = (change: { project: Project; entries: LogEntry[] }): Project => {
    entries.push(...change.entries);
    return change.project;
  };
  let project = step(addDataset(created, { dataset: { meta: { name: 'survey.csv', format: 'csv', rows, hash, reading: READING, columns }, clean: [], terms: sets, overlap: [], recipeHistory: [], panel: null }, now: at(1) }));
  project = step(newEstimand(project, { threadId: 't1', text: question, dataset: hash, now: at(2) }));
  project = editEstimand(project, {
    threadId: 't1',
    estimand: { text: question, outcome: { column: Y }, focus: { column: focus }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(3) } },
    now: at(0),
  }).project;
  const run = (id: string, regressors: string[], minute: number): Run => ({ id, threadId: 't1', createdAt: at(minute), spec: { outcome: Y, regressors, estimator: instruments.length > 0 ? { kind: '2sls', endogenous: X, instruments } : { kind: 'ols' }, se }, pipelineHash: hashOf([]), recipeHash: hashOf(sets), panel: null, columnRecipes: recipesOf(columns), tests: [] });
  project = step(recordRun(project, { run: run('A', regressors.slice(0, -1), 4), clean: [], terms: sets, n: rows, now: at(4) }));
  project = step(recordRun(project, { run: { ...run('B', regressors, 5), parentId: 'A' }, clean: [], terms: sets, n: rows, now: at(5) }));
  project = reach(reach(setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')) }), { threadId: 't1', step: 'model' }), { threadId: 't1', step: 'check' });
  project = step(lock(project, { threadId: 't1', runId: 'B', openCards: [], now: at(6), log: entries }));
  entries.push({ type: 'look', at: at(6), runId: 'B', threadId: 't1' });
  project = markLooked(project, { runId: 'B', at: at(6) });

  await support.invoke(page, 'project:create', { project: created, groupId: null, entries: [] });
  await support.invoke(page, 'project:addData', { projectId: created.id, hash, name: 'survey.csv', bytes });
  await support.invoke(page, 'project:appendLog', { projectId: created.id, entries });
  await support.invoke(page, 'project:write', { project });
  const file = path.join(dir, `${name}.ctrs`);
  await support.saveTo(ceteris, file);
  await support.invoke(page, 'project:save', { projectId: created.id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await support.invoke(page, 'project:close', { projectId: created.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  return file;
}

async function size(width: number, height: number) {
  await ceteris.evaluate(({ BrowserWindow }, [w, h]) => { BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0); }, [width, height]);
  await page.waitForTimeout(300);
}
const SIZES = [[1280, 800], [1024, 700]] as const;
const step = (name: string) => page.locator('.steps').getByRole('button', { name, exact: true });

// One app for every test: starting one, its engine included, takes most of a test's time. After a failure Playwright starts another.
test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-long-names-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
});
test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});
/** Back to the start screen as a launch shows it: no project open, Concise, at 100%. */
test.afterEach(async () => {
  await ceteris.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(1); });
  while (await page.locator('[role="dialog"], [role="menu"]').count()) {
    await page.keyboard.press('Escape');
    await page.waitForTimeout(200);
  }
  if (await page.getByRole('button', { name: 'Detailed explanations', pressed: true }).count()) await detailed();
  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    (close?.click as () => void)();
  });
  await expect(page.getByRole('button', { name: /^Attach a dataset/ })).toBeVisible({ timeout: 30_000 });
});

/** What each of the elements shows of its text on screen: the letters inside every box that cuts them, before its ellipsis. */
const read = (selector: string) =>
  page.evaluate<string[]>(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((el) => {
    const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let seen = '';
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      const cuts = [];
      for (let box = node.parentElement; box; box = box === el ? null : box.parentElement) {
        const style = getComputedStyle(box);
        if (style.overflowX === 'visible') continue;
        const cut = box.scrollWidth > box.clientWidth && style.textOverflow === 'ellipsis' ? parseFloat(style.fontSize) * 0.7 : 0;
        const { left, right } = box.getBoundingClientRect();
        cuts.push(style.direction === 'rtl' ? [left + cut, right] : [left, right - cut]);
      }
      for (let i = 0; i < node.length; i++) {
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const letter = range.getBoundingClientRect();
        if (cuts.every(([left, right]) => letter.left >= left - 1 && letter.right <= right + 1)) seen += node.data[i];
      }
    }
    return seen;
  })`);

async function expectTellable(selector: string, count: number) {
  const seen = await read(selector);
  expect.soft(seen.length, selector).toBe(count);
  expect.soft(seen.filter((text, i) => seen.indexOf(text) !== i), `names in ${selector} that read alike`).toEqual([]);
}

/** Robustness's rows whose label isn't level with the numbers beside it. */
const offLine = () =>
  page.evaluate<string[]>(`[...document.querySelectorAll('.rob-table tbody tr')].flatMap((row) => {
    const middle = (el) => {
      const range = document.createRange();
      range.selectNodeContents(el);
      const box = range.getBoundingClientRect();
      return (box.top + box.bottom) / 2;
    };
    const [label, number] = [row.querySelector('th .nm'), row.querySelector('td.num')];
    return label && number && Math.abs(middle(label) - middle(number)) > 1 ? [label.textContent] : [];
  })`);

/** The scroll areas wider than their box, the window among them. */
const sideways = () =>
  page.evaluate<string[]>(`[...document.querySelectorAll('html, main, .step-body, .cl-findings, .cl-flow, .res-scroll, .rob-scroll')].filter((el) => el.scrollWidth > el.clientWidth).map((el) => el.className || el.tagName)`);

/** What scrolls around the step's own scroll area, which leaves a second scrollbar beside it. */
const around = () =>
  page.evaluate<string[]>(`(() => {
    const found = [];
    for (let el = document.querySelector('.step-body')?.parentElement; el; el = el.parentElement)
      if (el.scrollHeight > el.clientHeight && !['visible', 'hidden', 'clip'].includes(getComputedStyle(el).overflowY)) found.push(el.className || el.tagName);
    return found;
  })()`);

async function atEach(name: string, look: () => Promise<void>) {
  for (const [width, height] of SIZES) {
    await size(width, height);
    await page.screenshot({ path: path.join(shots, `long-names-${name}-${String(width)}.png`) });
    await test.step(`${name} at ${String(width)} × ${String(height)}`, async () => {
      expect.soft(await around(), 'a second scrollbar').toEqual([]);
      await look();
    });
  }
}

async function openResult(file: string) {
  await expect(page.getByRole('main')).toBeVisible({ timeout: 60_000 });
  await support.openFile(ceteris, file);
  await step('Result').click({ timeout: 60_000 });
  await expect(page.locator('.result-headline')).toContainText(' · ', { timeout: 60_000 });
  await expect(page.locator('.result-table .res-table')).toBeVisible();
}
const rows = '.res-table tr > th[scope="row"]';
const toggle = () => page.getByRole('button', { name: /classical SEs/ });
/** Shows the terms the equation's line folds, whichever chip holds them at this width. */
const openGroup = async () => {
  const closed = page.locator('button.eq-group[aria-expanded="false"]');
  if (await closed.count()) await closed.first().click();
};
const headlineLines = () => page.locator('.result-headline').evaluate((el: { offsetHeight: number }) => Math.round(el.offsetHeight / (18 * 1.5)));

const detailed = () => page.getByRole('button', { name: 'Detailed explanations' }).click();

for (const [name, size] of [['HC1', 526], ['HC3 columns', 200]] as const)
  test(`${name}: no two names read alike on Result and Model, and Robustness fits`, async () => {
    await openResult(await seed(name.slice(0, 3), 'HC1', size));
    await atEach(`${name.slice(0, 3)}-result`, () => expectTellable(`.result-table ${rows}`, CONTROLS.length + 2));
    await toggle().click();
    await expect(page.locator('.result-table thead').first()).toContainText('classical');
    await atEach(`${name.slice(0, 3)}-result-classical`, async () => {
      await expectTellable(`.result-table ${rows}`, CONTROLS.length + 2);
      expect.soft(await sideways()).toEqual([]);
    });
    await detailed();
    await expect(page.getByRole('complementary', { name: 'Notes' })).toBeVisible();
    await atEach(`${name.slice(0, 3)}-result-detailed`, async () => { expect.soft(await sideways()).toEqual([]); });

    await step('Robustness').click();
    await page.getByRole('button', { name: 'Add row' }).click();
    await page.getByRole('menuitem', { name: 'A run from History' }).click();
    await page.getByRole('menuitem', { name: /^Run 1/ }).click();
    await expect(page.locator('.rob-table')).toContainText(`Without ${CONTROLS.at(-1) ?? ''}`, { timeout: 60_000 });
    await expect(page.locator('.rob-summary')).toBeVisible({ timeout: 60_000 });
    await atEach(`${name.slice(0, 3)}-robustness`, async () => {
      expect.soft(await sideways()).toEqual([]);
      expect.soft(await offLine(), 'labels off their numbers’ line').toEqual([]);
      const indent = await page.evaluate<number[]>(`[...document.querySelectorAll('.rob-table thead th:first-child, .rob-refused')].map((el) => {
        const range = document.createRange();
        range.selectNodeContents(el);
        return Math.round(range.getClientRects()[0].left);
      })`);
      expect.soft(indent, 'a refusal starts where the table does').toEqual(indent.map(() => indent[0]));
      const table = await page.locator('.rob-scroll').evaluate((el: { clientHeight: number; scrollHeight: number }) => [el.clientHeight, el.scrollHeight]);
      expect.soft(table[0], 'the table shows several rows').toBeGreaterThanOrEqual(Math.min(150, table[1] ?? 0));
    });
    await detailed();
    await atEach(`${name.slice(0, 3)}-robustness-concise`, async () => { expect.soft(await sideways()).toEqual([]); });
    await detailed();
    if (size < 250) await expect(page.locator('.rob-refused')).toHaveCount(1);

    await step('Model').click();
    await expect(page.locator('.res-card .res-table')).toBeVisible({ timeout: 60_000 });
    await toggle().click();
    await expect(page.locator('.res-card thead').first()).toContainText('classical');
    await atEach(`${name.slice(0, 3)}-model`, async () => {
      await expectTellable(`.res-card ${rows}`, CONTROLS.length + 2);
      expect.soft(await sideways()).toEqual([]);
    });
    await detailed();
    await atEach(`${name.slice(0, 3)}-model-concise`, async () => {
      await expectTellable(`.res-card ${rows}`, CONTROLS.length + 2);
      expect.soft(await sideways()).toEqual([]);
      expect.soft(await page.locator('.eq-group').first().innerText()).toMatch(/^(controls\s+\d+|\+1 more)$/);
      await openGroup();
      await expectTellable('.eq-panel .term', CONTROLS.length);
    });
    for (const control of CONTROLS) {
      await openGroup();
      await page.getByRole('button', { name: new RegExp(`^${control}\\. Delete removes it`) }).press('Delete');
    }
    await atEach(`${name.slice(0, 3)}-tray`, () => expectTellable('.tray .var .nm', CONTROLS.length + 1));
  });

test('the data grid’s headings tell every column apart, each under its whole name', async () => {
  await openResult(await seed('grid', 'classical', 526));
  await page.locator('.side').getByRole('button', { name: 'survey.csv', exact: true }).click();
  const heads = '.grid thead th[title]';
  await expect(page.locator(heads)).toHaveCount(Object.keys(NAMES).length, { timeout: 60_000 });
  await expect(page.getByRole('columnheader', { name: X, exact: true })).toHaveAttribute('title', X);
  await atEach('data', () => expectTellable(heads, Object.keys(NAMES).length));
});

test('a model with classical SEs has no toggle for them on Result or Model', async () => {
  await openResult(await seed('classical', 'classical', 526));
  await expect(toggle()).toHaveCount(0);
  await atEach('classical-result', () => Promise.resolve());
  await step('Model').click();
  await expect(page.locator('.res-card .res-table')).toBeVisible({ timeout: 60_000 });
  await expect(toggle()).toHaveCount(0);
});

for (const [name, lines, shown, product] of [
  // Each effect has its own verdict, said at its own value.
  ['interaction', 3, [named('wage'), X, named('smsa'), named('smsa'), named('smsa'), named('smsa')], { of: ['educ', 'smsa'], name: 'schooling_by_metropolitan_area', focus: X }],
  ['gap', 4, [named('trade'), named('trade'), Y, named('smsa'), named('smsa')], { of: ['smsa', 'trade'], name: 'metropolitan_by_trade', focus: 'metropolitan_by_trade' }],
] as const)
  test(`the headline of a model read at two values (${name}) stays within ${String(lines)} lines, its names whole in their tooltips`, async () => {
    await openResult(await seed(name, 'HC1', 526, { ...product, of: [...product.of] }));
    // The headline reads the coefficient alone until the engine has answered with the effect at each value.
    await expect(page.locator('.result-name')).toHaveCount(shown.length, { timeout: 60_000 });
    await atEach(`${name}-result`, async () => {
      expect.soft(await headlineLines()).toBeLessThanOrEqual(lines);
      const names = await page.locator('.result-name').evaluateAll((all: { title: string }[]) => all.map((el) => el.title));
      expect.soft(names).toEqual(shown);
      expect.soft(new Set(await read('.result-name')).size).toBe(new Set(shown).size);
    });
    // Two lines a row, each under where it is read.
    if (name === 'interaction') {
      await step('Robustness').click();
      await expect(page.locator('.rob-summary')).toBeVisible({ timeout: 60_000 });
      await atEach(`${name}-robustness`, async () => { expect.soft(await sideways()).toEqual([]); });
    }
  });

/** What runs past the side of the card it is in (a picker's hidden input and the names within a line that ends in an ellipsis aside), and the parts of a pipeline row that lie on one another; a grid scrolls. */
const crowded = () =>
  page.evaluate<string[]>(`(() => {
    const box = (el) => el.getBoundingClientRect();
    const drawn = (el) => box(el).width > 0;
    const parts = (row) => [...row.children].filter(drawn);
    const past = [...document.querySelectorAll('.card')].flatMap((card) =>
      [...card.querySelectorAll('*')].filter((el) => drawn(el) && !el.closest('.grid-scroll, .cut, .result-spec > .nm > *, input[aria-hidden], .eq-measure-box') && (box(el).right > box(card).right + 1 || box(el).left < box(card).left - 1)));
    const covered = [...document.querySelectorAll('.cl-row')].flatMap((row) =>
      [...row.querySelectorAll('.cl-row-text, .cl-row-text *')].filter((el) => !el.closest('.cut') && parts(row).some((part) => !part.contains(el) && box(el).left < box(part).right - 1 && box(el).right > box(part).left + 1)));
    return [...new Set([...past, ...covered])].map((el) => el.tagName + '.' + el.getAttribute('class') + ' ' + el.textContent.slice(0, 40));
  })()`);

test('Clean and the Estimand page keep long names inside their cards, no two reading alike, and the pipeline uncrowded', async () => {
  const stem = 'the_reported_number_of_hours_worked_per_week_'.repeat(4);
  const [main, second, usual] = [`${stem}in_the_main_job`, `${stem}in_the_second_job`, `${stem}in_a_usual_week`];
  const lines = Array.from({ length: 60 }, (_, i) => [i % 6 ? i % 40 : '', i % 6 ? (i * 7) % 23 : '', (1 + (i % 31) / 10).toFixed(1), i % 6 ? (i * 5) % 17 : ''].join(','));
  const file = path.join(dir, 'survey.csv');
  await writeFile(file, [[main, second, Y, usual].join(','), ...lines].join('\n'));
  await ceteris.evaluate(({ dialog }, chosen) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [chosen] }) });
  }, file);
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const next = (name: string) => page.getByRole('button', { name, exact: true }).click({ timeout: 60_000 });
  const fits = async () => {
    expect.soft(await sideways()).toEqual([]);
    expect.soft(await crowded()).toEqual([]);
  };
  await next('Next: Clean');
  await expect(page.locator('.cl-finding')).toHaveCount(3, { timeout: 60_000 });
  await expect(page.locator('.cl-editor .card-title')).toContainText('10 rows');
  // The name is heard whole, not in the parts its cut draws.
  await expect(page.getByRole('button', { name: `${main}: 10 missing values · of 60 rows`, exact: true })).toBeVisible();
  await atEach('clean-finding', async () => {
    await fits();
    await expectTellable('.cl-finding-text', 3);
  });
  for (const at of [0, 1]) await page.locator('.cl-finding').nth(at).getByRole('button', { name: 'Drop missing' }).click();
  await expect(page.locator('.cl-block')).toHaveCount(2);
  await expect(page.locator('.cl-block').first()).toContainText('drops 10');
  await atEach('clean-pipeline', async () => {
    await fits();
    await expectTellable('.cl-block .cl-row-text', 2);
  });
  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Rename/ }).click();
  await page.getByRole('combobox', { name: 'Column to rename' }).click();
  await page.getByRole('option', { name: second, exact: true }).click();
  await atEach('clean-rename', async () => {
    await fits();
    expect.soft((await read('.cl-settings .select'))[0]).toMatch(/second_job$/);
  });

  await next('Next: Summary');
  await next('Next: Estimand');
  const pick = async (field: string, name: string) => {
    await page.getByRole('button', { name: new RegExp(`^${field}: `) }).click();
    await support.pickVariable(page, name);
  };
  await pick('Outcome', Y);
  await pick('Variable of interest', main);
  for (const name of [second, usual]) {
    await page.getByRole('combobox', { name: /^Add a term built from/ }).click();
    await page.getByRole('option', { name, exact: true }).click();
    await expect(page.locator('.est-built-list').getByTitle(name, { exact: true }).first()).toBeVisible();
  }
  await atEach('estimand', async () => {
    await fits();
    await expectTellable('.est-built-list > li', 2);
    for (const reason of await read('.est-built-list .muted')) expect.soft(reason).toMatch(/^built from the_.*main_job$/);
    expect.soft((await read('.est-pick'))[1]).toMatch(/main_job/);
    expect.soft(await support.sentenceFaults(page, '.est-sign, .est-built-title')).toEqual({ cut: [], offLine: [] });
    expect.soft((await support.sentenceFaults(page, '.est-built-why')).offLine).toEqual([]);
  });
  await page.getByRole('button', { name: /^Variable of interest: / }).click();
  await atEach('estimand-menu', () => expectTellable('.est-menu-list [role="menuitem"]', 3));
});

test('two dummy sets named alike read apart on their chips, and Leave … out cuts a long name', async () => {
  await openResult(await seed('sets', 'HC1', 526, undefined, SETS));
  await step('Model').click();
  await expect(page.locator('.res-card .res-table')).toBeVisible({ timeout: 60_000 });
  await size(1512, 800);
  await page.screenshot({ path: path.join(shots, 'long-names-sets-1512.png') });
  await expectTellable('button.eq-group .nm', 3);
  for (const set of SETS) await expect(page.locator(`button.eq-group[title="${set.name}"]`)).toHaveCount(1);
  await atEach('sets', async () => {
    expect.soft(await read('.eq > .eq-item > .chip .nm'), 'short names stay whole').toEqual(expect.arrayContaining(['lwage', 'educ', 'controls']));
  });

  await page.getByRole('button', { name: /^female\. Enter adds it/ }).press('Enter');
  await page.getByRole('button', { name: /^married\. Enter adds it/ }).press('Enter');
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  const leave = page.getByRole('button', { name: /^Leave .* out$/ });
  await expect(leave.first()).toBeVisible({ timeout: 60_000 });
  await atEach('leave-out', async () => {
    await expectTellable('.card-note-name', await leave.count());
    expect.soft(Math.max(...(await leave.evaluateAll((all: { offsetWidth: number }[]) => all.map((el) => el.offsetWidth))))).toBeLessThan(400);
  });
});

test('instruments with long names stay inside the row, the first stage, 2SLS.4 and Robustness, and read apart', async () => {
  const instruments = [named('construc'), named('trcommpu')];
  await openResult(await seed('iv', 'HC1', 526, undefined, [], instruments));
  const fits = async () => {
    expect.soft(await sideways()).toEqual([]);
    expect.soft(await crowded()).toEqual([]);
  };
  // The first stage and the reduced form each hold the instruments, the controls and the constant.
  await expect(page.locator('.stage')).toHaveCount(2);
  await atEach('iv-result', async () => {
    await fits();
    for (const stage of await page.locator('.stage').all()) await expect.soft(stage.locator(rows)).toHaveCount(CONTROLS.length + 1);
    await expectTellable(`section:nth-child(1 of .stage) ${rows}`, CONTROLS.length + 1);
  });
  await page.getByText('Partial R-squared').scrollIntoViewIfNeeded();
  await atEach('iv-stage', fits);
  await step('Check').click();
  await page.locator('.check-item').filter({ hasText: '2SLS.4' }).click();
  await expect(page.locator('.check-peek .iv-ask')).toHaveCount(2, { timeout: 60_000 });
  await atEach('iv-exclusion', fits);
  await page.keyboard.press('Escape');
  await step('Model').click();
  await expect(page.locator('.res-card .res-table')).toBeVisible({ timeout: 60_000 });
  await atEach('iv-model', async () => {
    await fits();
    await expectTellable('.iv-chip .nm', 2);
  });
  await step('Robustness').click();
  await expect(page.locator('.rob-table tbody tr')).toHaveCount(3, { timeout: 60_000 });
  await atEach('iv-robustness', fits);
});

/** Of each table in Check's panel, or in its expanded card, its rows shown whole and its rows cut. */
const rowsShown = (within = '.check-peek') =>
  page.evaluate<number[][]>(`[...document.querySelectorAll('${within} .scroll-rows')].map((box) => {
    const port = box.getBoundingClientRect();
    const top = box.querySelector('thead th').getBoundingClientRect().bottom;
    const rows = [...box.querySelectorAll('tbody tr')].map((tr) => tr.getBoundingClientRect());
    const cut = rows.filter((r) => (r.top < top - 1 && r.bottom > top + 1) || (r.top < port.bottom - 1 && r.bottom > port.bottom + 1));
    return [rows.filter((r) => r.top >= top - 1 && r.bottom <= port.bottom + 1).length, cut.length];
  })`);

test('Check’s panel: three SE types fit MLR.5 with no sideways scroll, and MLR.3 keeps both its tables in view without scrolling as a whole', async () => {
  await openResult(await seed('check', 'HC1', 200));
  await step('Check').click();
  await support.viewAll(page);
  const card = (name: string) => page.locator('.check-item').filter({ hasText: name });
  await expect(card('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  type Box = { scrollWidth: number; clientWidth: number; scrollHeight: number; clientHeight: number };
  const over = (selector: string, side: 'Width' | 'Height') => page.locator(selector).evaluateAll((all: Box[], s) => all.map((el) => el[`scroll${s}`] - el[`client${s}`]), side);
  for (const view of ['concise', 'detailed']) {
    if (view === 'detailed') await detailed();
    for (const [name, tables] of [['MLR.5 Homo', 1], ['MLR.3 No perfect', 2]] as const) {
      await card(name).click();
      await expect(page.locator('.check-peek .scroll-rows')).toHaveCount(tables);
      for (const [width, height] of [[1024, 640], [1024, 700], [1280, 800], [1024, 640]] as const) {
        await size(width, height);
        const where = `${name}, ${view}, at ${String(width)} × ${String(height)}`;
        expect.soft(await over('.check-peek .scroll-rows', 'Width'), where).toEqual(Array(tables).fill(0));
        expect.soft((await over('.peek-main', 'Height'))[0], where).toBeLessThanOrEqual(1);
        for (const [whole, cut] of await rowsShown()) {
          expect.soft(whole, `${where}: whole rows`).toBeGreaterThan(0);
          expect.soft(cut, `${where}: rows cut`).toBe(0);
        }
      }
      await page.locator('.check-peek').getByRole('button', { name: 'Close' }).click();
      await expect(page.getByRole('dialog')).toHaveCount(0);
    }
  }
});

test('at a display scale of 150% a table in Check’s panel that fits its room shows its last row', async () => {
  const shared = { ceteris, page };
  ({ ceteris, page } = await support.launch(path.join(dir, 'scaled'), {}, ['--force-device-scale-factor=1.5']));
  expect(await page.evaluate('devicePixelRatio')).toBe(1.5);
  await openResult(await seed('scaled', 'HC1', 526, undefined, SETS));
  await step('Check').click();
  await support.viewAll(page);
  await detailed();
  await page.locator('.check-item').filter({ hasText: 'Influential' }).click({ timeout: 60_000 });
  await expect(page.locator('.check-peek .scroll-rows')).toHaveCount(1, { timeout: 60_000 });
  const rows = await page.locator('.check-peek .scroll-rows tbody tr').count();
  for (const height of [945, 980]) {
    await size(1512, height);
    expect.soft(await rowsShown(), `at 1512 × ${String(height)}`).toEqual([[rows, 0]]);
  }
  await ceteris.close();
  ({ ceteris, page } = shared);
});

test('several rows the engine refuses never squeeze Robustness’s table', async () => {
  const file = await seed('refused', 'HC1', 200);
  await page.evaluate(() => {
    type Message = { id: string; type?: string; payload?: { spec?: { se: string; excludeRows?: number[] } } };
    const scope = globalThis as unknown as { Worker: { prototype: { postMessage: (message: Message) => void } } };
    const post = scope.Worker.prototype.postMessage;
    Object.assign(scope, { answerAll: () => { scope.Worker.prototype.postMessage = post; } });
    scope.Worker.prototype.postMessage = function (this: { onmessage: (event: { data: string }) => void }, message) {
      const spec = message.payload?.spec;
      if (message.type !== 'estimate' || !spec || (spec.se === 'HC1' && !spec.excludeRows)) { post.call(this as never, message); return; }
      const error = { kind: 'bad-request', message: 'The engine ran out of memory while it estimated this model. Close other projects and try again.' };
      setTimeout(() => { this.onmessage({ data: JSON.stringify({ id: message.id, ok: false, error }) }); });
    };
  });
  await openResult(file);
  await step('Robustness').click();
  await expect(page.locator('.rob-refused')).toHaveCount(4, { timeout: 60_000 });
  for (const [width, height] of [[1024, 640], [1024, 700], [1280, 800]] as const) {
    await size(width, height);
    const hidden = await page.locator('.rob-scroll').evaluate((el: { clientHeight: number; scrollHeight: number }) => el.scrollHeight - el.clientHeight);
    expect.soft(hidden, `at ${String(width)} × ${String(height)}`).toBeLessThanOrEqual(0);
    await page.locator('.rob-foot').scrollIntoViewIfNeeded();
    await expect(page.locator('.rob-foot')).toBeInViewport({ ratio: 1 });
  }
  await page.evaluate('answerAll()');
});

let zooms = 0;
async function zoomed() {
  zooms += 1;
  // A project of its own each time: one opened again would keep the place the last test left it at.
  await openResult(await seed(`zoom-${String(zooms)}`, 'HC1', 200));
  await size(1280, 800);
  await ceteris.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2); });
  await expect.poll(() => page.evaluate('innerWidth')).toBe(640);
}
type Sized = { clientWidth: number; scrollWidth: number; clientHeight: number; scrollHeight: number };
const beyond = (selector: string, side: 'Width' | 'Height') =>
  page.locator(selector).evaluateAll((all: Sized[], s) => Math.max(...all.map((el) => el[`scroll${s}`] - el[`client${s}`])), side);

test('at 200% zoom the start screen never scrolls sideways with a long-named dataset attached: the name is cut, with Start and Remove in view', async () => {
  const name = 'national_longitudinal_survey_of_young_men_extract_1976_to_1983_final_version_12.csv';
  const chosen = path.join(dir, name);
  await writeFile(chosen, 'wage,educ\n3.1,11\n');
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [target] }) });
  }, chosen);
  await size(1280, 800);
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await expect(page.getByText(name)).toBeVisible();
  await ceteris.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2); });
  await expect.poll(() => page.evaluate('innerWidth')).toBe(640);
  expect.soft(await beyond('main', 'Width')).toBeLessThanOrEqual(0);
  await expect.soft(page.getByText(name)).toHaveAttribute('title', name);
  for (const label of ['Start', `Remove ${name}`]) await expect.soft(page.getByRole('button', { name: label, exact: true })).toBeInViewport({ ratio: 1 });
  await page.getByRole('button', { name: `Remove ${name}`, exact: true }).click();
});

test('Summary prints a balanced panel’s unit and year as uncorrelated and its years as years, and no number on its scatter plot covers another', async () => {
  const chosen = path.join(dir, 'panel.csv');
  const rows = Array.from({ length: 320 }, (_, i) => {
    const [unit, year] = [Math.floor(i / 8) + 1, 1976 + (i % 8)];
    return [123_456_789_012 + unit * 311, year].join(',');
  });
  await writeFile(chosen, ['unit,year', ...rows].join('\n'));
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [target] }) });
  }, chosen);
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  await page.getByRole('button', { name: 'Next: Clean', exact: true }).click({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Next: Summary', exact: true }).click();
  const correlations = page.getByRole('group', { name: 'Correlations' });
  await expect(correlations.locator('tbody tr').first()).toHaveText('unit1.0000.000', { timeout: 60_000 });
  await expect(page.getByRole('group', { name: 'Summary statistics' }).locator('tbody tr').nth(1)).toHaveText('year32001979.5002.29519761977.7501979.5001981.2501983');
  await page.getByRole('button', { name: 'Scatter plot of any pair' }).click();
  await expect(page.locator('.su-pair canvas')).toBeVisible();
  type Box = { left: number; right: number; top: number; bottom: number };
  for (const [width, height] of [[1024, 700], [1280, 800]] as const) {
    await size(width, height);
    const boxes = await page.locator('.su-pair :is(.tick, .su-foot)').evaluateAll((all: { textContent: string; getBoundingClientRect: () => Box; scrollWidth: number; clientWidth: number }[]) =>
      all.map((el) => ({ text: el.textContent, cut: el.scrollWidth > el.clientWidth && el.clientWidth > 0, ...(({ left, right, top, bottom }) => ({ left, right, top, bottom }))(el.getBoundingClientRect()) })));
    expect(boxes).toHaveLength(5);
    const covered = boxes.flatMap((a, i) => boxes.slice(i + 1).filter((b) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom).map((b) => `${a.text} and ${b.text}`));
    expect.soft(covered, `at ${String(width)}`).toEqual([]);
    expect.soft(boxes.filter((box) => box.cut).map((box) => box.text), `at ${String(width)}`).toEqual([]);
  }
});

test('Data shows long whole numbers and a long description whole, and Summary’s scatter plot names both its columns', async () => {
  // Past the 13 digits a column has room for; parcel is past 2⁵³ with gaps, so it is text.
  const taxed = ['average_hourly_earnings_in_dollars_before_tax', 'average_hourly_earnings_in_dollars_after_tax'] as const;
  const ids = [`wage,educ,person,account,balance,parcel,share,${taxed.join(',')},c`, ...Array.from({ length: 30 }, (_, i) =>
    [3 + i / 10, 8 + (i % 9), `12345678901${String(23456 + i)}`, `184467440737095${String(51600 + i)}`, `-98765432109${String(876 + i)}`, i % 5 ? `90071992547409${String(920 + i)}` : '', (i + 1) / 7, i, i * 2, i * 3].join(','))];
  const chosen = path.join(dir, 'ids.csv');
  await writeFile(chosen, ids.join('\n'));
  await ceteris.evaluate(({ dialog }, target) => {
    Object.assign(dialog, { showOpenDialog: () => Promise.resolve({ canceled: false, filePaths: [target] }) });
  }, chosen);
  await page.getByRole('button', { name: /^Attach a dataset/ }).click();
  await page.getByRole('button', { name: 'Start', exact: true }).click();
  const description = page.getByRole('textbox', { name: 'Description of educ' });
  await description.fill('years of education completed by 1976, from 0 to 18, with a high school diploma counted as 12 and a degree as 16', { timeout: 60_000 });
  await description.press('Enter');
  await expect(page.locator('.grid tbody td.nm').first()).toHaveText('3');
  await atEach('long-numbers', async () => {
    // The text against the cell inside its padding: an ellipsis is drawn before the text runs past the cell itself.
    const cells = await page.evaluate<{ text: string; cut: boolean }[]>(`[...document.querySelectorAll('.grid tbody td.nm')].map((cell) => {
      const text = document.createRange();
      text.selectNodeContents(cell);
      const style = getComputedStyle(cell);
      return { text: cell.title, cut: text.getBoundingClientRect().width > cell.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight) };
    })`);
    expect.soft(cells.filter((cell) => /^-?\d{14,}$/.test(cell.text)).length).toBeGreaterThan(20);
    expect.soft(cells.filter((cell) => cell.cut && /^-?\d+$/.test(cell.text)).map((cell) => cell.text), 'whole numbers cut').toEqual([]);
    for (const side of ['Width', 'Height'] as const) expect.soft(await beyond('.ds-desc', side), `descriptions cut, ${side}`).toBeLessThanOrEqual(0);
    expect.soft(await beyond('.ds-vars .ds-scroll', 'Width'), 'the variables scroll sideways').toBeLessThanOrEqual(0);
  });
  await page.getByRole('button', { name: 'Next: Clean', exact: true }).click();
  await page.getByRole('button', { name: 'Next: Summary', exact: true }).click();
  await page.getByRole('button', { name: 'Scatter plot of any pair' }).click({ timeout: 60_000 });
  await expect(page.locator('.su-pair canvas')).toBeVisible();
  await atEach('scatter-pickers', async () => {
    expect.soft(await read('.su-pairhead .select .nm')).toEqual(['wage', 'educ', 'wage']);
    expect.soft(await beyond('.su-pair .su-plot', 'Height'), 'the plot runs over what is under it').toBeLessThanOrEqual(0);
  });
  for (const [axis, name] of [['Vertical axis', taxed[0]], ['Horizontal axis', taxed[1]]] as const) {
    await page.locator('.su-pair').getByRole('combobox', { name: axis }).click();
    await page.getByRole('option', { name, exact: true }).click();
    await expect(page.getByRole('listbox')).toBeHidden();
    await expect(page.locator('.su-pair canvas')).toBeVisible();
  }
  const long = async () => {
    const names = await read('.su-pairhead .select .nm');
    expect.soft(names[0], 'two names read alike').not.toBe(names[1]);
    expect.soft(await beyond('.su-pair .su-plot', 'Height'), 'the plot runs over what is under it').toBeLessThanOrEqual(0);
  };
  await atEach('scatter-long', long);
  await ceteris.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows()[0]?.webContents.setZoomFactor(2); });
  await expect.poll(() => page.evaluate('innerWidth')).toBe(512);
  await test.step('at 200% zoom', long);
});

test('at 200% zoom every decision button stays in view, cards stack, the question stays in its card, and every table of Check’s panel shows a whole row', async () => {
  await zoomed();
  for (const name of ['Result', 'Model', 'Check']) {
    await step(name).click();
    await expect(page.locator('.top-title')).toHaveText(name);
    for (const button of await page.locator('.decision-bar button').all()) await expect.soft(button, name).toBeInViewport({ ratio: 1 });
    expect.soft(await page.locator('main').evaluate((el: { scrollWidth: number; clientWidth: number }) => el.scrollWidth - el.clientWidth), name).toBeLessThanOrEqual(0);
  }
  // What needs the user: each reason under its card's name, and what a press does on the row's one line with the chevron.
  await expect(page.locator('.check-need').first()).toBeVisible({ timeout: 60_000 });
  type Row = { querySelector: (selector: string) => { getBoundingClientRect: () => { left: number; top: number; bottom: number } } };
  const laid = await page.locator('.check-need').evaluateAll((rows: Row[]) =>
    rows.map((r) => {
      const box = (part: string) => r.querySelector(part).getBoundingClientRect();
      const [name, found, act, chevron] = [box('.check-name'), box('.check-found'), box('.check-act'), box('.icon-sm')] as const;
      return found.left === name.left && found.top >= name.bottom && chevron.top < act.bottom && chevron.bottom > act.top;
    }),
  );
  expect(laid.length).toBeGreaterThan(0);
  expect(laid.every(Boolean)).toBe(true);
  await support.viewAll(page);
  for (const [name, tables] of [['MLR.3 No perfect', 2], ['MLR.5 Homo', 1], ['Influential', 1]] as const) {
    await page.locator('.check-item').filter({ hasText: name }).click({ timeout: 60_000 });
    await expect(page.locator('.check-peek .scroll-rows')).toHaveCount(tables, { timeout: 60_000 });
    for (const [whole] of await rowsShown()) expect.soft(whole, name).toBeGreaterThan(0);
    await page.locator('.check-peek').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
  // Cards that share a row at this width would be too narrow to read.
  const cards = (selector: string) => page.locator(selector).evaluateAll((all: { getBoundingClientRect: () => { width: number } }[]) => all.map((el) => el.getBoundingClientRect().width));
  await step('Estimand').click();
  const card = await page.locator('.est-card').boundingBox();
  const question = await page.locator('.est-card textarea, .est-card input').first().boundingBox();
  expect.soft((question?.x ?? 0) + (question?.width ?? 0), 'Estimand').toBeLessThanOrEqual((card?.x ?? 0) + (card?.width ?? 0));
  await page.locator('.side').getByRole('button', { name: 'survey.csv', exact: true }).click();
  for (const [name, selector] of [['Clean', '.cl-step > *'], ['Summary', '.su-grid > *']] as const) {
    await page.getByRole('button', { name: `Next: ${name}`, exact: true }).click();
    await expect(page.locator(selector).first()).toBeVisible();
    for (const width of await cards(selector)) expect.soft(width, name).toBeGreaterThan(280);
  }
});

test('at 200% zoom Result’s tables stay in their cards, its terms in place, and Data’s variables and Clean’s preview are in view', async () => {
  await zoomed();
  expect.soft(await beyond('.step-body', 'Width'), 'Result’s step').toBeLessThanOrEqual(0);
  expect.soft(await beyond('.res-scroll', 'Height'), 'the full table’s rows').toBeLessThanOrEqual(0);
  const table = page.locator('.res-scroll');
  await table.evaluate((el: { scrollLeft: number; scrollWidth: number }) => { el.scrollLeft = el.scrollWidth; });
  expect.soft(await beyond('.res-scroll', 'Width'), 'the full table scrolls sideways').toBeGreaterThan(0);
  const [box, term] = [await table.boundingBox(), await table.locator('tbody').getByRole('rowheader').first().boundingBox()];
  expect.soft((term?.x ?? 0) - (box?.x ?? 0), 'the terms stay beside the numbers').toBeGreaterThanOrEqual(0);

  await page.locator('.side').getByRole('button', { name: 'survey.csv', exact: true }).click();
  await expect(page.locator('.ds-vartable tbody tr').first()).toBeVisible();
  expect.soft(await beyond('.ds-vars .ds-scroll', 'Width'), 'Data’s variables').toBeLessThanOrEqual(0);
  expect.soft((await page.getByRole('textbox', { name: /^Where is this data from/ }).boundingBox())?.width, 'the source').toBeGreaterThan(250);
  const description = page.getByRole('grid', { name: 'Variables' }).getByRole('textbox', { name: /^Description of/ }).first();
  await description.scrollIntoViewIfNeeded();
  await expect.soft(description).toBeInViewport({ ratio: 1 });

  await page.getByRole('button', { name: 'Next: Clean', exact: true }).click();
  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Filter/ }).click();
  expect.soft((await page.locator('.cl-editor .grid-scroll').boundingBox())?.height, 'the block editor’s preview').toBeGreaterThan(200);
});

test('at 200% zoom Robustness never scrolls sideways as a whole: its numbers scroll beside what differs, and no title runs off its card (section 10)', async () => {
  await zoomed();
  await step('Robustness').click();
  const table = page.locator('.rob-scroll');
  await expect(table.getByRole('rowheader', { name: 'SE: HC2' })).toBeVisible({ timeout: 60_000 });
  expect.soft(await beyond('.step-body', 'Width'), 'the step').toBeLessThanOrEqual(0);
  expect.soft(await beyond('.rob-card .card-title', 'Width'), 'the card’s title').toBeLessThanOrEqual(0);
  expect.soft(await beyond('.rob-scroll', 'Width'), 'the numbers scroll sideways').toBeGreaterThan(0);
  await table.evaluate((el: { scrollLeft: number; scrollWidth: number }) => { el.scrollLeft = el.scrollWidth; });
  const [box, differs] = [await table.boundingBox(), await table.getByRole('rowheader', { name: 'SE: HC2' }).boundingBox()];
  expect.soft((differs?.x ?? 0) - (box?.x ?? 0), 'what differs stays beside the numbers').toBeGreaterThanOrEqual(0);
  await page.locator('.rob-card').getByRole('button', { name: /^Expand/ }).click();
  await expect(page.locator('.xcard')).toBeVisible();
  expect.soft(await beyond('.xcard .card-title', 'Width'), 'the expanded view’s title').toBeLessThanOrEqual(0);
});

test('at 200% zoom an expanded Check card never cuts anything off', async () => {
  await zoomed();
  await step('Check').click();
  await support.viewAll(page);
  await detailed();
  for (const name of ['MLR.1 Linear', 'MLR.3 No perfect', 'MLR.5 Homo', 'MLR.6 Normality', 'Influential']) {
    await page.locator('.check-item').filter({ hasText: name }).click({ timeout: 60_000 });
    await page.locator('.check-peek').getByRole('button', { name: /^Expand/ }).click({ timeout: 60_000 });
    await expect(page.locator('.check-x-body')).toBeVisible();
    expect.soft(await beyond('.check-x .xcard-body', 'Height'), name).toBeLessThanOrEqual(0);
    for (const [whole] of await rowsShown('.check-x')) expect.soft(whole, `${name}: whole rows`).toBeGreaterThan(0);
    if (name.startsWith('MLR.3')) {
      const [first, second] = await page.locator('.check-x .check-two > *').evaluateAll((all: { getBoundingClientRect: () => { top: number; bottom: number } }[]) => all.map((el) => el.getBoundingClientRect()));
      expect.soft(second?.top, 'MLR.3’s tables stack').toBeGreaterThanOrEqual(first?.bottom ?? Infinity);
    }
    await page.locator('.check-x').getByRole('button', { name: 'Close' }).click();
    await expect(page.locator('.check-x')).toHaveCount(0);
    await page.locator('.check-peek').getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
  }
});
