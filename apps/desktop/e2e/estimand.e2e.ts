import { READING } from '@ceteris/contracts/reading.test-util';
import type { Dataset, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, newEstimand, reach, recordRun, setCard, threadOf, type Change } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { invoke, launch, openFile, pickVariable, pressNear, saveTo, sentenceFaults } from './support';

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

test('a question with WAGE1 opens its Estimand page, picked to WAGE1, with Next to Model dimmed and saying what it needs', async () => {
  await page.getByRole('textbox', { name: /Research question/ }).fill('Is the return to education higher for women?');
  await page.getByRole('button', { name: 'WAGE1' }).click();
  await expect(page.locator('.crumb')).toHaveText('Datasets · WAGE1', { timeout: 60_000 });
  await sidebar().getByRole('button', { name: 'Is the return to education higher for women?' }).and(sidebar().locator('.qe .ehit')).click();
  await expect(page.locator('.crumb')).toHaveText('Is the return to education higher for women?');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Estimand');
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('Is the return to education higher for women?');
  await expect(page.getByText('the only dataset in this project')).toBeVisible();
  await expect(next()).toBeDisabled();
  await next().hover();
  await expect(page.getByText('Still needed: outcome, variable of interest, reading, expected sign')).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(page.getByRole('note')).toContainText('This estimand counts as planned if you set its question, outcome and variable of interest before you see the result of another estimand on WAGE1.');
  await shot('empty');
});

