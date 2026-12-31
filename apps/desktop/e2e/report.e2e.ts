import { READING } from '@ceteris/contracts/reading.test-util';
import type { Channel, ChannelInput, ColumnMeta, Project } from '@ceteris/contracts';
import type { RunResults } from '@ceteris/contracts/engine';
import { addDataset, confirmCard, createProject, editEstimand, newEstimand, reach, setCard, threadOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { formatExact } from '../renderer/src/ui/format';
import { keepingClipboard } from './clipboard';
import * as support from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

type Sized = { scrollWidth: number; clientWidth: number };

const shots = path.join(import.meta.dirname, 'screenshots');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const at = (minute: number) => `2026-12-13T09:${String(minute).padStart(2, '0')}:00.000Z`;
const question = 'What is the effect of education on wages?';
// A name past 60 characters, renamed in Clean, so History and the Report show how a long name wraps.
const LONG = 'tenure_squared_in_years_with_the_current_employer_since_the_hire_date';
const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);

// 40 made-up rows of y, x and z, whose spread grows with x: under HC1 x is significant at 5 percent, under HC3 it isn't. y is in the tens of
// thousands, so the report's table is as wide as one of house prices.
const SMALL = `y,x,z
-71600,4.18,-0.34
-54400,1.62,0.05
-58000,1.06,0.5
-6000,0.54,1.25
-94400,2.69,-0.04
-61200,0.67,-0.13
-17600,0.24,-0.7
-51200,0.69,0.57
-64400,0.17,1.81
-61600,1.89,1.19
-76400,0.93,-0.1
15600,3.59,-0.15
-38000,0.62,0.7
-36000,1.19,0.95
-209600,2.39,0.76
-168800,3.66,0.91
-78800,0.88,0.15
-88000,0.7,-1.24
-62400,1.59,-1.09
-47600,0.33,-1.01
-46000,0.98,-0.87
-63600,1.78,-1.18
-111200,1.45,-0.27
-60400,0.28,1.19
-37200,1.47,1.62
-2000,1.08,0.3
-54400,1.37,-2.15
-34000,1.18,-0.88
-24000,1.84,0.49
-209200,2.97,-2.77
-54000,1.46,1.85
-102000,1.77,1.05
-52400,0.27,-0.88
-65600,0.92,-1.71
-4400,1.29,-1.87
-34800,1.58,-0.34
-163600,3.58,0.56
-113200,1.46,1.89
-53200,1.32,-1.14
-53600,0.35,0.88
`;

/** SMALL with y in the hundreds of billions. */
const HUGE = SMALL.replace(/^-?\d+(?=,)/gm, (y) => `${y}0000000`);

