// Result's layout (5.7) at its worst: 14 terms with names of 60 characters and more, under 250 rows so the HC3 column
// shows, with classical SEs on, before and after a test. At 1512, 1280 and 1024 wide nothing is cut off, nothing
// overlaps and the page never scrolls sideways; at 1512 × 945 the full table keeps seven rows in view under its pinned focus row, even under a
// two-line headline. The lock is in the
// past, so Result, Model's History and the Report carry its date. Seeded with the domain's own functions on a
// synthetic file, as result.e2e.ts does, and opened as a double-click on its file would.
import type { CeterisApi, ChannelInput, DatasetMeta, LogEntry, ModelSpec, Project } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, markLooked, newEstimand, reach, recordRun, setCard, threadOf, recipesOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

type EngineWorker = {
  onmessage: ((event: { data: string }) => void) | null;
  postMessage(message: unknown): void;
};
type PageGlobal = typeof globalThis & {
  ceteris: CeterisApi;
  Worker: new (url: string, options: { type: 'module' }) => EngineWorker;
  ask(type: string, payload: unknown): Promise<unknown>;
};

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = process.env.SHOTS ?? path.join(import.meta.dirname, 'screenshots');
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const Y = 'log_real_hourly_earnings_in_1976_dollars_from_the_march_supplement';
const X = 'years_of_completed_schooling_including_vocational_and_apprenticeship';
const controls = Array.from({ length: 13 }, (_, i) => `control_variable_number_${String(i + 1).padStart(2, '0')}_with_a_long_descriptive_suffix`);
const question = 'How much does one more year of schooling raise hourly earnings, other things equal?';
const full: ModelSpec = { outcome: Y, regressors: [X, ...controls], estimator: { kind: 'ols' }, se: 'HC1' };
const earlier: ModelSpec = {
  ...full,
  regressors: full.regressors.slice(0, -1),
};

/** 90 rows, so every model is under 250 observations and the HC3 column shows (rule 10). */
function csv(): string {
  let seed = 11;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) % 2147483648;
    return seed / 2147483648;
  };
  const rows = Array.from({ length: 90 }, () => {
    const educ = Math.round(8 + rand() * 10);
    const cs = controls.map(() => rand() * 4 - 2);
    const y = 0.5 + 0.08 * educ + cs.reduce((s, c, i) => s + c * 0.01 * (i % 3), 0) + (rand() - 0.5);
    return [y.toFixed(5), educ, ...cs.map((c) => c.toFixed(4))].join(',');
  });
  return [[Y, X, ...controls].join(','), ...rows].join('\n');
}

const ask = <T>(type: string, payload: unknown) => page.evaluate(([t, p]) => (globalThis as PageGlobal).ask(t, p), [type, payload] as const) as Promise<T>;

async function startEngine() {
  const worker = (await readdir(path.join(import.meta.dirname, '../out/web/assets'))).find((name) => name.startsWith('worker-'));
  await page.evaluate(
    (url) => {
      const engineWorker = new (globalThis as PageGlobal).Worker(url, {
        type: 'module',
      });
      const pending = new Map<string, (response: { ok: boolean; result?: unknown; error?: unknown }) => void>();
      engineWorker.onmessage = ({ data }) => {
        const response = JSON.parse(data) as {
          id: string;
          ok: boolean;
          result?: unknown;
          error?: unknown;
        };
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
          // A file's bytes cross page.evaluate as text.
          const { text, ...rest } = payload as { text?: string };
          engineWorker.postMessage({
            id,
            type,
            payload: text === undefined ? payload : { ...rest, bytes: new TextEncoder().encode(text) },
          });
        });
    },
    `app://ceteris/assets/${worker ?? 'missing'}`,
  );
}

