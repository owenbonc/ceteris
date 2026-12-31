// Result and Robustness on WAGE1 (Wooldridge Example 7.6). Check, with its Lock button, is another builder's, so the
// project is seeded with the domain's own functions (an earlier run, then Example 7.6 locked and its look logged) and
// opened as a double-click on its file would; the app's engine refits both runs. Then read Result, add a hypothesis
// test, see the standard robustness rows fill in, add a run from History through the real menu, and unlock.
import type { CeterisApi, ChannelInput, ColumnMeta, DatasetMeta, LogEntry, ModelSpec, Project, TermRecipe } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, markLooked, newEstimand, reach, recordRun, setCard, threadOf, recipesOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

type El = { getBoundingClientRect(): { bottom: number }; querySelector(selector: string): El | null; querySelectorAll(selector: string): Iterable<El> };
type EngineWorker = { onmessage: ((event: { data: string }) => void) | null; postMessage(message: unknown): void };
type PageGlobal = typeof globalThis & {
  ceteris: CeterisApi;
  Worker: new (url: string, options: { type: 'module' }) => EngineWorker;
  ask(type: string, payload: unknown): Promise<unknown>;
};

let dir: string;
let file: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = path.join(import.meta.dirname, 'screenshots');
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'What is the effect of education on wages?';
const marital: TermRecipe = {
  id: 'marital',
  name: 'marital',
  kind: 'dummies',
  inputs: ['female', 'married'],
  params: {
    dummies: [
      { id: 'mm', name: 'marrmale', values: [0, 1] },
      { id: 'mf', name: 'marrfem', values: [1, 1] },
      { id: 'sf', name: 'singfem', values: [1, 0] },
    ],
    base: [0, 0],
  },
};
const earlier: ModelSpec = { outcome: 'lwage', regressors: ['educ', 'exper', 'expersq', 'tenure', 'tenursq'], estimator: { kind: 'ols' }, se: 'HC1' };
const example76: ModelSpec = { ...earlier, regressors: [...earlier.regressors, 'marrmale', 'marrfem', 'singfem'] };

/** One request to a second copy of the app's engine worker, for the hashes and row counts the seed needs. */
const ask = <T>(type: string, payload: unknown) => page.evaluate(([t, p]) => (globalThis as PageGlobal).ask(t, p), [type, payload] as const) as Promise<T>;

async function startEngine() {
  const worker = (await readdir(path.join(import.meta.dirname, '../out/web/assets'))).find((name) => name.startsWith('worker-'));
  await page.evaluate(
    (url) => {
      const engineWorker = new (globalThis as PageGlobal).Worker(url, { type: 'module' });
      const pending = new Map<string, (response: { ok: boolean; result?: unknown; error?: unknown }) => void>();
      engineWorker.onmessage = ({ data }) => {
        const response = JSON.parse(data) as { id: string; ok: boolean; result?: unknown; error?: unknown };
        pending.get(response.id)?.(response);
      };
      let next = 0;
      (globalThis as PageGlobal).ask = (type, payload) =>
        new Promise((resolve, reject) => {
          const id = String(next++);
          pending.set(id, (response) => {
            if (response.ok) resolve(response.result);
            else reject(new Error(JSON.stringify(response.error)));
          });
          engineWorker.postMessage({ id, type, payload });
        });
    },
    `app://ceteris/assets/${worker ?? 'missing'}`,
  );
}

