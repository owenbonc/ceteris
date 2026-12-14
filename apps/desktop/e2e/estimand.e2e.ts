import type { Dataset, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, newEstimand, reach, recordRun, setCard, threadOf, type Change } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openFile, pickVariable, saveTo } from './support';

// Untracked: every state of the Estimand page, the builder and the details card at both window sizes (SPEC section 10).
const shots = path.join(import.meta.dirname, 'screenshots');

let dir: string;
let ceteris: ElectronApplication;
let page: Page;
const errors: string[] = [];

const size = (width: number, height: number) => page.setViewportSize({ width, height });
type Root = { document: { documentElement: { matches: (selector: string) => boolean } } };
/** Both sizes: Owen's full screen, then the smallest window, where the page may scroll with the bar pinned. */
async function shot(name: string) {
  await page.waitForFunction(() => !(globalThis as unknown as Root).document.documentElement.matches(':active-view-transition'));
  await page.waitForTimeout(300);
  await page.screenshot({ path: path.join(shots, `estimand-${name}-1512.png`) });
  await size(1280, 800);
  await page.waitForTimeout(150);
  await page.screenshot({ path: path.join(shots, `estimand-${name}-1280.png`) });
  await size(1512, 945);
  await page.waitForTimeout(150);
}
const sidebar = () => page.getByRole('complementary', { name: 'Sidebar', exact: true });
const builder = () => page.getByRole('dialog', { name: 'New variable' });
const next = () => page.getByRole('button', { name: 'Next: Model' });
/** Picks an option from one of the builder's pickers. */
async function choose(picker: string, option: string) {
  await builder().getByRole('combobox', { name: picker }).click();
  // The list grows in from its picker and settles first.
  await page.waitForTimeout(300);
  await page.getByRole('option', { name: new RegExp(`^${option}( |$)`) }).click();
}

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-estimand-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await launch(path.join(dir, 'user-data')));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });
  page.on('pageerror', (error) => errors.push(error.message));
  await size(1512, 945);
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('a question with WAGE1 opens its Estimand page, picked to WAGE1, with Next to Model absent', async () => {
  await page.getByRole('textbox', { name: /Research question/ }).fill('Is the return to education higher for women?');
  await page.getByRole('button', { name: 'WAGE1' }).click();
  await expect(page.locator('.crumb')).toHaveText('Datasets · WAGE1', { timeout: 60_000 });
  await sidebar().getByRole('button', { name: 'Estimands' }).click();
  await sidebar().getByRole('button', { name: 'New estimand, being written' }).click();
  await expect(page.locator('.crumb')).toHaveText('Is the return to education higher for women?');
  await expect(page.getByRole('heading', { level: 1 })).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('Is the return to education higher for women?');
  await expect(page.getByText('the only dataset in this project')).toBeVisible();
  await expect(next()).toHaveCount(0);
  await shot('empty');
});

test('the outcome and the variable of interest are picked from menus that end with Build a term', async () => {
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
  await pickVariable(page, 'lwage');
  await expect(page.getByRole('button', { name: 'Outcome: lwage' })).toBeVisible();
  await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
  await expect(page.getByRole('menuitem', { name: /Build a term/ })).toBeVisible();
  await shot('focus-menu');
  await page.getByRole('menuitem', { name: /Build a term/ }).click();
  await expect(builder()).toBeVisible();
  await shot('builder-open');
});

test('a log of a variable with zeros is refused with both ways on and no shift', async () => {
  await builder().getByRole('tab', { name: 'Log' }).click();
  await choose('Variable to log', 'tenure');
  await expect(builder().getByRole('alert')).toContainText('rows have tenure of zero or less: no log.', { timeout: 30_000 });
  await expect(builder().getByRole('button', { name: /Leave those .* rows out/ })).toBeVisible();
  await expect(builder().getByRole('button', { name: /Keep tenure in levels/ })).toBeVisible();
  await expect(builder().getByText(/plus a constant|\+ ?1/)).toHaveCount(0);
  await shot('builder-log-refused');
});

