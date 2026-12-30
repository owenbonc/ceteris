// @vitest-environment jsdom
// What Model, Result, Robustness, Compare and Report load, failing by hand: after the user has left, it says nothing on the next step.
import { act, cleanup, fireEvent, screen, waitFor } from '@testing-library/react';
import { draftOf } from '@ceteris/project';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, ready, setUp, show, type Kit } from '../result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
beforeEach(async () => {
  kit = await setUp();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

type Step = (threadId: string, runId: string) => Promise<ReactElement>;
const model: Step = async (threadId) => {
  const { Model } = await import('../model/Model');
  return <Model threadId={threadId} />;
};
const result: Step = async (threadId) => {
  const { Result } = await import('../result/Result');
  return <Result threadId={threadId} />;
};
const check: Step = async (threadId) => {
  const { Check } = await import('../check/Check');
  return <Check threadId={threadId} />;
};
const robustness: Step = async (threadId) => {
  const { Robustness } = await import('../robustness/Robustness');
  return <Robustness threadId={threadId} />;
};
const compare: Step = async (threadId, runId) => {
  const { Compare } = await import('../../../shell/history/Compare');
  return <Compare threadId={threadId} runIds={[runId]} onClose={() => undefined} />;
};
const report: Step = async (threadId) => {
  const { Report } = await import('../../../shell/report/Report');
  return <Report threadId={threadId} />;
};

const LOADS: [string, Step, 'runView' | 'hidden' | 'runTest'][] = [
  ['Model’s result', model, 'runView'],
  ['Model’s hidden terms', model, 'hidden'],
  ['Model’s tests', model, 'runTest'],
  ['Result’s result', result, 'runView'],
  ['Result’s hidden terms', result, 'hidden'],
  ['Check’s hidden terms', check, 'hidden'],
  ['Robustness’s rows', robustness, 'runView'],
  ['Compare’s runs', compare, 'runView'],
  ['Report’s runs', report, 'runView'],
];

/** The step on screen over a locked run with a test, its load held until fail is called; said: the notices raised. */
async function loading(step: Step, load: (typeof LOADS)[number][2]) {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  const { run } = await actions.estimate(threadId, draftOf(MAIN));
  await actions.lock(threadId, run.id, []);
  await actions.runTest(run.id, { kind: 'joint', terms: ['exper'] });
  const { promise, reject } = Promise.withResolvers<never>();
  vi.spyOn(actions, load).mockReturnValue(promise);
  const said = vi.spyOn(actions, 'fail').mockImplementation(() => undefined);
  const { unmount } = show(kit, `${threadId}/step`, await step(threadId, run.id));
  const fail = () =>
    act(async () => {
      reject(new Error('the engine stopped'));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  return { unmount, said, fail };
}

test.each([['Model', model], ['Result', result]])('%s says in the results’ place that they got no answer, with Retry (5.5, 5.7)', async (_what, step) => {
  const { said, fail } = await loading(step, 'runView');
  await fail();
  expect(document.body.textContent).toContain('the engine stopped');
  expect(screen.queryByLabelText(/^Loading/)).toBeNull();
  expect(said).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
  expect((await screen.findAllByRole('table')).length).toBeGreaterThan(0);
  expect(screen.queryByText('the engine stopped')).toBeNull();
});

test.each(LOADS)('%s failing after the user has left raises no notice on the next step', async (_what, step, load) => {
  const { unmount, said, fail } = await loading(step, load);
  unmount();
  await fail();
  expect(said).not.toHaveBeenCalled();
});

// Robustness says it in the row instead (5.8), Compare under its table (5.10), and a test in its own place in the list (5.5).
test.each(LOADS.filter(([, step, load]) => step === report || load === 'hidden'))('%s failing on the step raises the notice there', async (_what, step, load) => {
  const { said, fail } = await loading(step, load);
  await fail();
  await waitFor(() => {
    expect(said).toHaveBeenCalled();
  });
});
