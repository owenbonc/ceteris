// A whole project driven through the real UI, with every request the app makes recorded (criteria 16, 17, 19 and 25):
// WAGE1 from the start screen through every step to the Report, saved, closed and reopened with every run intact, its
// analysis.py rerun outside the app; and the network log of all of it, whose only request leaving the app is the update
// check, carrying nothing of the project.
import type { Project } from '@ceteris/contracts';
import type { EstimateResult, RunResults, TestResult } from '@ceteris/contracts/engine';
import { expect, test, type ElectronApplication, type Page, type Request } from '@playwright/test';
import { unzipSync } from 'fflate';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { builtFrom, datasetColumns } from '@ceteris/project';
import { APART, python, unzipTo } from '../main/projects/rerun.test-util';
import { formatFull, formatP, formatR2, formatStat, formatValue } from '../renderer/src/ui/format';
import { launch, openFile, pickVariable, saveTo, viewAll } from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
let server: Server;
let feed: string;
// What reached the stub release feed, as it arrived on the wire.
const arrived: { url: string; headers: string; body: string }[] = [];
// What Playwright saw the page and its engine worker ask for after launch(), which can miss the engine's first files.
const requested: string[] = [];
const errors: string[] = [];
// The page's text, attributes and accessibility tree on each screen before the lock, checked once the hidden numbers are known.
const beforeLock: { where: string; seen: string }[] = [];
let afterLock = '';
let file: string;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-whole-'));
  server = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      arrived.push({ url: request.url ?? '', headers: JSON.stringify(request.headers), body });
      // The same version: no notice, so the run's screens are what the user sees without one.
      const latest = { tag_name: 'v0.1.0', html_url: 'https://github.com/owenbonc/ceteris/releases/tag/v0.1.0', draft: false, prerelease: false };
      response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(latest));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  feed = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}/repos/owenbonc/ceteris/releases/latest`;
  ({ ceteris, page } = await launch(path.join(dir, 'user-data'), { CETERIS_UPDATE_FEED: feed, CETERIS_REQUEST_LOG: path.join(dir, 'requests.log') }));
  page.on('request', (request: Request) => requested.push(request.url()));
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewportSize({ width: 1512, height: 945 });
});

test.afterAll(async () => {
  await ceteris.close();
  await new Promise((resolve) => server.close(resolve));
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
});

const heading = (name: string) => page.getByRole('heading', { level: 1, name, exact: true });
const button = (name: string | RegExp) => page.getByRole('button', typeof name === 'string' ? { name, exact: true } : { name });
const step = (name: string) => page.locator('.steps').getByRole('button', { name, exact: true });
const tray = () => page.getByRole('group', { name: 'Variables not in the equation' });
const addByKeyboard = async (name: string | RegExp) => {
  await tray()
    .getByRole('button', { name: typeof name === 'string' ? `${name}. Enter adds it to the equation` : name })
    .focus();
  await page.keyboard.press('Enter');
};
const estimate = async () => {
  await button('Estimate').click();
  await expect(button(/Next: Check/)).toBeVisible({ timeout: 60_000 });
};
const fileMenu = (...labels: string[]) =>
  ceteris.evaluate(({ Menu }, names) => {
    let items = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items ?? [];
    let item: (typeof items)[number] | undefined;
    for (const label of names) {
      item = items.find((m) => m.label === label);
      items = item?.submenu?.items ?? [];
    }
    if (!item?.enabled) throw new Error(`File › ${names.join(' › ')} isn't there or isn't enabled.`);
    (item.click as () => void)();
  }, labels);
const look = async (where: string) => {
  beforeLock.push({ where, seen: `${await page.content()}\n${await page.locator('body').ariaSnapshot()}` });
};

// Words that describe a result rather than measure it.
const words = new Set(['estimator', 'reading', 'hypothesis', 'terms']);

/** Every value results.json holds, the script gives: numbers to a relative 1e-8, everything else exactly. */
function same(rerun: unknown, saved: unknown, where: string): void {
  if (typeof saved === 'number' && !Number.isInteger(saved)) {
    expect(Math.abs((rerun as number) - saved), where).toBeLessThanOrEqual(1e-8 * Math.abs(saved));
  } else if (saved && typeof saved === 'object') {
    for (const [key, value] of Object.entries(saved)) if (!words.has(key)) same((rerun as Record<string, unknown>)[key], value, `${where}.${key}`);
  } else {
    expect(rerun, where).toEqual(saved);
  }
}

const saved = async () => {
  const entries = unzipSync(await readFile(file));
  const text = (name: string) => new TextDecoder().decode(entries[name]);
  return { entries, project: JSON.parse(text('recipe.json')) as Project, results: JSON.parse(text('results.json')) as Record<string, RunResults> };
};

test('WAGE1 from the start screen to the Report, saved, reopened with every run, and rerun outside the app', async () => {
  test.setTimeout(600_000);
  await page.getByRole('button', { name: 'WAGE1', exact: true }).click();
  await expect(page.getByRole('region', { name: 'Rows of WAGE1 as loaded' })).toBeVisible({ timeout: 60_000 });
  await button('Next: Clean').click();
  await page.getByRole('button', { name: 'Add a block' }).click();
  await page.getByRole('menuitem', { name: /^Filter/ }).click();
  await page.getByRole('combobox', { name: 'Column', exact: true }).click();
  await page.getByRole('option', { name: 'numdep', exact: true }).click();
  await page.getByRole('combobox', { name: 'Comparison' }).click();
  await page.getByRole('option', { name: '<', exact: true }).click();
  await page.getByRole('textbox', { name: 'Value' }).fill('5');
  await button('Add block').click();
  await expect(page.locator('.cl-flow')).toContainText('numdep < 5 · drops 9');
  await button('Next: Summary').click();
  await expect(page.getByRole('img', { name: /^Histogram of/ })).toBeVisible({ timeout: 60_000 });

  await button('Next: Estimand').click();
  await page.getByRole('textbox', { name: 'Question' }).fill('What is the return to a year of education?');
  await button('Outcome: choose a variable').click();
  await pickVariable(page, 'lwage');
  await button('Variable of interest: choose a variable').click();
  await pickVariable(page, 'educ');
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await button('No others').click();
  await button('Next: Model').click();
  await expect(heading('Model')).toBeVisible({ timeout: 60_000 });

  for (const name of ['exper', 'expersq', 'tenure', 'tenursq']) await addByKeyboard(name);
  await estimate();
  await button('Build a new variable').click();
  const builder = page.getByRole('dialog', { name: 'New variable' });
  await builder.getByRole('tab', { name: 'Dummies' }).click();
  await builder.getByRole('button', { name: 'Choose a column' }).click();
  await pickVariable(page, 'female');
  await builder.getByRole('button', { name: 'Add a column' }).click();
  await pickVariable(page, 'married');
  await expect(builder.getByText('Base group: female = 0, married = 0')).toBeVisible({ timeout: 30_000 });
  for (const [group, name] of [
    ['female = 0, married = 1', 'marrmale'],
    ['female = 1, married = 1', 'marrfem'],
    ['female = 1, married = 0', 'singfem'],
  ] as const) {
    await builder.getByRole('textbox', { name: `Name of the dummy for ${group}` }).fill(name);
  }
  await builder.getByRole('button', { name: 'Add to tray' }).click();
  await expect(builder).toHaveCount(0);
  await addByKeyboard(/, 3 dummies\. Enter adds it to the equation$/);
  await estimate();
  for (const name of ['marrmale', 'marrfem', 'singfem']) await expect(page.locator('.res-table').getByRole('row', { name: new RegExp(`^${name} `) })).toBeVisible();
  await page.getByRole('button', { name: /Do several terms matter together/ }).click();
  const tester = page.getByRole('dialog', { name: 'New test' });
  await tester.getByRole('button', { name: 'tenure', exact: true }).click();
  await tester.getByRole('button', { name: 'tenursq', exact: true }).click();
  await tester.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.tl-item')).toContainText('Do tenure and tenursq matter together?', { timeout: 60_000 });
  // Run 3 is run 2 under classical SEs; back to HC1 reopens run 2.
  const seChip = page.getByRole('button', { name: /^Standard error type/ });
  for (const [se, shown] of [['Classical', 'classical'], ['HC1', 'HC1']] as const) {
    await seChip.click();
    await page.getByRole('menuitemradio', { name: new RegExp(`^${se}`) }).click();
    await expect(seChip).toHaveAccessibleName(`Standard error type: ${shown}. Change it`, { timeout: 60_000 });
  }
  const history = page.getByRole('region', { name: 'History' });
  await history.getByRole('checkbox', { name: 'Compare Run 1' }).check();
  await history.getByRole('checkbox', { name: 'Compare Run 2' }).check();
  await history.getByRole('button', { name: 'Compare' }).click();
  const compare = page.locator('.cmp-card');
  await compare.getByRole('button', { name: 'Test the difference', exact: true }).click({ timeout: 60_000 });
  await compare.getByRole('button', { name: "Test Run 2's extra terms" }).click();
  await expect(compare.locator('.tl-item')).toContainText('Test the difference', { timeout: 60_000 });
  await look('Model with History and its comparison');

  await button(/Next: Check/).click();
  await expect(heading('Check')).toBeVisible();
  await expect(page.locator('.check-needs h4')).toHaveText(/attention$/, { timeout: 60_000 });
  await look('Check as it opens');
  await viewAll(page);
  await expect(page.getByRole('button', { name: /MLR\.6 Normality/ }).getByRole('img').first()).not.toHaveAccessibleName('Not checked', { timeout: 60_000 });
  await look('Check');
  await button('Lock and see result').click();
  const dialog = page.getByRole('alertdialog');
  await expect(dialog).toContainText('First lock in this estimand');
  await look('the lock dialog');
  await dialog.getByRole('button', { name: /^Lock/ }).click();
  await expect(heading('Result')).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.result-row')).toContainText('educ', { timeout: 60_000 });
  afterLock = `${await page.content()}\n${await page.locator('body').ariaSnapshot()}`;
  await page.getByRole('button', { name: /^Is a coefficient different from a value/ }).click();
  await tester.getByRole('combobox', { name: 'Coefficient' }).click();
  await page.getByRole('option', { name: 'educ', exact: true }).click();
  await tester.getByRole('textbox', { name: 'Value' }).fill('0.1');
  await tester.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.tl-item')).toContainText('One-sided p', { timeout: 60_000 });

  await button(/Next: Robustness/).click();
  await expect(heading('Robustness')).toBeVisible();
  await expect(page.locator('.rob-summary')).toContainText(/^Holds in \d of 5 alternatives/, { timeout: 120_000 });
  await button('Add row').click();
  await page.getByRole('menuitem', { name: /^A run from History/ }).click();
  await page.getByRole('menuitem', { name: /^Run 1/ }).click();
  await expect(page.getByRole('row', { name: /^Without (marrmale|marrfem|singfem), (marrmale|marrfem|singfem), (marrmale|marrfem|singfem) / })).toBeVisible({ timeout: 60_000 });
  await button('Next: Report').click();
  await expect(heading('Report')).toBeVisible();
  await expect(page.getByText('Pre-specified', { exact: true })).toBeVisible({ timeout: 60_000 });

  file = path.join(dir, 'returns.ctrs');
  await saveTo(ceteris, file);
  await fileMenu('Save');
  await expect.poll(() => readFile(file).then(() => true, () => false), { timeout: 60_000 }).toBe(true);
  const zip = path.join(dir, 'replication.zip');
  await saveTo(ceteris, zip);
  await fileMenu('Export', 'Replication Package…');
  await expect.poll(() => readFile(zip).then(() => true, () => false), { timeout: 60_000 }).toBe(true);
  const { project, results } = await saved();
  const hash = project.datasets[0]?.meta.hash ?? '';
  const entries = unzipSync(await readFile(zip));
  expect(Object.keys(entries).sort()).toEqual(['README.txt', 'analysis.do', 'analysis.py', 'ctrs_func.py', `data/${hash}/wage1.csv`, 'log.jsonl', 'report.html', 'versions.json']);
  expect(project.runs.length).toBeGreaterThanOrEqual(2);
  // The do-file loads the data where the package holds it, and each run is in it with its command.
  const doFile = new TextDecoder().decode(entries['analysis.do']);
  expect(new TextDecoder().decode(unzipSync(await readFile(file))['analysis.do'])).toBe(doFile);
  expect(doFile).toContain(`"data/" + "${hash}" + "/" + "wage1.csv"`);
  expect(doFile.match(/^\* Run \d+: .*$/gm)).toHaveLength(project.runs.length);
  expect(doFile.match(/^regress lwage .*vce\(robust\)$/gm)?.length).toBeGreaterThanOrEqual(1);
  expect(doFile).not.toContain('isn\'t in the do-file');
  expect(new TextDecoder().decode(entries['README.txt'])).toContain('do analysis.do');
  expect(project.runs.flatMap((r) => r.tests.map((t) => t.kind))).toEqual(expect.arrayContaining(['reset', 'breuschPagan', 'white', 'jarqueBera', 'joint', 'linear', 'nested']));
  expect(Object.keys(results).sort()).toEqual(project.runs.map((r) => r.id).sort());

  await fileMenu('Close Project');
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible({ timeout: 30_000 });
  await openFile(ceteris, file);
  await expect(heading('Report')).toBeVisible({ timeout: 60_000 });
  await step('Model').click();
  await expect(heading('Model')).toBeVisible();
  for (const [i] of project.runs.entries()) await expect(history.getByRole('checkbox', { name: `Compare Run ${String(i + 1)}` })).toBeVisible({ timeout: 60_000 });
  await step('Result').click();
  await expect(page.locator('.result-row')).toContainText('educ', { timeout: 60_000 });

  // Rule 5: before the lock no run's hidden numbers were on Model, History, Check or the dialog, in text, attributes or
  // accessible names, in either format the UI prints them; after it Result shows the locked run's.
  const dataset = project.datasets[0];
  const locked = project.runs.find((r) => r.id === project.threads[0]?.lockedRunId);
  if (!dataset || !locked?.lookedAt) throw new Error('The saved project has no dataset or no locked run.');
  const lockedAt = locked.lookedAt;
  const unrevealed = project.runs.filter((r) => r.createdAt < lockedAt);
  expect(unrevealed.map((r) => r.spec.se)).toEqual(['HC1', 'HC1', 'classical']);
  expect(locked.spec.se).toBe('HC1');
  const hiddenTerms = builtFrom('educ', dataset.terms, datasetColumns(dataset, dataset.clean));
  // Each kind in its own display format (section 10) and the expanded view's.
  const shownAs = (format: (x: number) => string) => (x: number) => [format(Math.abs(x)), formatFull(Math.abs(x))];
  const value = shownAs(formatValue);
  const stat = shownAs(formatStat);
  const p = (x: number) => [formatP(x), formatFull(x)].filter((shown) => shown !== '< 0.001');
  const hidden = unrevealed.flatMap((run) => {
    const result = results[run.id]?.result;
    if (!result) throw new Error(`results.json has no result for ${run.id}.`);
    const { f } = result;
    if (!('stat' in f)) throw new Error(`${run.id} has no overall F.`);
    const beside = [f.classical, f.hc3].flatMap((t) => (t && 'statistic' in t ? [t] : []));
    const coefs = result.coefs.filter((c) => hiddenTerms.has(c.term));
    expect(coefs.map((c) => c.term)).toContain('educ');
    const columns = coefs.flatMap((c) => [c, ...(c.hc3 ? [c.hc3] : [])]).flatMap((c) => ('unavailable' in c ? [] : [c]));
    const numbers = [
      ...[...coefs.map((c) => c.estimate), ...columns.flatMap((c) => c.ci)].flatMap(value),
      ...columns.map((c) => c.t).flatMap(stat),
      ...columns.map((c) => c.p).flatMap(p),
      ...[result.r2, result.adjR2].filter((x) => x !== undefined).flatMap(shownAs(formatR2)),
      ...[f.stat, ...beside.map((t) => t.statistic)].flatMap(stat),
      ...[f.p, ...beside.map((t) => t.p)].flatMap(p),
    ];
    return numbers.map((shown) => ({ shown, run: run.id }));
  });
  for (const { where, seen } of beforeLock) for (const { shown, run } of hidden) expect(seen, `${run}'s ${shown} on ${where}`).not.toContain(shown);
  const educ = results[locked.id]?.result.coefs.find((c) => c.term === 'educ');
  expect(afterLock).toContain(formatValue(educ?.estimate ?? Number.NaN));

  const unzipped = path.join(dir, 'unzipped');
  await unzipTo(file, unzipped);
  // -W error fails on the script's own library-version warning.
  python([...APART, '-W', 'error', '-c', "import json, runpy\nwith open('../rerun.json', 'w') as out: json.dump(runpy.run_path('analysis.py')['results'], out)"], { cwd: unzipped });
  const rerun = JSON.parse(await readFile(path.join(dir, 'rerun.json'), 'utf8')) as Record<string, { result: EstimateResult; tests: TestResult[] }>;
  expect(Object.keys(rerun).sort()).toEqual(Object.keys(results).sort());
  for (const run of project.runs) {
    same(rerun[run.id]?.result, results[run.id]?.result, run.id);
    for (const [i, request] of run.tests.entries()) {
      const recorded = results[run.id]?.tests.find((t) => JSON.stringify(t.request) === JSON.stringify(request));
      same(rerun[run.id]?.tests[i], recorded?.result, `${run.id} ${request.kind}`);
    }
  }
  expect(errors).toEqual([]);
});

