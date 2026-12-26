// @vitest-environment jsdom
// An estimate asked for on Model that answers once the user is on another step: what each step then acts on is the run
// it showed (rule 5, 5.5, 5.6), and only Model, or the user, moves on to the new one.
import type { ModelSpec, Project } from '@ceteris/contracts';
import { confirmCard, draftOf, threadOf } from '@ceteris/project';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactElement } from 'react';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MAIN, fakeBridge, hash, ready, setUp, show, state, type Kit } from '../result/fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
let user: ReturnType<typeof userEvent.setup>;
beforeEach(async () => {
  kit = await setUp();
  user = userEvent.setup();
});
afterEach(cleanup);

const EARLIER: ModelSpec = { ...MAIN, regressors: ['educ', 'exper'] };
const NEW: ModelSpec = { ...MAIN, regressors: ['educ', 'exper', 'tenure', 'female'] };
type Name = 'model' | 'check' | 'result' | 'robustness' | 'report';
const step = async (name: Name, threadId: string): Promise<ReactElement> => {
  switch (name) {
    case 'model': {
      const { Model } = await import('../model/Model');
      return <Model threadId={threadId} />;
    }
    case 'check': {
      const { Check } = await import('../check/Check');
      return <Check threadId={threadId} />;
    }
    case 'result': {
      const { Result } = await import('../result/Result');
      return <Result threadId={threadId} />;
    }
    case 'robustness': {
      const { Robustness } = await import('../robustness/Robustness');
      return <Robustness threadId={threadId} />;
    }
    case 'report': {
      const { Report } = await import('../../../shell/report/Report');
      return <Report threadId={threadId} />;
    }
  }
};
const go = (name: Name, threadId: string) => {
  act(() => { kit.store.actions.navigate({ screen: 'estimand', threadId, step: name }); });
};

type At = { threadId: string; earlier: string; main: string; answers: () => Promise<string> };
/** Run 1 and Run 2 (MAIN), Run 2 locked or not, and on Model, with Run 2 on screen, Run 3 (NEW) asked for: its answer waits for answers. */
async function asked({ lock, data = false }: { lock: boolean; data?: boolean }): Promise<At> {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  const { written } = state;
  if (!written) throw new Error('not written');
  await actions.setCard(threadId, () => confirmCard(threadOf(written, threadId)));
  go('model', threadId);
  const earlier = (await actions.estimate(threadId, draftOf(EARLIER))).run.id;
  const main = (await actions.estimate(threadId, draftOf(MAIN))).run.id;
  if (lock) await actions.lock(threadId, main, []);
  if (data) await actions.changeClean(hash, () => [{ id: 'd', enabled: true, kind: 'dropDuplicates', params: {} }]);
  const { promise, resolve } = Promise.withResolvers<undefined>();
  state.fitting = (spec) => (spec.regressors.length === NEW.regressors.length ? promise : Promise.resolve());
  const estimating = actions.estimate(threadId, draftOf(NEW), { parentId: main });
  const answers = async () => {
    resolve(undefined);
    const { run } = await act(() => estimating);
    await act(() => new Promise((settled) => setTimeout(settled, 0)));
    return run.id;
  };
  return { threadId, earlier, main, answers };
}
const last = (type: string) => state.log.findLast((e) => e.type === type);
const press = async (name: string | RegExp) => {
  await user.click(await screen.findByRole('button', { name }));
};
const lockedIn = (project: unknown) => (project as Project).threads[0]?.lockedRunId;

/** What the user does on each step once the answer is in, and the run it was done to. */
const STEPS: { what: string; on: Name; lock: boolean; acts: (at: At) => Promise<unknown> }[] = [
  {
    what: 'Check’s Lock and see result',
    on: 'check',
    lock: false,
    acts: async () => {
      await press('Lock and see result');
      await user.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Lock anyway' }));
      await waitFor(() => { expect(last('lock')).toBeDefined(); });
      return last('lock');
    },
  },
  {
    what: 'Check’s Next: Result',
    on: 'check',
    lock: true,
    acts: async () => {
      await press('Next: Result');
      return { runId: lockedIn(state.written) };
    },
  },
  ...(['check', 'result', 'robustness'] as const).map((on) => ({
    what: `${on}’s Unlock`,
    on,
    lock: true,
    acts: async () => {
      await press('Unlock');
      await waitFor(() => { expect(last('unlock')).toBeDefined(); });
      return last('unlock');
    },
  })),
  {
    what: 'Robustness’s Add row',
    on: 'robustness',
    lock: true,
    acts: async () => {
      await waitFor(() => { expect(screen.getByRole('button', { name: /Add row/ })).toHaveProperty('disabled', false); });
      await press(/Add row/);
      await user.click(await screen.findByRole('menuitem', { name: /A run from History/ }));
      fireEvent.click(await screen.findByRole('menuitem', { name: /^Run 1:/ }));
      await waitFor(() => { expect(state.log.some((e) => e.type === 'robustness' && !e.standard)).toBe(true); });
      const row = state.log.findLast((e) => e.type === 'robustness' && !e.standard);
      return { runId: row?.type === 'robustness' ? row.lockedRunId : null };
    },
  },
  {
    what: 'Report’s Python script',
    on: 'report',
    lock: true,
    acts: async () => {
      await press('Python script');
      await waitFor(() => { expect(state.saved).toHaveLength(1); });
      return { runId: lockedIn(state.asked.findLast((a) => a.type === 'exportPython')?.payload.project) };
    },
  },
];

