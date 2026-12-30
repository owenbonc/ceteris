// Check on WAGE1: write the estimand on its page, build and estimate on Model, reach Check from Next: Check, open the
// assumption cards, move between them by keyboard, answer a reasoning card, lock with cards still open; then lock a
// different model after a look and meet Why switch. Each project is seeded with the domain's own functions (the switch
// one with its estimand and runs too) and opened as a double-click on its file would.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Channel, ChannelInput, ColumnMeta, LogEntry, Project, Run, TermRecipe } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, markLooked, newEstimand, reach, recordRun, setCard, threadOf, unlock } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = path.join(import.meta.dirname, 'screenshots');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'What is the effect of education on wages?';
// The engine's hash of an empty pipeline or recipe list: SHA-256 of its canonical JSON.
const empty = createHash('sha256').update('[]').digest('hex');
const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);

const run = (id: string, regressors: string[], minute: number): Run => ({
  id,
  threadId: 't1',
  createdAt: at(minute),
  spec: { outcome: 'lwage', regressors, estimator: { kind: 'ols' }, se: 'HC1' },
  pipelineHash: empty,
  recipeHash: empty,
  panel: null,
  columnRecipes: { lwage: { kind: 'log', inputs: ['wage'], params: {} } },
  tests: [],
});
// The switched project's run A: every WAGE1 regressor but nonwhite, which run B adds, for 21 rows of VIF.
const MODEL = ['educ', 'exper', 'expersq', 'tenure', 'tenursq', 'female', 'married', 'numdep', 'smsa', 'northcen', 'south', 'west', 'construc', 'ndurman', 'trcommpu', 'trade', 'services', 'profserv', 'profocc', 'clerocc'];
// Example 7.6's numbers rule 5 hides until the lock: educ's estimate (Wooldridge: .0790) and t, R² and adjusted R².
const HIDDEN = ['0.079', '10.64', '0.4609', '0.4525'];
// Wooldridge Example 7.6's marital groups, built in Model as a dummy set.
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

/**
 * A project on WAGE1 with a new estimand, its question asked. switched: its estimand set, run A estimated, locked and
 * looked at, then unlocked, and run B (A plus nonwhite) the latest. regions: its estimand set on south, and one run on
 * the region dummies alone, with RESET on its list. groups: a 0/1 outcome on three group dummies, constant in the base
 * group and in d1's, so neither has a robust SE. level: the same outcome a billion higher, so White's test can't be run
 * either. Saved to a file and closed, ready to open.
 */
