// @vitest-environment jsdom
import { draftOf } from '@ceteris/project';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, hash, ready, setUp, show, state, type Kit } from '../../workflows/regression/result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
beforeEach(async () => {
  kit = await setUp();
});
afterEach(cleanup);

test('Escape closes Test the difference in one press while a tooltip shows, and only the list of a picker open in it', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  const { run: bigger } = await actions.estimate(threadId, draftOf(MAIN));
  const { run: smaller } = await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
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

test('under clustered SEs the runs’ own few units show under their SE type, and a test of the difference that fewer identify in its own words (P2-6)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.setPanel(hash, { unit: 'female', time: null });
  state.clusters = 25;
  state.identifyingUnits = 4;
  const ran = async (regressors: string[], clusterBy: string) => (await actions.estimate(threadId, draftOf({ ...MAIN, regressors, se: 'cluster', clusterBy }))).run.id;
  const runIds = [await ran(['educ', 'exper', 'tenure'], 'female'), await ran(['educ', 'exper'], 'female'), await ran(['educ', 'exper'], 'numdep')];
  const { Compare } = await import('./Compare');
  show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={runIds} onClose={() => undefined} />);
  const seTypes = async () => [...(await screen.findByRole('row', { name: /^SE type/ })).querySelectorAll('td')].map((td) => td.textContent);
  expect(await seTypes()).toEqual(['clustered by female only 25 units', 'clustered by female only 25 units', 'clustered by numdep only 25 clusters']);
  expect(screen.getByText('Clustered SEs tend to be too small with under 40 units or clusters.')).toBeTruthy();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Test the difference' }));
  await user.click(screen.getByRole('button', { name: /^Test Run \d+'s extra terms$/ }));
  await waitFor(() => { expect(document.querySelector('.tl-few')?.textContent.trim()).toBe('Only 4 units identify this term, so this clustered test tends to reject too often.'); });
});

test('an OLS run asked for under no panel and a pooled OLS one are told apart (P2.2)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  const { run: alone } = await actions.estimate(threadId, draftOf(MAIN));
  await actions.setPanel(hash, { unit: 'female', time: null });
  const { run: pooled } = await actions.estimate(threadId, draftOf({ ...MAIN, se: 'cluster', clusterBy: 'female' }));
  const { run: alsoPooled } = await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ'] }));
  const { Compare } = await import('./Compare');
  const shown = show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={[alone.id, pooled.id]} onClose={() => undefined} />);
  await screen.findByRole('row', { name: /^SE type/ });
  expect([...(screen.queryByRole('row', { name: /^Estimator/ })?.querySelectorAll('td') ?? [])].map((td) => td.textContent)).toEqual(['OLS', 'Pooled OLS']);
  shown.unmount();
  show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={[pooled.id, alsoPooled.id]} onClose={() => undefined} />);
  await screen.findByRole('row', { name: /^SE type/ });
  expect(screen.queryByRole('row', { name: /^Estimator/ })).toBeNull();
});

test.each(['fe', 're'] as const)('rule 5: a hidden %s run beside one looked at shows no estimate of the variable of interest and no R-squared (P2-8)', async (kind) => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.setPanel(hash, { unit: 'female', time: null });
  const model = (regressors: string[]) => draftOf({ ...MAIN, regressors, estimator: { kind, unit: 'female' }, se: 'cluster', clusterBy: 'female' });
  const { run: looked } = await actions.estimate(threadId, model(['educ', 'exper']));
  await actions.lock(threadId, looked.id, []);
  const { run: hidden } = await actions.estimate(threadId, model(['educ', 'exper', 'tenure']));
  const { Compare } = await import('./Compare');
  show(kit, `${threadId}/model`, <Compare threadId={threadId} runIds={[looked.id, hidden.id]} onClose={() => undefined} />);
  await screen.findByRole('row', { name: /^SE type/ });
  const row = (name: RegExp) => [...screen.getByRole('row', { name }).querySelectorAll('td')].map((td) => td.textContent);
  const [shownFit, hiddenFit] = row(/^R-squared \(within\)/);
  expect(shownFit).toMatch(/^0\.\d{4}$/);
  expect(hiddenFit).toBe('');
  const [shownEstimate, hiddenEstimate] = row(/^educ/);
  expect(shownEstimate).toMatch(/^\S+ ?\(\S+\)$/);
  // The standard error alone, as before any look.
  expect(hiddenEstimate).toMatch(/^\(\S+\)$/);
});

