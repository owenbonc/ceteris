// @vitest-environment jsdom
import { draftOf } from '@ceteris/project';
import { act, cleanup, screen, waitFor } from '@testing-library/react';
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
