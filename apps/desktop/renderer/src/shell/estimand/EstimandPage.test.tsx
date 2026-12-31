// @vitest-environment jsdom
import { READING } from '@ceteris/contracts/reading.test-util';
import type { Dataset, Estimand, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, confirmCard, createProject, editEstimand, lock, newEstimand, reach, recordRun, setCard, setColumnType, threadOf, unlock, type Change } from '@ceteris/project';
import { EngineError } from '@ceteris/engine-bridge';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as store from '../../workflows/regression/model/terms/fake-state.test-util';
import { clock } from '../../ui/format';
import { EstimandPage } from './EstimandPage';

const explanations = vi.hoisted((): { level: 'concise' | 'detailed' } => ({ level: 'concise' }));
vi.mock('../../state', async () => {
  const fake = await import('../../workflows/regression/model/terms/fake-state.test-util');
  return { ...fake, useSettings: () => ({ ...fake.useSettings(), explanations: explanations.level }) };
});

const hash = 'a'.repeat(64);
const at = (minute: number) => `2026-12-13T14:${String(minute).padStart(2, '0')}:00.000Z`;
const wage1: Dataset = {
  meta: {
    name: 'WAGE1',
    format: 'sample',
    rows: 526,
    hash,
    reading: READING,
    columns: [
      { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'female', kind: 'binary' },
      { name: 'exper', kind: 'numeric' },
      { name: 'expersq', kind: 'numeric', recipe: { kind: 'power', inputs: ['exper'], params: { power: 2 } } },
      { name: 'married', kind: 'binary' },
      { name: 'marrfem', kind: 'binary' },
      { name: 'singfem', kind: 'binary', recipe: { kind: 'other', inputs: ['female'], params: {} } },
      { name: 'status', kind: 'categorical' },
      { name: 'singmale', kind: 'binary' },
    ],
  },
  clean: [],
  terms: [],
  overlap: [],
  recipeHistory: [],
  panel: null,
};
const question = 'What is the effect of education on wages?';
const filled: Estimand = { text: question, outcome: { column: 'lwage' }, focus: { column: 'educ' }, unit: 'person', reading: null, expected: null };

/** A project replayed through its own operations, collecting the log as the store appends it. */
function story(build: (apply: (change: Change) => Project, project: () => Project) => void): { project: Project; log: LogEntry[] } {
  let project = createProject({ id: 'p', name: 'p', track: 'data-first', now: at(0) });
  const log: LogEntry[] = [];
  const apply = (change: Change) => {
    project = change.project;
    log.push(...change.entries);
    return project;
  };
  apply(addDataset(project, { dataset: wage1, now: at(1) }));
  build(apply, () => project);
  return { project, log };
}
const unchanged = (project: Project): Change => ({ project, entries: [] });
const next = () => screen.getByRole('button', { name: 'Next: Model' });
/** What Next: Model still waits for, or null once it can be pressed. */
const waiting = () => next().getAttribute('aria-description');
const noOthers = () => screen.queryByRole('button', { name: 'No others' });
/**
 * The engine for these tests: the dataset's frame, the columns the data show are built from each hidden name, those of
 * them found only by nesting, and those an exact form builds from another, so a release of them alone does nothing.
 */
const engine = (inferred: Record<string, string[]> = {}, releasable: string[] = [], exactFrom: Record<string, string> = {}) => {
  store.answer((type, payload) => {
    if (type === 'applyPipeline') return { meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
    if (type === 'builtFromFocus') {
      // As the engine does, a name sent back as a seed is never new again.
      const focus = payload.focus as string[];
      const released = payload.released as string[];
      const joins = (name: string) => !released.includes(name) || focus.includes(exactFrom[name] ?? '');
      const built = focus.flatMap((name) => inferred[name] ?? []).filter((name) => !focus.includes(name) && joins(name));
      return { built, releasable: built.filter((name) => releasable.includes(name)) };
    }
    throw new Error(`The test engine has no answer for ${type}.`);
  });
};
const ready = (focus: Estimand['focus']): Estimand => ({ ...filled, focus, reading: 'causal', expected: { sign: '+', at: at(2) } });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  explanations.level = 'concise';
  vi.useRealTimers();
});