/** A project opened again, so the engine has yet to give any of its runs: these, or three made here. */
async function reopened(made?: string) {
  const { actions } = kit.store;
  const threadId = made ?? (await ready(kit));
  if (!made) for (const regressors of [['educ'], ['educ', 'exper'], MAIN.regressors]) await actions.estimate(threadId, draftOf({ ...MAIN, regressors }));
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

test('a fixed effects run that gets no answer costs its own column alone: the pooled and 2SLS runs beside it keep their estimator, SE type and few units (5.10, P2.2, P2.3)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.setPanel(hash, { unit: 'female', time: null });
  state.clusters = 25;
  const regressors = ['educ', 'exper'];
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors, estimator: { kind: 'fe', unit: 'female' }, se: 'cluster', clusterBy: 'female' }));
  // The runs since call the variable of interest by another name.
  await actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'educ', to: 'schooling' } }]);
  state.focus = 'schooling';
  regressors[0] = 'schooling';
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors, se: 'cluster', clusterBy: 'numdep' }));
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors, estimator: { kind: '2sls', endogenous: 'schooling', instruments: ['tenure'] }, se: 'cluster', clusterBy: 'female' }));
  const { compare } = await reopened(threadId);
  const error = await failure('internal');
  state.refuses = (spec) => { if (spec.estimator.kind === 'fe') throw error; return false; };
  compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 2', 'Run 3']); });
  const row = (name: RegExp) => [...screen.getByRole('row', { name }).querySelectorAll('td')].map((td) => td.textContent);
  expect(screen.getByText('Run 1: No answer came.')).toBeTruthy();
  expect(document.querySelector('.res-focus')?.textContent).toMatch(/^schooling/);
  expect(row(/^Estimator/)).toEqual(['Pooled OLS', '2SLS']);
  expect(row(/^SE type/)).toEqual(['clustered by numdep only 25 clusters', 'clustered by female only 25 units']);
  expect(screen.queryByRole('row', { name: /^R-squared \(within\)/ })).toBeNull();
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: 'Test the difference' }));
  expect(screen.getByRole('dialog', { name: 'Test the difference' }).textContent).toContain('The runs use different estimators (pooled OLS and 2SLS)');
  await user.keyboard('{Escape}');

  state.refuses = () => false;
  await user.click(screen.getByRole('button', { name: 'Retry the runs that got no answer' }));
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2', 'Run 3']); });
  expect(row(/^Estimator/)).toEqual(['Fixed effects', 'Pooled OLS', '2SLS']);
  expect(row(/^SE type/)).toEqual(['clustered by female only 25 units', 'clustered by numdep only 25 clusters', 'clustered by female only 25 units']);
  expect(row(/^R-squared \(within\)/)[2]).toBe('none for 2SLS');
});

test('each variable has one row whatever a Rename made of its name, and one that took another’s name keeps its own (5.10)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper', 'tenure'] }));
  const rename = (from: string, to: string) => ({ id: `${from}-${to}`, enabled: true, kind: 'rename' as const, params: { from, to } });
  await actions.changeClean(hash, () => [rename('exper', 'years'), rename('tenure', 'exper')]);
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
  (await reopened(threadId)).compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2']); });
  const table = screen.getByRole('table');
  const filled = [...table.querySelectorAll('.res-focus, tbody tr')].map((tr) => [tr.querySelector('th')?.getAttribute('aria-label'), ...[...tr.querySelectorAll('td')].map((td) => td.textContent !== '')]);
  expect(filled).toEqual([['educ', true, true], ['exper', true, false], ['tenure / exper', true, true], ['constant', true, true]]);
  await userEvent.setup().click(screen.getByRole('button', { name: 'Test the difference' }));
  await userEvent.setup().click(screen.getByRole('button', { name: 'Test Run 1\'s extra terms' }));
  await waitFor(() => { expect(state.asked.filter((a) => a.type === 'runTest').map((a) => a.payload.test)).toMatchObject([{ kind: 'nested', against: { spec: { regressors: ['educ', 'tenure'] }, renamed: [{ name: 'tenure', was: 'exper' }] } }]); });
});

