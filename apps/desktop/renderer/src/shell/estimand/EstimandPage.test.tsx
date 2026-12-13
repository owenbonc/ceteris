// @vitest-environment jsdom
import type { Dataset, Estimand, LogEntry, Project } from '@ceteris/contracts';
import { addDataset, createProject, editEstimand, lock, newEstimand, recordRun, type Change } from '@ceteris/project';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test, vi } from 'vitest';
import * as store from '../../workflows/regression/model/terms/fake-state.test-util';
import { EstimandPage } from './EstimandPage';

vi.mock('../../state', () => import('../../workflows/regression/model/terms/fake-state.test-util'));

const hash = 'a'.repeat(64);
const at = (minute: number) => `2026-12-13T14:${String(minute).padStart(2, '0')}:00.000Z`;
const wage1: Dataset = {
  meta: {
    name: 'WAGE1',
    format: 'sample',
    rows: 526,
    hash,
    columns: [
      { name: 'lwage', kind: 'log', recipe: { kind: 'log', inputs: ['wage'], params: {} } },
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'female', kind: 'binary' },
    ],
  },
  clean: [],
  terms: [],
  overlap: [],
  recipeHistory: [],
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
const next = () => screen.queryByRole('button', { name: 'Next: Model' });

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe('the Estimand page', () => {
  test('offers Next to Model only once the outcome, variable of interest, reading and expected sign are set', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(unchanged(editEstimand(current(), { threadId: 't1', estimand: { ...filled, focus: null } })));
    });
    store.seed(project, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    expect(next()).toBeNull();
    await user.click(screen.getByRole('radio', { name: 'Causal effect' }));
    await user.click(screen.getByRole('radio', { name: 'Positive' }));
    expect(next()).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Variable of interest: choose a variable' }));
    await user.click(await screen.findByRole('menuitem', { name: /^educ/ }));
    expect(store.project().threads[0]?.estimand.focus).toEqual({ column: 'educ' });
    const button = await screen.findByRole('button', { name: 'Next: Model' });
    await user.click(button);
    await waitFor(() => {
      expect(store.actions.reach).toHaveBeenCalledWith({ screen: 'estimand', threadId: 't1', step: 'model' });
    });
    expect(store.project().threads[0]?.estimand).toMatchObject({ reading: 'causal', expected: { sign: '+' } });
  });

  test('Enter in the question saves it and keeps the focus in the field, so the same key press activates nothing else', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(unchanged(editEstimand(current(), { threadId: 't1', estimand: { ...filled, reading: 'causal', expected: { sign: '+', at: at(2) } } })));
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

  test('after the first estimate, the outcome, variable of interest, reading and expected sign are shown, not picked', async () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      apply(unchanged(editEstimand(current(), { threadId: 't1', estimand: { ...filled, reading: 'causal', expected: { sign: '+', at: at(3) } } })));
      const run = { id: 'A', threadId: 't1', createdAt: at(4), spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(4) }));
    });
    store.seed(project, log);
    const user = userEvent.setup();
    render(<EstimandPage threadId="t1" />);
    expect(screen.queryByRole('button', { name: /^Outcome:/ })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Variable of interest:/ })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Positive' })).toBeNull();
    expect(screen.queryByRole('radio', { name: 'Descriptive association' })).toBeNull();
    expect(within(screen.getByRole('group', { name: 'Variable of interest' })).getByText('educ')).toBeTruthy();
    const reading = screen.getByRole('group', { name: /^Reading/ });
    expect(reading.textContent).toContain('Causal effect');
    expect(within(reading.closest('.field') as HTMLElement).getByRole('button', { name: 'Why: The estimand comes first' })).toBeTruthy();
    expect(screen.getByText(/were fixed at the first estimate, .*2026.*\d\d:\d\d$/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'New estimand to change them' }));
    expect(store.actions.newEstimand).toHaveBeenCalledWith(question, hash);
  });

  test('an estimand started after another’s look says it is exploratory while it is written', () => {
    const { project, log } = story((apply, current) => {
      apply(newEstimand(current(), { threadId: 't1', text: question, dataset: hash, now: at(2) }));
      const run = { id: 'A', threadId: 't1', createdAt: at(3), spec: { outcome: 'lwage', regressors: ['educ'], se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), tests: [] };
      apply(recordRun(current(), { run, clean: [], terms: [], n: 526, now: at(3) }));
      apply(lock(current(), { threadId: 't1', runId: 'A', openCards: [], now: at(4) }));
      apply({ project: current(), entries: [{ type: 'look', at: at(4), runId: 'A', threadId: 't1' }] });
      apply(newEstimand(current(), { threadId: 't2', text: 'Is the return higher for women?', dataset: hash, now: at(5) }));
    });
    store.seed(project, log);
    render(<EstimandPage threadId="t2" />);
    expect(screen.getByRole('note').textContent).toContain(`Exploratory. This estimand was started after seeing the result of “${question}”.`);
    cleanup();
    render(<EstimandPage threadId="t1" />);
    expect(screen.queryByRole('note')).toBeNull();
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
    expect(await screen.findByText('log_educ leaves out the rows where educ is zero or less: as the outcome, that selects the sample on y.')).toBeTruthy();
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
});