describe('the Estimand page', () => {
  test('Next: Model is always there, off with what is still needed until the page is complete', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: { ...filled, focus: null }, now: at(0) }));
    });
    store.seed(project, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    expect(waiting()).toBe('Still needed: variable of interest, reading, expected sign');
    await user.click(next());
    expect(store.actions.reach).not.toHaveBeenCalled();
    await user.click(screen.getByRole('radio', { name: 'Causal effect' }));
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    expect(waiting()).toBe('Still needed: variable of interest');

    await user.click(screen.getByRole('button', { name: 'Variable of interest: choose a variable' }));
    await user.click(await screen.findByRole('menuitem', { name: /^educ/ }));
    expect(store.project().threads[0]?.estimand.focus).toEqual({ column: 'educ' });
    const answer = await screen.findByRole('button', { name: 'No others' });
    expect(waiting()).toBe('Still needed: No others, once every term built from educ is listed');
    await user.click(answer);
    await waitFor(() => { expect(waiting()).toBeNull(); });
    await user.click(next());
    await waitFor(() => {
      expect(store.actions.reach).toHaveBeenCalledWith({ screen: 'estimand', threadId: 't1', step: 'model' });
    });
    expect(store.project().threads[0]?.estimand).toMatchObject({ reading: 'causal', expected: { sign: '+' } });
  });

  test.each([
    ['lwage', 'outcome', 'Outcome: choose a variable'],
    ['educ', 'variable of interest', 'Variable of interest: choose a variable'],
  ])('%s made categorical on Data before the first estimate is asked for again as the %s', (column, needed, picker) => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: ready({ column: 'educ' }), now: at(0) }));
      apply(unchanged(setCard(current(), { threadId: 't1', card: confirmCard(threadOf(current(), 't1')) })));
      apply(unchanged(setColumnType(current(), { dataset: hash, column, type: { kind: 'categorical' } })));
    });
    store.seed(project, log);
    render(<EstimandPage threadId="t1" />);
    expect(waiting()).toBe(`Still needed: ${needed}`);
    expect(screen.getByRole('button', { name: picker })).toBeTruthy();
    expect(screen.getByRole('note').textContent).toContain('counts as planned if you set');
  });

  test('Enter in the question saves it and keeps the focus in the field, so the same key press activates nothing else', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: { ...filled, reading: 'causal', expected: { sign: '+', at: at(2) } }, now: at(0) }));
    });
    store.seed(project, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    const field = screen.getByRole('textbox', { name: 'Question' });
    await user.clear(field);
    await user.type(field, 'Does schooling raise wages?{Enter}');
    expect(store.project().threads[0]?.estimand.text).toBe('Does schooling raise wages?');
    expect(document.activeElement).toBe(field);
    expect(store.actions.reach).not.toHaveBeenCalled();
  });

  test.each([
    ['today: the time alone', new Date(at(4))],
    ['another day: the date with the time', new Date(Date.parse(at(4)) + 2 * 86_400_000)],
  ])('the line fixing the estimand at the first estimate dates it as the clock does, %s', (_, now) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(now);
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: filled, now: at(3) }));
      const run = { id: 'A', threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(4) }));
    });
    store.seed(project, log);
    render(<EstimandPage threadId="t1" />);
    expect(screen.getByText(`Outcome, variable of interest, reading and sign were fixed at the first estimate, ${clock(at(4), now)}`)).toBeTruthy();
  });

  test('after the first estimate, the outcome, variable of interest, reading and expected sign are shown, not picked, whatever type the outcome’s column has since', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: { ...filled, reading: 'causal', expected: { sign: '+', at: at(3) } }, now: at(0) }));
      const run = { id: 'A', threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(4) }));
      apply(unchanged(setCard(current(), { threadId: 't1', card: confirmCard(threadOf(current(), 't1')) })));
      apply(unchanged(setColumnType(current(), { dataset: hash, column: 'lwage', type: { kind: 'categorical' } })));
    });
    store.seed(project, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    expect(screen.queryByRole('button', { name: /^Outcome:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Variable of interest:/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Positive' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Descriptive association' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Variable of interest' })).getByText('educ')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: /^Outcome/ })).getByText('lwage')).toBeTruthy();
    expect(waiting()).toBeNull();
    const reading = screen.getByRole('group', { name: /^Reading/ });
    expect(reading.textContent).toContain('Causal effect');
    expect(within(reading.closest('.field') as HTMLElement).getByRole('button', { name: 'Why: The estimand comes first' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Change in a new estimand' }));
    expect(store.actions.newEstimand).toHaveBeenCalledWith(question, hash);
  });

  test('P2.1: an estimand set after another’s look says it is exploratory until its first estimate, and one set before says it is planned', async () => {
    const { project, log } = story((apply, current) => {
      for (const threadId of ['t1', 't3']) {
        apply(newEstimand(current(), { threadId, text: question, dataset: hash, now: at(2) }));
        apply(editEstimand(current(), { threadId, estimand: filled, now: at(2) }));
      }
      apply({ project: reach(current(), { threadId: 't3', step: 'model' }), entries: [] });
      const run = { id: 'A', threadId: 't1', createdAt: at(3), spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(3) }));
      apply(lock(current(), { threadId: 't1', runId: 'A', openCards: [], now: at(4), log: [] }));
      apply({ project: current(), entries: [{ type: 'look', at: at(4), runId: 'A', threadId: 't1' }] });
      apply(newEstimand(current(), { threadId: 't2', text: 'Is the return higher for women?', dataset: hash, now: at(5) }));
    });
    store.seed(project, log);
    render(<EstimandPage threadId="t2" />);
    expect(screen.getByRole('note').textContent).toContain(`Exploratory. This estimand’s question, outcome, variable of interest and dataset weren’t all set for good before you saw the result of “${question}”.`);
    cleanup();
    render(<EstimandPage threadId="t1" />);
    expect(screen.queryByRole('note')).toBeNull();
    cleanup();
    // t3 is written, was opened on Model, and isn't estimated: its variable of interest can still change.
    const user = userEvent.setup();
    render(<EstimandPage threadId="t3" />);
    expect(screen.getByRole('note').textContent).toContain('This estimand counts as planned');
    await user.click(screen.getByRole('button', { name: /^Variable of interest: educ/ }));
    await user.click(await screen.findByRole('menuitem', { name: /^female/ }));
    await waitFor(() => {
      expect(screen.getAllByRole('note')[0]?.textContent).toContain('Exploratory. ');
    });
  });

  test('picking as the outcome a log that leaves rows out warns that it selects the sample on y', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
    });
    const logged = { id: 'lw', name: 'log_educ', kind: 'log' as const, inputs: ['educ'] as [string], params: { dropNonPositive: true } };
    store.seed({ ...project, datasets: project.datasets.map((d) => ({ ...d, terms: [logged] })) }, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    expect(screen.queryByText(/selects the sample on y/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Outcome: choose a variable' }));
    await user.click(await screen.findByRole('menuitem', { name: /^log_educ/ }));
    expect((await screen.findByText(/selects the sample on y/)).textContent).toBe('log_educ leaves out the rows where educ is zero or less: as the outcome, that selects the sample on y.');
  });

  test('Build a term makes a term that becomes the variable of interest', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: 'Is the return to education higher for women?', dataset: hash, now: at(2) }));
    });
    store.seed(project, log);
    store.answer(() => ({ meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] }));
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    await user.click(screen.getByRole('button', { name: 'Variable of interest: choose a variable' }));
    await user.click(await screen.findByRole('menuitem', { name: /Build a term/ }));
    const builder = await screen.findByRole('dialog', { name: 'New variable' });
    await user.click(within(builder).getByRole('tab', { name: 'Interaction' }));
    const panel = within(builder).getByRole('tabpanel', { name: 'Interaction' });
    await user.click(within(panel).getByRole('combobox', { name: 'First variable' }));
    await user.click(await screen.findByRole('option', { name: /^educ/ }));
    await user.click(within(panel).getByRole('combobox', { name: 'Second variable' }));
    await user.click(await screen.findByRole('option', { name: /^female/ }));
    await user.click(within(panel).getByRole('button', { name: 'Use as variable of interest' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New variable' })).toBeNull();
    });
    const [recipe] = store.project().datasets[0]?.terms ?? [];
    expect(recipe).toMatchObject({ name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'] });
    await waitFor(() => {
      expect(store.project().threads[0]?.estimand.focus).toEqual({ term: recipe?.id });
    });
    expect(screen.getByRole('button', { name: 'Variable of interest: educ_female' })).toBeTruthy();
  });

  test('Build a term makes the log of a column that becomes the outcome, and leaves the variable of interest alone', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand: { ...filled, outcome: null }, now: at(0) }));
    });
    store.seed(project, log);
    store.answer(() => ({ meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] }));
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    await user.click(screen.getByRole('button', { name: 'Outcome: choose a variable' }));
    await user.click(await screen.findByRole('menuitem', { name: /Build a term/ }));
    const panel = within(await screen.findByRole('dialog', { name: 'New variable' })).getByRole('tabpanel', { name: 'Log' });
    await user.click(within(panel).getByRole('combobox', { name: 'Variable to log' }));
    await user.click(await screen.findByRole('option', { name: 'exper' }));
    const use = await within(panel).findByRole('button', { name: 'Use as outcome' });
    await waitFor(() => { expect(use.getAttribute('aria-disabled')).not.toBe('true'); });
    await user.click(use);
    await waitFor(() => {
      const [recipe] = store.project().datasets[0]?.terms ?? [];
      expect(recipe).toMatchObject({ kind: 'log', inputs: ['exper'] });
      expect(store.project().threads[0]?.estimand).toMatchObject({ outcome: { term: recipe?.id }, focus: filled.focus });
    });
  });
});

