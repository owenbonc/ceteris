// Result's one-line reading on WAGE1 with lwage, a log of wage (5.7, C12): with an interaction, a square, both or neither,
// with wage in levels and lexper, a log of exper, read through a square or an interaction, and with a product of two 0/1 variables as the variable of interest. Each project is seeded with the domain's own
// functions, one run locked and its look logged, and opened as a double-click on its file would; the engine refits it.
import type { CeterisApi, ChannelInput, ColumnMeta, DatasetMeta, LogEntry, ModelSpec, Project, TermRecipe } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, markLooked, newEstimand, reach, recordRun, setCard, threadOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

type EngineWorker = { onmessage: ((event: { data: string }) => void) | null; postMessage(message: unknown): void };
type PageGlobal = typeof globalThis & {
  ceteris: CeterisApi;
  Worker: new (url: string, options: { type: 'module' }) => EngineWorker;
  ask(type: string, payload: unknown): Promise<unknown>;
};

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, 'screenshots');
const at = (minute: number) => `2026-12-20T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'What is the effect of education on wages?';
const lwage = { kind: 'log' as const, inputs: ['wage'] as [string], params: {} };
const lexper: TermRecipe = { id: 'lx', name: 'lexper', kind: 'log', inputs: ['exper'], params: { dropNonPositive: false } };
const recipe = (id: string, name: string, kind: 'interaction' | 'power', inputs: string[]): TermRecipe =>
  kind === 'power'
    ? { id, name, kind, inputs: [inputs[0] ?? ''], params: { power: 2 } }
    : { id, name, kind, inputs: [inputs[0] ?? '', inputs[1] ?? ''], params: {} };
const spec = (regressors: string[]): ModelSpec => ({ outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' });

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

/** A project on WAGE1 whose one run, spec, is locked with focus as the variable of interest; its file. */
async function seed(name: string, model: ModelSpec, terms: TermRecipe[], focus: string): Promise<string> {
  const { meta, bytes } = await ask<{ meta: DatasetMeta; bytes: string }>('loadSample', { name: 'wage1' });
  const columns = meta.columns.map((c): ColumnMeta => (c.name === 'lwage' ? { name: 'lwage', kind: 'log', recipe: lwage } : c));
  const built = await ask<{ pipelineHash: string; recipeHash: string }>('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms });
  const key = { dataset: meta.hash, pipeline: built.pipelineHash, recipes: built.recipeHash };
  const created = createProject({ id: `reading-${name}`, name, track: 'data-first', now: at(0) });
  const added = addDataset(created, { dataset: { meta: { ...meta, format: 'sample', columns }, clean: [], terms, overlap: [], recipeHistory: [], panel: null }, now: at(1) });
  const asked = newEstimand(added.project, { threadId: 't1', text: question, dataset: meta.hash, now: at(2) });
  const term = terms.find((t) => t.name === focus);
  const estimand = {
    text: question,
    outcome: { column: model.outcome },
    focus: term ? { term: term.id } : { column: focus },
    unit: 'person',
    reading: 'causal' as const,
    expected: { sign: '+' as const, at: at(3) },
  };
  const confirmed = (p: Project) => setCard(p, { threadId: 't1', card: confirmCard(threadOf(p, 't1')) });
  let project = reach(reach(confirmed(editEstimand(asked.project, { threadId: 't1', estimand, now: at(0) }).project), { threadId: 't1', step: 'model' }), {
    threadId: 't1',
    step: 'check',
  });
  const { n } = await ask<{ n: number }>('estimate', { key, spec: model, smallSample: false, focus, recipes: { lwage } });
  const run = { id: 'run1', threadId: 't1', createdAt: at(4), spec: model, pipelineHash: built.pipelineHash, recipeHash: built.recipeHash, panel: null, columnRecipes: { lwage }, tests: [] };
  const recorded = recordRun(project, { run, clean: [], terms, n, now: at(4) });
  const locked = lock(recorded.project, { threadId: 't1', runId: 'run1', openCards: [], now: at(8), log: recorded.entries });
  project = markLooked(locked.project, { runId: 'run1', at: at(8) });
  const entries: LogEntry[] = [...added.entries, ...asked.entries, ...recorded.entries, ...locked.entries, { type: 'look', at: at(8), runId: 'run1', threadId: 't1' }];

  await support.invoke(page, 'project:create', { project: created, groupId: null, entries: [] });
  await support.invoke(page, 'project:addData', { projectId: created.id, hash: meta.hash, name: 'wage1.csv', bytes: new Uint8Array(Buffer.from(bytes, 'base64')) });
  await support.invoke(page, 'project:appendLog', { projectId: created.id, entries });
  await support.invoke(page, 'project:write', { project });
  const { versions } = await ask<{ versions: ChannelInput<'project:save'>['versions'] }>('init', {});
  const file = path.join(dir, `${name}.ctrs`);
  await support.saveTo(ceteris, file);
  await support.invoke(page, 'project:save', { projectId: created.id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await support.invoke(page, 'project:close', { projectId: created.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  return file;
}

/** Opens the seeded file on Result; the one-line reading and the readings table's rows, behind their fold when folded; null when the model has none. */
async function readResult(file: string, folded: boolean | null = true): Promise<{ headline: string; rows: string[] }> {
  await support.openFile(ceteris, file);
  const result = page.locator('.steps').getByRole('button', { name: 'Result', exact: true });
  await expect(result).toBeVisible({ timeout: 60_000 });
  await result.click();
  const headline = page.locator('.result-headline');
  await expect(headline).toContainText(' · ', { timeout: 60_000 });
  // More than two readings wait behind their fold until it is opened; the level-log cases have two.
  if (folded) await page.getByRole('button', { name: /^Readings · / }).click();
  if (folded !== null) await expect(page.locator('.readings').first()).toBeVisible();
  return { headline: await headline.innerText(), rows: await page.locator('.readings tbody th').allInnerTexts() };
}

async function onCheck() {
  await page.locator('.steps').getByRole('button', { name: 'Check', exact: true }).click();
  await expect(page.locator('.top-title')).toHaveText('Check');
}

/** The page at 1512 × 945 and 1280 × 800, back at 1512 after. */
async function shoot(name: string) {
  for (const [width, height] of [[1280, 800], [1512, 945]] as const) {
    await ceteris.evaluate(({ BrowserWindow }, [w, h]) => BrowserWindow.getAllWindows()[0]?.setContentSize(w, h), [width, height] as const);
    await page.waitForTimeout(300);
    await page.screenshot({ path: path.join(shots, `reading-${name}-${String(width)}.png`) });
  }
}

/** Closes the open project as File › Close Project does, so the next seed opens with none open. */
async function close() {
  await ceteris.evaluate(({ Menu }) => {
    const item = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    (item?.click as () => void)();
  });
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible({ timeout: 60_000 });
}

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-reading-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
  await startEngine();
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('with lwage, an interaction with female reads the exact percentage change at female = 0 and at 1, the table beside it', async () => {
  test.setTimeout(180_000);
  const terms = [recipe('fe', 'educ_female', 'interaction', ['educ', 'female'])];
  const { headline, rows } = await readResult(await seed('interaction', spec(['educ', 'female', 'educ_female', 'exper', 'tenure']), terms, 'educ'));
  await shoot('interaction');
  // 100(e^c − 1) of educ's coefficient, and of educ's plus the interaction's, as native statsmodels gives them.
  expect(headline).toMatch(/^\+9\.45% wage per one more educ at female = 0, \+8\.66% at female = 1 · /);
  expect(rows).toEqual(expect.arrayContaining(['One more educ at female = 0: exact % change', 'One more educ at female = 1: exact % change']));
  expect(rows).not.toContain('One more educ: exact % change');
  // female's own coefficient is its gap at educ = 0, so it has no row of its own (5.5).
  expect(rows.filter((row) => row.startsWith('female'))).toEqual([]);
  await close();
});

test('with lwage, a square reads the exact percentage change at the mean of educ', async () => {
  test.setTimeout(180_000);
  const terms = [recipe('sq', 'educ_sq', 'power', ['educ'])];
  const { headline, rows } = await readResult(await seed('square', spec(['educ', 'educ_sq', 'exper', 'tenure']), terms, 'educ'));
  expect(headline).toMatch(/^\+10\.56% wage per one more educ at educ = 12\.563 \(its mean\) · /);
  expect(rows).toContain('One more educ at educ = 12.563 (its mean): exact % change');
  expect(rows).not.toContain('One more educ: exact % change');
  await close();
});

test('with a square and an interaction of educ, the size, its verdict, its row and the detectable effect are all of the effect at the averages (5.7)', async () => {
  test.setTimeout(180_000);
  const terms = [recipe('fe', 'educ_female', 'interaction', ['educ', 'female']), recipe('sq', 'educ_sq', 'power', ['educ'])];
  const { headline } = await readResult(await seed('averages', spec(['educ', 'female', 'educ_female', 'educ_sq', 'exper']), terms, 'educ'));
  await shoot('averages');
  // Native statsmodels: the combination is 0.0984 (SE 0.0079, t = 12.40), and educ's own coefficient −0.0087 with p = 0.787.
  const means = 'at the share of female (0.479) and the average educ (12.563)';
  expect(headline).toBe(`+10.34% wage per one more educ, ${means} · p < 0.001`);
  await expect(page.getByText('Expected +, found +')).toBeVisible();
  const row = page.getByRole('group', { name: 'Estimate on educ' }).getByRole('row').last();
  await expect(row).toContainText('educ’s effect at the averages');
  await expect(row.getByRole('cell').first()).toHaveText('0.098');
  await expect(row.getByRole('cell').nth(2)).toHaveText('12.40');
  await page.locator('.decision-bar').getByRole('button', { name: /Next: Robustness/ }).click();
  const main = page.getByRole('row', { name: `Main result (locked), ${means}` });
  await expect(main.getByRole('cell').nth(1)).toHaveText('0.098', { timeout: 60_000 });
  await expect(page.locator('.rob-summary')).toHaveText('Holds in 5 of 5 alternatives: same sign, significant at 5%', { timeout: 60_000 });
  await expect(page.locator('.rob-where')).toHaveCount(6);
  expect(await page.locator('.rob-where').evaluateAll((all: { scrollWidth: number; clientWidth: number }[]) => all.filter((el) => el.scrollWidth > el.clientWidth).length)).toBe(0);
  await shoot('averages-robustness');
  await onCheck();
  await page.locator('.decision-bar').getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.check-mde-row').first()).toHaveText(`Smallest detectable effectabout 2.25% of wage per one more educ, ${means}`);
  await close();
});

test('with lwage, a product of two 0/1 variables of interest reads as the extra gap in log points, never a percentage (P2.1)', async () => {
  test.setTimeout(180_000);
  const terms = [recipe('fm', 'female_married', 'interaction', ['female', 'married'])];
  const { headline, rows } = await readResult(await seed('product', spec(['female_married', 'female', 'married', 'educ', 'exper', 'tenure']), terms, 'female_married'));
  await shoot('product');
  // Its coefficient, −0.3156, as native statsmodels gives it.
  expect(headline).toMatch(/^The gap between married = 1 and married = 0 is 0\.316 lwage lower at female = 1 than at female = 0, other things equal · /);
  expect(rows).toContain('Gap between married = 1 and married = 0, at female = 1 against female = 0');
  expect(rows.filter((row) => row.includes('female_married'))).toEqual([]);
  // The gap in each group is a comparison of two groups like any other, so it keeps its percentage.
  expect(rows).toEqual(expect.arrayContaining(['married = 1 against married = 0 at female = 0: exact % change', 'married = 1 against married = 0 at female = 1: exact % change']));
  // The bar gives the detectable effect until the lock, so the locked model is unlocked first.
  await onCheck();
  await page.locator('.decision-bar').getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.check-mde-row').first()).toHaveText(
    /^Smallest detectable effect0\.\d{3} of lwage in the gap between married = 1 and married = 0, at female = 1 against female = 0$/,
  );
  await close();
});

test('with classical SEs and 526 rows, normality reads Not needed though Jarque-Bera rejects (P2.1)', async () => {
  test.setTimeout(180_000);
  await readResult(await seed('classical', { outcome: 'wage', regressors: ['educ', 'exper', 'tenure'], estimator: { kind: 'ols' }, se: 'classical' }, [], 'educ'), null);
  await onCheck();
  await support.viewAll(page);
  const normality = page.getByRole('button', { name: /MLR\.6 Normality/ });
  await expect(normality).toContainText('Not needed: 526 rows', { timeout: 60_000 });
  await expect(normality.getByRole('img').first()).toHaveAccessibleName('Looks fine');
  await normality.click();
  const card = page.getByRole('dialog');
  await expect(card).toContainText('Not needed: with 526 rows the tests rest on large-sample results.');
  await shoot('classical-normality');
  await page.keyboard.press('Escape');
  await close();
});

test('with wage in levels and lexper logged, a square and an interaction read per 1% more exper, its level, as Check does (5.5)', async () => {
  test.setTimeout(240_000);
  const squared = [lexper, recipe('lsq', 'lexper_sq', 'power', ['lexper'])];
  const square = await readResult(await seed('level-log-square', { outcome: 'wage', regressors: ['lexper', 'lexper_sq', 'educ', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }, squared, 'lexper'), false);
  await shoot('level-log-square');
  // Native statsmodels: t_test("0.01*lexper + 0.0479*lexper_sq") at the mean of lexper, 2.3945, is 0.003298.
  expect(square.headline).toMatch(/^\+0\.003 wage per 1% more exper at lexper = 2\.394 \(its mean\) · /);
  // A row ends in the field that reads the effect elsewhere.
  expect(square.rows[1]).toMatch(/^Effect of 1% more exper at lexper = 2\.394 \(its mean\)\n/);
  await close();
  const crossed = [lexper, recipe('lf', 'lexper_female', 'interaction', ['lexper', 'female'])];
  const interaction = await readResult(await seed('level-log-interaction', { outcome: 'wage', regressors: ['lexper', 'female', 'lexper_female', 'educ', 'tenure'], estimator: { kind: 'ols' }, se: 'HC1' }, crossed, 'lexper'), false);
  // Native statsmodels: 0.01 of lexper's coefficient is 0.01137, and of lexper's plus the interaction's 0.00206.
  expect(interaction.headline).toMatch(/^\+0\.011 wage per 1% more exper at female = 0, \+0\.002 at female = 1 · /);
  expect(interaction.rows).toEqual(expect.arrayContaining(['Effect of 1% more exper at female = 0', 'Effect of 1% more exper at female = 1']));
  await close();
});
