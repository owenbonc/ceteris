import type { AskLine, Channel, ChannelInput, LogEntry, Project } from '@ceteris/contracts';
import type { RunResults } from '@ceteris/contracts/engine';
import { addDataset, createProject, newEstimand, recordRun } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { unzipSync } from 'fflate';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

async function launch(userData = path.join(dir, 'user-data')) {
  ({ ceteris, page } = await support.launch(userData));
}

const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);
const saveTo = (file: string) => support.saveTo(ceteris, file);

const csv = new TextEncoder().encode('wage,educ,exper\n3.10,11,2\n3.24,12,22\n3.00,11,2\n6.00,8,44\n');
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const decode = (bytes: Uint8Array | undefined) => new TextDecoder().decode(bytes);
const hash = createHash('sha256').update(csv).digest('hex');
const at = (minute: number) => `2026-12-12T14:${String(minute).padStart(2, '0')}:00.000Z`;

function story() {
  const meta = { name: 'synthetic.csv', format: 'csv' as const, rows: 4, hash, columns: [] };
  const added = addDataset(createProject({ id: 'e2e', name: 'Synthetic wages', track: 'data-first', now: at(0) }), {
    dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null },
    now: at(1),
  });
  const created = newEstimand(added.project, { threadId: 't1', text: 'Does schooling raise wages?', dataset: hash, now: at(2) });
  const run = { id: 'A', threadId: 't1', createdAt: at(3), spec: { outcome: 'wage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
  const recorded = recordRun(created.project, { run, clean: [], terms: [], n: 4, now: at(3) });
  return { project: recorded.project, entries: [...added.entries, ...created.entries, ...recorded.entries] };
}

const results: RunResults = {
  result: {
    estimator: 'ols',
    n: 4,
    df: 2,
    rowsLost: {},
    coefs: [{ term: 'educ', estimate: 0.5, se: 0.1, classicalSe: 0.1, t: 5, p: 0.04, ci: [0.07, 0.93], ownSignificant: true, conclusion: { significant: true, borderline: false } }],
    binary: [],
    r2: 0.9,
    adjR2: 0.85,
    f: { stat: 25, p: 0.04, df: [1, 2], robust: true },
    seType: 'HC1',
    mde: { value: 0.28, se: 0.0074, unit: 'level' },
  },
  tests: [],
};

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-projects-'));
  await launch();
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a project saves to a .ctrs with its data and the running libraries’ versions, and reopens whole', async () => {
  const { project, entries } = story();
  await invoke('project:create', { project: createProject({ id: 'e2e', name: project.name, track: 'data-first', now: at(0) }), groupId: null });
  await invoke('project:addData', { projectId: 'e2e', hash, name: 'synthetic.csv', bytes: csv });
  await invoke('project:appendLog', { projectId: 'e2e', entries });
  await invoke('project:recordResults', { projectId: 'e2e', runId: 'A', results });
  await invoke('project:write', { project });

  const file = path.join(dir, 'synthetic.ctrs');
  await saveTo(file);
  expect(await invoke('project:save', { projectId: 'e2e', as: false, analysis: { python: 'import statsmodels\n', stata: '' }, versions })).toEqual({ path: file, projectId: 'e2e' });
  const files = unzipSync(await readFile(file));
  expect(files[`data/${hash}/synthetic.csv`]).toEqual(csv);
  expect(JSON.parse(decode(files['versions.json']))).toEqual({ app: '0.1.0', ...versions });
  expect(JSON.parse(decode(files['results.json']))).toEqual({ A: results });

  await invoke('project:close', { projectId: 'e2e', file: { analysis: { python: '', stata: '' }, versions }, place: null });
  expect(await invoke('project:recoverable')).toEqual([]);
  expect(await invoke('project:open', { path: file, groupId: null, versions })).toEqual({ project, path: file, log: entries, warnings: [], place: null });
  expect(await invoke('project:recent')).toMatchObject([{ id: 'e2e', path: file, name: 'Synthetic wages' }]);
});

test('after the app is killed, the working copy is offered and restores with every entry it had', async () => {
  const look: LogEntry = { type: 'look', at: at(9), runId: 'A', threadId: 't1' };
  await invoke('project:appendLog', { projectId: 'e2e', entries: [look] });
  ceteris.process().kill('SIGKILL');
  await launch();

  expect(await invoke('project:recoverable')).toMatchObject([{ projectId: 'e2e', name: 'Synthetic wages' }]);
  const restored = await invoke('project:restore', { projectId: 'e2e' });
  expect(restored.log.at(-1)).toEqual(look);
  expect(restored.project).toEqual(story().project);
  expect(restored.path).toBe(path.join(dir, 'synthetic.ctrs'));
});