test('combination dummies from female and married name single men as the base group', async () => {
  await builder().getByRole('tab', { name: 'Dummies' }).click();
  await builder().getByRole('button', { name: 'Choose a column' }).click();
  await pickVariable(page, 'female');
  await builder().getByRole('button', { name: 'Add a column' }).click();
  await pickVariable(page, 'married');
  await expect(builder().getByText('Base group: female = 0, married = 0')).toBeVisible({ timeout: 30_000 });
  await expect(builder().getByRole('textbox', { name: 'Name of the dummy for female = 0, married = 1' })).toHaveValue('female0_married1');
  await shot('builder-dummies');
});

test('Build a term makes educ × female, which becomes the variable of interest', async () => {
  await builder().getByRole('tab', { name: 'Interaction' }).click();
  await choose('First variable', 'educ');
  await choose('Second variable', 'female');
  await expect(builder().getByText('continuous × dummy')).toBeVisible();
  await expect(builder().getByRole('textbox', { name: 'Name' })).toHaveValue('educ_female');
  await shot('builder-interaction');
  await builder().getByRole('button', { name: 'Use as variable of interest' }).click();
  await expect(builder()).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Variable of interest: educ_female' })).toBeVisible();
  await expect(next()).toHaveCount(0);
});

test('the details card opens on a click, shows the recipe and summary, and Escape closes it', async () => {
  await page.getByRole('button', { name: 'Details of educ_female' }).click();
  const card = page.getByRole('dialog', { name: 'educ_female, details' });
  await expect(card).toBeVisible();
  await expect(card.getByText('educ × female')).toBeVisible();
  await expect(card.getByText('Mean')).toBeVisible({ timeout: 30_000 });
  await shot('details-card');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);
});

test('Next to Model appears once the reading and the expected sign are set and No others answers what is built from educ_female, and opens Model', async () => {
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await expect(next()).toHaveCount(0);
  await page.getByRole('radio', { name: 'Positive' }).click();
  await page.getByRole('textbox', { name: /Why/ }).fill('Women gained more from schooling in the labour market of the 1970s.');
  const built = page.getByRole('region', { name: 'Are there other terms built from educ_female?' });
  await expect(built.getByText('Their results stay hidden with educ_female’s until you lock the model.')).toBeVisible();
  await expect(built.getByText('None found in this dataset.')).toBeVisible({ timeout: 30_000 });
  await expect(built.getByRole('combobox', { name: 'Add a term built from educ_female' })).toBeVisible();
  await expect(next()).toHaveCount(0);
  await built.getByRole('button', { name: 'No others' }).click();
  await expect(built.getByRole('status')).toHaveText('No others, confirmed');
  await expect(built.getByRole('status')).toBeFocused();
  await expect(next()).toBeVisible();
  await shot('complete');
  await next().click();
  await expect(page.locator('.top-title')).toHaveText('Model');
  await expect(page.locator('.crumb')).toHaveText('Is the return to education higher for women?');
  expect(errors).toEqual([]);
});

// A later story, seeded through the project's own operations as projects.e2e.ts does, because the Model and Check steps
// that estimate and lock are built in other worktrees: an estimand estimated and looked at, then one started after it.
const at = (minute: number) => `2026-12-13T14:${String(minute).padStart(2, '0')}:00.000Z`;
const versions = { python: '3.14.2', pyodide: '314.0.8', numpy: '2.4.6', scipy: '1.18.0', pandas: '3.0.2', statsmodels: '0.14.6', patsy: '1.0.2' };
const synthetic = (rows: string[]) => new TextEncoder().encode(`wage,educ,female\n${rows.join('\n')}\n`);
const first = synthetic(['3.10,11,1', '3.24,12,0', '3.00,11,1', '6.00,8,0', '5.30,12,0']);
const second = synthetic(['8.10,16,1', '4.20,10,0', '7.70,14,1', '9.00,18,0', '2.90,9,1']);
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const dataset = (name: string, bytes: Uint8Array, overlap: Dataset['overlap']): Dataset => ({
  meta: {
    name,
    format: 'csv',
    rows: 5,
    hash: sha(bytes),
    columns: [
      { name: 'wage', kind: 'numeric', description: 'hourly wage' },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'female', kind: 'binary' },
    ],
  },
  clean: [],
  terms: [],
  overlap,
  recipeHistory: [],
});