test('the network log of that whole project: every request stays in the app but the one update check, which carries nothing of it', async () => {
  const { project, results } = await saved();
  expect(requested.filter((url) => !url.startsWith('app://ceteris/'))).toEqual([]);
  const log = (await readFile(path.join(dir, 'requests.log'), 'utf8')).split('\n').filter(Boolean);
  expect(log).toContain('app://ceteris/pyodide/pyodide.asm.wasm');
  expect(log.filter((line) => !/^(main |answered |app:\/\/ceteris\/)/.test(line))).toEqual([]);
  expect(log.filter((line) => line.startsWith('main ')).map((line) => (JSON.parse(line.slice(5)) as { url: string }).url)).toEqual([feed]);
  expect(arrived).toHaveLength(1);
  expect(arrived[0]?.body).toBe('');

  const dataset = project.datasets[0]?.meta;
  const thread = project.threads[0];
  const educ = Object.values(results)[0]?.result.coefs.find((c) => c.term === 'educ');
  const forbidden = [
    'wage1',
    project.name,
    project.id,
    dataset?.hash ?? '',
    ...(dataset?.columns.map((c) => c.name) ?? []),
    thread?.id ?? '',
    thread?.estimand.text ?? '',
    'person',
    ...project.runs.map((r) => r.id),
    // WAGE1's first row: lwage 1.131402; and a result.
    '1.131402',
    String(educ?.estimate),
    dir,
    path.basename(dir),
  ].filter((value) => value.length > 0);
  const sent = JSON.stringify(arrived).toLowerCase();
  for (const value of forbidden) expect(sent, value).not.toContain(value.toLowerCase());

  // The page's fetch to another origin fails, and the session never saw it: the content security policy stopped it first.
  const outcome = await page.evaluate((target) => fetch(target).then(() => 'answered', () => 'failed'), feed);
  const sessionSaw = async () => (await readFile(path.join(dir, 'requests.log'), 'utf8')).split('\n').filter((line) => line.startsWith(feed));
  expect({ outcome, sessionSaw: await sessionSaw() }).toEqual({ outcome: 'failed', sessionSaw: [] });
  // Main's own session fetch to it is refused by the request filter alone.
  const filtered = await ceteris.evaluate(({ session }, target) => session.defaultSession.fetch(target).then(() => 'answered', (error: unknown) => String(error)), feed);
  expect(filtered).toContain('ERR_BLOCKED_BY_CLIENT');
  expect(await sessionSaw()).toEqual([feed]);
  expect(arrived).toHaveLength(1);
});