test('quitting closes the open project: its file gets the session’s log and the engine’s versions, and no restore is offered', async () => {
  const file = path.join(dir, 'synthetic.ctrs');
  await invoke('project:close', { projectId: 'e2e', file: { analysis: { python: '', stata: '' }, versions }, place: null });
  // Opened as a double-click opens it; main takes the session's entries once it is open.
  await support.openFile(ceteris, file);
  const look: LogEntry = { type: 'look', at: at(10), runId: 'A', threadId: 't1' };
  const appended = () => invoke('project:appendLog', { projectId: 'e2e', entries: [look] }).then(() => true, () => false);
  await expect.poll(appended, { timeout: 60_000 }).toBe(true);

  await ceteris.close();
  const files = unzipSync(await readFile(file));
  expect(decode(files['log.jsonl']).trimEnd().split('\n').map((line) => JSON.parse(line) as unknown).at(-1)).toEqual(look);
  expect(JSON.parse(decode(files['versions.json']))).toMatchObject({ app: '0.1.0', pyodide: '314.0.8', pandas: '3.0.2', statsmodels: '0.14.6' });

  await launch();
  expect(await invoke('project:recoverable')).toEqual([]);
  expect((await invoke('project:open', { path: file, groupId: null, versions })).warnings).toEqual([]);
});

test('a double-clicked .ctrs opens in the one running app, and a file that isn’t a project opens nothing and says so', async () => {
  const file = path.join(dir, 'synthetic.ctrs');
  const userData = path.join(dir, 'user-data');
  await invoke('project:close', { projectId: 'e2e', file: { analysis: { python: '', stata: '' }, versions }, place: null });
  await ceteris.close();
  const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
  const opened = () => sidebar().locator('.sess[aria-expanded]');
  const startScreen = () => page.getByRole('heading', { name: 'What do you want to find out?' });
  /** A second launch, as Windows and Linux start one for a double-click: it hands its file to this app and quits. */
  const launchAgain = async (target: string) => {
    const second = spawn(support.packaged, ['--test-hooks', target], { env: { ...process.env, CETERIS_USER_DATA: userData, CETERIS_INACTIVE: '1' }, stdio: 'ignore' });
    expect(await once(second, 'exit')).toEqual([0, null]);
  };

  // Windows and Linux pass the file as the launch's argument.
  ({ ceteris, page } = await support.launch(userData, {}, [file]));
  await expect(opened()).toContainText('Synthetic wages', { timeout: 60_000 });
  await launchAgain(path.join(dir, 'missing.ctrs'));
  await expect(page.getByText('Ceteris couldn’t open “missing.ctrs”: it doesn’t exist.')).toBeVisible();
  await expect(opened()).toContainText('Synthetic wages');

  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    (close?.click as () => void)();
  });
  await expect(startScreen()).toBeVisible({ timeout: 30_000 });
  // macOS sends open-file to the running app.
  await mkdir(path.join(dir, 'folder.ctrs'));
  await support.openFile(ceteris, path.join(dir, 'folder.ctrs'));
  await expect(page.getByText('Ceteris couldn’t open “folder.ctrs”: it isn’t a file.')).toBeVisible();
  await support.openFile(ceteris, path.join(dir, 'notes.txt'));
  await expect(page.getByText('Ceteris couldn’t open “notes.txt”: it isn’t a Ceteris project (.ctrs).')).toBeVisible();
  await expect(startScreen()).toBeVisible();
  await launchAgain(file);
  await expect(opened()).toContainText('Synthetic wages', { timeout: 60_000 });
});