async function seed(file: string, made?: string): Promise<void> {
  const small = made !== undefined;
  const bytes = small ? Buffer.from(made) : await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const rows = small ? 40 : 526;
  const hash = createHash('sha256').update(bytes).digest('hex');
  const names = new TextDecoder().decode(bytes).split('\n')[0]?.trim().split(',') ?? [];
  const numeric = new Set(['y', 'x', 'z', 'wage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);
  const columns = names.map((name): ColumnMeta => (name === 'lwage' ? { name, kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } } : { name, kind: numeric.has(name) ? 'numeric' : 'binary' }));
  const created = createProject({ id: small ? 'report-small' : 'report-e2e', name: small ? 'Small sample' : 'Returns to education', track: 'data-first', now: at(0) });
  const added = addDataset(created, { dataset: { meta: { name: 'WAGE1', format: 'sample', rows, hash, reading: READING, columns }, clean: small ? [] : [{ id: 'long', enabled: true, kind: 'rename', params: { from: 'tenursq', to: LONG } }], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) });
  const asked = newEstimand(added.project, { threadId: 't1', text: question, dataset: hash, now: at(2) });
  const estimand = { text: question, outcome: { column: small ? 'y' : 'lwage' }, focus: { column: small ? 'x' : 'educ' }, unit: 'person', reading: 'causal' as const, expected: { sign: '+' as const, at: at(3) } };
  /** No others on the estimand's page (5.4), as the user presses it before Model. */
  const confirmed = (p: Project) => setCard(p, { threadId: 't1', card: confirmCard(threadOf(p, 't1')) });
  const project: Project = reach(confirmed(editEstimand(asked.project, { threadId: 't1', estimand, now: at(0) }).project), { threadId: 't1', step: 'model' });
  await invoke('project:create', { project: created, groupId: null, entries: [] });
  await invoke('project:addData', { projectId: created.id, hash, name: 'wage1.csv', bytes: new Uint8Array(bytes) });
  await invoke('project:appendLog', { projectId: created.id, entries: [...added.entries, ...asked.entries] });
  await invoke('project:write', { project });
  await support.saveTo(ceteris, file);
  await invoke('project:save', { projectId: created.id, as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await invoke('project:close', { projectId: created.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
}

const open = (file: string) =>
  support.openFile(ceteris, file);

const fileMenu = (...labels: string[]) =>
  ceteris.evaluate(({ Menu }, path) => {
    let items = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items ?? [];
    let item: (typeof items)[number] | undefined;
    for (const label of path) {
      item = items.find((m) => m.label === label);
      items = item?.submenu?.items ?? [];
    }
    if (!item?.enabled) throw new Error(`File › ${path.join(' › ')} isn't there or isn't enabled.`);
    (item.click as () => void)();
  }, labels);

const closeProject = () => fileMenu('Close Project');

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
  await page.screenshot({ path: path.join(shots, `report-${name}-1512.png`) });
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, `report-${name}-1280.png`) });
  await size(1512, 945);
}

const addByKeyboard = async (name: string) => {
  await page.getByRole('group', { name: 'Variables not in the equation' }).getByRole('button', { name: `${name}. Enter adds it to the equation` }).focus();
  await page.keyboard.press('Enter');
};

const estimate = async () => {
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await expect(page.getByRole('button', { name: /Next: Check/ })).toBeVisible({ timeout: 60_000 });
};

/** The educ estimate the project file keeps for a run (files are not blinded, 5.11), with every digit, as the exported report's Full precision prints it. */
async function educOf(file: string, runId: string): Promise<string> {
  const results = JSON.parse(new TextDecoder().decode(unzipSync(await readFile(file))['results.json'])) as Record<string, RunResults>;
  const estimate = results[runId]?.result.coefs.find((c) => c.term === 'educ')?.estimate;
  if (estimate === undefined) throw new Error(`results.json has no educ for ${runId}.`);
  return formatExact(estimate);
}

/** Copy table, as main hands it to the clipboard, captured instead of reaching the system clipboard. */
async function copyCaptured(): Promise<{ html: string; text: string }> {
  const written = await support.captureClipboard(ceteris);
  await page.locator('.cmp-card').getByRole('button', { name: 'Copy table' }).click();
  await expect.poll(() => written.evaluate((items) => items.length)).toBe(1);
  return written.evaluate(async ([item]) => ({ html: item ? await (await item.getType('text/html')).text() : '', text: item ? await (await item.getType('text/plain')).text() : '' }));
}

/** Copy table through the real system clipboard. */
const copyThroughClipboard = () =>
  keepingClipboard(ceteris, async () => {
    await page.locator('.cmp-card').getByRole('button', { name: 'Copy table' }).click();
    // Until main has written the table: a write after the old clipboard is back would replace it.
    await expect.poll(() => ceteris.evaluate(({ clipboard }) => clipboard.readText())).toMatch(/^Term\t/);
    return ceteris.evaluate(async ({ clipboard }) => {
      const [item] = await clipboard.read();
      return { html: item ? await (await item.getType('text/html')).text() : '', text: await clipboard.readText() };
    });
  });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-report-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

/**
 * What an exported report cuts, breaks across lines, leaves without its heading, a table's own included, or runs past
 * its place in one of its two drawings, at each window width: at Full precision with the longest number a value can print in every cell of numbers.
 */
const cutIn = (drawing: 'display' | 'full', html: string, widths: number[]) =>
  ceteris.evaluate(async ({ BrowserWindow }, { html, drawing, widths, longest }) => {
    // A partition of its own: the app's session loads nothing but the app.
    const win = new BrowserWindow({ show: false, useContentSize: true, webPreferences: { partition: 'exported-report' } });
    try {
      await win.loadFile(html);
      const cut: string[] = [];
      for (const width of widths) {
        win.setContentSize(width, 900);
        cut.push(...(await win.webContents.executeJavaScript(`(async () => {
          const full = ${String(drawing === 'full')};
          document.getElementById('full').checked = full;
          // Open, since a closed fold's cells keep the last width's layout.
          for (const fold of document.querySelectorAll('details')) fold.open = true;
          if (full) for (const number of document.querySelectorAll('.full td.num:not(:empty)')) number.textContent = ${JSON.stringify(longest)};
          while (innerWidth !== ${String(width)}) await new Promise((done) => setTimeout(done, 20));
          const page = document.documentElement;
          const wraps = (cell) => { const text = document.createRange(); text.selectNodeContents(cell); return new Set([...text.getClientRects()].map((r) => Math.round(r.top))).size > 1; };
          const grid = (cell) => getComputedStyle(cell.closest('tr')).display === 'grid';
          const headed = (cell) => getComputedStyle(cell, '::before').content.includes(cell.dataset.label);
          const cells = [...document.querySelectorAll('.${drawing} td')].filter((cell) => cell.scrollWidth > cell.clientWidth || (cell.matches('.num') && wraps(cell)) || (grid(cell) && headed(cell) === cell.matches(':empty')));
          const titles = [...document.querySelectorAll('.${drawing} .rep-title')].filter((title) => getComputedStyle(title.closest('tr')).clipPath !== 'none');
          return [...(page.scrollWidth > page.clientWidth ? ['the page, by ' + String(page.scrollWidth - page.clientWidth)] : []), ...titles.map((title) => 'the heading ' + title.textContent), ...cells.map((cell) => cell.dataset.label ?? cell.textContent)].map((what) => what + ' at ${String(width)}');
        })()`)) as string[]);
      }
      return cut;
    } finally {
      win.destroy();
    }
  }, { html, drawing, widths, longest: formatExact(-1.2345678901234567e-123) });
/** The words an exported report runs together: the end of one element and the start of the next on one line, no space between, a symbol's subscript aside. */
const touching = (html: string) =>
  ceteris.evaluate(async ({ BrowserWindow }, html) => {
    const win = new BrowserWindow({ show: false, useContentSize: true, width: 1000, height: 900, webPreferences: { partition: 'exported-report' } });
    try {
      await win.loadFile(html);
      return (await win.webContents.executeJavaScript(`(() => {
        const found = [];
        const walk = document.createTreeWalker(document.querySelector('.display'), NodeFilter.SHOW_TEXT);
        const box = (node, at) => { const range = document.createRange(); range.setStart(node, at); range.setEnd(node, at + 1); return range.getBoundingClientRect(); };
        for (let last = walk.nextNode(), node = walk.nextNode(); node; last = node, node = walk.nextNode()) {
          if (last.parentElement.closest('sub, sup') || node.parentElement.closest('sub, sup')) continue;
          const [end, start] = [box(last, last.length - 1), box(node, 0)];
          if (/[\\p{L}\\p{N}]$/u.test(last.data) && /^[\\p{L}\\p{N}]/u.test(node.data) && start.top < end.bottom && end.top < start.bottom && Math.abs(start.left - end.right) < 2) found.push(last.data + '|' + node.data);
        }
        return found;
      })()`)) as string[];
    } finally {
      win.destroy();
    }
  }, html);
/** Wider than the page, A4's column with its margins at 800, where tables lie as they print, and narrower. */
const WIDTHS = [1000, 800, 700, 600, 400];

test('in a small-sample estimand the report prints HC3’s p beside each verdict it gives, as the engine and Robustness have it', async () => {
  const file = path.join(dir, 'small.ctrs');
  await seed(file, SMALL);
  await open(file);
  await expect(page.locator('.top-title')).toHaveText('Model', { timeout: 60_000 });
  await addByKeyboard('z');
  await estimate();
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  await page.getByRole('button', { name: /Next: Robustness/ }).click({ timeout: 60_000 });
  await expect(page.locator('.rob-summary')).toHaveText('Holds in 2 of 4 alternatives: same sign, not significant at 5%', { timeout: 120_000 });
  const beside = await page.locator('.rob-table tbody tr').evaluateAll((rows: { cells: Iterable<{ textContent: string }> }[]) => rows.map((row) => [...row.cells].map((c) => c.textContent)));
  await page.getByRole('button', { name: 'Next: Report' }).click();
  const robustness = page.locator('.rep-sec').filter({ has: page.getByRole('heading', { name: 'Robustness' }) });
  await expect(robustness).toContainText('Holds in 2 of 4 alternatives: same sign, not significant at 5%', { timeout: 60_000 });
  const rows = await robustness.locator('tbody tr').evaluateAll((all: { cells: Iterable<{ textContent: string }> }[]) => all.map((row) => [...row.cells].map((c) => c.textContent)));
  // SE type, its p, HC3's p and the verdict; statsmodels gives the same p values for these rows (OLS, use_t).
  const printed = rows.map((row) => [row[1], row[4], row[7], row[9]]);
  expect(printed).toEqual([
    ['HC1', '0.044', '0.076', ''],
    ...rows.slice(1).map((row) => ({ HC1: ['HC1', '0.010', '0.059', 'Holds'], classical: ['classical', '0.004', '', 'Doesn’t hold'], HC0: ['HC0', '0.036', '', 'Doesn’t hold'], HC2: ['HC2', '0.053', '', 'Holds'] })[row[1] ?? '']),
  ]);
  expect(rows.slice(1).map((row) => row[1] ?? '').sort()).toEqual(['HC0', 'HC1', 'HC2', 'classical']);
  // Robustness has HC3's p in the column before n.
  expect(rows.map((row, i) => row[7] === '' || row[7] === beside[i]?.[8])).toEqual(rows.map(() => true));
  for (const [w, h] of [[1024, 700], [1280, 800]] as const) {
    await size(w, h);
    await robustness.scrollIntoViewIfNeeded();
    expect(await robustness.locator('.rep-table').evaluate((box: { scrollWidth: number; clientWidth: number }) => box.scrollWidth - box.clientWidth)).toBeLessThanOrEqual(0);
    await page.screenshot({ path: path.join(shots, `report-small-${String(w)}.png`) });
  }
  await closeProject();
  await expect(page.locator('.top-title')).toHaveCount(0, { timeout: 30_000 });
});

test('with values in the hundreds of billions no number is cut and nothing scrolls sideways, in the expanded report and in the exported file at any width', async () => {
  const file = path.join(dir, 'huge.ctrs');
  await seed(file, HUGE);
  await open(file);
  await expect(page.locator('.top-title')).toHaveText('Model', { timeout: 60_000 });
  await addByKeyboard('z');
  await estimate();
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  await page.getByRole('button', { name: /Next: Robustness/ }).click({ timeout: 60_000 });
  await expect(page.locator('.rob-summary')).toContainText('Holds in', { timeout: 120_000 });
  await page.getByRole('button', { name: 'Next: Report' }).click();
  await page.locator('.rep-card').getByRole('button', { name: /^Expand/ }).click({ timeout: 60_000 });
  const expanded = page.locator('.xcard-body');
  await expect(expanded).toBeVisible();
  for (const [w, h] of [[1512, 945], [1280, 800], [1024, 700]] as const) {
    await size(w, h);
    const wider = await expanded.evaluate((body: Sized & { querySelectorAll: (selector: string) => Iterable<Sized> }) =>
      [body, ...body.querySelectorAll('.rep-table, .res-scroll')].map((box) => box.scrollWidth - box.clientWidth).filter((by) => by > 0));
    expect.soft(wider, `at ${String(w)}`).toEqual([]);
    await page.screenshot({ path: path.join(shots, `report-huge-expanded-${String(w)}.png`) });
  }
  await expect(expanded.locator('tbody th[scope="row"]').first()).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(expanded).toHaveCount(0);

  const html = path.join(dir, 'huge.html');
  await support.saveTo(ceteris, html);
  await page.getByRole('button', { name: 'Export HTML' }).click();
  await expect.poll(() => readFile(html, 'utf8').catch(() => '')).toContain('</html>');
  for (const drawing of ['display', 'full'] as const) expect.soft(await cutIn(drawing, html, WIDTHS), drawing).toEqual([]);
  await closeProject();
  await expect(page.locator('.top-title')).toHaveCount(0, { timeout: 30_000 });
});

test('two runs, compare with Test the difference, lock, the report and its HTML export', async () => {
  const file = path.join(dir, 'wage1.ctrs');
  await seed(file);
  await open(file);
  await expect(page.locator('.top-title')).toHaveText('Model', { timeout: 60_000 });
  await size(1512, 945);

  for (const name of ['exper', 'expersq']) await addByKeyboard(name);
  await estimate();
  await expect(page.getByRole('region', { name: 'History' })).toHaveCount(0);
  for (const name of ['tenure', LONG]) await addByKeyboard(name);
  await estimate();
  const history = page.getByRole('region', { name: 'History' });
  await expect(history).toContainText(`+ tenure, ${LONG}`);
  await expect(history).toContainText('not looked at');
  await shoot('history');

  // A tick box answers in 24 px, not only in the 13 it is drawn in.
  const tick = history.getByRole('checkbox', { name: 'Compare Run 1' });
  await support.pressNear(page, tick);
  await expect(tick).toBeChecked();
  await history.getByRole('checkbox', { name: 'Compare Run 2' }).check();
  await history.getByRole('button', { name: 'Compare' }).click();
  const compare = page.locator('.cmp-card');
  await expect(compare.locator('.res-compare')).toBeVisible({ timeout: 60_000 });
  // Rule 5: neither run is looked at, so the educ row shows standard errors only and no R-squared anywhere.
  await expect(compare.locator('tfoot tr').nth(1)).toHaveText(/^R-squared\s*$/);
  await compare.getByRole('button', { name: 'Test the difference', exact: true }).click();
  await compare.getByRole('button', { name: "Test Run 2's extra terms" }).click();
  await expect(compare.locator('.tl-item')).toContainText(`Test the difference: do tenure and ${LONG} matter together?`, { timeout: 60_000 });
  const clip = await (support.intrusive ? copyThroughClipboard() : copyCaptured());
  expect(clip.html).toContain('<table');
  expect(clip.text.split('\n')[0]).toMatch(/^Term\tRun 1/);
  await shoot('compare');

  // Locked through Check's own button, with the cards it leaves open; Robustness then fills in its standard rows.
  await page.getByRole('button', { name: /Next: Check/ }).click();
  await expect(page.locator('.top-title')).toHaveText('Check');
  await page.getByRole('button', { name: 'Lock and see result' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'Lock anyway' }).click();
  await expect(page.locator('.top-title')).toHaveText('Result', { timeout: 60_000 });
  await page.getByRole('button', { name: /Next: Robustness/ }).click();
  await expect(page.locator('.rob-summary')).toContainText(/^Holds in \d of 5 alternatives/, { timeout: 120_000 });
  await page.getByRole('button', { name: 'Next: Report' }).click();
  await expect(page.locator('.top-title')).toHaveText('Report');
  const models = page.locator('.rep-models');
  await expect(models.getByRole('table').first()).toContainText('Not looked at', { timeout: 60_000 });
  await expect(page.getByText('Pre-specified', { exact: true })).toBeVisible();
  await expect(models).toContainText('difference from lwage on educ, exper, expersq');
  // The long name wraps in its own column; no word in the other columns breaks across lines.
  // A page script, as the e2e config has no DOM types: each word outside those two columns sits on one line.
  const broken = await page.evaluate<string[]>(`[...document.querySelectorAll('.rep-models-table tbody td:not(:nth-child(2)):not(:nth-child(4))')].flatMap((cell) => {
    const words = [];
    const walk = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    for (let node = walk.nextNode(); node; node = walk.nextNode()) {
      for (const match of node.textContent.matchAll(/\\S+/g)) {
        const range = document.createRange();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        if (new Set([...range.getClientRects()].map((r) => Math.round(r.top))).size > 1) words.push(match[0]);
      }
    }
    return words;
  })`);
  expect(broken).toEqual([]);
  expect(await page.evaluate<boolean>(`(() => { const s = document.querySelector('.rep-models'); return s.scrollWidth <= s.clientWidth; })()`)).toBe(true);
  await expect(page.getByText(/The label covers this project only/)).toBeVisible();
  const cards = page.locator('.rep-sec').filter({ has: page.getByRole('heading', { name: 'Assumptions open at lock' }) });
  await expect(cards).toContainText('MLR.2 Random sampling');
  const robustness = page.locator('.rep-sec').filter({ has: page.getByRole('heading', { name: 'Robustness' }) });
  await expect(robustness).toContainText(/Holds in \d of 5 alternatives: same sign, significant at 5%/);
  for (const row of ['SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3']) await expect(robustness.getByRole('row', { name: new RegExp(`^${row}`) })).toBeVisible();
  await shoot('report');
  const group = models.locator('.rep-block').first();
  await expect(group.getByRole('radio', { name: 'Standard errors' })).toBeChecked();
  await group.getByRole('radio', { name: 'p values' }).click();
  await expect(group.getByText('p values in parentheses')).toBeVisible();

  // The exported file holds the locked run's estimate and nothing of the run not looked at (criterion 7).
  const html = path.join(dir, 'report.html');
  await support.saveTo(ceteris, html);
  await page.getByRole('button', { name: 'Export HTML' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Saved to' })).toBeVisible();
  const exported = await readFile(html, 'utf8');
  expect(exported).toMatch(/^<!DOCTYPE html>/);
  expect(exported).toContain('Full precision');
  expect(exported).toContain('p values in parentheses');
  for (const drawing of ['display', 'full'] as const) expect.soft(await cutIn(drawing, html, WIDTHS), drawing).toEqual([]);
  expect.soft(await touching(html)).toEqual([]);

  await closeProject();
  await expect(page.locator('.top-title')).toHaveCount(0, { timeout: 30_000 });
  const opened = await invoke('project:open', { path: file, groupId: null, versions });
  const [first, second] = opened.project.runs;
  if (!first || !second) throw new Error('The project lost its runs.');
  await invoke('project:close', { projectId: opened.project.id, file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  expect(exported).toContain(await educOf(file, second.id));
  expect(exported).not.toContain(await educOf(file, first.id));

  await open(file);
  await expect(page.locator('.top-title')).toHaveText('Report', { timeout: 60_000 });
  const combined = path.join(dir, 'project.html');
  await support.saveTo(ceteris, combined);
  await page.getByRole('button', { name: 'Returns to education: project menu' }).click();
  await page.getByRole('menuitem', { name: 'Export' }).click();
  await expect(page.getByRole('menuitem', { name: /^Report for this estimand/ })).toBeVisible();
  await page.screenshot({ path: path.join(shots, 'report-export-menu-1512.png') });
  await page.getByRole('menuitem', { name: /^Combined project report/ }).click();
  await expect.poll(() => readFile(combined, 'utf8').catch(() => ''), { timeout: 60_000 }).toContain(question);
  const project = await readFile(combined, 'utf8');
  expect(project).toContain('1 estimand: 1 planned, 0 exploratory');
  expect(project).not.toContain(await educOf(file, first.id));

  const zip = path.join(dir, 'replication.zip');
  await support.saveTo(ceteris, zip);
  await fileMenu('Export', 'Replication Package…');
  await expect.poll(() => readFile(zip).then(() => true, () => false), { timeout: 60_000 }).toBe(true);
  const entries = unzipSync(await readFile(zip));
  const wage1 = await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const hash = createHash('sha256').update(wage1).digest('hex');
  expect(Object.keys(entries).sort()).toEqual(['README.txt', 'analysis.do', 'analysis.py', 'ctrs_func.py', `data/${hash}/wage1.csv`, 'log.jsonl', 'report.html', 'versions.json']);
  expect(entries[`data/${hash}/wage1.csv`]).toEqual(new Uint8Array(wage1));
  const report = new TextDecoder().decode(entries['report.html']);
  expect(report).toContain(question);
  expect(report).toContain(await educOf(file, second.id));
  expect(report).not.toContain(await educOf(file, first.id));
  expect(new TextDecoder().decode(entries['analysis.py'])).toContain('statsmodels');
  expect(new TextDecoder().decode(entries['log.jsonl'])).toContain('"type":"look"');
});
