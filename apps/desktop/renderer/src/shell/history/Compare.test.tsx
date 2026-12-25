// @vitest-environment jsdom
// Test the difference (5.10) floats over Compare and leaves by the keyboard as every builder does.
import { act, cleanup, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, ready, setUp, show, type Kit } from '../../workflows/regression/result/fake.test-util';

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