function story(): { project: Project; entries: LogEntry[] } {
  let project = createProject({ id: 'later', name: 'Returns to schooling', track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const apply = (change: Change) => {
    project = change.project;
    entries.push(...change.entries);
  };
  apply(addDataset(project, { dataset: dataset('first.csv', first, []), now: at(1) }));
  apply(addDataset(project, { dataset: dataset('second.csv', second, [{ with: sha(first), share: 0, reverse: 0 }]), now: at(2) }));
  apply(newEstimand(project, { threadId: 't1', text: 'What is the effect of education on wages?', dataset: sha(first), now: at(3) }));
  project = editEstimand(project, {
    threadId: 't1',
    estimand: {
      text: 'What is the effect of education on wages?',
      outcome: { column: 'wage' },
      focus: { column: 'educ' },
      unit: 'person',
      reading: 'causal',
      expected: { sign: '+', why: 'Schooling raises productivity.', at: at(4) },
    },
  });
  project = setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')) });
  project = reach(project, { threadId: 't1', step: 'model' });
  const run = { id: 'A', threadId: 't1', createdAt: at(5), spec: { outcome: 'wage', regressors: ['educ'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
  apply(recordRun(project, { run, clean: [], terms: [], n: 5, now: at(5) }));
  apply(lock(project, { threadId: 't1', runId: 'A', openCards: [], now: at(6) }));
  entries.push({ type: 'look', at: at(6), runId: 'A', threadId: 't1' });
  apply(newEstimand(project, { threadId: 't2', text: 'Is the return to education higher for women?', dataset: sha(first), now: at(7) }));
  return { project, entries };
}

test('an estimand started after another’s look says it is exploratory while it is written', async () => {
  // Main holds one open project: the first one closes through File › Close project before this one is made.
  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    if (!close) throw new Error('The File menu has no Close Project.');
    (close.click as () => void)();
  });
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const { project, entries } = story();
  await invoke(page, 'project:create', { project: createProject({ id: 'later', name: project.name, track: 'data-first', now: at(0) }), groupId: null });
  await invoke(page, 'project:addData', { projectId: 'later', hash: sha(first), name: 'first.csv', bytes: first });
  await invoke(page, 'project:addData', { projectId: 'later', hash: sha(second), name: 'second.csv', bytes: second });
  await invoke(page, 'project:appendLog', { projectId: 'later', entries });
  await invoke(page, 'project:write', { project });
  const file = path.join(dir, 'later.ctrs');
  await saveTo(ceteris, file);
  await invoke(page, 'project:save', { projectId: 'later', as: false, analysis: '', versions });
  await invoke(page, 'project:close', { projectId: 'later', analysis: '', versions, place: null });
  await openFile(ceteris, file);
  // It opens on its latest estimand, the one being written.
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('Is the return to education higher for women?', { timeout: 60_000 });
  await expect(page.getByRole('note')).toContainText('Exploratory. This estimand was started after seeing the result of “What is the effect of education on wages?”.');
  await shot('exploratory');
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await expect(page.getByRole('complementary', { name: 'Notes' })).toContainText('Planned or exploratory');
  await shot('exploratory-detailed');
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
});

test('after the first estimate the outcome, the variable of interest, the reading and the sign are fixed, and Ask on another dataset copies them', async () => {
  await sidebar().getByRole('button', { name: 'What is the effect of education on wages? On first.csv.' }).click();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('What is the effect of education on wages?');
  await expect(page.getByRole('button', { name: /^Outcome:/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Variable of interest:/ })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Variable of interest' })).toContainText('educ');
  await expect(page.getByRole('radio', { name: 'Positive' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Descriptive association' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Reading' })).toContainText('Causal effect');
  await expect(page.getByText(/were fixed at the first estimate/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'New estimand to change them' })).toBeVisible();
  await expect(page.getByRole('note')).toHaveCount(0);
  await shot('fixed');
  await page.getByRole('button', { name: 'Ask on another dataset' }).click();
  await expect(page.getByRole('note')).toContainText(
    'Copied from “What is the effect of education on wages?” on first.csv. second.csv shares 0.000% of its rows with first.csv, so this estimand counts as planned.',
  );
  await expect(page.getByRole('button', { name: 'Variable of interest: educ' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Causal effect' })).toBeChecked();
  await expect(next()).toHaveCount(0);
  await page.getByRole('button', { name: 'No others' }).click();
  await expect(next()).toBeVisible();
  await shot('asked');
  expect(errors).toEqual([]);
});
