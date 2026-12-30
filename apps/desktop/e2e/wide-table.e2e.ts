// The results table when its columns can't fit beside the tests (5.7's layout): nine-digit estimates under 250 rows, so
// the HC3 layout's estimate, SEs and interval are each a dozen characters wide. At 1280 the tests card moves under the
// table and no column is cut off, on Model and on Result; in a window wide enough for both, the tests stay beside it.
// Seeded with the domain's own functions on a synthetic file and opened as a double-click on its file would.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Channel, ChannelInput, LogEntry, ModelSpec, Project, Run } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, newEstimand, reach, recordRun, setCard, threadOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, 'screenshots');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const empty = createHash('sha256').update('[]').digest('hex');
const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);
const spec: ModelSpec = { outcome: 'revenue', regressors: ['stores', 'staff'], estimator: { kind: 'ols' }, se: 'HC1' };
const question = 'What is the effect of stores on revenue?';

/** 200 rows whose constant, slopes and standard errors all run to nine digits. */
function csv(): string {
  let seed = 7;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const rows = Array.from({ length: 200 }, (_, i) => {
    const stores = 1 + (i % 8);
    const staff = 1 + Math.floor(rand() * 9);
    return [Math.round(9e7 + 1.2e7 * stores + 3e6 * staff + (rand() - 0.5) * 2e9), stores, staff].join(',');
  });
  return ['revenue,stores,staff', ...rows].join('\n') + '\n';
}