test('the constant stays last and on its own row, also beside a variable called const since (5.10)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
  await actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper', 'tenure'] }));
  await actions.changeClean(hash, () => [{ id: 'c', enabled: true, kind: 'rename', params: { from: 'exper', to: 'const' } }]);
  (await reopened(threadId)).compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2']); });
  expect([...screen.getByRole('table').querySelectorAll('tbody th')].map((th) => th.getAttribute('aria-label'))).toEqual(['exper', 'tenure', 'constant']);
});

test('2SLS runs each name their instruments and what they stand in for, and have no R-squared row to leave empty (5.10, P2.3)', async () => {
  const threadId = await ready(kit);
  const twoStage = (endogenous: string, instruments: string[]) => kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous, instruments } }));
  await twoStage('educ', ['tenure']);
  await twoStage('exper', ['tenure', 'female']);
  const { compare } = await reopened(threadId);
  const row = (name: RegExp) => [...screen.getByRole('row', { name }).querySelectorAll('td')].map((td) => td.textContent);
  const shown = compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2']); });
  expect(row(/^Instruments/)).toEqual(['tenure for educ', 'tenure, female for exper']);
  expect(screen.queryByRole('row', { name: /^R-squared/ })).toBeNull();
  shown.unmount();
  await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
  (await reopened(threadId)).compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2', 'Run 3']); });
  expect(row(/^Instruments/)).toEqual(['tenure for educ', 'tenure, female for exper', '']);
  // The OLS run's waits for its look (rule 5); a 2SLS run has none to wait for.
  expect(row(/^R-squared/)).toEqual(['none for 2SLS', 'none for 2SLS', '']);
});

test('each run’s R-squared stands only in its own estimator’s row once looked at, and no Instruments row without a 2SLS run (5.10, P2.2)', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.setPanel(hash, { unit: 'female', time: null });
  for (const spec of [{ ...MAIN, regressors: ['educ', 'exper'], estimator: { kind: 'fe', unit: 'female' }, se: 'cluster', clusterBy: 'female' }, { ...MAIN, regressors: ['educ', 'exper'] }] as const) {
    const { run } = await actions.estimate(threadId, draftOf({ ...spec, regressors: [...spec.regressors] }));
    await actions.lock(threadId, run.id, []);
  }
  (await reopened(threadId)).compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2']); });
  const filled = (name: RegExp) => [...screen.getByRole('row', { name }).querySelectorAll('td')].map((td) => /^0\.\d+$/.test(td.textContent));
  expect(filled(/^R-squared(?! \(within\))/)).toEqual([false, true]);
  expect(filled(/^R-squared \(within\)/)).toEqual([true, false]);
  expect(screen.queryByRole('row', { name: /^Instruments/ })).toBeNull();
});

test('a 2SLS run whose instruments are weak says so under its SE type, and one line says what that means (P2.3)', async () => {
  const threadId = await ready(kit);
  await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
  state.firstF = 6.32;
  await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments: ['tenure'] } }));
  (await reopened(threadId)).compare();
  await waitFor(() => { expect(columns()).toEqual(['Term', 'Run 1', 'Run 2']); });
  expect([...screen.getByRole('row', { name: /^SE type/ }).querySelectorAll('td')].map((td) => td.textContent)).toEqual(['HC1', 'HC1 weak instruments']);
  expect(screen.getAllByText(/its standard error can’t be trusted/)).toHaveLength(1);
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
  expect(screen.getByRole('button', { name: 'Asking…' })).toBe(retry);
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