describe('other terms built from the variable of interest', () => {
  const page = (estimand: Estimand, more: (apply: (change: Change) => Project, current: () => Project) => void = () => undefined, dataset: Partial<Dataset> = {}) => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(editEstimand(current(), { threadId: 't1', estimand, now: at(0) }));
      more(apply, current);
    });
    store.seed({ ...project, datasets: project.datasets.map((d) => ({ ...d, ...dataset })) }, log);
    render(<EstimandPage threadId="t1" />);
    return userEvent.setup();
  };
  const section = () => screen.getByRole('region', { name: /^Are there other terms built from/ });
  /** Each row as its name and its reason. */
  const rows = async () =>
    [...(await within(section()).findByRole('list', { name: /^Terms built from/ })).querySelectorAll('li')].map((li) => [...li.querySelectorAll(':scope > span')].map((part) => part.textContent).join(': '));

  test('asks with the variable’s name, lists what is known with its reason, and no row can be removed', async () => {
    engine({ female: ['marrfem'] });
    const term = { id: 'i1', name: 'exper_female', kind: 'interaction' as const, inputs: ['exper', 'female'] as [string, string], params: {} };
    page(ready({ column: 'female' }), undefined, { terms: [term] });
    expect(screen.getByRole('heading', { level: 2, name: 'Are there other terms built from female?' })).toBeTruthy();
    expect(section().querySelector('.est-built-why')?.textContent).toMatch(/^Their results stay hidden with female’s until you lock the model\./);
    expect(within(section()).getByRole('button', { name: 'Why: Terms built from your variable of interest' })).toBeTruthy();
    await waitFor(async () => {
      expect(await rows()).toEqual(['exper_female: exper × female', 'marrfem: found in the data', 'singfem: built from female']);
    });
    expect([...section().querySelectorAll('li > .small')].map((r) => [...r.querySelectorAll('bdi')].map((b) => b.textContent))).toEqual([['exper', 'female'], [], ['female']]);
    expect(within(within(section()).getByRole('list')).queryAllByRole('button')).toHaveLength(0);
    expect(within(section()).queryByText('expersq')).toBeNull();
  });

  test('No others completes the page; another variable of interest asks again', async () => {
    engine({ female: ['marrfem'] });
    const user = page(ready({ column: 'female' }));
    expect(waiting()).toContain('No others');
    await user.click(await screen.findByRole('button', { name: 'No others' }));
    expect(store.project().threads[0]?.cards).toEqual([{ card: 'built-from', status: 'reasoned', answers: { focus: { column: 'female' }, dataset: hash } }]);
    await waitFor(() => { expect(waiting()).toBeNull(); });
    expect(noOthers()).toBeNull();
    expect(document.activeElement).toBe(within(section()).getByRole('status'));
    expect(document.activeElement?.textContent).toBe('No others, confirmed');

    await user.click(screen.getByRole('button', { name: 'Variable of interest: female' }));
    await user.click(await screen.findByRole('menuitem', { name: /^educ/ }));
    expect(await screen.findByText('None found in this dataset.')).toBeTruthy();
    expect(waiting()).toContain('No others');
    expect(await screen.findByRole('button', { name: 'No others' })).toBeTruthy();
  });

  test('Add a term adds built from to what a column has, never its type or form, the outcome included, and asks nothing again', async () => {
    engine();
    const user = page(ready({ column: 'educ' }));
    expect(await screen.findByText('None found in this dataset.')).toBeTruthy();
    await user.click(await screen.findByRole('button', { name: 'No others' }));
    await waitFor(() => { expect(waiting()).toBeNull(); });
    const column = (name: string) => store.project().datasets[0]?.meta.columns.find((c) => c.name === name);

    await user.click(within(section()).getByRole('combobox', { name: 'Add a term built from educ' }));
    await user.click(await screen.findByRole('option', { name: /^lwage/ }));
    expect(store.actions.addBuiltFrom).toHaveBeenCalledWith(hash, 'lwage', 'educ');
    expect(column('lwage')).toEqual({ name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } });
    await user.click(within(section()).getByRole('combobox', { name: 'Add a term built from educ' }));
    await user.click(await screen.findByRole('option', { name: /^married/ }));
    expect(column('married')).toEqual({ name: 'married', kind: 'binary', recipe: { kind: 'other', inputs: ['educ'], params: {} } });
    await waitFor(async () => {
      expect(await rows()).toEqual(['lwage: built from educ', 'married: built from educ']);
    });
    expect(next()).toBeTruthy();
    expect(noOthers()).toBeNull();
  });

  test('a built term as the variable of interest: an added column is built from it by its name', async () => {
    engine();
    const term = { id: 'i1', name: 'educ_female', kind: 'interaction' as const, inputs: ['educ', 'female'] as [string, string], params: {} };
    const user = page(ready({ term: 'i1' }), undefined, { terms: [term] });
    await user.click(await within(section()).findByRole('combobox', { name: 'Add a term built from educ_female' }));
    await user.click(await screen.findByRole('option', { name: /^married/ }));
    expect(store.actions.addBuiltFrom).toHaveBeenCalledWith(hash, 'married', 'educ_female');
  });

  test('when the engine can’t check the data, the recorded recipes are listed with why, and No others still answers', async () => {
    store.answer(() => {
      throw new Error('The engine stopped.');
    });
    page(ready({ column: 'female' }));
    expect(await within(section()).findByText(/Couldn’t check the data, so only recorded recipes are listed: The engine stopped\./)).toBeTruthy();
    expect(await rows()).toEqual(['singfem: built from female']);
    expect(await screen.findByRole('button', { name: 'No others' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
  });

  test.each(['applyPipeline', 'builtFromFocus'])('when the engine gave no answer to %s, Try again asks again in place, and keyboard focus stays in the section (section 8)', async (unanswered) => {
    store.answer((type) => {
      if (type === unanswered) throw new EngineError({ kind: 'stopped', message: 'No answer.' });
      return { meta: wage1.meta, pipelineHash: 'd'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
    });
    const user = page(ready({ column: 'female' }));
    const again = await within(section()).findByRole('button', { name: 'Try again' });
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const { request } = store.engine;
    store.engine.request.mockImplementationOnce(async (...asked) => {
      await promise;
      return request(...asked);
    });
    engine({ female: ['marrfem'] });
    again.focus();
    await user.keyboard('{Enter}');
    expect(document.activeElement).toBe(section());
    // Gone as it is pressed, before the answer comes.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull();
    resolve(undefined);
    await waitFor(async () => { expect(await rows()).toHaveLength(2); });
    expect(screen.queryByText(/Couldn’t check the data/)).toBeNull();
    expect(document.activeElement).toBe(section());
  });

  test('a row found only by nesting carries a tick: unticked it is released and stays listed, ticked back it hides again, and No others holds', async () => {
    engine({ female: ['marrfem', 'status'] }, ['status']);
    const user = page(ready({ column: 'female' }));
    await waitFor(async () => {
      expect(await rows()).toEqual(['marrfem: found in the data', 'singfem: built from female', 'status: every value falls inside one group of female']);
    });
    const list = within(section()).getByRole('list');
    expect(within(list).getAllByRole('checkbox')).toHaveLength(1);
    const tick = () => within(section()).getByRole<HTMLInputElement>('checkbox', { name: 'Hide status with female until the lock' });
    expect(tick().checked).toBe(true);
    await user.click(await screen.findByRole('button', { name: 'No others' }));
    await waitFor(() => { expect(waiting()).toBeNull(); });

    await user.click(tick());
    expect(store.actions.release).toHaveBeenLastCalledWith('t1', 'status', true);
    expect(store.project().threads[0]?.released).toEqual(['status']);
    await waitFor(() => {
      expect(tick().checked).toBe(false);
    });
    expect(await rows()).toHaveLength(3);
    expect(next()).toBeTruthy();
    expect(noOthers()).toBeNull();

    await user.click(tick());
    expect(store.actions.release).toHaveBeenLastCalledWith('t1', 'status', false);
    expect(store.project().threads[0]?.released).toEqual([]);
    await waitFor(() => {
      expect(tick().checked).toBe(true);
    });
    expect(next()).toBeTruthy();
  });

  test('a release is kept by the column’s loaded-file name, so a Rename keeps it on the same column', async () => {
    engine({ female: ['marital'] }, ['marital']);
    const rename = { id: 'r1', enabled: true, kind: 'rename' as const, params: { from: 'status', to: 'marital' } };
    const user = page(ready({ column: 'female' }), undefined, { clean: [rename] });
    await user.click(await within(section()).findByRole('checkbox', { name: 'Hide marital with female until the lock' }));
    expect(store.actions.release).toHaveBeenLastCalledWith('t1', 'status', true);
    await waitFor(() => {
      expect(within(section()).getByRole<HTMLInputElement>('checkbox', { name: 'Hide marital with female until the lock' }).checked).toBe(false);
    });
  });

  test('a row whose release alone changes nothing while its parent stays hidden has no tick and reads hidden with it', async () => {
    engine({ female: ['status'], status: ['singmale'] }, ['status', 'singmale'], { singmale: 'status' });
    page(ready({ column: 'female' }));
    await waitFor(async () => {
      expect(await rows()).toEqual(['singfem: built from female', 'status: every value falls inside one group of female', 'singmale: hidden with status']);
    });
    expect(within(within(section()).getByRole('list')).getAllByRole('checkbox').map((box) => box.getAttribute('aria-label'))).toEqual(['Hide status with female until the lock']);
    const reasons = [...section().querySelectorAll('li > .small')];
    expect(reasons.map((r) => [...r.querySelectorAll('bdi')].map((b) => b.textContent))).toEqual([['female'], ['female'], ['status']]);
    expect(reasons.map((r) => r.getAttribute('title'))).toEqual(reasons.map((r) => r.textContent));
  });

  test('the expected sign’s label and the estimand’s explanation isolate each name in their sentence', () => {
    explanations.level = 'detailed';
    engine();
    page(ready({ column: 'female' }));
    expect(document.querySelector('.est-sign bdi')?.textContent).toBe('female');
    expect([...(screen.getByText('An estimand').parentElement?.querySelectorAll('bdi') ?? [])].map((b) => b.textContent)).toEqual(['female', 'lwage']);
  });

  test('keeps a reading picked while the unit is still being saved, and the sign picked once that save lands', async () => {
    engine();
    page({ ...filled, unit: null });
    // The store's queue: each save waits for the one before it, and lands when the test lets it.
    const land: (() => void)[] = [];
    const saveNow = store.actions.editEstimand.getMockImplementation();
    let last: Promise<unknown> = Promise.resolve();
    const held = (...args: Parameters<typeof store.actions.editEstimand>) => {
      const turn = new Promise<void>((resolve) => land.push(resolve));
      const saved = Promise.all([last, turn]).then(() => saveNow?.(...args));
      last = saved;
      return saved;
    };
    for (let i = 0; i < 3; i += 1) store.actions.editEstimand.mockImplementationOnce(held);
    const user = userEvent.setup();
    await user.type(screen.getByRole('combobox', { name: 'Unit of observation' }), 'person');
    await user.click(screen.getByRole('radio', { name: 'Causal effect' }));
    expect(land).toHaveLength(2);
    land[0]?.();
    await waitFor(() => { expect(store.project().threads[0]?.estimand.unit).toBe('person'); });
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    for (const go of land) go();
    await waitFor(() => { expect(store.project().threads[0]?.estimand.expected?.sign).toBe('+'); });
    expect(store.project().threads[0]?.estimand).toMatchObject({ unit: 'person', reading: 'causal' });
  });

  /** Holds each save until its turn is let go, as the store's queue behind a slow disk. */
  const holdSaves = (saves: number) => {
    const land: (() => void)[] = [];
    const saveNow = store.actions.editEstimand.getMockImplementation();
    let last: Promise<unknown> = Promise.resolve();
    for (let i = 0; i < saves; i += 1) {
      store.actions.editEstimand.mockImplementationOnce((...args) => {
        const turn = new Promise<void>((resolve) => land.push(resolve));
        const saved = Promise.all([last, turn]).then(() => saveNow?.(...args));
        last = saved;
        return saved;
      });
    }
    return () => { for (const go of land) go(); };
  };

  test('keeps what was picked before leaving, when the user comes back and edits on while it is still being saved', async () => {
    engine();
    page({ ...filled, unit: null });
    const land = holdSaves(4);
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Causal effect' }));
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    cleanup();
    render(<EstimandPage threadId="t1" />);
    await user.type(screen.getByRole('textbox', { name: /^Why/ }), 'human capital');
    await user.clear(screen.getByRole('combobox', { name: 'Unit of observation' }));
    await user.type(screen.getByRole('combobox', { name: 'Unit of observation' }), 'person{Enter}');
    land();
    await waitFor(() => { expect(store.project().threads[0]?.estimand.unit).toBe('person'); });
    expect(store.project().threads[0]?.estimand).toMatchObject({ reading: 'causal', expected: { sign: '+', why: 'human capital' } });
  });

  test.each([
    ['Question', 'textbox', 'text'],
    ['Unit of observation', 'combobox', 'unit'],
  ] as const)('Enter in an input method’s composition saves nothing from %s', async (name, role, key) => {
    page({ ...filled, unit: null });
    const before = store.project().threads[0]?.estimand;
    const field = screen.getByRole(role, { name });
    fireEvent.change(field, { target: { value: 'がくせい' } });
    fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    expect(store.project().threads[0]?.estimand).toEqual(before);
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => { expect(store.project().threads[0]?.estimand).toMatchObject({ [key]: 'がくせい' }); });
  });

  test('an edit whose save failed is saved by the next Enter, and never by an edit to another field', async () => {
    engine();
    page({ ...filled, unit: null });
    const user = userEvent.setup();
    const full = () => store.actions.editEstimand.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
    full();
    await user.click(screen.getByRole('radio', { name: 'Causal effect' }));
    await user.clear(screen.getByRole('combobox', { name: 'Unit of observation' }));
    full();
    await user.type(screen.getByRole('combobox', { name: 'Unit of observation' }), 'person{Enter}');
    expect(store.project().threads[0]?.estimand).toMatchObject({ reading: null, unit: null });
    expect(store.actions.fail).toHaveBeenCalledTimes(2);
    await user.keyboard('{Enter}');
    expect(store.project().threads[0]?.estimand).toMatchObject({ reading: null, unit: 'person' });
    expect(screen.getByRole('radio', { name: 'Causal effect' }).getAttribute('aria-checked')).toBe('false');
  });

  const fieldOf = (name: string) => screen.getByRole<HTMLInputElement>(name === 'Question' ? 'textbox' : 'combobox', { name });
  const full = () => store.actions.editEstimand.mockImplementationOnce(() => Promise.reject(new Error('disk full')));
  const saved = () => store.project().threads[0]?.estimand;

  test('leaving a field untouched saves nothing; emptying the unit clears it', async () => {
    engine();
    const user = page(filled);
    await user.clear(fieldOf('Unit of observation'));
    await user.tab();
    expect(saved()?.unit).toBeNull();
    store.actions.editEstimand.mockClear();
    await user.click(fieldOf('Question'));
    await user.tab();
    await user.click(fieldOf('Unit of observation'));
    await user.tab();
    expect(store.actions.editEstimand).not.toHaveBeenCalled();
  });

  test('Next saves the text whose own save failed, and keeps what is typed while it does', async () => {
    engine();
    const user = page(ready({ column: 'educ' }), (apply, current) => {
      apply(unchanged(setCard(current(), { threadId: 't1', card: confirmCard(threadOf(current(), 't1')) })));
    });
    await user.clear(fieldOf('Question'));
    await user.type(fieldOf('Question'), 'Does school pay?');
    full();
    await user.tab();
    expect(saved()?.text).toBe(question);
    const saveNow = store.actions.editEstimand.getMockImplementation();
    const turn = Promise.withResolvers<undefined>();
    store.actions.editEstimand.mockImplementationOnce((...args) => turn.promise.then(() => saveNow?.(...args)));
    await user.click(screen.getByRole('button', { name: 'Next: Model' }));
    await user.type(fieldOf('Question'), ' More?');
    turn.resolve(undefined);
    await waitFor(() => { expect(store.actions.reach).toHaveBeenCalled(); });
    expect(saved()?.text).toBe('Does school pay?');
    expect(fieldOf('Question').value).toBe('Does school pay? More?');
  });

  test('a reason typed before the first estimate and never saved doesn’t stop the question being edited after it', async () => {
    engine();
    const user = page({ ...ready({ column: 'educ' }) });
    await user.type(screen.getByRole('textbox', { name: /^Why/ }), 'human capital');
    full();
    await user.tab();
    cleanup();
    const key = { threadId: 't1', spec: { outcome: 'lwage', regressors: ['educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {} };
    const { project } = recordRun(store.project(), { run: { id: 'A', createdAt: at(5), ...key, tests: [] }, clean: [], terms: [], n: 526, now: at(5) });
    store.seed(project, []);
    store.actions.fail.mockClear();
    render(<EstimandPage threadId="t1" />);
    await user.clear(fieldOf('Question'));
    await user.type(fieldOf('Question'), 'Does school pay?{Enter}');
    await waitFor(() => { expect(saved()?.text).toBe('Does school pay?'); });
    expect(store.actions.fail).not.toHaveBeenCalled();
  });

  test('a reason typed before the sign is saved with the sign', async () => {
    engine();
    const user = page(filled);
    await user.clear(screen.getByRole('textbox', { name: /^Why/ }));
    await user.type(screen.getByRole('textbox', { name: /^Why/ }), 'human capital');
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    expect(saved()?.expected).toMatchObject({ sign: '+', why: 'human capital' });
  });

  test.each([
    [{ focus: { column: 'exper' } }, { outcome: { column: 'lwage' }, focus: null }],
    [{ outcome: { column: 'exper' } }, { outcome: null, focus: { column: 'educ' } }],
  ])('another dataset clears only the variables it lacks, of the estimand as it is once the dataset is picked: %o', async (edit, left) => {
    engine();
    const other: Dataset = { ...wage1, meta: { ...wage1.meta, name: 'WAGE2', hash: 'e'.repeat(64), columns: wage1.meta.columns.filter((c) => c.name !== 'exper') } };
    const user = page(filled, (apply, current) => { apply(addDataset(current(), { dataset: other, now: at(3) })); });
    // The variable picked last is still being saved when the dataset is.
    store.actions.pickDataset.mockImplementationOnce(async () => {
      await store.actions.editEstimand('t1', edit);
    });
    await user.click(screen.getByRole('combobox', { name: /^Dataset/ }));
    await user.click(await screen.findByRole('option', { name: /WAGE2/ }));
    await waitFor(() => { expect(saved()).toMatchObject(left); });
  });

  test('locking and unlocking ask nothing again', async () => {
    engine({ female: ['marrfem'] });
    page(ready({ column: 'female' }), (apply, current) => {
      apply(unchanged(setCard(current(), { threadId: 't1', card: confirmCard(threadOf(current(), 't1')) })));
      const run = { id: 'A', threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['female'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(4) }));
      apply(lock(current(), { threadId: 't1', runId: 'A', openCards: [], now: at(5), log: [] }));
      apply(unlock(current(), { threadId: 't1', now: at(6) }));
    });
    expect(await rows()).toHaveLength(2);
    expect(next()).toBeTruthy();
    expect(noOthers()).toBeNull();
    expect(within(section()).getByRole('status').textContent).toBe('No others, confirmed');
  });
});