async function seed(name: string, state: 'asked' | 'switched' | 'regions' | 'groups' | 'level'): Promise<string> {
  const grouped = state === 'groups' || state === 'level';
  const bytes = grouped ? groups(state === 'level' ? 1e9 : 0) : await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const rows = new TextDecoder().decode(bytes).trim().split('\n').length - 1;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const names = new TextDecoder().decode(bytes).split('\n')[0]?.trim().split(',') ?? [];
  const numeric = new Set(['wage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);
  const columns = names.map((n): ColumnMeta => (n === 'lwage' ? { name: n, kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } } : { name: n, kind: numeric.has(n) ? 'numeric' : 'binary' }));
  const id = `check-${name}`;
  const created = createProject({ id, name: question, track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const step = (change: { project: Project; entries: LogEntry[] }): Project => {
    entries.push(...change.entries);
    return change.project;
  };
  let project = step(addDataset(created, { dataset: { meta: { name: 'WAGE1', format: 'sample', rows, hash, reading: READING, columns }, clean: [], terms: [marital], overlap: [], recipeHistory: [], panel: null }, now: at(1) }));
  project = step(newEstimand(project, { threadId: 't1', text: question, dataset: hash, now: at(2) }));
  const atCheck = (to: Project) => reach(reach(setCard(to, { threadId: 't1', card: confirmCard(threadOf(to, 't1')) }), { threadId: 't1', step: 'model' }), { threadId: 't1', step: 'check' });
  if (state === 'regions') {
    project = editEstimand(project, {
      threadId: 't1',
      estimand: { text: question, outcome: { column: 'lwage' }, focus: { column: 'south' }, unit: 'person', reading: 'causal', expected: { sign: '-', at: at(3) } },
      now: at(0),
    }).project;
    project = atCheck(step(recordRun(project, { run: { ...run('A', ['south', 'northcen', 'west'], 4), tests: [{ kind: 'reset' }] }, clean: [], terms: [], n: 526, now: at(4) })));
  }
  if (grouped) {
    project = editEstimand(project, {
      threadId: 't1',
      estimand: { text: question, outcome: { column: 'y' }, focus: { column: 'd1' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(3) } },
      now: at(0),
    }).project;
    const spec: Run['spec'] = { outcome: 'y', regressors: ['d1', 'd2', 'd3'], estimator: { kind: 'ols' }, se: 'HC1' };
    project = atCheck(step(recordRun(project, { run: { ...run('A', [], 4), spec }, clean: [], terms: [], n: rows, now: at(4) })));
  }
  if (state === 'switched') {
    project = editEstimand(project, {
      threadId: 't1',
      estimand: { text: question, outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: at(3) } },
      now: at(0),
    }).project;
    project = step(recordRun(project, { run: run('A', MODEL, 4), clean: [], terms: [], n: 526, now: at(4) }));
    project = step(lock(project, { threadId: 't1', runId: 'A', openCards: ['mlr2', 'mlr4'], now: at(5), log: entries }));
    entries.push({ type: 'look', at: at(5), runId: 'A', threadId: 't1' });
    project = markLooked(project, { runId: 'A', at: at(5) });
    project = step(unlock(project, { threadId: 't1', now: at(6) }));
    project = step(recordRun(project, { run: { ...run('B', [...MODEL, 'nonwhite'], 7), parentId: 'A' }, clean: [], terms: [], n: 526, now: at(7) }));
    project = atCheck(project);
  }
  await invoke('project:create', { project: created, groupId: null, entries: [] });
  await invoke('project:addData', { projectId: id, hash, name: 'wage1.csv', bytes: new Uint8Array(bytes) });
  await invoke('project:appendLog', { projectId: id, entries });
  await invoke('project:write', { project });
  const file = path.join(dir, `${name}.ctrs`);
  await support.saveTo(ceteris, file);
  await invoke('project:save', { projectId: id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await invoke('project:close', { projectId: id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  return file;
}

/** 200 rows in four groups: y is level throughout the base group and d1's, and level or 1 above it in the other two. */
function groups(level: number): Buffer {
  const lines = Array.from({ length: 200 }, (_, i) => {
    const [g, k] = [i % 4, Math.floor(i / 4)];
    const y = g === 2 ? Number(k % 5 < 2) : g === 3 ? Number(k % 3 === 0) : 0;
    return [level + y, Number(g === 1), Number(g === 2), Number(g === 3)].join(',');
  });
  return Buffer.from(['y,d1,d2,d3', ...lines].join('\n'));
}

/** Opens the project, which lands on the furthest step its estimand reached. */
async function open(file: string) {
  await support.openFile(ceteris, file);
}

async function size(width: number, height: number) {
  await ceteris.evaluate(
    ({ BrowserWindow }, [w, h]) => {
      BrowserWindow.getAllWindows()[0]?.setContentSize(w ?? 0, h ?? 0);
    },
    [width, height],
  );
  await page.waitForTimeout(400);
}

async function shoot(name: string) {
  await size(1512, 945);
  await page.screenshot({ path: path.join(shots, `check-${name}-1512.png`) });
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, `check-${name}-1280.png`) });
  await size(1512, 945);
}

const row = (name: string) => page.getByRole('button', { name: new RegExp(name) });
const peek = () => page.getByRole('dialog');
const peekTitle = () => peek().locator('.peek-title');
/** 5.6: the card's column never scrolls, so its lead and plot stay in place while MLR.5's tables do. */
async function neverScrollsAsAWhole(column = peek().locator('.peek-main')) {
  await expect
    .poll(() => column.evaluate((box: { scrollHeight: number; clientHeight: number }) => box.scrollHeight - box.clientHeight))
    .toBeLessThanOrEqual(1);
}

type Rect = { top: number; bottom: number };
type El = { getBoundingClientRect: () => Rect; querySelector: (s: string) => El | null; querySelectorAll: (s: string) => Iterable<El> };
/** How many rows of the tables show cut: a row crossing its header's bottom or its box's, with 1 px of rounding allowed. */
const rowsCut = (tables: Locator) =>
  tables.evaluateAll((boxes: El[]) =>
    boxes.flatMap((box) => {
      const port = box.getBoundingClientRect();
      const top = box.querySelector('thead th')?.getBoundingClientRect().bottom ?? port.top;
      return [...box.querySelectorAll('tbody tr')].filter((tr) => {
        const r = tr.getBoundingClientRect();
        return (r.top < top - 1 && r.bottom > top + 1) || (r.top < port.bottom - 1 && r.bottom > port.bottom + 1);
      });
    }).length,
  );

/** The last reason a standard error can't be given, scrolled to, shows inside the part that scrolls, which has room to read. */
async function lastReasonShows() {
  const tables = page.locator('.check-tables').last();
  const last = tables.locator('.no-se p').last();
  await last.evaluate((node: { scrollIntoView: (to: { block: 'end' }) => void }) => { node.scrollIntoView({ block: 'end' }); });
  const [reason, room] = [await last.boundingBox(), await tables.boundingBox()];
  expect(room?.height).toBeGreaterThan(150);
  expect((reason?.y ?? 0) + (reason?.height ?? 0)).toBeLessThanOrEqual((room?.y ?? 0) + (room?.height ?? 0) + 1);
}

// Each test on a fresh app, so closing one test's changed project never waits on a save question.
test.beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-check-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
});

test.afterEach(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

const addByKeyboard = async (name: string) => {
  await page
    .getByRole('group', { name: 'Variables not in the equation' })
    .getByRole('button', { name: `${name}. Enter adds it to the equation` })
    .focus();
  await page.keyboard.press('Enter');
};

test('WAGE1: from Model to Check, the cards by keyboard, a reasoning card answered, and a lock with cards open', async () => {
  // The estimand written on its page: the outcome and the variable of interest from their menus, the reading and the sign.
  const file = await seed('first', 'asked');
  await open(file);
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click({ timeout: 60_000 });
  await support.pickVariable(page, 'lwage');
  await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
  await support.pickVariable(page, 'educ');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await page.getByRole('button', { name: 'No others' }).click();
  await page.getByRole('button', { name: 'Next: Model' }).click();
  await expect(page.locator('.top-title')).toHaveText('Model', { timeout: 60_000 });
  // Built and estimated on Model, which hands over to Check.
  for (const name of ['exper', 'expersq', 'tenure', 'tenursq']) await addByKeyboard(name);
  await page.getByRole('group', { name: 'Variables not in the equation' }).getByRole('button', { name: /^marital, 3 dummies/ }).focus();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await page.getByRole('button', { name: /Next: Check/ }).click({ timeout: 60_000 });
  await expect(page.locator('.top-title')).toHaveText('Check');
  // It opens on what needs the user, the rest folded: RESET rejects here, and two cards wait for reasoning (5.6).
  await expect(page.locator('.check-needs h4')).toHaveText('3 need your attention', { timeout: 60_000 });
  await expect(page.locator('.check-needs .check-item .check-name')).toContainText(['MLR.1 Linear', 'MLR.2 Random', 'MLR.4 Zero']);
  await expect(page.locator('.check-folded')).toContainText('3 look fine: MLR.3, MLR.5, MLR.6');
  await shoot('needs');
  await support.viewAll(page);
  // Every check has run on Example 7.6's sort of model: RESET, Breusch-Pagan, White and Jarque-Bera.
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await expect(row('MLR.1 Linear').getByRole('img').first()).not.toHaveAccessibleName('Not checked');
  await expect(row('MLR.2 Random').getByRole('img').first()).toHaveAccessibleName("Can't be tested");
  // HC1 makes normality unneeded, so MLR.6 looks fine whatever Jarque-Bera finds (5.6).
  await expect(row('MLR.6 Normality').getByRole('img').first()).toHaveAccessibleName('Looks fine');
  await expect(row('MLR.1 Linear').locator('.check-sub')).toHaveText('functional form (RESET)');
  await expect(row('Influential points')).toContainText('above the cut-off');
  // Rule 5: the bar shows the precision only. educ's estimate in Example 7.6's sort of model is near 0.08; no estimate is offered.
  const bar = page.locator('.decision-bar');
  // With the logged outcome, in the result's reading's units: 100(e^(2.807 × 0.007415) − 1), the two t quantiles at 517 degrees of freedom times Example 7.6's HC1 SE of educ (5.5).
  await expect(bar.locator('.check-mde-row').first()).toHaveText('Smallest detectable effectabout 2.10% of wage per one more educ');
  await expect(bar.locator('.check-mde-row').nth(1)).toContainText('SE of educ (HC1)');
  await page.waitForTimeout(500);
  await shoot('list');

  // By keyboard: Enter opens the focused row, the down key moves on without closing, Escape returns focus to the row.
  await row('MLR.1 Linear').focus();
  await page.keyboard.press('Enter');
  await expect(peekTitle()).toContainText('MLR.1 Linear in parameters');
  await expect(peek().locator('svg.plot')).toBeVisible();
  await shoot('mlr1');
  await page.keyboard.press('ArrowDown');
  await expect(peekTitle()).toContainText('MLR.3 No perfect collinearity');
  await page.keyboard.press('ArrowDown');
  await expect(peekTitle()).toContainText('MLR.2 Random sampling');
  await shoot('mlr2');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(peekTitle()).toContainText('MLR.5 Homoskedasticity');
  await shoot('mlr5');
  await page.keyboard.press('ArrowUp');
  await expect(peekTitle()).toContainText('MLR.4 Zero conditional mean');
  await page.keyboard.press('Escape');
  await expect(peek()).toHaveCount(0);
  await expect(row('MLR.4 Zero')).toBeFocused();

  // A reasoning card answered: a candidate named, its signs guessed, the bias it implies, and the card's mark.
  await page.keyboard.press('Enter');
  await peek().getByRole('button', { name: 'Name a variable left out of the model' }).click();
  await peek().getByRole('textbox', { name: 'Name a candidate' }).fill('ability');
  await page.keyboard.press('Enter');
  await peek().getByRole('radio', { name: 'Raises it' }).click();
  await peek().getByRole('radio', { name: 'Together' }).click();
  await expect(peek()).toContainText('Likely upward bias');
  await peek().getByRole('textbox', { name: 'Note for the report' }).fill('No ability measure in WAGE1.');
  // A reasoning card's primary is the mark; it has no Done, and opening it marked nothing.
  await expect(peek().getByRole('button', { name: 'Done' })).toHaveCount(0);
  await expect(peek().getByRole('button', { name: 'Mark as reasoned through' })).not.toBeFocused();
  await peek().getByRole('button', { name: 'Mark as reasoned through' }).click();
  await expect(peek().getByRole('button', { name: 'Reasoned through' })).toHaveAttribute('aria-pressed', 'true');
  await shoot('ovb');
  await peek().getByRole('tab', { name: 'Measurement error' }).click();
  await shoot('measurement');
  await peek().getByRole('tab', { name: 'Bad controls' }).click();
  // Once per variable: a dummy set is one row.
  await expect(peek().getByRole('combobox', { name: 'Is marrmale, marrfem, singfem a channel of educ?' })).toBeVisible();
  await expect(peek().getByRole('combobox')).toHaveCount(10);
  await shoot('badcontrols');
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('ArrowDown');
  await expect(peekTitle()).toContainText('MLR.6 Normality');
  await shoot('mlr6');
  await page.keyboard.press('ArrowDown');
  await expect(peekTitle()).toContainText('Influential points');
  // Cook's distance's smallest value is in scientific form, and its y tick still sits inside the plot at both sizes.
  await expect(peek().locator('.plot-ticks-y text').first()).toContainText('×', { timeout: 60_000 });
  for (const [w, h] of [[1512, 945], [1280, 800]] as const) {
    await size(w, h);
    type Box = { getBoundingClientRect: () => { left: number }; querySelectorAll: (selector: string) => Iterable<Box> };
    const fits = await peek().locator('svg.plot').evaluateAll((plots: Box[]) =>
      plots.flatMap((svg) => [...svg.querySelectorAll('.plot-ticks text')].map((t) => t.getBoundingClientRect().left >= svg.getBoundingClientRect().left)),
    );
    expect(fits.length).toBeGreaterThan(0);
    expect(fits.every(Boolean)).toBe(true);
  }
  await shoot('influence');
  for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowUp');
  await expect(peekTitle()).toContainText('MLR.3 No perfect collinearity');
  await shoot('mlr3');
  // The panel never scrolls as a whole; expanded, MLR.3's two tables sit side by side.
  expect(await page.locator('.peek-body').evaluate((body: { scrollHeight: number; clientHeight: number }) => body.scrollHeight <= body.clientHeight)).toBe(true);
  await peek().getByRole('button', { name: 'Expand' }).click();
  const wide = page.locator('.xcard .check-two');
  await expect(wide.getByRole('heading', { name: 'Variance inflation, by term' })).toBeVisible();
  await expect(wide.getByRole('heading', { name: 'Closest pairs' })).toBeVisible();
  await shoot('mlr3-expanded');
  await page.keyboard.press('Escape');
  await expect(wide).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Lock with cards open: the dialog lists them and Lock anyway locks; Result opens.
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog.getByRole('heading')).toHaveText('Lock with 1 assumption violated and 2 open?');
  await expect(dialog).toContainText('MLR.1 Linear in parameters');
  await expect(dialog).toContainText('MLR.2 Random sampling');
  await expect(dialog).toContainText('MLR.4 Zero conditional mean · 1 of 4 reasoned');
  await expect(dialog).toContainText('First lock in this estimand: Pre-specified if it is the model you report');
  await expect(dialog.getByRole('button', { name: 'Back to the assumptions' })).toBeFocused();
  await shoot('lock-dialog');
  // Rule 5: up to the press, no hidden number is anywhere in the page, its text or its attributes.
  const before = await page.content();
  for (const hidden of HIDDEN) expect(before).not.toContain(hidden);
  // Rules 2 and 5: after a double click on the dialog's lock button, the saved log holds one lock and one look.
  await dialog.getByRole('button', { name: 'Lock anyway' }).dblclick();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });
  await expect(page.locator('.result-row')).toContainText('educ0.079', { timeout: 60_000 });
  await invoke('project:save', { projectId: 'check-first', as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  const log = new TextDecoder().decode(unzipSync(await readFile(file))['log.jsonl']).trimEnd().split('\n').map((line) => (JSON.parse(line) as LogEntry).type);
  expect(log.filter((type) => type === 'lock')).toHaveLength(1);
  expect(log.filter((type) => type === 'look')).toHaveLength(1);
});

test('WAGE1: locking a different model after a look asks Why switch, and the answer goes with the lock', async () => {
  await open(await seed('switched', 'switched'));
  await expect(page.locator('.top-title')).toHaveText('Robustness', { timeout: 60_000 });
  await page.locator('.side').getByText('Check', { exact: true }).click();
  await expect(page.locator('.top-title')).toHaveText('Check');
  await support.viewAll(page);
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await size(1280, 800);
  // MLR.5's long SE table gives way too, scrolling inside itself, but keeps its first rows.
  await row('MLR.5 Homo').click();
  const ses = peek().locator('.check-mlr5 .shrink .scroll');
  await expect(ses.locator('tbody tr')).toHaveCount(22);
  const long = await ses.evaluate((box: { scrollHeight: number; clientHeight: number }) => ({ scroll: box.scrollHeight, client: box.clientHeight }));
  expect(long.client).toBeGreaterThan(150);
  expect(long.scroll).toBeGreaterThan(long.client);
  await shoot('mlr5-21');
  await page.keyboard.press('Escape');
  for (const view of ['concise', 'detailed']) {
    if (view === 'detailed') await page.getByRole('button', { name: 'Detailed explanations' }).click();
    await row('MLR.5 Homo').click();
    await expect(peek().locator('svg.plot')).toBeVisible();
    for (const [w, h] of [[1024, 700], [1280, 800], [1512, 945]] as const) {
      await size(w, h);
      await neverScrollsAsAWhole();
    }
    await page.keyboard.press('Escape');
    await expect(peek()).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await size(1280, 800);
  // 21 regressors at 1280 × 800: Closest pairs keeps its three rows and the VIF table gives way and scrolls; no table
  // heading breaks inside a word.
  await row('MLR.3 No perfect').click();
  const scrolls = peek().locator('.check-sec .scroll');
  await expect(peek().getByRole('heading', { name: 'Closest pairs' })).toBeVisible();
  await page.waitForTimeout(400);
  type Box = { scrollHeight: number; clientHeight: number; querySelectorAll: (selector: string) => { length: number } };
  const [vif, pairs] = await scrolls.evaluateAll((all: Box[]) => all.map((el) => ({ scroll: el.scrollHeight, client: el.clientHeight, rows: el.querySelectorAll('tbody tr').length })));
  expect(vif?.rows).toBe(21);
  expect(vif && vif.scroll > vif.client).toBe(true);
  expect(pairs?.rows).toBe(3);
  expect(pairs && pairs.scroll <= pairs.client).toBe(true);
  for (const th of await peek().locator('th').all()) await expect(th).toHaveCSS('overflow-wrap', 'normal');
  // The VIF table snaps to whole rows: at rest and after each page, no row shows cut, and the keyboard reaches the last.
  const last = peek().locator('.check-sec .scroll').first().locator('tbody tr').last();
  for (const [w, h] of [[1280, 800], [1512, 945]] as const) {
    await size(w, h);
    expect(await rowsCut(scrolls.first())).toBe(0);
    await scrolls.first().focus();
    await expect(scrolls.first()).toBeFocused();
    // While the table has focus the arrow keys scroll it, by whole rows, and the card stays (5.6).
    await page.keyboard.press('ArrowDown');
    await page.waitForTimeout(400);
    await expect(peekTitle()).toContainText('MLR.3');
    expect(await scrolls.first().evaluate((box: { scrollTop: number }) => box.scrollTop)).toBeGreaterThan(0);
    expect(await rowsCut(scrolls.first())).toBe(0);
    for (let i = 0; i < 2; i++) {
      await page.keyboard.press('PageDown');
      await page.waitForTimeout(400);
      expect(await rowsCut(scrolls.first())).toBe(0);
    }
    await page.keyboard.press('End');
    await page.waitForTimeout(600);
    await expect(last).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Home');
    await page.waitForTimeout(600);
  }
  await size(1280, 800);
  await shoot('mlr3-21');
  await peek().getByRole('button', { name: 'Expand' }).click();
  await expect(page.locator('.xcard .check-two svg.bar')).toHaveCount(21);
  await shoot('mlr3-21-expanded');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await expect(peek()).toHaveCount(0);
  // Detailed adds the notes beside the list and inside each card.
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await shoot('list-detailed');
  await row('MLR.4 Zero').click();
  await shoot('ovb-detailed');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  const dialog = page.getByRole('alertdialog');
  const why = dialog.getByRole('textbox', { name: /Why switch to this model\?/ });
  await expect(why).toBeVisible();
  await expect(dialog).toContainText("You saw Run 1's result at");
  await expect(dialog).toContainText('If you report this model, Run 2, its label reads Chosen after looking at 1 of 2 models');
  await why.fill('nonwhite affects both schooling and pay, so it belongs.');
  await shoot('why-switch');
  await dialog.getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });

  // A new SE type on the locked model unlocks it and shows the new run, its estimate kept and its t and p waiting (rule 10).
  const steps = page.locator('.steps');
  await steps.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('button', { name: /^Standard error type: HC1/ }).click();
  await page.getByRole('menuitemradio', { name: /HC3/ }).click();
  await expect(page.locator('.res-run')).toContainText('SE: HC3', { timeout: 60_000 });
  await expect(page.getByText(/Only the SE type differs from a model you have seen/)).toBeVisible();
  await steps.getByRole('button', { name: 'Result', exact: true }).click();
  await expect(page.getByText('No locked model')).toBeVisible();

  // Clustering fits only the rows that have the cluster column, so clustering makes a new model whose result starts hidden (rule 10).
  await steps.getByRole('button', { name: 'Model', exact: true }).click();
  await page.getByRole('button', { name: /^Standard error type: HC3/ }).click();
  await page.getByRole('menuitem', { name: 'Cluster by' }).click();
  await page.getByRole('menuitem', { name: 'wage', exact: true }).click();
  await expect(page.locator('.res-run')).toContainText('SE: clustered by wage', { timeout: 60_000 });
  await expect(page.getByText(/New model: its result for educ waits for the lock/)).toBeVisible();
  await expect(page.getByText(/Only the SE type differs/)).toHaveCount(0);
});

