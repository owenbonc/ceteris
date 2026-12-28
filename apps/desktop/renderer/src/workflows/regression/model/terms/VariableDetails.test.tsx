// @vitest-environment jsdom
import { READING } from '@ceteris/contracts/reading.test-util';
import type { CleanBlock, Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';
import { addDataset, createProject } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { expectOff } from '../../../../ui/tips.testing';
import * as store from './fake-state.test-util';
import { VariableDetails, useVariableDetails } from './index';

vi.mock('../../../../state', () => import('./fake-state.test-util'));

const hash = 'a'.repeat(64);
const sq: TermRecipe = { id: 'sq', name: 'tenursq', kind: 'power', inputs: ['tenure'], params: { power: 2 } };
const wage1: Dataset = {
  meta: {
    name: 'WAGE1',
    format: 'sample',
    rows: 526,
    hash,
    reading: READING,
    columns: [
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'tenure', kind: 'numeric' },
    ],
  },
  clean: [],
  terms: [sq],
  overlap: [],
  recipeHistory: [],
  panel: null,
};
const dataset = () => store.project().datasets[0];

/** A tray of two variables, each opening its card as the tray and the equation will. */
function Tray() {
  const details = useVariableDetails();
  const refs: [string, VariableRef][] = [
    ['tenure', { column: 'tenure' }],
    ['tenursq', { term: 'sq' }],
  ];
  return (
    <>
      {refs.map(([name, ref]) => (
        <button key={name} type="button" {...details.trigger(ref)}>
          {name}
        </button>
      ))}
      {details.shown && <VariableDetails dataset={hash} variable={details.shown.variable} anchor={details.shown.anchor} onClose={details.close} />}
    </>
  );
}