async function seed(): Promise<string> {
  const text = csv();
  const meta = await ask<DatasetMeta>('loadDataset', {
    name: 'earnings_and_schooling_survey.csv',
    format: 'csv',
    firstRow: null,
    saved: null,
    text,
  });
  const built = await ask<{ pipelineHash: string; recipeHash: string }>('applyPipeline', { dataset: meta.hash, firstRow: 2, csv: meta.reading.csv, clean: [], terms: [] });
  const key = {
    dataset: meta.hash,
    pipeline: built.pipelineHash,
    recipes: built.recipeHash,
  };
  const created = createProject({
    id: 'result-layout-e2e',
    name: question,
    track: 'data-first',
    now: at(0),
  });
  const added = addDataset(created, {
    dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null },
    now: at(1),
  });
  const asked = newEstimand(added.project, {
    threadId: 't1',
    text: question,
    dataset: meta.hash,
    now: at(2),
  });
  const estimand = {
    text: question,
    outcome: { column: Y },
    focus: { column: X },
    unit: 'person',
    reading: 'causal' as const,
    expected: { sign: '+' as const, at: at(3) },
  };
  const confirmed = (p: Project) => setCard(p, { threadId: 't1', card: confirmCard(threadOf(p, 't1')) });
  let project: Project = reach(
    reach(confirmed(editEstimand(asked.project, { threadId: 't1', estimand, now: at(0) }).project), { threadId: 't1', step: 'model' }),
    {
      threadId: 't1',
      step: 'check',
    },
  );
  const entries: LogEntry[] = [...added.entries, ...asked.entries];
  for (const [i, spec] of [earlier, full].entries()) {
    const { n } = await ask<{ n: number }>('estimate', {
      key,
      spec,
      smallSample: true,
      focus: X,
      recipes: {},
    });
    const run = {
      id: `run${String(i + 1)}`,
      threadId: 't1',
      createdAt: at(4 + i),
      ...(i > 0 && { parentId: 'run1' }),
      spec,
      pipelineHash: built.pipelineHash,
      recipeHash: built.recipeHash,
      panel: null,
      columnRecipes: recipesOf(meta.columns),
      tests: [],
    };
    const recorded = recordRun(project, {
      run,
      clean: [],
      terms: [],
      n,
      now: at(4 + i),
    });
    project = recorded.project;
    entries.push(...recorded.entries);
  }
  const locked = lock(project, {
    threadId: 't1',
    runId: 'run2',
    openCards: [],
    now: at(8),
    log: entries,
  });
  project = markLooked(locked.project, { runId: 'run2', at: at(8) });
  entries.push(...locked.entries, {
    type: 'look',
    at: at(8),
    runId: 'run2',
    threadId: 't1',
  });

  await support.invoke(page, 'project:create', {
    project: created,
    groupId: null,
    entries: [],
  });
  await support.invoke(page, 'project:addData', {
    projectId: created.id,
    hash: meta.hash,
    name: meta.name,
    bytes: new TextEncoder().encode(text),
  });
  await support.invoke(page, 'project:appendLog', {
    projectId: created.id,
    entries,
  });
  await support.invoke(page, 'project:write', { project });
  const { versions } = await ask<{
    versions: ChannelInput<'project:save'>['versions'];
  }>('init', {});
  const file = path.join(dir, 'layout.ctrs');
  await support.saveTo(ceteris, file);
  await support.invoke(page, 'project:save', {
    projectId: created.id,
    as: false,
    analysis: { python: '', helper: '', stata: '' },
    versions,
  });
  await support.invoke(page, 'project:close', {
    projectId: created.id,
    file: { analysis: { python: '', helper: '', stata: '' }, versions },
    place: null,
  });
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

const SIZES = [
  [1512, 945],
  [1280, 800],
  [1024, 640],
] as const;

type Rect = {
  left: number;
  right: number;
  top: number;
  bottom: number;
  width: number;
};
type El = {
  className: string;
  scrollWidth: number;
  clientWidth: number;
  getBoundingClientRect(): Rect;
  querySelector(selector: string): El | null;
  querySelectorAll(selector: string): Iterable<El>;
};
type Root = {
  document: { documentElement: El; querySelector(selector: string): El | null };
  innerWidth: number;
};
const CARDS = '.result-reading, .result-table, .spec-card';