test('files asked to open back to back open one at a time: the last is open and every earlier one is closed, so none is offered for restore', async () => {
  const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
  const opened = () => sidebar().locator('.sess[aria-expanded]');
  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    (close?.click as () => void)();
  });
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible({ timeout: 30_000 });
  const files = { a: path.join(dir, 'alpha.ctrs'), b: path.join(dir, 'beta.ctrs') };
  for (const [id, name] of [['a', 'Alpha'], ['b', 'Beta']] as const) {
    const meta = { name: 'synthetic.csv', format: 'csv' as const, rows: 4, hash, columns: [] };
    const project = createProject({ id, name, track: 'data-first', now: at(0) });
    const added = addDataset(project, { dataset: { meta, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) });
    await invoke('project:create', { project, groupId: null });
    await invoke('project:addData', { projectId: id, hash, name: 'synthetic.csv', bytes: csv });
    await invoke('project:appendLog', { projectId: id, entries: added.entries });
    await invoke('project:write', { project: added.project });
    await saveTo(files[id]);
    await invoke('project:save', { projectId: id, as: false, analysis: { python: '', stata: '' }, versions });
    await invoke('project:close', { projectId: id, file: { analysis: { python: '', stata: '' }, versions }, place: null });
  }

  // The second arrives while the first loads; then, with Beta open, while the first closes it.
  for (const [first, last, name] of [['a', 'b', 'Beta'], ['b', 'a', 'Alpha']] as const) {
    await support.openFile(ceteris, files[first]);
    await support.openFile(ceteris, files[last]);
    await expect(opened()).toContainText(name, { timeout: 60_000 });
    await expect.poll(() => readdir(path.join(dir, 'user-data', 'working')), { timeout: 30_000 }).toEqual([last]);
    expect(await invoke('project:recoverable')).toEqual([]);
  }
});

test('a project that asked Claude keeps asks.jsonl in its .ctrs, and has the line again when it is reopened (P3.9)', async () => {
  const line: AskLine = {
    type: 'sent',
    id: 'ask1',
    at: at(4),
    job: 'columns',
    automatic: true,
    model: 'claude-sonnet-5-6',
    dataset: hash,
    sent: { job: 'columns', dataset: { rows: 4 }, columns: [{ id: 'c1', name: 'wage', type: 'numeric', missing: 'none', distinct: 3 }], codes: [], duplicates: null },
  };
  const written = `${JSON.stringify(line)}\n`;
  const userData = path.join(dir, 'asked');
  const working = path.join(userData, 'working', 'asked', 'asks.jsonl');
  const file = path.join(dir, 'asked.ctrs');
  // An app of its own: the window holds no session for a project made through IPC, so it must have none of another's.
  await ceteris.close();
  await launch(userData);
  await invoke('project:create', { project: createProject({ id: 'asked', name: 'Asked', track: 'data-first', now: at(0) }), groupId: null });
  // Written where main's sender appends it: no channel appends a line on the renderer's word.
  await writeFile(working, written);
  await saveTo(file);
  await invoke('project:save', { projectId: 'asked', as: false, analysis: { python: '', stata: '' }, versions });
  await invoke('project:close', { projectId: 'asked', file: { analysis: { python: '', stata: '' }, versions }, place: null });
  const files = unzipSync(await readFile(file));
  expect(decode(files['asks.jsonl'])).toBe(written);
  expect(decode(files['README.txt'])).toContain('asks.jsonl');
  await expect(readFile(working)).rejects.toThrow('ENOENT');

  await invoke('project:open', { path: file, groupId: null, versions });
  expect(await readFile(working, 'utf8')).toBe(written);
  // Closed here, as the window that would close it on quit doesn't know it is open.
  await invoke('project:close', { projectId: 'asked', file: { analysis: { python: '', stata: '' }, versions }, place: null });
});