async function seed(): Promise<string> {
  const { meta, bytes } = await ask<{ meta: DatasetMeta; bytes: string }>('loadSample', { name: 'wage1' });
  const columns = meta.columns.map((c): ColumnMeta => (c.name === 'lwage' ? { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } } : c));
  const built = await ask<{ pipelineHash: string; recipeHash: string }>('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [marital] });
  const key = { dataset: meta.hash, pipeline: built.pipelineHash, recipes: built.recipeHash };
  const created = createProject({ id: 'result-e2e', name: question, track: 'data-first', now: at(0) });
  const added = addDataset(created, {
    dataset: { meta: { ...meta, format: 'sample', columns }, clean: [], terms: [marital], overlap: [], recipeHistory: [], panel: null },
    now: at(1),
  });
  const asked = newEstimand(added.project, { threadId: 't1', text: question, dataset: meta.hash, now: at(2) });
  const estimand = {
    text: question,
    outcome: { column: 'lwage' },
    focus: { column: 'educ' },
    unit: 'person',
    reading: 'causal' as const,
    expected: { sign: '+' as const, at: at(3) },
  };
  /** No others on the estimand's page (5.4), as the user presses it before Model. */
  const confirmed = (p: Project) => setCard(p, { threadId: 't1', card: confirmCard(threadOf(p, 't1')) });
  let project: Project = reach(reach(confirmed(editEstimand(asked.project, { threadId: 't1', estimand, now: at(0) }).project), { threadId: 't1', step: 'model' }), {
    threadId: 't1',
    step: 'check',
  });
  const entries: LogEntry[] = [...added.entries, ...asked.entries];
  for (const [i, spec] of [earlier, example76].entries()) {
    const { n } = await ask<{ n: number }>('estimate', { key, spec, smallSample: false, focus: 'educ', recipes: {} });
    const run = {
      id: `run${String(i + 1)}`,
      threadId: 't1',
      createdAt: at(4 + i),
      ...(i > 0 && { parentId: 'run1' }),
      spec,
      pipelineHash: built.pipelineHash,
      recipeHash: built.recipeHash,
      panel: null,
      columnRecipes: recipesOf(columns),
      tests: [],
    };
    const recorded = recordRun(project, { run, clean: [], terms: [marital], n, now: at(4 + i) });
    project = recorded.project;
    entries.push(...recorded.entries);
  }
  // Lock and see result, as Check's button does: the lock, then its look logged before anything shows.
  const locked = lock(project, { threadId: 't1', runId: 'run2', openCards: [], now: at(8), log: entries });
  const look: LogEntry = { type: 'look', at: at(8), runId: 'run2', threadId: 't1' };
  project = markLooked(locked.project, { runId: 'run2', at: at(8) });
  entries.push(...locked.entries, look);

  await support.invoke(page, 'project:create', { project: created, groupId: null, entries: [] });
  await support.invoke(page, 'project:addData', {
    projectId: created.id,
    hash: meta.hash,
    name: 'wage1.csv',
    bytes: new Uint8Array(Buffer.from(bytes, 'base64')),
  });
  await support.invoke(page, 'project:appendLog', { projectId: created.id, entries });
  await support.invoke(page, 'project:write', { project });
  const { versions } = await ask<{ versions: ChannelInput<'project:save'>['versions'] }>('init', {});
  const file = path.join(dir, 'wage1.ctrs');
  await support.saveTo(ceteris, file);
  await support.invoke(page, 'project:save', { projectId: created.id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await support.invoke(page, 'project:close', { projectId: created.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  return file;
}

async function size(width: number, height: number) {
  await ceteris.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0);
    },
    [width, height],
  );
  await page.waitForTimeout(300);
}

async function shoot(name: string) {
  await size(1512, 945);
  await page.screenshot({ path: path.join(shots, `result-${name}-1512.png`) });
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, `result-${name}-1280.png`) });
  await size(1512, 945);
}