/** What the step's layout breaks, measured in the page: sideways scroll, overlapping cards, and anything past its card. */
const broken = () =>
  page.evaluate((selector) => {
    const root = globalThis as unknown as Root;
    const faults: string[] = [];
    const body = root.document.querySelector('.step-body');
    if (!body) return ['no step body'];
    if (root.document.documentElement.scrollWidth > root.innerWidth) faults.push('the window scrolls sideways');
    if (body.scrollWidth > body.clientWidth) faults.push('the step scrolls sideways');
    const tests = body.querySelector('.spec-card .spec-scroll');
    if (tests && tests.scrollWidth > tests.clientWidth) {
      const edge = tests.getBoundingClientRect().right;
      const wide = [...tests.querySelectorAll('*')].filter((e) => e.getBoundingClientRect().right > edge + 0.5).map((e) => e.className);
      faults.push(`the tests card scrolls sideways (${wide.join(', ')})`);
    }
    const cards = [...body.querySelectorAll(selector)].map((e) => ({
      name: e.className,
      box: e.getBoundingClientRect(),
    }));
    const edge = body.getBoundingClientRect().right;
    for (const [i, a] of cards.entries()) {
      if (a.box.right > edge + 0.5) faults.push(`${a.name} runs past the step`);
      for (const b of cards.slice(i + 1)) {
        const overlap = a.box.left < b.box.right - 0.5 && b.box.left < a.box.right - 0.5 && a.box.top < b.box.bottom - 0.5 && b.box.top < a.box.bottom - 0.5;
        if (overlap) faults.push(`${a.name} overlaps ${b.name}`);
      }
    }
    // A card's header, title and buttons stay inside it.
    for (const card of body.querySelectorAll(selector)) {
      const box = card.getBoundingClientRect();
      for (const part of card.querySelectorAll('.card-head > *, .card-head button')) {
        const p = part.getBoundingClientRect();
        if (p.width > 0 && (p.right > box.right + 0.5 || p.left < box.left - 0.5)) faults.push(`a header part of ${card.className} runs past it`);
      }
    }
    return faults;
  }, CARDS);

/** Rows of the full table whose whole height shows in its scroll area. */
const rowsShown = () =>
  page.locator('.result-table').evaluate((card: El) => {
    const view = (card.querySelector('.res-scroll') ?? card).getBoundingClientRect();
    return [...card.querySelectorAll('.res-table tbody tr')].filter((r) => {
      const b = r.getBoundingClientRect();
      return b.top >= view.top - 0.5 && b.bottom <= view.bottom + 0.5;
    }).length;
  });

async function check(name: string) {
  for (const [width, height] of SIZES) {
    await size(width, height);
    await page.screenshot({
      path: path.join(shots, `result-layout-${name}-${String(width)}.png`),
    });
    expect.soft(await broken(), `${name} at ${String(width)} × ${String(height)}`).toEqual([]);
  }
  await size(1512, 945);
}