test.describe('autosave (5.11)', () => {
  const question = 'Does schooling raise wages?';
  let userData: string;
  let id: string;
  const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
  const row = () => sidebar().getByRole('button', { name: question, exact: true });
  const working = (file: string) => path.join(userData, 'working', id, file);
  async function relaunch() {
    await launch(userData);
    await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible({ timeout: 60_000 });
  }
  const fileMenu = (label: string) =>
    ceteris.evaluate(({ Menu }, item) => {
      const found = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === item);
      if (!found) throw new Error(`The File menu has no ${item}.`);
      (found.click as () => void)();
    }, label);

  test.beforeAll(async () => {
    await ceteris.close();
    userData = path.join(dir, 'autosave');
    await relaunch();
  });

  test('a project never saved is in the sidebar after quitting and relaunching, and opens with its dataset, estimand and runs', async () => {
    await page.getByRole('textbox', { name: /Research question/ }).fill(question);
    await page.getByRole('button', { name: 'WAGE1' }).click();
    await expect(page.locator('.crumb')).toHaveText('Datasets · WAGE1', { timeout: 60_000 });
    const [entry] = await invoke('project:recent');
    expect(entry).toMatchObject({ path: null, name: question });
    id = entry?.id ?? '';
    // A run estimated on Model, which the store logs and writes as it does every change.
    await sidebar().getByRole('button', { name: 'New estimand, being written' }).click();
    await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
    await support.pickVariable(page, 'lwage');
    await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
    await support.pickVariable(page, 'educ');
    await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
    await page.getByRole('radio', { name: 'Causal effect' }).click();
    await page.getByRole('radio', { name: 'Positive' }).click();
    await page.getByRole('button', { name: 'No others' }).click();
    await page.getByRole('button', { name: 'Next: Model' }).click();
    await page.getByRole('button', { name: 'Estimate', exact: true }).click();
    await expect(page.locator('.res-table')).toBeVisible({ timeout: 60_000 });
    const runIds = (log: string) => log.trimEnd().split('\n').flatMap((line) => {
      const entry = JSON.parse(line) as LogEntry;
      return entry.type === 'run' ? [entry.runId] : [];
    });
    const logged = async () => runIds(decode(await readFile(working('log.jsonl'))));
    await expect.poll(logged).toHaveLength(1);
    const estimated = await logged();
    // Autosaved before any close, which writes the project again.
    const written = async () => (JSON.parse(await readFile(working('recipe.json'), 'utf8')) as Project).runs.map((r) => r.id);
    await expect.poll(written).toEqual(estimated);

    await ceteris.close();
    await relaunch();
    await expect(row()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(0);
    await row().click();
    await expect(page.locator('.res-table')).toBeVisible({ timeout: 60_000 });
    const kept = JSON.parse(await readFile(working('recipe.json'), 'utf8')) as Project;
    expect(kept.datasets).toHaveLength(1);
    expect(kept.threads.map((t) => t.estimand.text)).toEqual([question]);
    expect(kept.runs.map((r) => r.id)).toEqual(estimated);
    expect(runIds(decode(await readFile(working('log.jsonl'))))).toEqual(estimated);
  });

  test('killed instead of quitting, it is simply there with no restore card', async () => {
    ceteris.process().kill('SIGKILL');
    await relaunch();
    await expect(row()).toBeVisible();
    await expect(page.getByRole('button', { name: 'Restore' })).toHaveCount(0);
    expect(await invoke('project:recoverable')).toEqual([]);
  });

  test('Delete project… asks first and keeps it on Cancel; Delete removes it for good', async () => {
    const answer = (response: number) =>
      ceteris.evaluate(({ dialog }, value) => {
        Object.assign(dialog, { showMessageBox: () => Promise.resolve({ response: value, checkboxChecked: false }) });
      }, response);
    await answer(1);
    await sidebar().getByRole('button', { name: `${question}: project menu` }).click();
    await page.getByRole('menuitem', { name: /^Delete project…/ }).click();
    await expect.poll(() => readFile(working('recipe.json')).then(() => true, () => false)).toBe(true);
    await expect(row()).toBeVisible();

    await answer(0);
    await sidebar().getByRole('button', { name: `${question}: project menu` }).click();
    await page.getByRole('menuitem', { name: /^Delete project…/ }).click();
    await expect(row()).toHaveCount(0);
    await ceteris.close();
    await relaunch();
    await expect(row()).toHaveCount(0);
    expect(await invoke('project:recent')).toEqual([]);
    await expect.poll(() => readFile(working('recipe.json')).then(() => true, () => false)).toBe(false);
  });

  test('a linked project edited and quit at once has the edit in its .ctrs file', async () => {
    await support.openSample({ ceteris, page }, 'wage1');
    const file = path.join(dir, 'linked.ctrs');
    await saveTo(file);
    await fileMenu('Save');
    await expect.poll(() => invoke('project:recent').then((r) => r[0]?.path)).toBe(file);
    await sidebar().getByRole('button', { name: /: project menu$/ }).click();
    await page.getByRole('menuitem', { name: 'Rename' }).click();
    await page.getByRole('textbox', { name: /^Rename the project/ }).fill('Linked and renamed');
    await page.keyboard.press('Enter');
    await ceteris.close();
    expect(JSON.parse(decode(unzipSync(await readFile(file))['recipe.json']))).toMatchObject({ name: 'Linked and renamed' });
    await relaunch();
    await expect(sidebar().getByRole('button', { name: 'Linked and renamed', exact: true })).toBeVisible();
    expect(await invoke('project:recoverable')).toEqual([]);
  });
});