const step = (name: string) => page.locator('.steps').getByRole('button', { name, exact: true });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-result-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
  await startEngine();
  file = await seed();
  await support.openFile(ceteris, file);
  await expect(step('Result')).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Example 7.6 locked: read Result, test a hypothesis about educ, the standard robustness rows and one from History, unlock', async () => {
  test.setTimeout(240_000);
  await step('Result').click();
  await expect(page.locator('.top-title')).toHaveText('Result');
  // Wooldridge's Example 7.6: educ .0790; lwage is a log, so the size reads as the exact percentage change.
  const headline = page.locator('.result-headline');
  await expect(headline).toContainText('% wage per one more educ · p < 0.001', { timeout: 60_000 });
  await expect(page.locator('.result-row')).toContainText('educ0.079');
  await expect(page.getByText('Expected +, found +')).toBeVisible();
  await expect(page.locator('.result-spec')).toContainText('Pre-specified');
  await expect(page.locator('.res-table thead .res-focus')).toContainText('0.079');
  // The tests sit in a column right of the full table, which keeps the room for every row of Example 7.6 at 1512 × 945.
  await size(1512, 945);
  const table = page.locator('.result-table');
  const tableBox = await table.boundingBox();
  expect((await page.locator('.spec-card').boundingBox())?.x).toBeGreaterThan((tableBox?.x ?? 0) + (tableBox?.width ?? 0));
  const inView = () =>
    table.evaluate((card: El) => {
      const view = (card.querySelector('.res-scroll') ?? card).getBoundingClientRect();
      return [...card.querySelectorAll('.res-table tbody tr')].filter((r) => r.getBoundingClientRect().bottom <= view.bottom + 0.5).length;
    });
  // educ's row is pinned in the head; the seven other terms and the constant all show.
  await expect.poll(inView).toBe(8);
  await shoot('read');

  // A hypothesis test about educ: is the return 10 percent a year?
  await page.getByRole('button', { name: /^Is a coefficient different from a value/ }).click();
  const builder = page.getByRole('dialog', { name: 'New test' });
  await builder.getByRole('combobox', { name: 'Coefficient' }).click();
  await page.getByRole('option', { name: 'educ', exact: true }).click();
  await builder.getByRole('textbox', { name: 'Value' }).fill('0.1');
  await shoot('test-builder');
  await builder.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.tl-item')).toContainText('educ', { timeout: 60_000 });
  await expect(page.locator('.tl-item')).toContainText('One-sided p');
  await shoot('tested');

  await page.getByRole('button', { name: /Next: Robustness/ }).click();
  await expect(page.locator('.top-title')).toHaveText('Robustness');
  const rows = page.locator('.rob-table tbody tr');
  await expect(rows.first()).toContainText('0.079', { timeout: 60_000 });
  const main = await rows.first().textContent();

  // The standard rows fill in on opening: the SE types not shown (n = 526, so no HC3 column) and without the influential points.
  const filled = ['SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3'];
  for (const name of filled) await expect(page.getByRole('row', { name: new RegExp(`^${name}`) })).toContainText('0.079', { timeout: 60_000 });
  await expect(page.getByRole('row', { name: /^Without \d+ influential points?/ })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.rob-summary')).toContainText(/^Holds in \d of 5 alternatives: same sign, significant at 5%/, { timeout: 60_000 });
  await shoot('robustness-standard');

  await page.getByRole('button', { name: 'Add row' }).click();
  await expect(page.getByRole('menuitem')).toHaveCount(2);
  await expect(page.getByRole('menuitem', { name: /^With and without a debatable control/ })).toContainText('Mark one in the Bad controls card');
  await shoot('add-row');
  // Opened afresh after the screenshots' resizes.
  await page.keyboard.press('Escape');
  // The closing menu's items match until it has gone, and a click on one lands on nothing.
  await expect(page.getByRole('menu')).toHaveCount(0);
  await page.getByRole('button', { name: 'Add row' }).click();
  await page.getByRole('menuitem', { name: /^A run from History/ }).click();
  await page.getByRole('menuitem', { name: /^Run 1/ }).click();
  await expect(page.getByRole('row', { name: /^Without marrmale, marrfem, singfem/ })).toBeVisible({ timeout: 60_000 });

  await expect(page.locator('.rob-summary')).toContainText(/^Holds in \d of 6 alternatives: same sign, significant at 5%/);
  expect(await rows.first().textContent()).toBe(main);
  await shoot('robustness');

  // Reopening the step fills in nothing again, and the label still reads pre-specified: standard rows aren't counted.
  await step('Result').click();
  await expect(page.locator('.result-spec')).toContainText('Pre-specified');
  await step('Robustness').click();
  await expect(page.locator('.rob-summary')).toContainText('of 6 alternatives', { timeout: 60_000 });
  await expect(rows).toHaveCount(7);

  // Unlocking empties the Conclude steps: each says what it needs and shows no number.
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('No locked model')).toBeVisible();
  await expect(page.locator('.rob-table')).toHaveCount(0);
  await step('Result').click();
  await expect(page.getByText('No locked model')).toBeVisible();
  await expect(page.locator('main')).not.toContainText('0.079');
  await shoot('unlocked');
  const [body, words] = await Promise.all(['.step-body', '.step-body > .empty > .empty-title'].map((part) => page.locator(part).boundingBox()));
  if (!body || !words) throw new Error('The step is not on screen.');
  expect(Math.abs(words.x + words.width / 2 - (body.x + body.width / 2))).toBeLessThan(2);
  expect(Math.abs(words.y + words.height / 2 - (body.y + body.height / 2))).toBeLessThan(30);
});

const fileMenu = (label: string) =>
  ceteris.evaluate(({ Menu }, item) => {
    const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === item);
    if (!found) throw new Error(`The File menu has no ${item}.`);
    (found.click as () => void)();
  }, label);

test('reopened after the unlock, Model and Check show the model the user locked, never a robustness row the app made (5.6, rule 3)', async () => {
  test.setTimeout(240_000);
  await fileMenu('Save');
  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  await support.openFile(ceteris, file);
  await expect(step('Model')).toBeVisible({ timeout: 60_000 });
  await step('Model').click();
  // Run 2 is Example 7.6; the latest runs are the rows the app made for it, the last without the influential points.
  await expect(page.locator('.res-run')).toHaveText(/^Run 2:/, { timeout: 60_000 });
  await expect(page.locator('.res-run')).not.toContainText('influential');
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });
  // Relocking the first model looked at: pre-specified, on all 526 rows (rule 3).
  await expect(page.locator('.result-spec')).toContainText('Pre-specified');
  await expect(page.locator('.result-row')).toContainText('educ0.079', { timeout: 60_000 });
});
