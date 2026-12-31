// @vitest-environment jsdom
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Dataset, TermRecipe } from '@ceteris/contracts';
import { EngineError } from '@ceteris/engine-bridge';
import { addDataset, createProject, newEstimand } from '@ceteris/project';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { expectOff } from '../../../../ui/tips.testing';
import * as store from './fake-state.test-util';
import { BuildForm, type EstimandUse } from './BuildForm';
import { TermBuilder } from './index';

vi.mock('../../../../state', () => import('./fake-state.test-util'));

const hash = 'a'.repeat(64);
const wage1: Dataset = {
  meta: {
    name: 'WAGE1',
    format: 'sample',
    rows: 526,
    hash,
    reading: READING,
    columns: [
      { name: 'wage', kind: 'numeric', description: 'average hourly earnings' },
      { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'exper', kind: 'numeric' },
      { name: 'tenure', kind: 'numeric' },
      { name: 'female', kind: 'binary' },
      { name: 'married', kind: 'binary' },
      { name: 'occupation', kind: 'categorical' },
    ],
  },
  clean: [],
  terms: [],
  overlap: [],
  recipeHistory: [],
  panel: null,
};

const terms = () => store.project().datasets[0]?.terms ?? [];
const frame = { meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
const counts: Record<string, number> = { '[0,0]': 86, '[0,1]': 188, '[1,0]': 120, '[1,1]': 132 };

/** How many categories occupation has. */
let occupations = 120;

/** How many zeros tenure has: 68 in WAGE1. */
let zeros = 68;

/** The engine as WAGE1 answers it: tenure has `zeros` zeros, female and married are 0/1, occupation has `occupations` categories. */
function wage1Engine(type: string, payload: Record<string, unknown>): unknown {
  if (type === 'applyPipeline') {
    const recipes = payload.terms as TermRecipe[];
    if (recipes.some((r) => r.kind === 'log' && r.inputs[0] === 'tenure' && !r.params.dropNonPositive)) {
      throw new EngineError({ kind: 'log-nonpositive', message: 'no log', column: 'tenure', rows: zeros });
    }
    return frame;
  }
  if (type === 'summarize') {
    const columns = payload.columns as { name: string }[];
    return {
      columns: columns.map(({ name }) => {
        if (name === 'occupation') return { kind: 'categorical', name, count: 526, missing: 0, frequencies: Array.from({ length: occupations }, (_, i) => ({ value: `job${String(i)}`, count: 4 })) };
        if (name === 'female' || name === 'married') return { kind: 'categorical', name, count: 526, missing: 0, frequencies: [{ value: 1, count: 300 }, { value: 0, count: 226 }] };
        const index = Number(name.replace('__probe_', ''));
        const key = ['[0,0]', '[0,1]', '[1,0]', '[1,1]'][index] ?? '';
        return { kind: 'categorical', name, count: 526, missing: 0, frequencies: [{ value: 1, count: counts[key] ?? 4 }] };
      }),
      correlations: { columns: [], matrix: [] },
      scatter: [],
    };
  }
  throw new Error(`no answer for ${type}`);
}

beforeEach(() => {
  occupations = 120;
  zeros = 68;
  store.seed(addDataset(createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T10:00:00.000Z' }), { dataset: wage1, now: '2026-12-13T10:00:00.000Z' }).project);
  store.answer(wage1Engine);
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

async function open(use?: EstimandUse) {
  const onDone = vi.fn();
  const onClose = vi.fn();
  render(<TermBuilder dataset={hash} onDone={onDone} onClose={onClose} use={use} />);
  const dialog = await screen.findByRole('dialog', { name: 'New variable' });
  return { dialog, onDone, onClose };
}

async function pick(user: ReturnType<typeof userEvent.setup>, panel: HTMLElement, picker: string, option: string) {
  await user.click(within(panel).getByRole('combobox', { name: picker }));
  await user.click(await screen.findByRole('option', { name: new RegExp(`^${option}( |$)`) }));
}

const panel = (name: string) => screen.getByRole('tabpanel', { name });

describe('the term builder', () => {
  test('a power becomes its recipe under the suggested name, and lands in the dataset’s terms', async () => {
    const user = userEvent.setup();
    const { onDone } = await open();
    await user.click(screen.getByRole('tab', { name: 'Power' }));
    await pick(user, panel('Power'), 'Variable to raise to the power', 'exper');
    expect(within(panel('Power')).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'exper_sq');
    await user.click(within(panel('Power')).getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => {
      expect(terms()).toMatchObject([{ name: 'exper_sq', kind: 'power', inputs: ['exper'], params: { power: 2 } }]);
    });
    expect(onDone).toHaveBeenCalledWith({ term: terms()[0]?.id });
  });

  test('a term built from the variable of interest, however indirectly, says its result waits for the lock', async () => {
    const sq: TermRecipe = { id: 'sq', name: 'educ_sq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
    const project = store.project();
    const thread = { id: 't', dataset: hash, estimand: { text: 'q', outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: null, reading: null, expected: null }, smallSample: false, lockedRunId: null, reached: ['estimand' as const], lockLog: [], cards: [], robustness: {}, released: [] };
    store.seed({ ...project, datasets: project.datasets.map((d) => ({ ...d, terms: [sq] })), threads: [thread] });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('tab', { name: 'Power' }));
    await pick(user, panel('Power'), 'Variable to raise to the power', 'educ_sq');
    expect(within(panel('Power')).getByText(/Built from educ_sq: its result waits for the lock/)).toBeTruthy();
  });

  test('a name already in use is refused before anything is made', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('tab', { name: 'Rescale' }));
    await pick(user, panel('Rescale'), 'Variable to rescale', 'wage');
    await user.type(within(panel('Rescale')).getByRole('textbox', { name: 'Multiply by' }), '100');
    expect(within(panel('Rescale')).getByText('coefficient ÷ 100')).toBeTruthy();
    const name = within(panel('Rescale')).getByRole('textbox', { name: 'Name' });
    await user.clear(name);
    await user.type(name, 'educ');
    expect(within(panel('Rescale')).getByText('educ is already a variable.')).toBeTruthy();
    await expectOff(within(panel('Rescale')).getByRole('button', { name: 'Add to tray' }), 'educ is already a variable.');
  });

  test('a log refused on one row, then left out, speaks of one row', async () => {
    zeros = 1;
    const user = userEvent.setup();
    await open();
    await pick(user, panel('Log'), 'Variable to log', 'tenure');
    expect((await within(panel('Log')).findByRole('alert')).textContent).toContain('1 row has tenure of zero or less: no log.');
    await user.click(within(panel('Log')).getByRole('button', { name: /^Leave that row out/ }));
    expect(panel('Log').textContent).toContain('Leaves out the 1 row where tenure is zero or less.');
  });

  test('a log of zero or negative values is refused with both ways on, and leaving the rows out is its recipe', async () => {
    const user = userEvent.setup();
    const { onClose } = await open();
    await pick(user, panel('Log'), 'Variable to log', 'tenure');
    expect((await within(panel('Log')).findByRole('alert')).textContent).toContain('68 rows have tenure of zero or less: no log.');
    expect(within(panel('Log')).queryByRole('button', { name: 'Add to tray' })).toBeNull();
    const refusal = panel('Log').querySelector('.log-refused') as HTMLElement;
    const options = within(refusal).getAllByRole('button').filter((b) => !b.getAttribute('aria-label')?.startsWith('Why:'));
    expect(options).toHaveLength(2);
    expect(options.map((b) => b.textContent)).toEqual([
      expect.stringMatching(/^Leave those 68 rows out/),
      expect.stringMatching(/^Keep tenure in levels/),
    ]);
    expect(panel('Log').textContent).not.toMatch(/\+ ?1|plus a constant/i);
    await user.click(within(panel('Log')).getByRole('button', { name: /Keep tenure in levels/ }));
    expect(onClose).toHaveBeenCalled();
    await user.click(within(panel('Log')).getByRole('button', { name: /Leave those 68 rows out/ }));
    await user.click(within(panel('Log')).getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => {
      expect(terms()).toMatchObject([{ name: 'log_tenure', kind: 'log', inputs: ['tenure'], params: { dropNonPositive: true } }]);
    });
  });

  test('dummies from female and married leave single men out as the named base group', async () => {
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'female' }));
    await user.click(within(dummies).getByRole('button', { name: 'Add a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'married' }));
    expect(await within(dummies).findByText('Base group: female = 0, married = 0')).toBeTruthy();
    for (const [group, name] of [
      ['female = 0, married = 1', 'marrmale'],
      ['female = 1, married = 1', 'marrfem'],
      ['female = 1, married = 0', 'singfem'],
    ] as const) {
      const field = within(dummies).getByRole('textbox', { name: `Name of the dummy for ${group}` });
      await user.clear(field);
      await user.type(field, name);
    }
    await user.click(within(dummies).getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => {
      expect(terms()).toHaveLength(1);
    });
    const [recipe] = terms();
    expect(recipe?.kind === 'dummies' && { inputs: recipe.inputs, base: recipe.params.base, dummies: recipe.params.dummies.map((d) => [d.name, d.values]) }).toEqual({
      inputs: ['female', 'married'],
      base: [0, 0],
      dummies: [
        ['marrmale', [0, 1]],
        ['singfem', [1, 0]],
        ['marrfem', [1, 1]],
      ],
    });
  });

  test('a dummy’s suggested name is free of the names in use', async () => {
    const project = store.project();
    const taken: TermRecipe = { id: 't', name: 'female1_married0', kind: 'power', inputs: ['educ'], params: { power: 2 } };
    store.seed({ ...project, datasets: [{ ...wage1, terms: [taken] }] });
    const user = userEvent.setup();
    await open();
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'female' }));
    await user.click(within(dummies).getByRole('button', { name: 'Add a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'married' }));
    expect(await within(dummies).findByRole('textbox', { name: 'Name of the dummy for female = 1, married = 0' })).toHaveProperty('value', 'female1_married0_2');
  });

  test('a saved dummy set opened for editing has nothing to save until something changes', async () => {
    const marital: TermRecipe = {
      id: 'marital',
      name: 'marital',
      kind: 'dummies',
      inputs: ['female', 'married'],
      params: {
        dummies: [
          { id: 'mm', name: 'marrmale', values: [0, 1] },
          { id: 'sf', name: 'singfem', values: [1, 0] },
          { id: 'mf', name: 'marrfem', values: [1, 1] },
        ],
        base: [0, 0],
      },
    };
    const project = store.project();
    const dataset = { ...wage1, terms: [marital] };
    store.seed({ ...project, datasets: [dataset] });
    const user = userEvent.setup();
    render(<BuildForm project={store.project()} dataset={dataset} kind="dummies" editing={{ recipe: marital, goes: true }} submitLabel="Save" submitIcon="check" onSubmit={() => Promise.resolve()} onLevels={() => undefined} />);
    const field = await screen.findByRole('textbox', { name: 'Name of the dummy for female = 1, married = 0' });
    await expectOff(screen.getByRole('button', { name: 'Save' }), 'Nothing has changed yet.');
    await user.type(field, '_x');
    expect(screen.getByRole('button', { name: 'Save' }).getAttribute('aria-disabled')).toBe('false');
    await user.clear(field);
    await expectOff(screen.getByRole('button', { name: 'Save' }), 'A variable needs a name.');
  });

  test.each([
    [50, false],
    [51, true],
  ])('a column with %i categories asks before making dummies: %s', async (count, asks) => {
    occupations = count;
    const user = userEvent.setup();
    const { onClose } = await open();
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'occupation' }));
    // Settled once the engine has answered: either the question or the table.
    await waitFor(() => {
      expect(within(dummies).queryByRole('alert') ?? within(dummies).queryByRole('table')).not.toBeNull();
    });
    expect(within(dummies).queryByRole('alert')?.textContent ?? null).toBe(asks ? 'occupation has 51 categories. Make 50 dummies?' : null);
    expect(within(dummies).queryByRole('table') === null).toBe(asks);
    if (!asks) return;
    await user.click(within(dummies).getByRole('button', { name: 'Leave it out' }));
    expect(onClose).toHaveBeenCalled();
    expect(terms()).toEqual([]);
  });

  test('built as the variable of interest, a dummy set asks which dummy that is, and the button fills it', async () => {
    const user = userEvent.setup();
    const { onDone } = await open({ as: 'focus', other: null });
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'female' }));
    await user.click(within(dummies).getByRole('button', { name: 'Add a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'married' }));
    await within(dummies).findByRole('table');
    expect(within(dummies).queryByRole('button', { name: 'Use as variable of interest' })).toBeNull();
    await expectOff(within(dummies).getByRole('button', { name: 'Choose the variable of interest' }), 'Pick one in the table');
    await user.click(within(dummies).getByRole('radio', { name: 'female1_married1 as the variable of interest' }));
    await user.click(within(dummies).getByRole('button', { name: 'Use as variable of interest' }));
    await waitFor(() => {
      expect(terms()).toHaveLength(1);
    });
    const [recipe] = terms();
    const dummy = recipe?.kind === 'dummies' ? recipe.params.dummies.find((d) => d.name === 'female1_married1') : undefined;
    expect(onDone).toHaveBeenCalledWith({ term: recipe?.id, dummy: dummy?.id });
  });
});