const step = (name: string) => page.locator('.steps').getByRole('button', { name, exact: true });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-result-layout-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
  await startEngine();
  await support.openFile(ceteris, await seed());
  await expect(step('Result')).toBeVisible({ timeout: 60_000 });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Result with 14 long-named terms, HC3 and classical SEs: the table beside the tests while its columns fit, nothing cut off at any width; lock times carry their date', async () => {
  test.setTimeout(240_000);
  await size(1512, 945);
  await step('Result').click();
  await expect(page.locator('.result-headline')).toContainText('per one more', {
    timeout: 60_000,
  });
  await expect(page.locator('.result-table thead').first()).toContainText('HC3');
  // Locked on December 13, a day that isn't today: the date shows.
  await expect.soft(page.locator('.decision-bar')).toContainText(/Locked 13 Dec 2026, \d\d:08/);
  // The tests card sits right of the full table.
  const boxes = async () => ({ table: await page.locator('.result-table').boundingBox(), tests: await page.locator('.spec-card').boundingBox() });
  const beside = await boxes();
  expect.soft(beside.tests && beside.table && beside.tests.x >= beside.table.x + beside.table.width).toBe(true);
  const rows = await rowsShown();
  expect.soft(rows).toBeGreaterThanOrEqual(7);

  // With the classical columns too the table no longer fits beside the tests: they go under it, no column is cut off
  // and the table keeps its rows (5.7).
  await page.getByRole('button', { name: 'Show classical SEs for comparison' }).click();
  await expect(page.locator('.result-table thead').first()).toContainText('classical');
  const under = await boxes();
  expect.soft(under.tests && under.table && under.tests.y >= under.table.y + under.table.height).toBe(true);
  expect.soft(await page.locator('.result-table .res-scroll').evaluate((scroll: El) => scroll.scrollWidth <= scroll.clientWidth)).toBe(true);
  expect.soft(await rowsShown()).toBe(rows);
  await check('no-tests');

  await page.getByRole('button', { name: /^Is a coefficient different from a value/ }).click();
  const builder = page.getByRole('dialog', { name: 'New test' });
  await builder.getByRole('combobox', { name: 'Coefficient' }).click();
  await page.getByRole('option', { name: X, exact: true }).click();
  await builder.getByRole('textbox', { name: 'Value' }).fill('0.1');
  await builder.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.tl-item')).toContainText(X, { timeout: 60_000 });
  expect.soft(await rowsShown()).toBeGreaterThanOrEqual(7);
  await check('tested');
  for (const [width, height] of SIZES.slice(0, 2)) {
    await size(width, height);
    await page.locator('.spec-card .tl-stats').evaluate((table: { scrollIntoView(): void }) => {
      table.scrollIntoView();
    });
    await page.screenshot({ path: path.join(shots, `result-layout-tests-stats-${String(width)}.png`) });
  }
  await size(1512, 945);

  await step('Model').click();
  await expect(page.locator('.top-title')).toHaveText('Model');
  await expect.soft(page.locator('main')).toContainText(/Locked 13 Dec 2026, \d\d:08/, { timeout: 60_000 });
  await expect.soft(page.locator('main')).toContainText(/looked at 13 Dec 2026, \d\d:08/);
  await page.screenshot({
    path: path.join(shots, 'result-layout-model-1512.png'),
  });
  await size(1280, 800);
  await page.screenshot({
    path: path.join(shots, 'result-layout-model-1280.png'),
  });
  await size(1512, 945);
  // Model's tests card, with a test on a long-named control, never scrolls sideways either.
  await page.getByRole('button', { name: /^Is a coefficient different from a value/ }).click();
  const modelBuilder = page.getByRole('dialog', { name: 'New test' });
  await modelBuilder.getByRole('combobox', { name: 'Coefficient' }).click();
  await page.getByRole('option', { name: controls[0], exact: true }).click();
  await modelBuilder.getByRole('textbox', { name: 'Value' }).fill('0.1');
  await modelBuilder.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.spec-card .tl-item')).toContainText(controls[0] ?? '', { timeout: 60_000 });
  await check('model-tested');

  await step('Robustness').click();
  await page.getByRole('button', { name: 'Next: Report' }).click();
  await expect(page.locator('.top-title')).toHaveText('Report');
  await expect.soft(page.locator('main')).toContainText(/Locked at 13 Dec 2026, \d\d:08/, { timeout: 60_000 });
  await page.screenshot({
    path: path.join(shots, 'result-layout-report-1512.png'),
  });
  await size(1280, 800);
  await page.screenshot({
    path: path.join(shots, 'result-layout-report-1280.png'),
  });
  await size(1512, 945);

  // Check's lock line and the lock dialog give their times as Result does: the date for another day.
  await step('Check').click();
  await expect(page.locator('.top-title')).toHaveText('Check');
  await expect.soft(page.locator('.check-locked')).toHaveText(/Locked 13 Dec 2026, \d\d:08/, { timeout: 60_000 });
  await shootAt('check-locked');
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await step('Model').click();
  await page.getByRole('button', { name: 'Start the next change from Run 1' }).click();
  await step('Check').click();
  await page.getByRole('button', { name: 'Lock and see result' }).click({ timeout: 60_000 });
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('textbox', { name: /Why switch to this model\?/ })).toBeVisible();
  // Robustness's rows were looked at today, so the last look's time shows alone, in the same form as Result's.
  await expect.soft(dialog).toContainText(/You saw Run \d+'s result at \d\d:\d\d( [AP]M)?\. /);
  await shootAt('lock-dialog');
  await page.keyboard.press('Escape');
});

/** The page at 1512 and at 1280 wide. */
async function shootAt(name: string) {
  for (const [width, height] of SIZES.slice(0, 2)) {
    await size(width, height);
    await page.screenshot({ path: path.join(shots, `result-layout-${name}-${String(width)}.png`) });
  }
  await size(1512, 945);
}
