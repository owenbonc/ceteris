// @vitest-environment jsdom
import type { Dataset, TermRecipe, VariableRef } from '@ceteris/contracts';
import { addDataset, createProject } from '@ceteris/project';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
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
    columns: [
      { name: 'educ', kind: 'numeric', description: 'years of education' },
      { name: 'tenure', kind: 'numeric' },
    ],
  },
  clean: [],
  terms: [sq],
  overlap: [],
  logHistory: [],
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
      {details.open && <VariableDetails dataset={hash} variable={details.open.variable} anchor={details.open.anchor} onClose={details.close} />}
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
  test('opens after half a second of hover, not before, and closes when the pointer leaves', () => {
    vi.useFakeTimers();
    render(<Tray />);
    const tenure = screen.getByRole('button', { name: 'tenure' });
    fireEvent.pointerEnter(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(400); });
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => { vi.advanceTimersByTime(150); });
    expect(screen.getByRole('dialog', { name: 'tenure, details' })).toBeTruthy();
    fireEvent.pointerLeave(tenure, { pointerType: 'mouse' });
    act(() => { vi.advanceTimersByTime(300); });
    expect(screen.queryByRole('dialog')).toBeNull();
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

  test('a built variable renames only its label, changes its recipe in place, and can be deleted while unused', async () => {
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
    await user.click(screen.getByRole('radio', { name: 'Cube' }));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => {
      expect(dataset()?.terms).toMatchObject([{ id: 'sq', kind: 'power', params: { power: 3 } }]);
    });

    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => {
      expect(dataset()?.terms).toEqual([]);
    });
  });

  test('a built variable an estimand is about can’t be deleted', async () => {
    const project = store.project();
    store.seed({
      ...project,
      threads: [
        {
          id: 't',
          dataset: hash,
          estimand: { text: 'q', outcome: { column: 'educ' }, focus: { term: 'sq' }, unit: null, reading: null, expected: null },
          smallSample: false,
          lockedRunId: null,
          reached: ['estimand'],
          lockLog: [],
          cards: [],
          robustness: [],
        },
      ],
    });
    const user = userEvent.setup();
    render(<Tray />);
    await user.click(screen.getByRole('button', { name: 'tenursq' }));
    expect(screen.getByRole('dialog', { name: 'tenursq, details' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
  });
});
