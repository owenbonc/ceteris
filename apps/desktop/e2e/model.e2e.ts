// Model on WAGE1 (Wooldridge Example 7.6): build the equation by keyboard and by dragging, estimate, add a specification
// test, change the SE type, and fold a long equation. The estimand page is another builder's, so the project is seeded
// with the domain's own functions and opened as a double-click on its file would.
import type { Channel, ChannelInput, ColumnMeta, Project, TermRecipe } from '@ceteris/contracts';
import { addDataset, createProject, editEstimand, newEstimand, reach } from '@ceteris/project';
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

const invoke = <C extends Channel>(channel: C, input?: ChannelInput<C>) => support.invoke(page, channel, input);

async function seed(): Promise<string> {
  const bytes = await readFile(path.join(import.meta.dirname, '../../../engine/ceteris_engine/samples/wage1.csv'));
  const hash = createHash('sha256').update(bytes).digest('hex');
  const names = new TextDecoder().decode(bytes).split('\n')[0]?.trim().split(',') ?? [];
  const numeric = new Set(['wage', 'educ', 'exper', 'tenure', 'numdep', 'expersq', 'tenursq']);
  const columns = names.map((name): ColumnMeta =>
    name === 'lwage' ? { name, kind: 'log', logOf: 'wage' } : { name, kind: numeric.has(name) ? 'numeric' : 'binary' },
  );
  const meta = {
    name: 'WAGE1',
    format: 'sample' as const,
    rows: 526,
    hash,
    columns,
  };
  const created = createProject({
    id: 'model-e2e',
    name: question,
    track: 'data-first',
    now: at(0),
  });
  const added = addDataset(created, {
    dataset: { meta, clean: [], terms: [marital], overlap: [], logHistory: [] },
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
  const project: Project = reach(editEstimand(asked.project, { threadId: 't1', estimand }), { threadId: 't1', step: 'model' });
  await invoke('project:create', { project: created, groupId: null });
  await invoke('project:addData', {
    projectId: created.id,
    hash,
    name: 'wage1.csv',
    bytes: new Uint8Array(bytes),
  });
  await invoke('project:appendLog', {
    projectId: created.id,
    entries: [...added.entries, ...asked.entries],
  });
  await invoke('project:write', { project });
  const file = path.join(dir, 'wage1.ctrs');
  await support.saveTo(ceteris, file);
  await invoke('project:save', {
    projectId: created.id,
    as: false,
    analysis: '',
    versions,
  });
  await invoke('project:close', {
    projectId: created.id,
    analysis: '',
    versions,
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
  await ceteris.evaluate(({ BrowserWindow }, target) => {
    BrowserWindow.getAllWindows()[0]?.webContents.send('ceteris:project:openRequested', { path: target });
  }, file);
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
  await expect(table.getByRole('row', { name: /^exper / })).toContainText('0.02680');
  await expect(table.getByRole('row', { name: /^tenure / })).toContainText('0.02909');
  // Rule 5: before the lock educ's row, pinned under the headings, shows only its standard error and when the rest shows, and R² is not on the page.
  const focusCells = table.locator('thead .res-focus td');
  await expect(focusCells.first()).toHaveText('shows at the lock');
  await expect(focusCells.nth(1)).toHaveText(/^\d/);
  await expect(focusCells.nth(2)).toHaveText('');
  await expect(page.locator('.res-foot')).not.toContainText('R²');
  await expect(page.getByRole('button', { name: /Next: Check/ })).toBeVisible();
  await shoot('estimated');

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