test('the outcome and the variable of interest are picked from menus that end with Build a term', async () => {
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
  await expect(page.getByRole('menuitem', { name: /Build a term/ })).toBeVisible();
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
  const radio = builder().getByRole('radio').last();
  await expect(radio).not.toBeChecked();
  await pressNear(page, radio);
  await expect(radio).toBeChecked();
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
  await expect(page.getByRole('note').first()).toContainText('This estimand counts as planned: its question, outcome and variable of interest were set before');
  await expect(next()).toBeDisabled();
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

test('Next to Model lights up once the reading and the expected sign are set and No others answers what is built from educ_female, and opens Model', async () => {
  await page.getByRole('combobox', { name: 'Unit of observation' }).fill('person');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await expect(next()).toBeDisabled();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await page.getByRole('textbox', { name: /Why/ }).fill('Women gained more from schooling in the labour market of the 1970s.');
  const built = page.getByRole('region', { name: 'Are there other terms built from educ_female?' });
  await expect(built.getByText('Their results stay hidden with educ_female’s until you lock the model.')).toBeVisible();
  await expect(built.getByText('None found in this dataset.')).toBeVisible({ timeout: 30_000 });
  await expect(built.getByRole('combobox', { name: 'Add a term built from educ_female' })).toBeVisible();
  await expect(next()).toBeDisabled();
  await built.getByRole('button', { name: 'No others' }).click();
  await expect(built.getByRole('status')).toHaveText('No others, confirmed');
  await expect(built.getByRole('status')).toBeFocused();
  await expect(next()).toBeEnabled();
  await shot('complete');
  // The label and the question show the name whole and wrap; a name in a sentence sits on its line (section 10).
  for (const [width, height] of [[1280, 820], [1024, 700], [1024, 640]] as const) {
    await size(width, height);
    expect.soft(await sentenceFaults(page, '.est-sign, .est-built-title, .est-built-why'), `at ${String(width)} × ${String(height)}`).toEqual({ cut: [], offLine: [] });
  }
  await size(1512, 945);
  await next().click();
  await expect(page.locator('.top-title')).toHaveText('Model');
  await expect(page.locator('.crumb')).toHaveText('Is the return to education higher for women?');
  expect(errors).toEqual([]);
});

// A later story, seeded through the project's own operations as projects.e2e.ts does, because the Model and Check steps
// that estimate and lock are built in other worktrees: an estimand estimated and looked at, with one created blank and one set before that look, and one started after it.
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
    reading: READING,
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
  panel: null,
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
  apply(newEstimand(project, { threadId: 't3', text: '', dataset: sha(first), now: at(3) }));
  apply(newEstimand(project, { threadId: 't4', text: '', dataset: sha(first), now: at(3) }));
  apply(editEstimand(project, { threadId: 't4', estimand: { ...threadOf(project, 't4').estimand, text: 'Do schooling’s returns fade?', outcome: { column: 'wage' }, focus: { column: 'educ' } }, now: at(3) }));
  apply(editEstimand(project, {
    threadId: 't1',
    estimand: {
      text: 'What is the effect of education on wages?',
      outcome: { column: 'wage' },
      focus: { column: 'educ' },
      unit: 'person',
      reading: 'causal',
      expected: { sign: '+', why: 'Schooling raises productivity.', at: at(4) },
    },
    now: at(4),
  }));
  project = setCard(project, { threadId: 't1', card: confirmCard(threadOf(project, 't1')) });
  project = reach(project, { threadId: 't1', step: 'model' });
  const run = { id: 'A', threadId: 't1', createdAt: at(5), spec: { outcome: 'wage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
  apply(recordRun(project, { run, clean: [], terms: [], n: 5, now: at(5) }));
  apply(lock(project, { threadId: 't1', runId: 'A', openCards: [], now: at(6), log: entries }));
  entries.push({ type: 'look', at: at(6), runId: 'A', threadId: 't1' });
  apply(newEstimand(project, { threadId: 't2', text: 'Is the return to education higher for women?', dataset: sha(first), now: at(7) }));
  return { project, entries };
}

test('an estimand set after another’s look says it is exploratory while it is written, one created blank before that look included (P2.1)', async () => {
  // Main holds one open project: the first one closes through File › Close project before this one is made.
  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    if (!close) throw new Error('The File menu has no Close Project.');
    (close.click as () => void)();
  });
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const { project, entries } = story();
  await invoke(page, 'project:create', { project: createProject({ id: 'later', name: project.name, track: 'data-first', now: at(0) }), groupId: null, entries: [] });
  await invoke(page, 'project:addData', { projectId: 'later', hash: sha(first), name: 'first.csv', bytes: first });
  await invoke(page, 'project:addData', { projectId: 'later', hash: sha(second), name: 'second.csv', bytes: second });
  await invoke(page, 'project:appendLog', { projectId: 'later', entries });
  await invoke(page, 'project:write', { project });
  const file = path.join(dir, 'later.ctrs');
  await saveTo(ceteris, file);
  await invoke(page, 'project:save', { projectId: 'later', as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await invoke(page, 'project:close', { projectId: 'later', file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  await openFile(ceteris, file);
  const exploratory = 'Exploratory. This estimand’s question, outcome, variable of interest and dataset weren’t all set for good before you saw the result of “What is the effect of education on wages?”.';
  // It opens on its latest estimand, the one being written.
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('Is the return to education higher for women?', { timeout: 60_000 });
  await expect(page.getByRole('note')).toContainText(exploratory);
  await shot('exploratory');
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  await expect(page.getByRole('complementary', { name: 'Notes' })).toContainText('Planned or exploratory');
  await shot('exploratory-detailed');
  await page.getByRole('button', { name: 'Detailed explanations' }).click();
  const writing = sidebar().getByRole('button', { name: /^New estimand, being written/ });
  await writing.first().click();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('');
  await expect(page.getByRole('note')).toContainText(exploratory);
  // Set before the look, then re-aimed after it while its question is empty.
  await sidebar().getByRole('button', { name: /^Do schooling’s returns fade/ }).click();
  const question = page.getByRole('textbox', { name: 'Question' });
  await expect(page.getByRole('note')).toContainText('This estimand counts as planned');
  await question.fill('');
  await page.getByRole('button', { name: 'Variable of interest: educ' }).click();
  await pickVariable(page, 'female');
  await question.fill('Do women earn less?');
  await question.blur();
  await expect(page.getByRole('button', { name: 'Variable of interest: female' })).toBeVisible();
  await expect(page.getByRole('note')).toContainText(exploratory);
  // The rest of the story is about the estimand asked after the look.
  await sidebar().getByRole('button', { name: /^Is the return to education higher/ }).and(sidebar().locator('.qe .ehit')).click();
});

test('after the first estimate the outcome, the variable of interest, the reading and the sign are fixed, and Ask on another dataset copies them', async () => {
  // The row opens the step last open in it; its page is the first step under it.
  const first = sidebar().getByRole('button', { name: 'What is the effect of education on wages? On first.csv.' });
  await first.click();
  await first.locator('xpath=../..').getByRole('button', { name: 'Estimand', exact: true }).click();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('What is the effect of education on wages?');
  await expect(page.getByRole('button', { name: /^Outcome:/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Variable of interest:/ })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Variable of interest' })).toContainText('educ');
  await expect(page.getByRole('radio', { name: 'Positive' })).toHaveCount(0);
  await expect(page.getByRole('radio', { name: 'Descriptive association' })).toHaveCount(0);
  await expect(page.getByRole('group', { name: 'Reading' })).toContainText('Causal effect');
  await expect(page.locator('.est-card').getByText(/were fixed at the first estimate/)).toBeVisible();
  await expect(page.locator('.decision-bar').getByRole('button')).toHaveText(['Change in a new estimand', 'Next: Model']);
  await expect(page.getByRole('note')).toHaveCount(0);
  await shot('fixed');
  await page.getByRole('button', { name: 'Ask on another dataset' }).click();
  await expect(page.getByRole('note')).toContainText(
    'Copied from “What is the effect of education on wages?” on first.csv. second.csv shares 0.00% of its rows with first.csv, so this estimand counts as planned.',
  );
  await expect(page.getByRole('button', { name: 'Variable of interest: educ' })).toBeVisible();
  await expect(page.getByRole('radio', { name: 'Causal effect' })).toBeChecked();
  await expect(next()).toBeDisabled();
  await page.getByRole('button', { name: 'No others' }).click();
  await expect(next()).toBeEnabled();
  await shot('asked');
  expect(errors).toEqual([]);
});

// Eight schools of five pupils in four funding groups: spend per pupil is the group-level variable of interest, size an
// ordinary control nested inside its groups (one size per school), lspend its log to 6 places.
const SPEND = [4.15, 4.15, 6.08, 6.08, 8.27, 8.27, 10.84, 10.84];
const SIZE = [312, 540, 275, 688, 430, 615, 350, 505];
const schools = new TextEncoder().encode(
  `score,spend,size,lspend,hours\n${SPEND.flatMap((spend, s) =>
    [0, 1, 2, 3, 4].map((p) => {
      const hours = ((s * 7 + p * 3) % 11) + 2;
      const score = 50 + 2 * spend + 0.01 * (SIZE[s] ?? 0) + hours + (((s * 5 + p) * 37) % 13) * 0.5 - 3;
      return `${score.toFixed(2)},${String(spend)},${String(SIZE[s])},${Math.log(spend).toFixed(6)},${String(hours)}`;
    }),
  ).join('\n')}\n`,
);

test('releasing a nested control shows its result before the lock, through the engine; a log of the variable of interest stays hidden', async () => {
  await ceteris.evaluate(({ Menu }) => {
    const close = Menu.getApplicationMenu()?.items.find((m) => m.label === 'File')?.submenu?.items.find((m) => m.label === 'Close Project');
    if (!close) throw new Error('The File menu has no Close Project.');
    (close.click as () => void)();
  });
  await expect(page.getByRole('heading', { name: 'What do you want to find out?' })).toBeVisible();
  const hash = sha(schools);
  const empty = createHash('sha256').update('[]').digest('hex');
  const columns = ['score', 'spend', 'size', 'lspend', 'hours'].map((name) => ({ name, kind: 'numeric' as const }));
  const text = 'Does spending per pupil raise scores?';
  let project = createProject({ id: 'schools', name: 'Schools', track: 'data-first', now: at(0) });
  const entries: LogEntry[] = [];
  const apply = (change: Change) => {
    project = change.project;
    entries.push(...change.entries);
  };
  apply(addDataset(project, { dataset: { meta: { name: 'schools.csv', format: 'csv', rows: 40, hash, reading: READING, columns }, clean: [], terms: [], overlap: [], recipeHistory: [], panel: null }, now: at(1) }));
  apply(newEstimand(project, { threadId: 's1', text, dataset: hash, now: at(2) }));
  project = editEstimand(project, {
    threadId: 's1',
    estimand: { text, outcome: { column: 'score' }, focus: { column: 'spend' }, unit: 'pupil', reading: 'causal', expected: { sign: '+', at: at(3) } },
    now: at(0),
  }).project;
  project = reach(setCard(project, { threadId: 's1', card: confirmCard(threadOf(project, 's1')) }), { threadId: 's1', step: 'model' });
  const run = { id: 'S', threadId: 's1', createdAt: at(4), spec: { outcome: 'score', regressors: ['spend', 'size', 'lspend', 'hours'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: empty, recipeHash: empty, panel: null, columnRecipes: {}, tests: [] };
  apply(recordRun(project, { run, clean: [], terms: [], n: 40, now: at(4) }));
  await invoke(page, 'project:create', { project: createProject({ id: 'schools', name: project.name, track: 'data-first', now: at(0) }), groupId: null, entries: [] });
  await invoke(page, 'project:addData', { projectId: 'schools', hash, name: 'schools.csv', bytes: schools });
  await invoke(page, 'project:appendLog', { projectId: 'schools', entries });
  await invoke(page, 'project:write', { project });
  const file = path.join(dir, 'schools.ctrs');
  await saveTo(ceteris, file);
  await invoke(page, 'project:save', { projectId: 'schools', as: false, analysis: { python: '', helper: '', stata: '' }, versions });
  await invoke(page, 'project:close', { projectId: 'schools', file: { analysis: { python: '', helper: '', stata: '' }, versions }, place: null });
  await openFile(ceteris, file);

  // It opens on Model, the furthest step reached, with every school-level column hidden.
  // A row's first cell is its estimate, saying when it shows while rule 5 hides it.
  const estimate = (name: string) => page.locator('.res-table').getByRole('row', { name: new RegExp(`^${name} `) }).getByRole('cell').first();
  await expect(estimate('hours')).toHaveText(/\d/, { timeout: 60_000 });
  for (const name of ['size', 'lspend']) await expect(estimate(name)).toHaveText('shows at the lock');

  const row = sidebar().getByRole('button', { name: `${text} On schools.csv.` });
  const arrow = sidebar().getByRole('button', { name: `Steps of ${text}`, exact: true });
  if ((await arrow.getAttribute('aria-expanded')) !== 'true') await arrow.click();
  await row.locator('xpath=../..').getByRole('button', { name: 'Estimand', exact: true }).click();
  const built = page.getByRole('region', { name: 'Are there other terms built from spend?' });
  await expect(built.getByRole('listitem').filter({ hasText: 'size' })).toContainText('every value falls inside one group of spend', { timeout: 30_000 });
  await expect(built.getByRole('listitem').filter({ hasText: 'lspend' }).getByRole('checkbox')).toHaveCount(0);
  const tick = built.getByRole('checkbox', { name: 'Hide size with spend until the lock' });
  await expect(tick).toBeChecked();
  await pressNear(page, tick);
  await expect(tick).not.toBeChecked();
  await expect(built.getByRole('status')).toHaveText('No others, confirmed');
  await built.scrollIntoViewIfNeeded();
  await shot('release');

  await next().click();
  await expect(estimate('size')).toHaveText(/\d/, { timeout: 60_000 });
  await expect(estimate('spend')).toHaveText(/^shows at the lock/);
  await expect(estimate('lspend')).toHaveText('shows at the lock');
  expect(errors).toEqual([]);
});

test('Delete takes a blank estimand out at once and a written one after asking, and neither script nor the report names it; one with a run has no menu (5.4)', async () => {
  const kept = 'Does spending per pupil raise scores?';
  const gone = 'Do longer hours raise scores?';
  const plus = () => sidebar().getByRole('button', { name: 'New estimand', exact: true }).click();
  const menus = sidebar().getByRole('button', { name: /^Menu of/ });
  await expect(menus).toHaveCount(0);

  await plus();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue('');
  await sidebar().getByRole('button', { name: 'New estimand, being written' }).hover();
  await menus.click();
  await expect(sidebar().locator('.qsk')).toHaveCSS('background-image', /gradient/);
  await shot('delete');
  await page.getByRole('menuitem', { name: 'Delete' }).click();
  await expect(menus).toHaveCount(0);
  // It lands on the furthest step of the estimand left.
  await expect(page.locator('.crumb')).toHaveText(kept);
  await expect(page.locator('.top-title')).toHaveText('Model');

  await plus();
  await page.getByRole('textbox', { name: 'Question' }).fill(gone);
  await page.getByRole('textbox', { name: 'Question' }).blur();
  await sidebar().getByRole('button', { name: gone }).and(sidebar().locator('.qe .ehit')).click({ button: 'right' });
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  const asked = page.getByRole('alertdialog', { name: 'Delete this estimand?' });
  await expect(asked).toContainText(gone);
  await shot('delete-asks');
  await asked.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue(gone);
  await sidebar().getByRole('button', { name: `Menu of ${gone}` }).click();
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  await asked.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(menus).toHaveCount(0);
  await expect(page.locator('.crumb')).toHaveText(kept);

  for (const [item, name] of [['Combined project report', 'report.html'], ['Python script', 'analysis.py'], ['Stata do-file', 'analysis.do']] as const) {
    const file = path.join(dir, name);
    await saveTo(ceteris, file);
    await sidebar().getByRole('button', { name: 'Schools: project menu' }).click();
    await page.getByRole('menuitem', { name: 'Export' }).click();
    await page.getByRole('menuitem', { name: new RegExp(`^${item}`) }).click();
    const text = () => readFile(file, 'utf8').catch(() => '');
    await expect.poll(text, { timeout: 60_000 }).toContain(kept);
    expect(await text()).not.toContain(gone);
    if (name === 'report.html') expect(await text()).toContain('1 estimand: 1 planned, 0 exploratory');
  }
  const log = await readFile(path.join(dir, 'user-data', 'working', 'schools', 'log.jsonl'), 'utf8');
  expect(log.match(/"estimandRemoved"/g)).toHaveLength(2);
  expect(errors).toEqual([]);
});

test('a column made categorical on Data asks for it again before the first estimate, and blocks new estimates on Model after it (5.4)', async () => {
  const kept = 'Does spending per pupil raise scores?';
  const unestimated = 'Does class size affect scores?';
  const setType = async (column: string, kind: 'categorical' | 'numeric') => {
    await sidebar().getByRole('button', { name: 'schools.csv', exact: true }).click();
    await expect(page.locator('.top-title')).toHaveText('Data');
    await page.getByRole('combobox', { name: `Type of ${column}` }).click();
    await page.getByRole('option', { name: kind, exact: true }).click();
  };
  const openStep = async (question: string, step: 'Estimand' | 'Model') => {
    const row = sidebar().getByRole('button', { name: `${question} On schools.csv.` });
    const arrow = sidebar().getByRole('button', { name: `Steps of ${question}`, exact: true });
    if ((await arrow.getAttribute('aria-expanded')) !== 'true') await arrow.click();
    await row.locator('xpath=../..').getByRole('button', { name: step, exact: true }).click();
  };

  // Create a fresh unestimated estimand on schools.csv with score as outcome and spend as variable of interest.
  await sidebar().getByRole('button', { name: 'New estimand', exact: true }).click();
  await page.getByRole('textbox', { name: 'Question' }).fill(unestimated);
  await page.getByRole('button', { name: 'Outcome: choose a variable' }).click();
  await pickVariable(page, 'score');
  await page.getByRole('button', { name: 'Variable of interest: choose a variable' }).click();
  await pickVariable(page, 'spend');
  await page.getByRole('radio', { name: 'Causal effect' }).click();
  await page.getByRole('radio', { name: 'Positive' }).click();
  await page.getByRole('button', { name: 'No others' }).click();
  await expect(next()).toBeEnabled();
  await next().click();
  await expect(page.locator('.top-title')).toHaveText('Model');

  // Make score categorical on Data: before first estimate, Model leaves the sidebar and Estimand asks for outcome again.
  await setType('score', 'categorical');
  await sidebar().getByRole('button', { name: `${unestimated} On schools.csv.` }).click();
  await expect(page.getByRole('textbox', { name: 'Question' })).toHaveValue(unestimated);
  await expect(next()).toHaveAttribute('aria-disabled', 'true');
  await expect(next()).toHaveAttribute('aria-description', 'Still needed: outcome');

  // After the first estimate (kept estimand), Estimand still names score and Model keeps Run 1, but blocks new estimates.
  await openStep(kept, 'Estimand');
  await expect(page.getByRole('group', { name: /^Outcome/ })).toContainText('score');
  await openStep(kept, 'Model');
  await expect(page.locator('.top-title')).toHaveText('Model');
  const off = 'The outcome is no longer a number. Change its type back on Data.';
  const se = page.getByRole('button', { name: /^Standard error type:/ });
  await expect(se).toHaveAttribute('aria-disabled', 'true');
  await expect(se).toHaveAttribute('aria-description', off);
  await expect(page.getByRole('button', { name: 'Next: Check' })).not.toHaveAttribute('aria-disabled', 'true');

  // Removing a control shows Estimate dimmed with the reason; hovering shows its tooltip and pressing it does not add a run.
  await page.getByRole('button', { name: /^hours\./ }).press('Delete');
  const estimate = page.getByRole('button', { name: 'Estimate', exact: true });
  await expect(estimate).toHaveAttribute('aria-disabled', 'true');
  await expect(estimate).toHaveAttribute('aria-description', off);
  await estimate.hover();
  await expect(page.getByText(off)).toBeVisible();
  await estimate.click({ force: true });
  await expect(page.getByRole('region', { name: 'Results' })).toContainText('Run 1');

  // Changing score back to numeric reopens Estimate and lets Run 2 land, and reopens the unestimated estimand too.
  await setType('score', 'numeric');
  await openStep(kept, 'Model');
  await expect(estimate).not.toHaveAttribute('aria-disabled', 'true');
  await estimate.click();
  await expect(page.getByRole('region', { name: 'Results' })).toContainText('Run 2', { timeout: 60_000 });
  await sidebar().getByRole('button', { name: `${unestimated} On schools.csv.` }).click();
  await expect(next()).toBeEnabled();
  expect(errors).toEqual([]);
});