describe('the term builder while a variable is made', () => {
  test.each([
    ['Power', async (user: ReturnType<typeof userEvent.setup>, form: HTMLElement) => {
      await pick(user, form, 'Variable to raise to the power', 'exper');
    }],
    ['Dummies', async (user: ReturnType<typeof userEvent.setup>, form: HTMLElement) => {
      await user.click(within(form).getByRole('button', { name: 'Choose a column' }));
      await user.click(await screen.findByRole('menuitem', { name: 'female' }));
      await user.click(within(form).getByRole('button', { name: 'Add a column' }));
      await user.click(await screen.findByRole('menuitem', { name: 'married' }));
      await within(form).findByRole('table');
    }],
  ])('%s: Add to tray keeps focus while the variable is made, makes it once however often it is pressed, and Escape still closes the builder', async (tab, fill) => {
    const user = userEvent.setup();
    const { onClose, onDone } = await open();
    await user.click(screen.getByRole('tab', { name: tab }));
    const form = panel(tab);
    await fill(user, form);
    // The pipeline that makes the new variable answers only once released; the dummies' group probes answer at once.
    const made = Promise.withResolvers<undefined>();
    store.answer((type, payload) =>
      type === 'applyPipeline' && (payload.terms as TermRecipe[]).some((r) => !r.name.startsWith('__probe_')) ? made.promise.then(() => wage1Engine(type, payload)) : wage1Engine(type, payload),
    );
    const add = within(form).getByRole('button', { name: 'Add to tray' });
    await user.click(add);
    expect(add.getAttribute('aria-disabled')).toBe('true');
    expect(add.getAttribute('aria-description')).toBe('Making the variable…');
    // jsdom keeps focus on a button disabled inside this dialog, where a browser drops it: so the button must stay enabled.
    expect(add).toHaveProperty('disabled', false);
    expect(document.activeElement).toBe(add);
    await user.click(add);
    await user.keyboard('{Enter}');
    await user.keyboard('{Escape}');
    expect(onClose).toHaveBeenCalledTimes(1);
    made.resolve(undefined);
    await waitFor(() => {
      expect(terms()).toHaveLength(1);
    });
    expect(store.actions.changeTerms).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});

describe('the term builder offers what exists (5.5)', () => {
  /** WAGE1 with exper's square loaded as expersq, and the product educ × exper built earlier as educ_exper. */
  function seedExisting() {
    const project = store.project();
    const expersq = { name: 'expersq', kind: 'numeric' as const, recipe: { kind: 'power' as const, inputs: ['exper'] as [string], params: { power: 2 as const } } };
    const product: TermRecipe = { id: 'ix', name: 'educ_exper', kind: 'interaction', inputs: ['educ', 'exper'], params: {} };
    store.seed({ ...project, datasets: project.datasets.map((d) => ({ ...d, meta: { ...d.meta, columns: [...d.meta.columns, expersq] }, terms: [product] })) });
  }

  test('a loaded column with the recipe asked for is named, and Done uses it with no copy made', async () => {
    seedExisting();
    const user = userEvent.setup();
    const { onDone } = await open();
    await user.click(screen.getByRole('tab', { name: 'Power' }));
    await pick(user, panel('Power'), 'Variable to raise to the power', 'exper');
    expect(within(panel('Power')).queryByRole('status')?.textContent).toBe('Already exists as expersq');
    expect(within(panel('Power')).queryByRole('textbox', { name: 'Name' })).toBeNull();
    await user.click(within(panel('Power')).getByRole('button', { name: 'Add to tray' }));
    expect(onDone).toHaveBeenCalledWith({ column: 'expersq' });
    expect(terms()).toHaveLength(1);
  });

  test('a term built earlier with the same recipe, its inputs in either order, is offered; another power is built', async () => {
    seedExisting();
    const user = userEvent.setup();
    const { onDone } = await open();
    await user.click(screen.getByRole('tab', { name: 'Interaction' }));
    await pick(user, panel('Interaction'), 'First variable', 'exper');
    await pick(user, panel('Interaction'), 'Second variable', 'educ');
    expect(within(panel('Interaction')).queryByRole('status')?.textContent).toBe('Already exists as educ_exper');
    await user.click(within(panel('Interaction')).getByRole('button', { name: 'Add to tray' }));
    expect(onDone).toHaveBeenCalledWith({ term: 'ix' });
    await user.click(screen.getByRole('tab', { name: 'Power' }));
    await user.click(within(panel('Power')).getByRole('radio', { name: 'Cube' }));
    await pick(user, panel('Power'), 'Variable to raise to the power', 'exper');
    expect(within(panel('Power')).queryByRole('status')).toBeNull();
    expect(within(panel('Power')).getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'exper_cu');
  });

  test('a loaded log column is the log asked for', async () => {
    const user = userEvent.setup();
    const { onDone } = await open({ as: 'focus', other: null });
    await pick(user, panel('Log'), 'Variable to log', 'wage');
    expect(within(panel('Log')).queryByRole('status')?.textContent).toBe('Already exists as lwage');
    await user.click(within(panel('Log')).getByRole('button', { name: 'Use as variable of interest' }));
    expect(onDone).toHaveBeenCalledWith({ column: 'lwage' });
  });

  test('a variable the estimand’s other picker already holds can’t be used for both', async () => {
    const user = userEvent.setup();
    const { onDone } = await open({ as: 'outcome', other: { column: 'lwage' } });
    await pick(user, panel('Log'), 'Variable to log', 'wage');
    await expectOff(within(panel('Log')).getByRole('button', { name: 'Use as outcome' }), 'lwage is already the variable of interest.');
    await user.click(within(panel('Log')).getByRole('button', { name: 'Use as outcome' }));
    expect(onDone).not.toHaveBeenCalled();
  });

  test('built as the outcome, a dummy set asks which dummy that is', async () => {
    const user = userEvent.setup();
    const { onDone } = await open({ as: 'outcome', other: null });
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'female' }));
    await user.click(within(dummies).getByRole('button', { name: 'Add a column' }));
    await user.click(await screen.findByRole('menuitem', { name: 'married' }));
    await within(dummies).findByRole('table');
    await expectOff(within(dummies).getByRole('button', { name: 'Choose the outcome' }), 'Pick one in the table');
    await user.click(within(dummies).getByRole('radio', { name: 'female1_married1 as the outcome' }));
    await user.click(within(dummies).getByRole('button', { name: 'Use as outcome' }));
    await waitFor(() => { expect(onDone).toHaveBeenCalledOnce(); });
    const [recipe] = terms();
    expect(onDone).toHaveBeenCalledWith({ term: recipe?.id, dummy: recipe?.kind === 'dummies' ? recipe.params.dummies.find((d) => d.name === 'female1_married1')?.id : undefined });
  });

  test('only a term, never an outcome, is said to wait for the lock', async () => {
    const { project } = addDataset(createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T10:00:00.000Z' }), { dataset: wage1, now: '2026-12-13T10:00:00.000Z' });
    const made = newEstimand(project, { threadId: 't', text: 'q', dataset: hash, now: '2026-12-13T10:00:00.000Z' }).project;
    store.seed({ ...made, threads: made.threads.map((t) => ({ ...t, estimand: { ...t.estimand, focus: { column: 'educ' } } })) });
    const user = userEvent.setup();
    for (const [use, waits] of [[undefined, true], [{ as: 'outcome', other: null }, false]] as const) {
      await open(use);
      await pick(user, panel('Log'), 'Variable to log', 'educ');
      await within(panel('Log')).findByRole('textbox', { name: 'Name' });
      expect(within(panel('Log')).queryByText(/its result waits for the lock/) !== null).toBe(waits);
      cleanup();
    }
  });

  test('a log built as the outcome says that leaving rows out selects the sample on y', async () => {
    const user = userEvent.setup();
    await open({ as: 'outcome', other: null });
    await pick(user, panel('Log'), 'Variable to log', 'tenure');
    await user.click(await within(panel('Log')).findByRole('button', { name: /As the outcome: leaving rows out selects the sample on y/ }));
    expect(within(panel('Log')).getByText('As the outcome, that selects the sample on y.')).toBeTruthy();
  });
});