beforeEach(() => {
  store.seed(addDataset(createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T10:00:00.000Z' }), { dataset: wage1, now: '2026-12-13T10:00:00.000Z' }).project);
  store.answer((type, payload) => {
    if (type === 'applyPipeline') return { meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
    const [column] = payload.columns as { name: string }[];
    const histogram = { edges: [], counts: [] };
    return { columns: [{ kind: 'numeric', name: column?.name, count: 526, missing: 0, mean: 5.104, sd: 7.224, min: 0, q1: 0, median: 2, q3: 7, max: 44, histogram }], correlations: { columns: [], matrix: [] }, scatter: [] };
  });
});
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.useRealTimers();
});

describe('the variable details card', () => {
  test('opens after 2 seconds of hover, not before, and closes when the pointer leaves', () => {
    vi.useFakeTimers();
    render(<Tray />);
    const tenure = screen.getByRole('button', { name: 'tenure' });
    fireEvent.pointerEnter(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1900); });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
    fireEvent.pointerLeave(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  test('says under its numbers that a variable never changes within the panel’s unit, by the name the unit has now', async () => {
    const project = createProject({ id: 'p', name: 'p', track: 'data-first', now: '2026-12-13T10:00:00.000Z' });
    const rename: CleanBlock = { id: 'r', enabled: true, kind: 'rename', params: { from: 'educ', to: 'person' } };
    store.seed(addDataset(project, { dataset: { ...wage1, clean: [rename], panel: { unit: 'educ', time: null } }, now: '2026-12-13T10:00:00.000Z' }).project);
    const asked: unknown[] = [];
    let constant = true;
    store.answer((type, payload) => {
      if (type === 'applyPipeline') return { meta: wage1.meta, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), effects: [], warnings: [] };
      asked.push(payload.unit);
      return { columns: [{ kind: 'numeric', name: 'tenure', count: 526, missing: 0, mean: 5.104, sd: 7.224, min: 0, q1: 0, median: 2, q3: 7, max: 44, histogram: { edges: [], counts: [] }, unitConstant: constant }], correlations: { columns: [], matrix: [] }, scatter: [] };
    });
    const user = userEvent.setup();
    const { unmount } = render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenure' }));
    const said = await screen.findByText(/Never changes within/);
    expect(said.textContent).toBe('Never changes within person, so fixed effects can’t estimate it');
    expect(asked).toEqual(['person']);
    unmount();
    constant = false;
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenure' }));
    await screen.findByText('5.104');
    expect(screen.queryByText(/Never changes within/)).toBeNull();
  });

  test('a press cancels the pending hover and opens nothing while the button is down; the release of a click opens it at once', () => {
    vi.useFakeTimers();
    render(<Tray />);
    const tenure = screen.getByRole('button', { name: 'tenure' });
    fireEvent.pointerEnter(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(1000); });
    fireEvent.pointerDown(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByRole('dialog')).toBeNull();
    // Held down and carried onto another variable, as a drag does: still nothing.
    const square = screen.getByRole('button', { name: 'tenursq' });
    fireEvent.pointerEnter(square, { pointerType: 'mouse', buttons: 1 });
    act(() => { vi.advanceTimersByTime(5000); });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.pointerUp(window, { pointerType: 'mouse' });
    fireEvent.click(tenure);
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
  });

  test('a button pressed elsewhere and carried onto a variable opens nothing, however long; released, a fresh 2 seconds does', () => {
    vi.useFakeTimers();
    render(<Tray />);
    const tenure = screen.getByRole('button', { name: 'tenure' });
    fireEvent.pointerEnter(tenure, { pointerType: 'mouse', buttons: 1 });
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.pointerUp(window, { pointerType: 'mouse' });
    fireEvent.pointerLeave(tenure, { pointerType: 'mouse' });
    fireEvent.pointerEnter(tenure, { pointerType: 'mouse', buttons: 0 });
    act(() => { vi.advanceTimersByTime(1900); });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
  });

  test('with a card open, resting on another variable swaps to its card at once (only the first card waits)', () => {
    vi.useFakeTimers();
    render(<Tray />);
    fireEvent.click(screen.getByRole('button', { name: 'tenure' }));
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
    fireEvent.pointerEnter(screen.getByRole('button', { name: 'tenursq' }), { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(0); });
    expect(screen.getByRole('dialog', { name: 'tenursq, details' })).toBeTruthy();
  });

  test('Enter opens it at once from the keyboard', async () => {
    const user = userEvent.setup();
    render(<Tray />);
    screen.getByRole('button', { name: 'tenure' }).focus();
    await user.keyboard('{Enter}');
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
  });

  test('opens at once on a click with the engine’s summary, and Escape closes it', async () => {
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenure' }));
    const card = screen.getByRole('dialog', { name: 'tenure, details' });
    expect(card.textContent).toContain('numeric');
    await waitFor(() => {
      expect(card.textContent).toContain('Mean5.104');
    });
    expect(card.textContent).toContain('SD7.224');
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(screen.queryByRole('dialog')).toBeNull();
    });
  });

  test('a mean of years has no thousands separator', async () => {
    store.answer(() => ({ columns: [{ kind: 'numeric', name: 'tenure', count: 526, missing: 0, mean: 1979.5, sd: 2.3, min: 1976, q1: 1977, median: 1979, q3: 1981, max: 1983, whole: true, histogram: { edges: [], counts: [] } }], correlations: { columns: [], matrix: [] }, scatter: [] }));
    render(<Tray />);
    fireEvent.click(screen.getByRole('button', { name: 'tenure' }));
    await waitFor(() => { expect(screen.getByRole('dialog', { name: 'tenure, details' }).textContent).toContain('Mean1979.500'); });
  });

  test('renaming a column adds a Rename block to Clean, and the recipes built on it follow', async () => {
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenure' }));
    const name = screen.getByRole('textbox', { name: /^Name of tenure/ });
    await user.clear(name);
    await user.type(name, 'job_tenure');
    expect(screen.getByText(/Adds a Rename block to Clean/)).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Rename' }));
    await waitFor(() => {
      expect(dataset()?.clean).toMatchObject([{ kind: 'rename', enabled: true, params: { from: 'tenure', to: 'job_tenure' } }]);
    });
    expect(dataset()?.terms[0]?.inputs).toEqual(['job_tenure']);
  });

  test('the Enter that ends an input method’s composition neither renames the variable nor saves its description', async () => {
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenure' }));
    const fields = [
      [screen.getByRole('textbox', { name: /^Name of tenure/ }), 'job_tenure'],
      [screen.getByRole('textbox', { name: 'Description of tenure' }), 'years in the job'],
    ] as const;
    for (const [field, value] of fields) {
      fireEvent.change(field, { target: { value } });
      fireEvent.keyDown(field, { key: 'Enter', isComposing: true });
    }
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    expect(dataset()?.clean).toEqual([]);
    expect(dataset()?.meta.columns[1]?.description).toBeUndefined();
    for (const [field] of fields) fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => { expect(dataset()?.clean).toHaveLength(1); });
  });

  test('a built variable renames only its label, and a changed recipe is a new recipe with a name of its own', async () => {
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenursq' }));
    expect(screen.getByText('square of tenure')).toBeTruthy();
    const name = screen.getByRole('textbox', { name: /^Name of tenursq/ });
    await user.clear(name);
    await user.type(name, 'tenure_sq{Enter}');
    await waitFor(() => {
      expect(dataset()?.terms).toMatchObject([{ id: 'sq', name: 'tenure_sq', kind: 'power' }]);
    });
    expect(dataset()?.clean).toEqual([]);

    await user.click(screen.getByRole('button', { name: 'Change the recipe' }));
    await expectOff(screen.getByRole('button', { name: 'Save' }), 'Nothing has changed yet.');
    await user.click(screen.getByRole('radio', { name: 'Cube' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveProperty('value', 'tenure_cu');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(dataset()?.terms).toMatchObject([{ name: 'tenure_cu', kind: 'power', params: { power: 3 } }]);
    });
    expect(dataset()?.terms[0]?.id).not.toBe('sq');
  });

  test('an unused built variable can be deleted; one in use says why not, and the equation’s card says what it loses', async () => {
    const user = userEvent.setup();
    const shown = render(<VariableDetails dataset={hash} variable={{ term: 'sq' }} anchor={document.body} onClose={() => undefined} inEquation />);
    expect(screen.getByText('It leaves the equation too.')).toBeTruthy();
    shown.unmount();
    const ix: TermRecipe = { id: 'ix', name: 'sq_educ', kind: 'interaction', inputs: ['tenursq', 'educ'], params: {} };
    store.seed({ ...store.project(), datasets: [{ ...wage1, terms: [sq, ix] }] });
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenursq' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    expect(screen.getByText('Can’t be deleted: sq_educ is built from it.')).toBeTruthy();
    store.seed({ ...store.project(), datasets: [{ ...wage1, terms: [sq] }] });
    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Delete' })).toBeTruthy();
    });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(dataset()?.terms).toEqual([]);
    });
  });

  test('after the first estimate, what the variable of interest is built from offers no recipe change (criterion 5)', async () => {
    const ix: TermRecipe = { id: 'ix', name: 'sq_educ', kind: 'interaction', inputs: ['tenursq', 'educ'], params: {} };
    const project = store.project();
    const thread = {
      id: 't',
      dataset: hash,
      estimand: { text: 'q', outcome: { column: 'educ' }, focus: { term: 'ix' }, unit: null, reading: null, expected: null },
      smallSample: false,
      lockedRunId: null,
      reached: ['estimand' as const],
      lockLog: [],
      cards: [],
      robustness: {},
      released: [],
    };
    store.seed({ ...project, datasets: [{ ...wage1, terms: [sq, ix] }], threads: [thread] });
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenursq' }));
    expect(screen.getByRole('button', { name: 'Change the recipe' })).toBeTruthy();
    const run = { id: 'r', threadId: 't', createdAt: '2026-12-13T10:00:00.000Z', spec: { outcome: 'educ', regressors: ['sq_educ'], estimator: { kind: 'ols' as const }, se: 'HC1' as const }, pipelineHash: 'b'.repeat(64), recipeHash: 'c'.repeat(64), panel: null, columnRecipes: {}, tests: [] };
    store.seed({ ...store.project(), runs: [run] });
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Change the recipe' })).toBeNull();
    });
    expect(screen.getByText(/so its recipe is fixed/)).toBeTruthy();
  });
});