describe('an estimate that answers once the user has left Model', () => {
  test.each(STEPS)('leaves $what to the run the step showed (locked: $lock)', async ({ on, lock, acts }) => {
    const at = await asked({ lock });
    go(on, at.threadId);
    show(kit, `${at.threadId}/${on}`, await step(on, at.threadId));
    await screen.findAllByRole('button');
    const made = await at.answers();
    expect(made).not.toBe(at.main);
    expect(await acts(at)).toMatchObject({ runId: at.main });
  });

  test('leaves the report on the locked run, in the file saved from it too', async () => {
    const at = await asked({ lock: true });
    go('report', at.threadId);
    show(kit, `${at.threadId}/report`, await step('report', at.threadId));
    await screen.findByText('Reported model, shown above');
    await at.answers();
    const reported = (page: Element) => [...page.querySelectorAll('tr')].find((row) => row.textContent.includes('Reported model, shown above'))?.textContent;
    await waitFor(() => { expect(document.body.textContent).toContain('+ female'); });
    expect(reported(document.body)).toMatch(/^Run 2/);
    await press('Export HTML');
    await press('Save the file');
    await waitFor(() => { expect(state.saved).toHaveLength(1); });
    expect(reported(new DOMParser().parseFromString(state.saved[0]?.content ?? '', 'text/html').documentElement)).toMatch(/^Run 2/);
  });

  test('leaves Compare on the runs picked for it', async () => {
    const at = await asked({ lock: false });
    const { Compare } = await import('../../../shell/history/Compare');
    show(kit, `${at.threadId}/model`, <Compare threadId={at.threadId} runIds={[at.earlier, at.main]} onClose={() => undefined} />);
    await press('Test the difference');
    await at.answers();
    await press(/^Test Run 2/);
    await waitFor(() => { expect(state.asked.some((a) => a.type === 'runTest')).toBe(true); });
    expect(state.asked.findLast((a) => a.type === 'runTest')?.payload).toMatchObject({ spec: MAIN, test: { against: { runId: at.earlier } } });
  });

  // Estimating on changed data unlocks the locked model (5.5): the step then has none, never the new one.
  test.each(['result', 'robustness'] as const)('that takes the place of the locked model leaves %s with no model, and Check on the run it was', async (on) => {
    const at = await asked({ lock: true, data: true });
    go(on, at.threadId);
    const { unmount } = show(kit, `${at.threadId}/${on}`, await step(on, at.threadId));
    await screen.findByRole('button', { name: 'Unlock' });
    await at.answers();
    expect(await screen.findByText('No locked model')).toBeTruthy();
    unmount();
    go('check', at.threadId);
    expect(kit.store.shownRun(at.threadId)?.id).toBe(at.main);
  });

  test.each([
    ['the start screen', () => ({ screen: 'start' as const, groupId: null })],
    ['the settings', () => ({ screen: 'settings' as const, page: 'general' as const })],
    ['a dataset’s step', () => ({ screen: 'dataset' as const, dataset: hash, step: 'summary' as const })],
    ['its own page', (threadId: string) => ({ screen: 'estimand' as const, threadId, step: 'estimand' as const })],
    ['Check', (threadId: string) => ({ screen: 'estimand' as const, threadId, step: 'check' as const })],
    ['Result', (threadId: string) => ({ screen: 'estimand' as const, threadId, step: 'result' as const })],
    ['Robustness', (threadId: string) => ({ screen: 'estimand' as const, threadId, step: 'robustness' as const })],
    ['Report', (threadId: string) => ({ screen: 'estimand' as const, threadId, step: 'report' as const })],
    ['another estimand’s Model', () => ({ screen: 'estimand' as const, threadId: 'another', step: 'model' as const })],
  ])('while they are on %s waits for them on Model, whichever step they go to first', async (_what, route) => {
    const { store } = kit;
    const at = await asked({ lock: false });
    store.actions.navigate(route(at.threadId));
    const made = await at.answers();
    expect(store.shownRun(at.threadId)?.id).toBe(at.main);
    go('check', at.threadId);
    expect(store.shownRun(at.threadId)?.id).toBe(at.main);
    go('model', at.threadId);
    expect(store.shownRun(at.threadId)?.id).toBe(made);
    go('check', at.threadId);
    expect(store.shownRun(at.threadId)?.id).toBe(made);
  });
});

test('a run is numbered within its own estimand, as in History', async () => {
  const { actions } = kit.store;
  const threadId = await ready(kit);
  await actions.newEstimand('Another question', hash);
  const other = state.written?.threads[1];
  if (!state.written || !other) throw new Error('not written');
  await actions.editEstimand(other.id, { ...threadOf(state.written, threadId).estimand, text: 'Another question' });
  await actions.estimate(threadId, draftOf(MAIN));
  const { id } = (await actions.estimate(other.id, draftOf(EARLIER))).run;
  const { RunName } = await import('./RunName');
  const run = state.written.runs.find((r) => r.id === id);
  if (!run) throw new Error('no run');
  show(kit, `${other.id}/check`, <RunName project={state.written} run={run} />);
  expect(document.querySelector('.res-run')?.textContent).toBe('Run 1: educ, exper');
});