describe('the period dummies of a panel (P2.2)', () => {
  const inFile = (name: string, value: number) => ({ name, kind: 'binary' as const, recipe: { kind: 'dummies' as const, inputs: ['year'], params: { values: [value] } } });
  /** WAGEPAN's years, 1980 to 1983, with the file's own dummies for those given. */
  async function openPanel(file: ReturnType<typeof inFile>[] = [], { use = undefined as EstimandUse | undefined, made = [] as TermRecipe[], years = [1982, 1980, 1981, 1983] } = {}) {
    const dataset: Dataset = { ...wage1, meta: { ...wage1.meta, columns: [{ name: 'nr', kind: 'numeric' }, { name: 'year', kind: 'numeric' }, ...file] }, terms: made, panel: { unit: 'nr', time: 'year' } };
    store.seed({ ...store.project(), datasets: [dataset] });
    store.answer((type: string, payload: Record<string, unknown>) =>
      type === 'summarize'
        ? {
            columns: (payload.columns as { name: string }[]).map(({ name }) => ({
              kind: 'categorical',
              name,
              count: 2180,
              missing: 0,
              frequencies: name === 'year' ? years.map((value) => ({ value, count: 545 })) : [{ value: 1, count: 545 }],
            })),
            correlations: { columns: [], matrix: [] },
            scatter: [],
          }
        : frame,
    );
    const user = userEvent.setup();
    const { onDone } = await open(use);
    await user.click(screen.getByRole('tab', { name: 'Dummies' }));
    const dummies = panel('Dummies');
    if (use) {
      await user.click(within(dummies).getByRole('button', { name: 'Choose a column' }));
      await user.click(await screen.findByRole('menuitem', { name: /^year/ }));
    }
    await within(dummies).findByRole('table');
    return { user, onDone, dummies };
  }
  const rows = (dummies: HTMLElement) =>
    within(dummies)
      .getAllByRole('row')
      .slice(1)
      .map((r) => [...(r as HTMLTableRowElement).cells].map((c) => c.querySelector('input')?.value ?? c.textContent));

  test('Dummies opens on the whole-number time column, with the first period as the base, which stays it', async () => {
    const { user, onDone, dummies } = await openPanel();
    expect(dummies.textContent).toContain('period dummies');
    expect(rows(dummies)).toEqual([
      ['year = 1980', 'Base group', '545'],
      ['year = 1981', 'year_1981', '545'],
      ['year = 1982', 'year_1982', '545'],
      ['year = 1983', 'year_1983', '545'],
    ]);
    expect(dummies.textContent).toContain('3 dummies · set year');
    expect(within(dummies).queryByRole('button', { name: /the base group/ })).toBeNull();
    await user.click(within(dummies).getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => {
      expect(terms()).toMatchObject([
        { name: 'year', kind: 'dummies', inputs: ['year'], params: { base: [1980], dummies: [{ name: 'year_1981', values: [1981] }, { name: 'year_1982', values: [1982] }, { name: 'year_1983', values: [1983] }] } },
      ]);
    });
    expect(onDone).toHaveBeenCalledOnce();
  });

  test('a file with every dummy has its own used, with none made', async () => {
    const { user, onDone, dummies } = await openPanel([inFile('d81', 1981), inFile('d82', 1982), inFile('d83', 1983)]);
    expect(rows(dummies).slice(1).map((r) => r[1])).toEqual(['d81in the file', 'd82in the file', 'd83in the file']);
    expect(dummies.textContent).toContain('3 dummies · set year · all in the file');
    await user.click(within(dummies).getByRole('button', { name: 'Add to tray' }));
    expect(onDone).toHaveBeenCalledOnce();
    expect(terms()).toEqual([]);
  });

  test('a file missing some has only those made, beside its own', async () => {
    const { user, dummies } = await openPanel([inFile('d81', 1981), inFile('d82', 1982)]);
    expect(rows(dummies).slice(1).map((r) => r[1])).toEqual(['d81in the file', 'd82in the file', 'year_1983']);
    expect(dummies.textContent).toContain('3 dummies · set year');
    await user.click(within(dummies).getByRole('button', { name: 'Add to tray' }));
    await waitFor(() => {
      expect(terms()).toMatchObject([{ kind: 'dummies', params: { base: [1980], dummies: [{ name: 'year_1983', values: [1983] }] } }]);
    });
  });

  test('names the set as the tray will: year while the file has one dummy of several, the dummy itself when it is alone', async () => {
    const several = await openPanel([inFile('d81', 1981)]);
    expect(several.dummies.textContent).toContain('3 dummies · set year');
    cleanup();
    const alone = await openPanel([inFile('d81', 1981)], { years: [1980, 1981] });
    expect(alone.dummies.textContent).toContain('1 dummy · set d81 · all in the file');
  });

  test('a period that has its dummy already is the variable of interest under that dummy, and nothing is made', async () => {
    const all = [inFile('d81', 1981), inFile('d82', 1982), inFile('d83', 1983)];
    const made: TermRecipe = { id: 'set', name: 'year', kind: 'dummies', inputs: ['year'], params: { base: [1980], dummies: [1981, 1982, 1983].map((y) => ({ id: `y${String(y)}`, name: `year_${String(y)}`, values: [y] })) } };
    for (const [file, recipes, name, ref] of [
      [all, [], 'd83', { column: 'd83' }],
      [all.slice(0, 2), [], 'd81', { column: 'd81' }],
      [[], [made], 'year_1982', { term: 'set', dummy: 'y1982' }],
    ] as const) {
      const { user, onDone, dummies } = await openPanel([...file], { use: { as: 'focus', other: null }, made: [...recipes] });
      await user.click(within(dummies).getByRole('radio', { name: `${name} as the variable of interest` }));
      await user.click(within(dummies).getByRole('button', { name: 'Use as variable of interest' }));
      expect(onDone).toHaveBeenCalledExactlyOnceWith(ref);
      expect(terms()).toEqual(recipes);
      cleanup();
    }
  });

  test('a period dummy the estimand’s other picker holds can’t be used for both', async () => {
    const { user, dummies } = await openPanel([inFile('d83', 1983)], { use: { as: 'outcome', other: { column: 'd83' } } });
    await user.click(within(dummies).getByRole('radio', { name: 'd83 as the outcome' }));
    await expectOff(within(dummies).getByRole('button', { name: 'Use as outcome' }), 'd83 is already the variable of interest.');
  });
});