async function seed(): Promise<string> {
  const bytes = new TextEncoder().encode(csv());
  const hash = createHash('sha256').update(bytes).digest('hex');
  const columns = ['revenue', 'stores', 'staff'].map((name) => ({ name, kind: 'numeric' as const }));
  const created = createProject({ id: 'wide-table-e2e', name: 'wide table', track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const step = (change: { project: Project; entries: LogEntry[] }): Project => {
    entries.push(...change.entries);
    return change.project;
  };
  let project = step(addDataset(created, { dataset: { meta: { name: 'revenue.csv', format: 'csv', rows: 200, hash, reading: READING, columns }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) }));
  project = step(newEstimand(project, { threadId: 't1', text: question, dataset: hash, now: at(2) }));
  const estimand = { text: question, outcome: { column: 'revenue' }, focus: { column: 'stores' }, unit: 'firm', reading: 'causal' as const, expected: { sign: '+' as const, at: at(3) } };
  project = editEstimand(project, { threadId: 't1', estimand, now: at(0) }).project;
  // Earlier runs, enough that History is longer than the room it is given under the table.
  const earlier: ModelSpec[] = (['classical', 'HC1', 'HC3'] as const).flatMap((se) => [['stores'], ['staff'], ['stores', 'staff']].map((regressors) => ({ outcome: 'revenue', regressors, estimator: { kind: 'ols' as const }, se }))).filter((older) => older.se !== spec.se || older.regressors.length < 2);
  for (const [i, older] of earlier.entries()) {
    const past: Run = { id: `P${String(i)}`, threadId: 't1', createdAt: at(4), spec: older, pipelineHash: empty, recipeHash: empty, panel: null, columnRecipes: {}, tests: [] };
    project = step(recordRun(project, { run: past, clean: [], terms: [], n: 200, now: at(4) }));
  }
  const run: Run = { id: 'A', threadId: 't1', createdAt: at(5), spec, pipelineHash: empty, recipeHash: empty, panel: null, columnRecipes: {}, tests: [] };
  project = step(recordRun(project, { run, clean: [], terms: [], n: 200, now: at(5) }));
  project = reach(reach(setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')) }), { threadId: 't1', step: 'model' }), { threadId: 't1', step: 'check' });
  await invoke('project:create', { project: created, groupId: null, entries: [] });
  await invoke('project:addData', { projectId: created.id, hash, name: 'revenue.csv', bytes });
  await invoke('project:appendLog', { projectId: created.id, entries });
  await invoke('project:write', { project });
  const file = path.join(dir, 'wide.ctrs');
  await support.saveTo(ceteris, file);
  await invoke('project:save', { projectId: created.id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await invoke('project:close', { projectId: created.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  return file;
}

async function size(width: number, height: number) {
  await ceteris.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0), [width, height]);
  await page.waitForTimeout(300);
}

type Box = { left: number; right: number; top: number; bottom: number };
type El = { scrollWidth: number; clientWidth: number; getBoundingClientRect(): Box; querySelector(selector: string): El | null };

/** The table's card and the tests card as they lie: whether the table scrolls sideways, and where the tests sit. */
const layout = (table: string) =>
  page.evaluate((selector) => {
    const root = (globalThis as unknown as { document: El }).document;
    const card = root.querySelector(selector);
    const scroll = card?.querySelector('.res-scroll');
    const tests = root.querySelector('.model-side');
    if (!card || !scroll || !tests) return null;
    const [a, b] = [card.getBoundingClientRect(), tests.getBoundingClientRect()];
    return { cutOff: scroll.scrollWidth > scroll.clientWidth, tests: b.left >= a.right ? 'beside' : b.top >= a.bottom ? 'under' : 'overlapping' };
  }, table);

const step = (name: string) => page.locator('.steps').getByRole('button', { name, exact: true });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-wide-table-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
  await support.openFile(ceteris, await seed());
  await expect(step('Check')).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a table too wide to sit beside the tests gets the row to itself at 1280, on Model and on Result, and shares it in a wide window', async () => {
  test.setTimeout(240_000);
  await step('Model').click();
  await expect(page.locator('.res-card thead').first()).toContainText('[95% conf. interval, HC3]', { timeout: 120_000 });
  await expect(page.locator('.res-card tbody')).toContainText(/\d{2,3},\d{3},\d{3}\.\d{3}/);
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, 'wide-table-model-1280.png') });
  expect.soft(await layout('.res-card'), 'Model at 1280').toEqual({ cutOff: false, tests: 'under' });
  // History goes under the table with the tests: it shows a few runs and scrolls inside, so the tests stay near.
  const history = () =>
    page.locator('.hist-card').evaluate((card: El) => {
      const body = card.querySelector('.panel-body') as (El & { scrollHeight: number; clientHeight: number }) | null;
      return { atMost320: card.getBoundingClientRect().bottom - card.getBoundingClientRect().top <= 320, scrolls: body !== null && body.scrollHeight > body.clientHeight };
    });
  const short = { atMost320: true, scrolls: true };
  expect.soft(await history(), 'History under the table').toEqual(short);
  // Scrolled down to the tests, a change in the row measures the layout again and leaves the step where it was.
  const scrolled = await page.evaluate(() => {
    const root = (globalThis as unknown as { document: El & { createComment(text: string): unknown } }).document;
    const body = root.querySelector('.step-body') as El & { scrollTop: number; scrollHeight: number };
    body.scrollTop = body.scrollHeight;
    (root.querySelector('.model-results') as El & { append(node: unknown): void }).append(root.createComment(''));
    return body.scrollTop;
  });
  expect.soft(scrolled).toBeGreaterThan(0);
  const scrollTop = () => page.locator('.step-body').evaluate((body: { scrollTop: number }) => body.scrollTop);
  expect.soft(await scrollTop()).toBe(scrolled);
  // Coming back keeps the place (section 10), though the tests go under the table only once it shows.
  await step('Check').click();
  await expect(page.getByRole('button', { name: 'Lock and see result' })).toBeVisible({ timeout: 60_000 });
  await step('Model').click();
  await expect(page.locator('.res-card thead').first()).toContainText('[95% conf. interval, HC3]', { timeout: 60_000 });
  await page.waitForTimeout(300);
  expect.soft(await scrollTop(), 'the scroll on coming back').toBe(scrolled);
  // A taller window alone: the table takes the height it would have beside the tests there.
  const tableHeight = () => page.locator('.res-card').evaluate((card: El) => card.getBoundingClientRect().bottom - card.getBoundingClientRect().top);
  const before = await tableHeight();
  await size(1280, 950);
  expect.soft((await tableHeight()) - before, 'the table in a window 150 taller').toBeCloseTo(150, 0);
  // Measuring the layout again leaves History where the user scrolled it, as it leaves the step.
  await size(1280, 1400);
  const [was, now] = await page.evaluate(async () => {
    const root = (globalThis as unknown as { document: El & { createComment(text: string): unknown } }).document;
    const runs = root.querySelector('.hist-card .panel-body') as El & { scrollTop: number; scrollHeight: number };
    runs.scrollTop = runs.scrollHeight;
    const scrolledTo = runs.scrollTop;
    (root.querySelector('.model-results') as El & { append(node: unknown): void }).append(root.createComment(''));
    await new Promise((done) => setTimeout(done, 100));
    return [scrolledTo, runs.scrollTop];
  });
  expect.soft(was).toBeGreaterThan(0);
  expect.soft(now, "History's scroll after the layout is measured again").toBe(was);
  // A narrow window puts the two cards under the table by its own rule, and History is as short there.
  await size(1024, 800);
  expect.soft(await page.locator('.model-results').getAttribute('data-stacked'), 'stacked by the narrow window alone').toBeNull();
  expect.soft((await layout('.res-card'))?.tests, 'Model at 1024').toBe('under');
  expect.soft(await history(), 'History in a narrow window').toEqual(short);
  await size(1900, 1000);
  expect.soft(await layout('.res-card'), 'Model at 1900').toEqual({ cutOff: false, tests: 'beside' });

  await step('Check').click();
  await page.getByRole('button', { name: 'Lock and see result' }).click({ timeout: 60_000 });
  await page.getByRole('alertdialog').getByRole('button', { name: /Lock anyway|Lock and see result/ }).click();
  await expect(page.locator('.result-headline')).toBeVisible({ timeout: 120_000 });
  await expect(page.locator('.result-table tbody').first()).toContainText(/\d{2,3},\d{3},\d{3}\.\d{3}/);
  expect.soft(await layout('.result-table'), 'Result at 1900').toEqual({ cutOff: false, tests: 'beside' });
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, 'wide-table-result-1280.png') });
  expect.soft(await layout('.result-table'), 'Result at 1280').toEqual({ cutOff: false, tests: 'under' });
});
