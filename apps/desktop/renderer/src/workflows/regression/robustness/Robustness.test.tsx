// @vitest-environment jsdom
// Robustness over the real store and bridge, the engine faked: rows appear only through actions.promote (criterion 7),
// every alternative of 5.8 can be added, the main result never changes, and the summary counts (criterion 14).
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, page, ready, setUp, show, state, type Kit } from '../result/fake';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
let Robustness: typeof import('./Robustness').Robustness;

beforeEach(async () => {
  kit = await setUp();
  ({ Robustness } = await import('./Robustness'));
});

afterEach(() => {
  cleanup();
});

const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));
const showRobustness = (threadId: string) => show(kit, `${threadId}/robustness`, <Robustness threadId={threadId} />);
const table = () => screen.getByRole('table');
const rowText = (name: RegExp) => within(table()).getByRole('row', { name }).textContent;

/** An earlier run without tenure (never looked at), then the main model, locked. */
async function locked(): Promise<{ threadId: string; earlier: string; main: string }> {
  const threadId = await ready(kit);
  const earlier = (await kit.store.actions.estimate(threadId, { ...MAIN, regressors: ['educ', 'exper'] })).run.id;
  const main = (await kit.store.actions.estimate(threadId, MAIN)).run.id;
  await kit.store.actions.lock(threadId, main, []);
  return { threadId, earlier, main };
}

async function addRow(...path: string[]) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Add row' }));
  for (const name of path.slice(0, -1)) await user.click(await screen.findByRole('menuitem', { name: new RegExp(`^${name}`) }));
  fireEvent.click(await screen.findByRole('menuitem', { name: new RegExp(`^${path.at(-1) ?? ''}`) }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Add row' })).toHaveProperty('disabled', false);
  });
  await settle();
}

describe('Robustness', () => {
  test('criterion 7: with no locked run there is no table; a run from History becomes a row only through actions.promote, which logs its look', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.estimate(threadId, MAIN);
    const none = showRobustness(threadId);
    await settle();
    expect(screen.getByText('No locked model')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    none.unmount();

    cleanup();
    kit = await setUp();
    ({ Robustness } = await import('./Robustness'));
    const { threadId: thread, earlier } = await locked();
    const promote = vi.spyOn(kit.store.actions, 'promote');
    showRobustness(thread);
    await waitFor(() => {
      expect(rowText(/^Main result/)).toContain('0.4321');
    });
    // The earlier run is in History, not the table, and its numbers stay hidden.
    expect(within(table()).queryByRole('row', { name: /^Without tenure/ })).toBeNull();
    expect(screen.getByText(/^No alternatives yet/)).toBeTruthy();
    expect(page()).not.toContain('0.1234');

    await addRow('A run from History', 'Run 1');
    expect(promote).toHaveBeenCalledWith(thread, earlier);
    expect(rowText(/^Without tenure/)).toContain('−0.1234');
    expect(state.written?.threads[0]?.robustness).toEqual([earlier]);
    expect(state.written?.runs.find((r) => r.id === earlier)?.lookedAt).toBeDefined();
  });

  test('criterion 14: every alternative is added as a row, the main result never changes, and the summary counts a sign flip and an insignificant row', async () => {
    const { threadId } = await locked();
    const promote = vi.spyOn(kit.store.actions, 'promote');
    showRobustness(threadId);
    await waitFor(() => {
      expect(rowText(/^Main result/)).toContain('0.4321');
    });
    const before = rowText(/^Main result/);
    expect(screen.queryByText(/^Holds in/)).toBeNull();

    // The SE types not already shown: never the main model's own HC1.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add row' }));
    await userEvent.setup().click(await screen.findByRole('menuitem', { name: /^Another SE type/ }));
    expect(screen.queryByRole('menuitem', { name: /^HC1/ })).toBeNull();
    fireEvent.click(await screen.findByRole('menuitem', { name: /^HC0/ }));
    await waitFor(() => {
      expect(rowText(/^SE: HC0/)).toContain('0.01717');
    });
    await settle();
    await addRow('Without influential points');
    await addRow('Without a debatable control', 'tenure');

    expect(rowText(/^Without 2 influential points/)).toContain('0.2222');
    expect(rowText(/^Without 2 influential points/)).toContain('524');
    expect(rowText(/^Without tenure/)).toContain('−0.1234');
    expect(rowText(/^Main result/)).toBe(before);
    expect(screen.getByText('Holds in 1 of 3 alternatives:')).toBeTruthy();
    expect(screen.getByText('same sign, significant at 5%')).toBeTruthy();
    expect(screen.getAllByText('Holds', { selector: '.rob-sr' })).toHaveLength(1);
    expect(screen.getAllByText('Doesn’t hold')).toHaveLength(2);
    expect(promote).toHaveBeenCalledTimes(3);
    expect(state.written?.threads[0]?.lockedRunId).toBe(state.written?.runs[1]?.id);
    // The influential rows came from the engine's Cook's distances, left out beside the main model, never from it.
    expect(state.written?.runs.find((r) => r.spec.excludeRows)?.spec.excludeRows).toEqual([7, 9]);
    expect(state.written?.runs[1]?.spec.excludeRows).toBeUndefined();

    // A row once added isn't offered again.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add row' }));
    expect(screen.queryByRole('menuitem', { name: /^Without influential points/ })).toBeNull();
  });
});
