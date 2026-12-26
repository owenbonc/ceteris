// @vitest-environment jsdom
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, ready, setUp, show, state, type Kit } from '../../workflows/regression/result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
beforeEach(async () => {
  kit = await setUp();
});
afterEach(cleanup);

test('Escape closes Test the difference in one press while a tooltip shows, and only the list of a picker open in it', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  const { run: bigger } = await actions.estimate(threadId, MAIN);
  const { run: smaller } = await actions.estimate(threadId, { ...MAIN, regressors: ['educ', 'exper'] });
  const { Compare } = await import('./Compare');
  show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={[bigger.id, smaller.id]} onClose={() => undefined} />);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Test the difference' }));
  const builder = () => screen.queryByRole('dialog', { name: 'Test the difference' });
  await user.click(screen.getByRole('combobox', { name: 'The first run to test' }));
  await screen.findByRole('listbox');
  await user.keyboard('{Escape}');
  await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull(); });
  expect(builder()).not.toBeNull();
  act(() => { screen.getByRole('button', { name: 'Close' }).focus(); });
  await waitFor(() => { expect(document.querySelector('.tip')?.textContent).toBe('Close'); });
  await user.keyboard('{Escape}');
  expect(builder()).toBeNull();
});

/** Three runs in a project opened again, so the engine has yet to give any of them. */
async function reopened() {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  for (const regressors of [['educ'], ['educ', 'exper'], MAIN.regressors]) await actions.estimate(threadId, { ...MAIN, regressors });
  await actions.closeProject();
  if (!state.written) throw new Error('not written');
  state.opens = { project: state.written, path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };
  await actions.openProject('/projects/wages.ctrs');
  state.asked = [];
  const { Compare } = await import('./Compare');
  const runIds = state.written.runs.map((r) => r.id);
  return { compare: () => show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={runIds} onClose={() => undefined} />) };
}
const failure = async (kind: 'internal' | 'stopped' | 'cancelled') => {
  const { EngineError } = await import('@ceteris/engine-bridge');
  return new EngineError({ kind, message: 'No answer came.' });
};
const columns = () => within(screen.getByRole('table')).getAllByRole('columnheader').map((h) => h.textContent);
const estimates = () => state.asked.filter((a) => a.type === 'estimate').map((a) => (a.payload.spec as { regressors: string[] }).regressors.length);

test('a run the engine gives no answer for costs its own column alone: its reason is under the table, and Retry brings it back (5.10)', async () => {
  const { compare } = await reopened();
  const error = await failure('internal');
  state.refuses = (spec) => { if (spec.regressors.length === 2) throw error; return false; };
  const fail = vi.spyOn(kit.store.actions, 'fail');
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 3']); });
  expect(screen.getByText('Run 2: No answer came.').closest('[aria-live]')).toBeTruthy();
  expect(fail).not.toHaveBeenCalled();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Test the difference' }));
  await user.click(screen.getByRole('combobox', { name: 'The first run to test' }));
  expect((await screen.findAllByRole('option')).map((o) => o.textContent)).toEqual(['Run 1', 'Run 3']);
  await user.keyboard('{Escape}{Escape}');

  state.refuses = () => false;
  const asks = vi.spyOn(kit.store.actions, 'runView');
  const retry = screen.getByRole('button', { name: 'Retry the runs that got no answer' });
  fireEvent.click(retry);
  expect(columns()).toEqual(['Term', 'Run 1', 'Run 3']);
  expect(retry.textContent).toBe('Asking…');
  fireEvent.click(retry);
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2', 'Run 3']); });
  expect(screen.queryByText(/No answer came/)).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('table').closest('section'));
  expect(asks).toHaveBeenCalledTimes(3);
});

test('one run left keeps the comparison’s table, its column named, and offers no test of the difference (5.10)', async () => {
  const { compare } = await reopened();
  const error = await failure('internal');
  state.refuses = (spec) => { if (spec.regressors.length !== 2) throw error; return false; };
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 2']); });
  expect(screen.queryByRole('button', { name: 'Test the difference' })).toBeNull();
});

test('a run that stops the engine takes no other compared run with it (5.10, section 8)', async () => {
  const { compare } = await reopened();
  const { runView } = kit.store.actions;
  const error = await failure('stopped');
  const waiting = new Set<(reason: Error) => void>();
  let asked = 0;
  vi.spyOn(kit.store.actions, 'runView').mockImplementation((id) => new Promise((resolve, reject) => {
    const ends = ++asked === 1;
    waiting.add(reject);
    setTimeout(() => {
      if (!waiting.delete(reject)) return;
      if (!ends) { resolve(runView(id)); return; }
      for (const end of [reject, ...waiting]) end(error);
      waiting.clear();
    }, 0);
  }));
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 2', 'Run 3']); });
  expect(screen.getByText('Run 1: No answer came.')).toBeTruthy();
});