test('MLR.4’s Use an instrument puts the keyboard in the instruments row on Model, so Enter adds there (P2.3)', async () => {
  await open(await seed('instrument', 'switched'));
  await expect(page.locator('.top-title')).toHaveText('Robustness', { timeout: 60_000 });
  await page.locator('.side').getByText('Check', { exact: true }).click();
  await expect(page.locator('.top-title')).toHaveText('Check');
  await row('MLR.4 Zero').focus();
  await page.keyboard.press('Enter');
  await peek().getByRole('button', { name: 'Use an instrument' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.top-title')).toHaveText('Model');
  const instruments = page.getByRole('group', { name: 'Instruments for educ' });
  await expect(instruments.getByRole('button', { name: /^Add an instrument for educ/ })).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('servocc');
  await page.keyboard.press('Enter');
  await expect(instruments.getByRole('button', { name: /^servocc\./ })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByRole('list', { name: /^Equation/ })).not.toContainText('servocc');
});

test('a model of one category’s dummies: MLR.1 says why RESET can’t be run, the lock doesn’t call it still checking, and the report prints the reason', async () => {
  await open(await seed('regions', 'regions'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  const mlr1 = row('MLR.1 Linear');
  await expect(mlr1.getByRole('img').first()).toHaveAccessibleName("Can't be tested", { timeout: 60_000 });
  await expect(mlr1.locator('.check-found')).toHaveText("RESET can't be run on this model");
  await mlr1.click();
  // The engine's own reason, whatever its words, with the residual plot kept and nothing left loading.
  const said = peek().locator('.peek-main .read');
  await expect(said).toHaveText(/^RESET can't be run on this model\. .{30,}/);
  const reason = (await said.innerText()).replace("RESET can't be run on this model. ", '');
  await expect(peek().locator('svg.plot')).toBeVisible();
  await expect(peek().locator('[aria-busy]')).toHaveCount(0);
  await expect(peek().getByRole('table')).toHaveCount(0);
  await shoot('no-reset');
  await peek().getByRole('button', { name: 'Done' }).click();
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await expect(row('MLR.3 No perfect').getByRole('img').first()).toHaveAccessibleName('Looks fine', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText("MLR.1 Linear in parameters · RESET can't be run on this model");
  await expect(dialog).not.toContainText('still checking');
  await shoot('no-reset-lock');
  await dialog.getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Next: Robustness' }).click();
  await page.getByRole('button', { name: 'Next: Report' }).click({ timeout: 60_000 });
  const printed = page.locator('.tl-item').filter({ hasText: '(RESET)' });
  await expect(printed).toContainText(reason, { timeout: 60_000 });
  await printed.scrollIntoViewIfNeeded();
  await shoot('no-reset-report');
});

test('MLR.5 shows every row of its SE table, the reasons under it, when the data can’t give some SEs', async () => {
  await open(await seed('groups', 'groups'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  const table = peek().locator('.check-mlr5 .shrink .scroll');
  // Side by side, then stacked in Detailed's narrower column, where the SE table has a row of its own to lose.
  for (const view of ['concise', 'detailed']) {
    if (view === 'detailed') await page.getByRole('button', { name: 'Detailed explanations' }).click();
    await row('MLR.5 Homo').click();
    await expect(table.locator('tbody tr')).toHaveCount(4);
    await expect(peek().locator('.no-se p')).toHaveCount(2);
    await expect(peek().locator('svg.plot')).toBeVisible();
    for (const [w, h] of [[1024, 700], [1280, 800]] as const) {
      await size(w, h);
      // Whole in its scrolling box, and clear of the reasons below it.
      const hidden = await table.evaluate((box: { scrollHeight: number; clientHeight: number }) => box.scrollHeight - box.clientHeight);
      expect(hidden).toBeLessThanOrEqual(1);
      const [above, below] = [await table.boundingBox(), await peek().locator('.no-se').boundingBox()];
      expect((above?.y ?? 0) + (above?.height ?? 0)).toBeLessThanOrEqual((below?.y ?? 0) + 1);
      await neverScrollsAsAWhole();
      await page.screenshot({ path: path.join(shots, `check-mlr5-no-se-${view}-${String(w)}.png`) });
      await lastReasonShows();
      await table.evaluate((node: { scrollIntoView: () => void }) => { node.scrollIntoView(); });
    }
    await size(1024, 700);
    await peek().getByRole('button', { name: /^Expand/ }).click();
    await expect(page.locator('.check-x-body .no-se p')).toHaveCount(2);
    await neverScrollsAsAWhole(page.locator('.check-x-body'));
    await lastReasonShows();
    await page.keyboard.press('Escape');
    await expect(page.locator('.xcard')).toHaveCount(0);
    // Focus is back on Expand, which shows its tooltip; the next press closes the panel all the same.
    await expect(page.locator('.tip')).toHaveText('Expand MLR.5 Homoskedasticity');
    await page.keyboard.press('Escape');
    await expect(peek()).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
});

test('no table of Check shows a cut row: expanded, or when the plot beside it comes late', async () => {
  // The plots' answer is held back until released, so MLR.5 opens on its tables before its plot is there.
  await page.evaluate(() => {
    const scope = globalThis as unknown as { Worker: { prototype: { postMessage: (message: { type?: string }) => void } }; release: () => void };
    const post = scope.Worker.prototype.postMessage;
    scope.Worker.prototype.postMessage = function (message) {
      if (message.type === 'diagnose') scope.release = () => { post.call(this, message); };
      else post.call(this, message);
    };
  });
  await size(1512, 945);
  await open(await seed('switched', 'switched'));
  await expect(page.locator('.top-title')).toHaveText('Robustness', { timeout: 60_000 });
  await page.locator('.side').getByText('Check', { exact: true }).click();
  await support.viewAll(page);
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await row('MLR.5 Homo').click();
  const ses = peek().locator('.scroll-rows');
  await expect(ses.locator('tbody tr')).toHaveCount(22);
  await expect(peek().locator('svg.plot')).toHaveCount(0);
  await page.waitForTimeout(400);
  await page.evaluate(() => { (globalThis as unknown as { release: () => void }).release(); });
  await expect(peek().locator('svg.plot')).toBeVisible({ timeout: 60_000 });
  await page.waitForTimeout(400);
  expect.soft(await rowsCut(ses), 'MLR.5, its plot late').toBe(0);
  await page.keyboard.press('Escape');
  await expect(peek()).toHaveCount(0);

  for (const [w, h] of [[1024, 640], [1024, 700], [1280, 800], [1512, 945]] as const) {
    await size(w, h);
    for (const [name, tables] of [['MLR.3 No perfect', 2], ['MLR.5 Homo', 1], ['Influential points', 1]] as const) {
      await row(name).click();
      await peek().getByRole('button', { name: /^Expand/ }).click();
      const wide = page.locator('.xcard .scroll-rows');
      await expect(wide).toHaveCount(tables);
      await page.waitForTimeout(400);
      expect.soft(await rowsCut(wide), `${name}, expanded at ${String(w)} × ${String(h)}`).toBe(0);
      await page.keyboard.press('Escape');
      await expect(page.locator('.xcard')).toHaveCount(0);
      await peek().getByRole('button', { name: 'Close' }).click();
      await expect(peek()).toHaveCount(0);
    }
  }
});

test('a click made with a candidate still in the naming field lands: a guess on the one on screen, and on another candidate', async () => {
  await open(await seed('naming', 'regions'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  await row('MLR.4 Zero').click();
  const name = async (candidate: string) => {
    await peek().getByRole('button', { name: 'Name a variable left out of the model' }).click();
    await peek().getByRole('textbox', { name: 'Name a candidate' }).fill(candidate);
  };
  await name('motivation');
  await page.keyboard.press('Enter');
  const effect = (candidate: string) => peek().getByRole('radiogroup', { name: `${candidate}'s effect on lwage` });
  await expect(effect('Motivation')).toBeVisible();
  await name('ability');
  await effect('Motivation').getByRole('radio', { name: 'Raises it' }).click();
  await expect(effect('Motivation').getByRole('radio', { name: 'Raises it' })).toBeChecked();
  await peek().getByRole('textbox', { name: 'Name a candidate' }).press('Enter');
  await peek().getByRole('button', { name: 'ability' }).click();
  await expect(effect('Ability').getByRole('radio', { name: 'Unsure' })).toBeChecked();
  await name('grit');
  await peek().getByRole('button', { name: 'motivation' }).click();
  await expect(effect('Motivation').getByRole('radio', { name: 'Raises it' })).toBeChecked();
});

test('MLR.2’s panel keeps its diagram in place while its rows, questions and verdict scroll', async () => {
  await open(await seed('groups', 'groups'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  for (const view of ['concise', 'detailed']) {
    if (view === 'detailed') await page.getByRole('button', { name: 'Detailed explanations' }).click();
    await row('MLR.2 Random').click();
    for (const [w, h] of [[1024, 640], [1024, 700], [1280, 800]] as const) {
      await size(w, h);
      await neverScrollsAsAWhole();
      const note = peek().getByRole('textbox', { name: 'Note for the report' });
      await note.scrollIntoViewIfNeeded();
      await expect(note).toBeInViewport({ ratio: 1 });
      await expect(peek().locator('svg.dg')).toBeInViewport({ ratio: 1 });
    }
    await page.keyboard.press('Escape');
    await expect(peek()).toHaveCount(0);
  }
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
});

test('MLR.5 keeps why White’s test can’t be run clear of its standard errors and their reasons, which the keyboard reaches', async () => {
  await open(await seed('level', 'level'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  await expect(row('MLR.6 Normality').getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await row('MLR.5 Homo').click();
  // The lead is what Breusch-Pagan found, though White's test has nothing to add to it.
  await expect(peek().locator('.peek-main > .read').first()).toHaveText('Breusch-Pagan rejects equal spread. Handled by robust SEs.');
  await expect(peek().locator('.check-said')).toHaveText(/^White \(special form\) can't be run on this model\. .{30,}/);
  await expect(peek().locator('.no-se p')).toHaveCount(2);
  await expect(peek().locator('svg.plot')).toBeVisible();
  for (const [w, h] of [[1024, 640], [1024, 700], [1280, 800]] as const) {
    await size(w, h);
    await neverScrollsAsAWhole();
    // Every line of the tests' side ends above the reasons.
    const over = await peek().locator('.check-tables').evaluate((box: El) => {
      const reasons = box.querySelector('.no-se')?.getBoundingClientRect().top ?? 0;
      return [...box.querySelectorAll('.check-said, .check-mlr5 p, .check-mlr5 tr')].filter((part) => part.getBoundingClientRect().bottom > reasons + 1).length;
    });
    expect.soft(over, `at ${String(w)} × ${String(h)}`).toBe(0);
  }
  // Tab from the card's title reaches the part that scrolls, and End its last reason.
  await size(1024, 700);
  const tables = peek().getByRole('group', { name: 'Tests and standard errors' });
  await expect(tables).toHaveCount(1);
  for (let i = 0; i < 12 && !(await tables.evaluate((node: unknown) => (globalThis as unknown as { document: { activeElement: unknown } }).document.activeElement === node)); i++) await page.keyboard.press('Tab');
  await expect(tables).toBeFocused();
  await page.keyboard.press('End');
  await expect(peek().locator('.no-se p').last()).toBeInViewport({ ratio: 1 });
});

test('with Jarque-Bera alone failing at length, MLR.6 keeps its figures and its plot in view above its footer', async () => {
  await page.evaluate(() => {
    type Message = { id: string; type?: string; payload?: { test?: { kind: string } } };
    const scope = globalThis as unknown as { Worker: { prototype: { postMessage: (message: Message) => void } } };
    const post = scope.Worker.prototype.postMessage;
    scope.Worker.prototype.postMessage = function (this: { onmessage: (event: { data: string }) => void }, message) {
      if (message.payload?.test?.kind !== 'jarqueBera') { post.call(this as never, message); return; }
      const error = { kind: 'no-test', message: 'The engine stopped before it finished. '.repeat(200) };
      setTimeout(() => { this.onmessage({ data: JSON.stringify({ id: message.id, ok: false, error }) }); });
    };
  });
  await open(await seed('regions', 'regions'));
  await expect(row('MLR.6 Normality').getByRole('img').first()).toHaveAccessibleName("Can't be tested", { timeout: 60_000 });
  await row('MLR.6 Normality').click();
  await expect(peek().locator('svg.plot')).toBeVisible();
  for (const [w, h] of [[1024, 640], [1024, 700], [1280, 800]] as const) {
    await size(w, h);
    await neverScrollsAsAWhole();
    await expect(peek().locator('svg.plot')).toBeInViewport({ ratio: 1 });
    await expect(peek().getByRole('table')).toBeInViewport({ ratio: 1 });
  }
});

test('a very long reason a test has no numbers scrolls to its end inside its own box, in the panel and expanded', async () => {
  await open(await seed('regions', 'regions'));
  await expect(page.locator('.top-title')).toHaveText('Check', { timeout: 60_000 });
  await support.viewAll(page);
  await expect(row('MLR.1 Linear').getByRole('img').first()).toHaveAccessibleName("Can't be tested", { timeout: 60_000 });
  await row('MLR.1 Linear').click();
  // No fixture makes the engine fail at this length, so the reason is lengthened in place.
  const lengthen = (said: Locator) => said.evaluate((node: { append: (...text: string[]) => void }) => { node.append(' The engine stopped before it finished.'.repeat(200), ' The end.'); });
  const inPanel = peek().locator('.check-said');
  await expect(peek().locator('svg.plot')).toBeVisible();
  await lengthen(inPanel);
  for (const [w, h] of [[1024, 640], [1024, 700], [1280, 800]] as const) {
    await size(w, h);
    await neverScrollsAsAWhole();
    await expect(peek().locator('svg.plot')).toBeInViewport({ ratio: 1 });
    // At least three lines of it to read.
    expect((await inPanel.boundingBox())?.height).toBeGreaterThan(50);
  }
  await inPanel.focus();
  await page.keyboard.press('ArrowDown');
  await expect.poll(() => inPanel.evaluate((node: { scrollTop: number }) => node.scrollTop)).toBeGreaterThan(0);
  await expect(peekTitle()).toContainText('MLR.1');
  await page.keyboard.press('End');
  await expect.poll(() => inPanel.evaluate((node: { scrollHeight: number; clientHeight: number; scrollTop: number }) => node.scrollHeight - node.clientHeight - node.scrollTop)).toBeLessThanOrEqual(1);

  await peek().getByRole('button', { name: /^Expand/ }).click();
  const said = page.locator('.xcard .check-said');
  await expect(said).toBeVisible();
  await lengthen(said);
  await said.focus();
  await page.keyboard.press('End');
  await page.waitForTimeout(400);
  const [text, card] = [await said.evaluate((node: { scrollHeight: number; clientHeight: number; scrollTop: number }) => node.scrollHeight - node.clientHeight - node.scrollTop), await page.locator('.xcard').boundingBox()];
  const box = await said.boundingBox();
  expect(text).toBeLessThanOrEqual(1);
  expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual((card?.y ?? 0) + (card?.height ?? 0));
});
