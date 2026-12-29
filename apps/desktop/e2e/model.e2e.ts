// Model on WAGE1 (Wooldridge Example 7.6): build the equation by keyboard and by dragging, estimate, add a specification
// test, change the SE type, and fold a long equation. The estimand page is another builder's, so the project is seeded
// with the domain's own functions and opened as a double-click on its file would.
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Channel, ChannelInput, ColumnMeta, Project, TermRecipe } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, newEstimand, reach, recordRun, setCard, threadOf, recipesOf } from '@ceteris/project';
import { expect, test, type ElectronApplication, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import * as support from './support';

let dir: string;
let ceteris: ElectronApplication;
let page: Page;

const shots = path.join(import.meta.dirname, 'screenshots');
const versions = {
  python: '3.14.2',
  pyodide: '314.0.8',
  numpy: '2.4.6',
  scipy: '1.18.0',
  pandas: '3.0.2',
  statsmodels: '0.14.6',
  patsy: '1.0.2',
};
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

// The variable of interest of a second estimand, already estimated: its recipe is fixed (5.4).
const educFemale: TermRecipe = { id: 'ef', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);

async function seed(): Promise<string> {
  const bytes = await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const names = new TextDecoder().decode(bytes).split('\n')[0]?.trim().split(',') ?? [];
  const numeric = new Set(['wage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);
  const columns = names.map((name): ColumnMeta =>
    name === 'lwage' ? { name, kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } } : { name, kind: numeric.has(name) ? 'numeric' : 'binary' },
  );
  const meta = {
    name: 'WAGE1',
    format: 'sample' as const,
    rows: 526,
    hash,
    reading: READING,
    columns,
  };
  const created = createProject({
    id: 'model-e2e',
    name: question,
    track: 'data-first',
    now: at(0),
  });
  const added = addDataset(created, {
    dataset: { meta, clean: [], terms: [marital, educFemale], overlap: [], recipeHistory: [], panel: null },
    now: at(1),
  });
  const asked = newEstimand(added.project, {
    threadId: 't1',
    text: question,
    dataset: hash,
    now: at(2),
  });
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
  const women = newEstimand(reach(confirmed(editEstimand(asked.project, { threadId: 't1', estimand, now: at(0) }).project), { threadId: 't1', step: 'model' }), {
    threadId: 't2',
    text: 'Is the return to education higher for women?',
    dataset: hash,
    now: at(4),
  });
  const run = { id: 'w1', threadId: 't2', createdAt: at(5), spec: { outcome: 'lwage', regressors: ['educ_female', 'educ', 'female'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: recipesOf(columns), tests: [] };
  const ran = recordRun(editEstimand(women.project, { threadId: 't2', estimand: { ...estimand, text: 'Is the return to education higher for women?', focus: { term: 'ef' } }, now: at(0) }).project, {
    run,
    clean: [],
    terms: [marital, educFemale],
    n: 526,
    now: at(5),
  });
  // The project opens on its last estimand, so the one on Model comes last.
  const project: Project = { ...ran.project, threads: [...ran.project.threads].reverse() };
  await invoke('project:create', { project: created, groupId: null, entries: [] });
  await invoke('project:addData', {
    projectId: created.id,
    hash,
    name: 'wage1.csv',
    bytes: new Uint8Array(bytes),
  });
  await invoke('project:appendLog', {
    projectId: created.id,
    entries: [...added.entries, ...asked.entries, ...women.entries, ...ran.entries],
  });
  await invoke('project:write', { project });
  const file = path.join(dir, 'wage1.ctrs');
  await support.saveTo(ceteris, file);
  await invoke('project:save', {
    projectId: created.id,
    as: false,
    analysis: { python: '', helper: '', stata: '' },
    versions,
  });
  await invoke('project:close', {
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

async function shoot(name: string) {
  await size(1512, 945);
  await page.screenshot({ path: path.join(shots, `model-${name}-1512.png`) });
  await size(1280, 800);
  await page.screenshot({ path: path.join(shots, `model-${name}-1280.png`) });
  await size(1512, 945);
}

const equation = () => page.getByRole('list', { name: 'Equation. Drop a variable here to add it' });
const tray = () => page.getByRole('group', { name: 'Variables not in the equation' });
const addByKeyboard = async (name: string) => {
  await tray()
    .getByRole('button', { name: `${name}. Enter adds it to the equation` })
    .focus();
  await page.keyboard.press('Enter');
};

test.beforeAll(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'ceteris-e2e-model-'));
  await mkdir(shots, { recursive: true });
  ({ ceteris, page } = await support.launch(path.join(dir, 'user-data')));
  const file = await seed();
  await support.openFile(ceteris, file);
  await expect(page.locator('.top-title')).toHaveText('Model', {
    timeout: 60_000,
  });
});

test.afterAll(async () => {
  await ceteris.close();
  await rm(dir, { recursive: true, force: true });
});

test('Example 7.6: build by keyboard and drag, estimate, test a control, change the SE type, fold a long equation', async () => {
  await expect(equation()).toContainText('lwage');
  await expect(page.getByRole('button', { name: 'educ, the variable of interest' })).toBeVisible();
  await shoot('first');

  // By keyboard, each move announced; "/" opens search and Enter adds the top match.
  await addByKeyboard('exper');
  await expect(page.locator('.model-said')).toHaveText('Added exper to the equation.');
  await page.keyboard.press('/');
  await page.keyboard.type('expersq');
  await page.keyboard.press('Enter');
  for (const name of ['tenure', 'tenursq']) await addByKeyboard(name);
  // Alt and the arrows move a term; Delete removes it.
  await equation()
    .getByRole('button', { name: /^tenursq\./ })
    .focus();
  await page.keyboard.press('Alt+ArrowLeft');
  await expect(page.locator('.model-said')).toHaveText('Moved tenursq to place 4 of 5.');
  await page.keyboard.press('Alt+ArrowRight');
  // The marital dummy set is dragged in from the tray.
  const chip = tray().getByRole('button', { name: /^marital, 3 dummies/ });
  const target = await equation().boundingBox();
  const from = await chip.boundingBox();
  if (!target || !from) throw new Error('The tray or the equation is not on screen.');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y - 20, { steps: 5 });
  await page.mouse.move(target.x + target.width - 20, target.y + target.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.model-said')).toHaveText('Added marital to the equation.');
  for (const name of ['marrmale', 'marrfem', 'singfem']) await expect(equation().getByRole('button', { name: new RegExp(`^${name}\\.`) })).toBeVisible();

  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  const table = page.locator('.res-table');
  await expect(table).toBeVisible({ timeout: 60_000 });
  // Wooldridge's Example 7.6 at the book's precision: exper .0268, tenure .0291.
  await expect(table.getByRole('row', { name: /^exper / })).toContainText('0.027');
  await expect(table.getByRole('row', { name: /^tenure / })).toContainText('0.029');
  // Rule 5: before the lock educ's row, pinned under the headings, shows only its standard error and when the rest shows, and R-squared is not on the page.
  const focusCells = table.locator('thead .res-focus td');
  await expect(focusCells.first()).toHaveText('shows at the lock');
  await expect(focusCells.nth(1)).toHaveText(/^\d/);
  await expect(focusCells.nth(2)).toHaveText('');
  await expect(page.locator('.res-foot')).not.toContainText('R-squared');
  await expect(page.getByRole('button', { name: /Next: Check/ })).toBeVisible();
  await shoot('estimated');

  // A new test's builder shows whole over a results card shorter than it, its button in view (5.5).
  for (const [width, height] of [[1280, 800], [1024, 700]] as const) {
    await page.setViewportSize({ width, height });
    await page.getByRole('button', { name: 'New test', exact: true }).click();
    const whole = page.getByRole('dialog', { name: 'New test' });
    await expect(whole.getByRole('button', { name: 'Run test' })).toBeInViewport({ ratio: 1 });
    expect(await whole.locator('.tb-body').evaluate((body: { scrollHeight: number; clientHeight: number }) => body.scrollHeight - body.clientHeight)).toBeLessThanOrEqual(1);
    await page.keyboard.press('Escape');
  }
  await page.setViewportSize({ width: 1280, height: 800 });

  // A specification test offers no term built from educ.
  await page.getByRole('button', { name: /Do several terms matter together/ }).click();
  const builder = page.getByRole('dialog', { name: 'New test' });
  await expect(builder.getByRole('button', { name: 'educ', exact: true })).toHaveCount(0);
  await builder.getByRole('button', { name: 'tenure', exact: true }).click();
  await builder.getByRole('button', { name: 'tenursq', exact: true }).click();
  await shoot('test-builder');
  await builder.getByRole('button', { name: 'Run test' }).click();
  await expect(page.locator('.tl-item')).toContainText('Do tenure and tenursq matter together?');
  await shoot('tested');

  // The SE type is part of the model: HC3 makes a new run.
  await page.getByRole('button', { name: /^Standard error type: HC1/ }).click();
  await page.getByRole('menuitemradio', { name: /HC3/ }).click();
  await expect(table.getByRole('columnheader', { name: 'SE (HC3)' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.res-run')).toContainText('SE: HC3');

  // A long equation folds into groups; educ never folds.
  for (const name of [
    'nonwhite',
    'numdep',
    'smsa',
    'northcen',
    'south',
    'west',
    'construc',
    'ndurman',
    'trcommpu',
    'trade',
    'services',
    'profserv',
    'profocc',
    'clerocc',
  ]) {
    await addByKeyboard(name);
  }
  await expect(equation().getByRole('button', { name: /^controls/ })).toBeVisible();
  await expect(page.getByRole('button', { name: 'educ, the variable of interest' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Estimate', exact: true })).toBeVisible();
  await equation()
    .getByRole('button', { name: /^controls/ })
    .click();
  await expect(page.getByRole('group', { name: 'Terms in the open groups' })).toContainText('nonwhite');
  await shoot('folded');
});

test('a variable built from the tray plus is dragged in and estimated; its card offers a recipe change, a fixed estimand’s does not', async () => {
  await page.getByRole('button', { name: 'Build a new variable' }).click();
  const builder = page.getByRole('dialog', { name: 'New variable' });
  await builder.getByRole('tab', { name: 'Power' }).click();
  // WAGE1 already has expersq, which the equation holds: the cube is new.
  await builder.getByRole('radio', { name: 'Cube' }).click();
  await builder.getByRole('combobox', { name: 'Variable to raise to the power' }).click();
  await page.waitForTimeout(300);
  await page.getByRole('option', { name: /^exper( |$)/ }).click();
  await expect(builder.getByRole('textbox', { name: 'Name' })).toHaveValue('exper_cu');
  await builder.getByRole('button', { name: 'Add to tray' }).click();
  await expect(builder).toHaveCount(0);

  const chip = tray().getByRole('button', { name: /^exper_cu\./ });
  const target = await equation().boundingBox();
  const from = await chip.boundingBox();
  if (!target || !from) throw new Error('The tray or the equation is not on screen.');
  await page.mouse.move(from.x + from.width / 2, from.y + from.height / 2);
  await page.mouse.down();
  await page.mouse.move(from.x + 30, from.y - 20, { steps: 5 });
  await page.mouse.move(target.x + target.width - 20, target.y + target.height / 2, { steps: 10 });
  await page.mouse.up();
  await expect(page.locator('.model-said')).toHaveText('Added exper_cu to the equation.');
  await page.getByRole('button', { name: 'Estimate', exact: true }).click();
  await expect(page.locator('.res-table').getByRole('row', { name: /^exper_cu / })).toBeVisible({ timeout: 60_000 });

  // Not what an estimated estimand is about: its recipe can change, and the run that used it keeps it.
  // The long equation has folded exper_cu into the open controls group.
  await page.getByRole('button', { name: /^exper_cu\. Delete removes it/ }).click();
  const card = page.getByRole('dialog', { name: 'exper_cu, details' });
  await expect(card.getByRole('button', { name: 'Change the recipe' })).toBeVisible();
  await expect(card.getByText(/^Can’t be deleted: Run “/)).toBeVisible();
  await shoot('details-built');
  await page.keyboard.press('Escape');
  await expect(card).toHaveCount(0);

  // The other estimand's variable of interest was fixed at its first estimate: no recipe change, and the reason.
  await tray().getByRole('button', { name: /^educ_female\./ }).click();
  const fixed = page.getByRole('dialog', { name: 'educ_female, details' });
  await expect(fixed.getByText(/has been estimated, .* so its recipe is fixed/)).toBeVisible();
  await expect(fixed.getByRole('button', { name: 'Change the recipe' })).toHaveCount(0);
  await shoot('details-fixed');
  await page.keyboard.press('Escape');
});