test('after the user’s Stop no other compared run is asked for until Retry (5.10, section 8)', async () => {
  const { compare } = await reopened();
  const error = await failure('cancelled');
  state.refuses = (spec) => { if (spec.regressors.length === 2) throw error; return false; };
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1']); });
  expect(screen.getByText('Run 2 and Run 3: No answer came.')).toBeTruthy();
  expect(estimates()).toEqual([1, 2]);
});

test('with no run answered there is no table to copy or expand, and a comparison closed meanwhile asks for no more (5.10)', async () => {
  const { compare } = await reopened();
  const error = await failure('internal');
  state.refuses = () => { throw error; };
  const step = compare();
  expect(await screen.findByText('Run 1, Run 2 and Run 3: No answer came.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /Copy table|Expand/ })).toBeNull();
  const retry = screen.getByRole('button', { name: 'Retry the runs that got no answer' });
  fireEvent.click(retry);
  await waitFor(() => { expect(retry.textContent).toBe('Retry'); });
  step.unmount();

  const first = Promise.withResolvers<never>();
  const asked = vi.spyOn(kit.store.actions, 'runView').mockReturnValue(first.promise);
  compare().unmount();
  first.reject(error);
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  expect(asked).toHaveBeenCalledOnce();
});

test('Test the difference stays on the runs picked: when one gets no answer it asks for another, never testing a run the user didn’t pick (5.10)', async () => {
  const { actions } = kit.store;
  const { compare } = await reopened();
  const [one, , three] = state.written?.runs ?? [];
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2', 'Run 3']); });
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Test the difference' }));
  const builder = screen.getByRole('dialog', { name: 'Test the difference' });
  expect(within(builder).getByRole('button', { name: /^Test Run/ }).textContent).toBe('Test Run 2\'s extra terms');
  const error = await failure('stopped');
  const read = actions.runView;
  vi.spyOn(actions, 'runView').mockImplementation((id) => (id === one?.id ? Promise.reject(error) : read(id)));
  // A look on any of them reads them all again.
  await act(() => actions.lock(state.written?.threads[0]?.id ?? '', three?.id ?? '', []));
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 2', 'Run 3']); });
  expect(within(builder).queryByRole('button', { name: /^Test Run/ })).toBeNull();
  expect(within(builder).getByText('Pick two of the runs shown.')).toBeTruthy();
  expect(within(builder).getByRole('combobox', { name: 'The second run to test' }).textContent).toBe('Run 2');
  await user.click(within(builder).getByRole('combobox', { name: 'The first run to test' }));
  await user.click(await screen.findByRole('option', { name: 'Run 2' }));
  await user.click(within(builder).getByRole('combobox', { name: 'The second run to test' }));
  await user.click(await screen.findByRole('option', { name: 'Run 3' }));
  expect(within(builder).getByRole('button', { name: /^Test Run/ }).textContent).toBe('Test Run 3\'s extra terms');
});

test('Test the difference asks for the second run again when it is the one with no answer (5.10)', async () => {
  const { actions } = kit.store;
  const { compare } = await reopened();
  const [, two, three] = state.written?.runs ?? [];
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2', 'Run 3']); });
  await userEvent.setup().click(screen.getByRole('button', { name: 'Test the difference' }));
  const error = await failure('stopped');
  const read = actions.runView;
  vi.spyOn(actions, 'runView').mockImplementation((id) => (id === two?.id ? Promise.reject(error) : read(id)));
  await act(() => actions.lock(state.written?.threads[0]?.id ?? '', three?.id ?? '', []));
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 3']); });
  expect(screen.getByText('Pick two of the runs shown.')).toBeTruthy();
  expect(screen.getByRole('combobox', { name: 'The first run to test' }).textContent).toBe('Run 1');
});

test('picking in one place of Test the difference the run in the other swaps them', async () => {
  const { compare } = await reopened();
  compare();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'Test the difference' }));
  const place = (which: string) => screen.getByRole('combobox', { name: `The ${which} run to test` });
  await user.click(place('second'));
  await user.click(await screen.findByRole('option', { name: 'Run 3' }));
  await waitFor(() => { expect(place('second').textContent).toBe('Run 3'); });
  await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull(); });
  await user.click(place('first'));
  await user.click(await screen.findByRole('option', { name: 'Run 3' }));
  expect([place('first').textContent, place('second').textContent]).toEqual(['Run 3', 'Run 1']);
  await waitFor(() => { expect(screen.queryByRole('listbox')).toBeNull(); });
  await user.click(place('second'));
  await user.click(await screen.findByRole('option', { name: 'Run 3' }));
  expect([place('first').textContent, place('second').textContent]).toEqual(['Run 1', 'Run 3']);
});
