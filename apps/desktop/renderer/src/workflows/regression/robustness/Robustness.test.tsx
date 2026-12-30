// @vitest-environment jsdom
// Robustness over the real store and bridge, the engine faked: rows appear only through actions.promote (criterion 7),
// the standard rows are filled in when it first opens and only once, no row changes the locked result or its rule
// (rule 2, rule 10), and the summary counts (criterion 14).
import type { ModelSpec, Panel, TermRecipe } from '@ceteris/contracts';
import { draftOf } from '@ceteris/project';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { expectOff } from '../../../ui/tips.testing';
import { MAIN, fakeBridge, hash, page, ready, setUp, show, state, type Kit } from '../result/fake.test-util';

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
const rowNames = () =>
  within(table())
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector('th')?.textContent);
/** The cells under a heading in a row: two under the interval's. */
const cells = (name: RegExp, heading: string) => {
  const headings = within(table()).getAllByRole<HTMLTableCellElement>('columnheader');
  const at = headings.findIndex((h) => h.textContent === heading);
  const column = headings.slice(0, at).reduce((sum, h) => sum + h.colSpan, 0);
  const span = headings[at]?.colSpan ?? 1;
  return within(within(table()).getByRole('row', { name }))
    .getAllByRole('cell')
    .slice(column - 1, column - 1 + span)
    .map((c) => c.textContent);
};
const cell = (name: RegExp, heading: string) => cells(name, heading)[0];
const looks = () => state.log.filter((e) => e.type === 'look');
const promotions = () => state.log.filter((e) => e.type === 'robustness');

/** An earlier run without tenure (never looked at), then the main model, locked. */
async function locked(): Promise<{ threadId: string; earlier: string; main: string }> {
  const threadId = await ready(kit);
  const earlier = (await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }))).run.id;
  const main = (await kit.store.actions.estimate(threadId, draftOf(MAIN))).run.id;
  await kit.store.actions.lock(threadId, main, []);
  return { threadId, earlier, main };
}

/** Waits until the rows Robustness fills in are all there, however long the engine takes to fill them under load. */
async function rowsIn(rows: number) {
  await waitFor(
    () => {
      expect(rowNames()).toHaveLength(rows + 1);
      expect(screen.queryByRole('row', { name: 'Adding a row' })).toBeNull();
    },
    { timeout: 4_000 },
  );
  await settle();
}

/** Opens Robustness and waits until the rows it fills in are all there. */
async function filled(threadId: string, rows: number) {
  const view = showRobustness(threadId);
  await rowsIn(rows);
  return view;
}

/** Closes the project, then opens it again as saved. */
async function reopen(closing: Promise<void>) {
  await act(() => closing);
  cleanup();
  await settle();
  const saved = state.written;
  if (!saved) throw new Error('not written');
  state.opens = { project: saved, path: '/projects/wages.ctrs', log: state.log, warnings: [], place: null };
  await act(() => kit.store.actions.openProject('/projects/wages.ctrs'));
}

const failure = async (kind: 'internal' | 'stopped' | 'cancelled') => {
  const { EngineError } = await import('@ceteris/engine-bridge');
  return new EngineError({ kind, message: 'No answer came.' });
};

/** With rows filled in, reopens the project while the engine fails the row of this name, then lets it answer. */
async function costsOnlyItself(threadId: string, rows: number, fails: (spec: ModelSpec) => boolean, name: RegExp) {
  const error = await failure('internal');
  state.refuses = (spec) => { if (fails(spec)) throw error; return false; };
  await reopen(kit.store.actions.closeProject());
  await filled(threadId, rows);
  expect([cell(name, 'Estimate'), cell(name, 'Holds')]).toEqual(['can’t be given', 'can’t be tested']);
  expect(within(table()).getAllByText('can’t be tested')).toHaveLength(1);
  expect(screen.getByText(/: No answer came\.$/)).toBeTruthy();
  expect(screen.getByText(new RegExp(`of ${String(rows)} alternatives:$`)).parentElement?.textContent).toContain('; 1 can’t be tested');
  state.refuses = () => false;
  await userEvent.setup().click(screen.getByRole('button', { name: 'Retry the rows that got no answer' }));
  await waitFor(() => { expect(cell(name, 'Estimate')).toMatch(/\d/); });
  expect(screen.queryByText(/No answer came/)).toBeNull();
}

const unadded = () => screen.queryAllByText(/Couldn’t add/).map((line) => line.textContent);

const educsq: TermRecipe = { id: 's', name: 'educsq', kind: 'power', inputs: ['educ'], params: { power: 2 } };
const byFemale: TermRecipe = { id: 'f', name: 'educ_female', kind: 'interaction', inputs: ['educ', 'female'], params: {} };
const effect = (estimate: number, p: number, own = p < 0.05, concluded = own) => ({
  estimate, se: 0.0111, t: 2, p, ci: [estimate - 0.02, estimate + 0.02], ownSignificant: own, conclusion: { significant: concluded, borderline: own !== concluded },
});
const quadratic = (at: number, marginal: object) => ({ kind: 'quadratic', form: 'level', at, marginal, turningPoint: { unavailable: 'none' } });

describe('Robustness', () => {
  test('criterion 7: with no locked run there is no table; a run from History becomes a row only through actions.promote, which logs its look once', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.estimate(threadId, draftOf(MAIN));
    const none = showRobustness(threadId);
    await settle();
    expect(screen.getByText('No locked model')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    none.unmount();

    cleanup();
    kit = await setUp();
    ({ Robustness } = await import('./Robustness'));
    const { threadId: thread, earlier, main } = await locked();
    const promote = vi.spyOn(kit.store.actions, 'promote');
    await filled(thread, 5);
    // The earlier run is in History, not the table, and its numbers stay hidden.
    expect(within(table()).queryByRole('row', { name: /^Without tenure/ })).toBeNull();
    expect(page()).not.toContain('0.123');

    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.click(await screen.findByRole('menuitem', { name: /^A run from History/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Run 1/ }));
    await waitFor(() => {
      expect(rowText(/^Without tenure/)).toContain('−0.123');
    });
    expect(promote).toHaveBeenCalledWith(thread, main, earlier);
    expect(state.written?.threads[0]?.robustness[state.written.threads[0].lockedRunId ?? '']?.at(-1)).toEqual({ runId: earlier });
    expect(promotions().filter((e) => e.runId === earlier)).toEqual([expect.not.objectContaining({ standard: true })]);
    expect(looks().filter((e) => e.runId === earlier)).toHaveLength(1);
  });

  test('two right-to-left names in what differs keep their order in the row, its tooltip and its accessible name (section 10)', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.changeClean(hash, () => [
      { id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } },
      { id: 's', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'عمر' } },
    ]);
    const { run: short } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ'] }));
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'خبرة', 'عمر'] }));
    await kit.store.actions.lock(threadId, run.id, []);
    await kit.store.actions.promote(threadId, run.id, short.id);
    await filled(threadId, 6);
    const row = await screen.findByTitle('Without \u2068خبرة\u2069, \u2068عمر\u2069');
    expect(row.textContent).toBe(row.title);
    expect(row.closest('th')?.getAttribute('aria-label')).toBe(row.title);
  });

  test('criterion 14: the standard rows are there when it first opens, the main result never changes, and the summary counts a sign flip and an insignificant row', async () => {
    const { threadId, main } = await locked();
    const before = state.log.length;
    const view = await filled(threadId, 5);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3', 'Without 2 influential points']);
    expect(rowText(/^Main result/)).toContain('0.432');
    expect(rowText(/^SE: HC0/)).toContain('0.017');
    expect(rowText(/^Without 2 influential points/)).toContain('0.222');
    expect(rowText(/^Without 2 influential points/)).toContain('524');
    expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
    expect(screen.getByText('same sign, significant at 5%')).toBeTruthy();
    expect(screen.getAllByText('Doesn’t hold')).toHaveLength(1);

    // Each row is promoted as standard and looked at exactly once, in that order; the main model only by its lock.
    const rows = (state.written?.threads[0]?.robustness[main] ?? []).map((row) => row.runId);
    expect(promotions().map((e) => [e.runId, e.lockedRunId, e.standard])).toEqual(rows.map((id) => [id, main, true]));
    expect(state.log.slice(before).filter((e) => e.type === 'look').map((e) => e.runId)).toEqual(rows);
    expect(looks().filter((e) => e.runId === main)).toHaveLength(1);
    // The influential rows came from the engine, left out beside the main model, never from it.
    expect(state.written?.runs.find((r) => r.spec.excludeRows)?.spec.excludeRows).toEqual([7, 9]);
    expect(state.written?.runs.find((r) => r.id === main)?.spec.excludeRows).toBeUndefined();
    expect(state.written?.threads[0]?.lockedRunId).toBe(main);

    // Reopening the step fills in nothing again.
    const logged = state.log.length;
    const runs = state.written?.runs.length;
    view.unmount();
    await filled(threadId, 5);
    expect(state.log.length).toBe(logged);
    expect(state.written?.runs.length).toBe(runs);

    // The menu offers only a debatable control, which points to the card, and a run from History.
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    expect((await screen.findAllByRole('menuitem')).map((item) => item.textContent)).toEqual([
      expect.stringMatching(/^With and without a debatable controlMark one in the Bad controls card/),
      expect.stringMatching(/^A run from History/),
    ]);
  });

  test('rule 2: a row under 250 observations leaves the main result, its rule and every other run as they were; rows use the locked run’s snapshots', async () => {
    state.n = 251;
    const { threadId, main } = await locked();
    // Clean changes after the lock: the rows still come from the locked model's own frame.
    await kit.store.actions.changeClean(hash, () => [{ id: 'b1', enabled: true, kind: 'dropMissing', params: { columns: ['educ'] } }]);
    const asked = state.asked.length;
    showRobustness(threadId);
    await waitFor(() => {
      expect(rowText(/^Main result/)).toContain('0.432');
    });
    const mainRow = rowText(/^Main result/);
    await rowsIn(5);
    expect(rowText(/^Without 2 influential points/)).toContain('249');
    expect(rowText(/^Main result/)).toBe(mainRow);
    expect(state.written?.threads[0]?.smallSample).toBe(false);
    // Every row and the main result read under the same rule: none has an HC3 column, and nothing was refit under it.
    expect(within(table()).queryByRole('columnheader', { name: 'HC3 SE' })).toBeNull();
    const estimates = state.asked.slice(asked).filter((a) => a.type === 'estimate' || a.type === 'diagnose');
    expect(estimates.every((a) => a.payload.smallSample !== true)).toBe(true);
    expect(estimates.map((a) => (a.payload.key as { pipeline: string }).pipeline)).toEqual(estimates.map(() => 'b'.repeat(64)));
    const rows = state.written?.runs.filter((r) => r.id !== main && r.parentId === main) ?? [];
    expect(rows).toHaveLength(5);
    expect(rows.every((r) => r.pipelineHash === 'b'.repeat(64))).toBe(true);
  });

  test('rule 10: open as another model switches the small-sample rule on, it reads the main result and every row again under it', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    expect(within(table()).queryByRole('columnheader', { name: 'HC3 SE' })).toBeNull();
    state.n = 187;
    await act(() => kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'tenure'] })));
    await waitFor(() => {
      expect(within(table()).getByRole('columnheader', { name: 'HC3 SE' })).toBeTruthy();
      for (const name of [/^Main result/, /^SE: HC2/, /^Without 2/]) expect(cell(name, 'HC3 SE')).toBe('0.008');
    });
  });

  test('finding 1: in a small-sample estimand each row prints its own SE, p and interval, with HC3 only in its own columns', async () => {
    state.n = 187;
    await filled((await locked()).threadId, 4);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC2', 'Without 2 influential points']);
    const own = (name: RegExp) => [cell(name, 'SE'), cell(name, 'p'), ...cells(name, '[95% conf. interval]')];
    expect(own(/^Main result/)).toEqual(['0.007', '0.032', '0.312', '0.512']);
    expect(own(/^SE: classical/)).toEqual(['0.007', '0.029', '0.317', '0.547']);
    expect(own(/^SE: HC0/)).toEqual(['0.007', '0.017', '0.318', '0.546']);
    expect(own(/^SE: HC2/)).toEqual(['0.008', '0.031', '0.319', '0.545']);
    // Rule 10 puts the HC3 column beside every unclustered model: the main row's is HC3's own.
    expect([cell(/^Main result/, 'HC3 SE'), cell(/^Main result/, 'HC3 p')]).toEqual(['0.008', '0.033']);
    expect(page()).not.toContain('0.301');
  });

  test('Add row is off until the result shows, says what it waits for, and opens no menu (section 10)', async () => {
    const { threadId } = await locked();
    const reading = Promise.withResolvers<undefined>();
    const { runView } = kit.store.actions;
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      await reading.promise;
      return runView(id);
    });
    showRobustness(threadId);
    const user = userEvent.setup();
    const add = await screen.findByRole('button', { name: 'Add row' });
    await expectOff(add, 'Once the result on educ shows');
    await user.click(add);
    act(() => { add.focus(); });
    await user.keyboard('{Enter}{ArrowDown}');
    expect(screen.queryByRole('menu')).toBeNull();
    reading.resolve(undefined);
    await waitFor(() => { expect(add.getAttribute('aria-disabled')).toBe('false'); });
    expect(document.activeElement).toBe(add);
    await user.click(add);
    expect(await screen.findByRole('menu')).toBeTruthy();
  });

  test('P2.1: in a small-sample estimand a row under another SE type fails by its own p while the main result, led by HC3, holds', async () => {
    Object.assign(state, { n: 187, hc2P: 0.0612, hc2Rejects: false });
    await filled((await locked()).threadId, 4);
    expect(cell(/^SE: HC2/, 'HC3 p')).toBe('0.033');
    expect(rowText(/^SE: HC2/)).toContain('Doesn’t hold');
    for (const name of [/^SE: classical/, /^SE: HC0/]) expect(rowText(name)).not.toContain('Doesn’t hold');
    expect(screen.getByText('Holds in 2 of 4 alternatives:')).toBeTruthy();
  });

  /** The main model with these terms built from educ, locked, after a run of educ and tenure alone. */
  async function lockedWith(terms: TermRecipe[], beside: string[] = []) {
    const threadId = await ready(kit);
    await kit.store.actions.changeTerms(hash, () => terms);
    await kit.store.actions.estimate(threadId, draftOf(MAIN));
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: [...MAIN.regressors, ...beside, ...terms.flatMap((t) => ('name' in t ? [t.name] : []))] }));
    await kit.store.actions.lock(threadId, run.id, []);
    return threadId;
  }
  const addEarlier = async () => {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.click(await screen.findByRole('menuitem', { name: /^A run from History/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Run 1/ }));
  };

  test('beside a square every row is the effect at the mean of its own rows, with its own SE and p, and holds by it, never by the coefficient (5.8)', async () => {
    // The coefficient holds under HC0 and fails without the influential points; the effect at the mean does the reverse.
    state.helps = (request, spec) =>
      request.kind !== 'quadratic' ? undefined
        : spec.excludeRows ? quadratic(12.54, effect(0.0987, 0.0021))
        : spec.se === 'HC0' ? quadratic(12.56, effect(0.0912, 0.0612))
        : quadratic(12.56, effect(0.0912, 0.0011));
    await filled(await lockedWith([educsq]), 5);
    const atMean = 'at educ = 12.560 (its mean)';
    expect(rowNames()).toEqual([`Main result (locked)${atMean}`, `SE: classical${atMean}`, `SE: HC0${atMean}`, `SE: HC2${atMean}`, `SE: HC3${atMean}`, 'Without 2 influential pointsat educ = 12.540 (its mean)']);
    expect(['Estimate', 'SE', 'p'].map((heading) => cell(/^Main result \(locked\), at educ = 12\.560/, heading))).toEqual(['0.091', '0.011', '0.001']);
    expect(['Estimate', 'SE', 'p'].map((heading) => cell(/^Without 2/, heading))).toEqual(['0.099', '0.011', '0.002']);
    expect(rowText(/^SE: HC0/)).toContain('Doesn’t hold');
    expect(rowText(/^Without 2/)).toMatch(/Holds/);
    expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
    expect(table().textContent).not.toMatch(/0\.432|0\.222/);

    // An earlier run without the square has one effect, its coefficient's.
    await addEarlier();
    await rowsIn(6);
    expect(cell(/, the same at every value/, 'Estimate')).toBe('0.432');
    expect(screen.getByText('Holds in 5 of 6 alternatives:')).toBeTruthy();
  });

  test('at a mean too, a row under another SE type is judged by its own p and the others by HC3’s conclusion (rule 10, 5.8)', async () => {
    state.n = 187;
    const hc3 = { se: 0.02, t: 1.9, p: 0.0612, ci: [-0.001, 0.2] };
    // The main result's own p is under 0.05 and HC3's isn't, so it isn't significant.
    state.helps = (request, spec) => (request.kind === 'quadratic' ? quadratic(12.56, { ...effect(0.0912, spec.se === 'HC2' ? 0.0712 : 0.0311, spec.se !== 'HC2', false), hc3 }) : undefined);
    await filled(await lockedWith([educsq]), 4);
    expect(screen.getByText('Holds in 2 of 4 alternatives:').parentElement?.textContent).toContain('same sign, not significant at 5%');
    for (const name of [/^SE: classical/, /^SE: HC0/]) expect(rowText(name)).toContain('Doesn’t hold');
    for (const name of [/^SE: HC2/, /^Without 2/]) expect(rowText(name)).not.toContain('Doesn’t hold');
    expect([cell(/^Main result/, 'HC3 SE'), cell(/^Main result/, 'HC3 p')]).toEqual(['0.020', '0.061']);
  });

  test('read at 0 and at 1 a row has a line and a mark for each, and holds when both do (5.8)', async () => {
    state.helps = (request, spec) =>
      request.kind === 'interaction' && request.term === 'educ'
        ? { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, 0.0011) }, { at: 1, ...effect(0.0512, spec.se === 'HC0' ? 0.0312 : 0.0812) }] }
        : undefined;
    await filled(await lockedWith([byFemale], ['female']), 11);
    expect(rowNames().slice(0, 4)).toEqual(['Main result (locked)at female = 0', 'at female = 1', 'SE: classicalat female = 0', 'at female = 1']);
    const marks = (name: RegExp) => within(within(table()).getByRole('row', { name })).getAllByRole('cell').map((c) => c.textContent).find((text) => /old/.test(text));
    expect([marks(/^SE: HC0, at female = 0/), marks(/^SE: HC0, at female = 1/)]).toEqual(['Holds', 'Doesn’t hold']);
    expect(marks(/^Main result \(locked\), at female = 1/)).toBeUndefined();
    expect(screen.getByText('Holds in 4 of 5 alternatives:').parentElement?.textContent).toBe(
      'Holds in 4 of 5 alternatives: same sign, significant at 5% at female = 0, not significant at 5% at female = 1',
    );
    // Each line's dashes are the main result's effect at the same value; a row with one effect everywhere has both.
    const dashes = (name: RegExp) => within(table()).getByRole('row', { name }).querySelectorAll('.rob-ref').length;
    expect(dashes(/^SE: HC0, at female = 1/)).toBe(1);
    await addEarlier();
    await rowsIn(12);
    expect(dashes(/, the same at every value/)).toBe(2);
  });

  test('a row estimated before the 0/1 variable was renamed is held against the main result at the same value (5.8)', async () => {
    state.zeroOne = ['female', 'woman'];
    state.helps = (request) =>
      request.kind === 'interaction' && request.term === 'educ'
        ? { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, 0.0011) }, { at: 1, ...effect(0.0512, 0.0812) }] }
        : undefined;
    const threadId = await ready(kit);
    await kit.store.actions.changeTerms(hash, () => [byFemale]);
    const spec = (name: string) => draftOf({ ...MAIN, regressors: [...MAIN.regressors, name, 'educ_female'] });
    await kit.store.actions.estimate(threadId, spec('female'));
    await kit.store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'female', to: 'woman' } }]);
    const { run } = await kit.store.actions.estimate(threadId, spec('woman'));
    await kit.store.actions.lock(threadId, run.id, []);
    await filled(threadId, 11);
    await addEarlier();
    await rowsIn(13);
    expect(rowNames().slice(0, 2)).toEqual(['Main result (locked)at woman = 0', 'at woman = 1']);
    expect(rowNames().at(-1)).toBe('at female = 1');
    expect(screen.getByText('Holds in 6 of 6 alternatives:')).toBeTruthy();
  });

  test('a right-to-left variable a row is read at keeps its order in the row’s name and tooltip', async () => {
    state.zeroOne = ['متزوج'];
    state.helps = (request) =>
      request.kind === 'interaction' && request.term === 'educ' ? { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, 0.0011) }, { at: 1, ...effect(0.0512, 0.0011) }] } : undefined;
    const threadId = await ready(kit);
    await kit.store.actions.changeTerms(hash, () => [byFemale]);
    await kit.store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'female', to: 'متزوج' } }]);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: [...MAIN.regressors, 'متزوج', 'educ_female'] }));
    await kit.store.actions.lock(threadId, run.id, []);
    await filled(threadId, 11);
    expect(rowNames()[0]).toBe('Main result (locked)at متزوج = 0');
    expect(table().querySelector('.rob-main th')?.getAttribute('aria-label')).toBe('Main result (locked), at \u2068متزوج\u2069 = 0');
    expect(screen.getAllByTitle('at \u2068متزوج\u2069 = 0').length).toBeGreaterThan(0);
  });

  test.each([
    ['wage', 'per 1%, ', '0.011'],
    ['lwage', '', '0.027'],
  ])('with educ logged and %s as the outcome, every row is in one unit, also one estimated under educ’s old name (5.7, 5.8)', async (outcome, per, alone) => {
    const logs = (name: string): TermRecipe[] => [
      { id: 'l', name, kind: 'log', inputs: ['educ'], params: { dropNonPositive: false } },
      { id: 'q', name: 'squared', kind: 'power', inputs: [name], params: { power: 2 } },
    ];
    const form = outcome === 'wage' ? 'level-log' : 'log-log';
    state.helps = (request) => (request.kind === 'quadratic' ? { ...quadratic(2.394, effect(0.0234, 0.0011)), form } : { kind: 'logs', form, effect: effect(0.0114, 0.0011) });
    const threadId = await ready(kit);
    await kit.store.actions.changeTerms(hash, () => logs('leduc'));
    await kit.store.actions.editEstimand(threadId, { text: 'Q', outcome: { column: outcome }, focus: { term: 'l' }, unit: 'person', reading: 'causal', expected: { sign: '+', at: '2026-12-13T09:00:00.000Z' } });
    await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, outcome, regressors: ['leduc', 'tenure'] }));
    await kit.store.actions.changeTerms(hash, () => logs('log_educ'));
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, outcome, regressors: ['log_educ', 'tenure', 'squared'] }));
    await kit.store.actions.lock(threadId, run.id, []);
    await filled(threadId, 5);
    await addEarlier();
    await rowsIn(6);
    expect(rowNames()[0]).toBe(`Main result (locked)${per}at log_educ = 2.394 (its mean)`);
    expect(rowNames().at(-1)).toMatch(new RegExp(`${per}the same at every value$`));
    expect([cell(/^Main result/, 'Estimate'), cell(/the same at every value/, 'Estimate')]).toEqual(['0.023', alone]);
  });

  test('a 0/1 variable’s mean is its share, in a row as in the headline (5.7)', async () => {
    state.averages = { educ: 12.56, female: 0.479 };
    await filled(await lockedWith([educsq, byFemale], ['female']), 5);
    expect(rowNames()[0]).toBe('Main result (locked)at the average educ (12.560) and the share of female (0.479)');
  });

  test('a row whose reading the engine refuses shows no estimate, can’t be tested and says why under the table (5.8)', async () => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    const why = 'The mean of educ is 0, so there is no such effect.';
    state.helps = (request, spec) => {
      if (request.kind !== 'quadratic') return undefined;
      if (spec.excludeRows) throw new EngineError({ kind: 'bad-request', message: why });
      return quadratic(12.56, effect(0.0912, 0.0011));
    };
    await filled(await lockedWith([educsq]), 5);
    expect(cell(/^Without 2/, 'Estimate')).toBe('can’t be given');
    expect(rowText(/^Without 2/)).toContain('can’t be tested');
    expect(rowText(/^Without 2/)).not.toContain('0.222');
    expect(screen.getByText(/: The mean of educ is 0/).textContent).toBe(`Without 2 influential points: ${why}`);
    expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
  });

  test('rule 5: a run not looked at has no reading to judge', async () => {
    const { judgedIn } = await import('../shared');
    const { earlier, main } = await locked();
    const project = state.written;
    const dataset = project?.datasets[0];
    if (!project || !dataset) throw new Error('No project written.');
    const judge = async (id: string) => {
      const run = project.runs.find((r) => r.id === id);
      return run && judgedIn(project, dataset, run, 'educ', await kit.store.actions.runView(id));
    };
    expect(await judge(earlier)).toBeNull();
    expect((await judge(main))?.reads).toHaveLength(1);
  });

  test('a control’s refused reading is no row’s reason and asks the engine for no fit (5.8)', async () => {
    const { EngineError } = await import('@ceteris/engine-bridge');
    state.helps = (request) => {
      if (request.term === 'exper') throw new EngineError({ kind: 'bad-request', message: 'No reading of exper.' });
      return quadratic(12.56, effect(0.0912, 0.0011));
    };
    await filled(await lockedWith([educsq, { id: 'e', name: 'expersq', kind: 'power', inputs: ['exper'], params: { power: 2 } }]), 5);
    expect(cell(/^Main result/, 'Estimate')).toBe('0.091');
    expect(page()).not.toContain('No reading of exper.');
    expect(state.asked.filter((a) => a.type === 'helper').map((a) => (a.payload.helper as { term: string }).term)).not.toContain('exper');
  });

  test('until the engine gives a row’s reading no coefficient stands in for it, and a coefficient alone asks for no helper', async () => {
    const answered = Promise.withResolvers();
    state.helping = () => answered.promise;
    state.helps = (request) => (request.kind === 'quadratic' ? quadratic(12.56, effect(0.0912, 0.0011)) : undefined);
    const threadId = await lockedWith([educsq]);
    showRobustness(threadId);
    await settle();
    await settle();
    expect(rowText(/^Main result/)).not.toContain('0.432');
    expect(cell(/^Main result/, 'Estimate')).toBe('');
    answered.resolve(undefined);
    await rowsIn(5);
    expect(rowText(/^Main result/)).toContain('0.091');

    cleanup();
    kit = await setUp();
    ({ Robustness } = await import('./Robustness'));
    await filled((await locked()).threadId, 5);
    expect(state.asked.filter((a) => a.type === 'helper')).toEqual([]);
  });

  test('the plot is headed in words, with its axis’ minimum and maximum as tick labels at its ends', async () => {
    state.n = 187;
    await filled((await locked()).threadId, 4);
    const head = within(table()).getByRole('columnheader', { name: /^Estimate and 95% interval/ });
    expect([...head.querySelectorAll('.rob-ticks > span')].map((tick) => tick.textContent)).toEqual(['0.312', '0.547']);
    expect(head.textContent).not.toContain(' to ');
  });

  test('m2: with one row’s result still coming, no Holds mark and no summary show; then each mark sits on its own row', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    const logged = Promise.withResolvers();
    state.looking = logged.promise;
    const { promise, resolve } = Promise.withResolvers();
    const { runView } = kit.store.actions;
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      await promise;
      return runView(id);
    });
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.click(await screen.findByRole('menuitem', { name: /^A run from History/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: /^Run 1/ }));
    // No line until the look is logged.
    await settle();
    expect(rowNames()).not.toContain('Without tenure');
    logged.resolve(undefined);
    await waitFor(() => {
      expect(rowNames()).toContain('Without tenure');
    });
    await settle();
    expect(rowText(/^Without tenure/)).not.toContain('0.123');
    expect(screen.queryByText(/^Holds in/)).toBeNull();
    const marked = within(table()).getAllByRole('row').slice(1).filter((row) => /Holds|Doesn’t hold/.test(row.textContent));
    expect(marked).toEqual([]);

    resolve(undefined);
    await waitFor(() => {
      expect(screen.getByText('Holds in 4 of 6 alternatives:')).toBeTruthy();
    });
    for (const name of [/^SE: classical/, /^SE: HC0/, /^SE: HC2/, /^SE: HC3/]) expect(rowText(name)).toContain('Holds');
    for (const name of [/^Without 2 influential points/, /^Without tenure/]) expect(rowText(name)).toContain('Doesn’t hold');
  });

  test('finding 3: rows hang off the locked model; locking B shows B’s own rows, relocking A brings A’s back with no new look', async () => {
    const { threadId, main } = await locked();
    const first = await filled(threadId, 5);
    const rowsOfA = state.written?.threads[0]?.robustness[main]?.map((row) => row.runId) ?? [];
    first.unmount();

    const b = (await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper', 'tenure', 'female'] }))).run.id;
    await kit.store.actions.lock(threadId, b, []);
    const second = await filled(threadId, 5);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3', 'Without 2 influential points']);
    const rowsOfB = state.written?.threads[0]?.robustness[b]?.map((row) => row.runId) ?? [];
    expect(rowsOfB.filter((id) => rowsOfA.includes(id))).toEqual([]);
    expect(state.written?.runs.filter((r) => rowsOfB.includes(r.id)).every((r) => r.parentId === b)).toBe(true);
    expect(promotions().filter((e) => rowsOfB.includes(e.runId)).every((e) => e.lockedRunId === b)).toBe(true);
    expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
    second.unmount();

    const logged = state.log.length;
    await kit.store.actions.lock(threadId, main, []);
    await filled(threadId, 5);
    expect(state.written?.threads[0]?.robustness[main]?.map((row) => row.runId)).toEqual(rowsOfA);
    expect(state.log.slice(logged).map((e) => e.type)).toEqual(['lock']);
  });

  test('cluster-robust by the grouping column the MLR.2 card names, and without each control marked debatable', async () => {
    const { threadId, earlier } = await locked();
    const view = await filled(threadId, 5);
    expect(rowNames().some((name) => name?.includes('clustered'))).toBe(false);
    view.unmount();
    // An emptied grouping answer names no column.
    const fail = vi.spyOn(kit.store.actions, 'fail');
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: null } }));
    const emptied = await filled(threadId, 5);
    await waitFor(() => {
      expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
    });
    await settle();
    expect(rowNames()).toHaveLength(6);
    expect(state.written?.runs.some((r) => r.spec.se === 'cluster')).toBe(false);
    expect(fail).not.toHaveBeenCalled();
    emptied.unmount();

    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'female' } } }));
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { debatable: [{ column: 'tenure' }] } }));
    await filled(threadId, 7);
    expect(rowText(/^SE: clustered by female/)).toContain('0.432');
    expect(rowText(/^Without tenure/)).toContain('−0.123');
    // The earlier run without tenure is the same model, so it is reopened as the row, promoted as the user's own choice.
    expect(promotions().filter((e) => e.runId === earlier)).toEqual([expect.not.objectContaining({ standard: true })]);
    expect(screen.getByText('Holds in 5 of 7 alternatives:')).toBeTruthy();

    await userEvent.setup().click(screen.getByRole('button', { name: 'Add row' }));
    expect((await screen.findByRole('menuitem', { name: /^With and without a debatable control/ })).textContent).toContain('Marked in the Bad controls card: tenure');
  });

  test('a failed influence lookup says so once and can be retried; a model the engine refuses leaves no row, no run and no look', async () => {
    state.influential = null;
    state.refuses = (spec) => spec.se === 'HC2';
    const fail = vi.spyOn(kit.store.actions, 'fail');
    const { threadId } = await locked();
    const runs = state.written?.runs.length ?? 0;
    await filled(threadId, 3);
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t find the influential points');
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC3']);
    expect(screen.getByText(/Couldn’t add SE: HC2/).textContent).toContain('The engine refuses this model.');
    expect(fail).not.toHaveBeenCalled();
    expect(state.written?.runs).toHaveLength(runs + 3);
    expect(looks()).toHaveLength(4);
    expect(promotions()).toHaveLength(3);
    expect(state.asked.filter((a) => a.type === 'diagnose')).toHaveLength(1);

    state.influential = [7, 9];
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => {
      expect(rowText(/^Without 2 influential points/)).toContain('0.222');
    });
    expect(screen.queryByRole('alert')).toBeNull();
  });

  test('m6: a row the engine refused isn’t tried again on reopening; its reason stays with Retry, which tries it once more', async () => {
    state.refuses = (spec) => spec.se === 'HC2';
    const { threadId } = await locked();
    const tried = () => state.asked.filter((a) => a.type === 'estimate' && (a.payload.spec as { se: string }).se === 'HC2').length;
    const first = await filled(threadId, 4);
    expect(tried()).toBe(1);
    first.unmount();
    await filled(threadId, 4);
    expect(tried()).toBe(1);
    expect(screen.getByText(/Couldn’t add SE: HC2/).textContent).toContain('The engine refuses this model.');

    state.refuses = () => false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry SE: HC2' }));
    await rowsIn(5);
    expect(rowNames()).toContain('SE: HC2');
    expect(screen.queryByText(/Couldn’t add/)).toBeNull();
  });

  test('a refused row’s line goes once the same model is added from History', async () => {
    state.refuses = (spec) => spec.se === 'HC2';
    const { threadId, main } = await locked();
    await filled(threadId, 4);
    expect(screen.getByText(/^Couldn’t add SE: HC2/)).toBeTruthy();
    state.refuses = () => false;
    await act(async () => {
      const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'HC2' }));
      await kit.store.actions.promote(threadId, main, run.id);
    });
    await rowsIn(5);
    expect(screen.queryByText(/^Couldn’t add/)).toBeNull();
  });

  test('a row whose look can’t be logged is named with the reason and Retry, has no line until Retry adds it, and is looked at once', async () => {
    const { threadId } = await locked();
    let full = true;
    // The first standard row's look; the next one's waits, so the first's Retry shows while rows are still coming.
    const { promise, resolve } = Promise.withResolvers<undefined>();
    state.logs = () => {
      if (!full) return;
      full = false;
      state.looking = promise;
      throw new Error('disk full');
    };
    showRobustness(threadId);
    // Pressed now, it would be answered by the filling under way, which never comes back to the row.
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Retry SE: classical' }).getAttribute('aria-disabled')).toBe('true'); });
    await expectOff(screen.getByRole('button', { name: 'Retry SE: classical' }), 'Once the rows still being added are in');
    resolve(undefined);
    await rowsIn(4);
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Retry SE: classical' }).getAttribute('aria-disabled')).toBe('false'); });
    expect(rowNames()).not.toContain('SE: classical');
    expect(screen.getByText(/Couldn’t add SE: classical/).textContent).toContain('disk full');
    // Every line shows its result, so the summary counts them.
    expect(screen.getByText('Holds in 3 of 4 alternatives:')).toBeTruthy();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry SE: classical' }));
    await rowsIn(5);
    expect(cell(/^SE: classical/, 'Estimate')).toBe('0.432');
    expect(screen.queryByText(/Couldn’t add/)).toBeNull();
    expect(looks()).toHaveLength(6);
    expect(new Set(looks().map((e) => e.runId)).size).toBe(6);
  });

  async function pickEarlier(run = /^Run 1/) {
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Add row' }));
    await user.click(await screen.findByRole('menuitem', { name: /^A run from History/ }));
    fireEvent.click(await screen.findByRole('menuitem', { name: run }));
  }
  const refusals = () => screen.queryAllByText(/Couldn’t add/).map((line) => /Couldn’t add ([^:]*)/.exec(line.textContent)?.[1]);
  const adding = () => screen.queryByRole('row', { name: 'Adding a row' });

  test('a run picked from History whose look can’t be logged once the user has left raises no notice, and is named with Retry when they are back', async () => {
    const { threadId, main, earlier } = await locked();
    const step = await filled(threadId, 5);
    const fail = vi.spyOn(kit.store.actions, 'fail');
    const { promise, resolve } = Promise.withResolvers<undefined>();
    state.looking = promise;
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    step.unmount();
    resolve(undefined);
    await settle();
    await settle();
    expect(fail).not.toHaveBeenCalled();
    expect(promotions().filter((e) => e.runId === earlier)).toEqual([]);

    state.logs = () => undefined;
    await filled(threadId, 5);
    expect(screen.getByText(/Couldn’t add Without tenure/).textContent).toContain('disk full');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry Without tenure' }));
    await rowsIn(6);
    expect(rowText(/^Without tenure/)).toContain('−0.123');
    expect(screen.queryByText(/Couldn’t add/)).toBeNull();
    // Still the user's own row, which the report's label counts.
    expect(promotions().filter((e) => e.runId === earlier)).toEqual([expect.objectContaining({ lockedRunId: main })]);
    expect(promotions().filter((e) => e.runId === earlier)).toEqual([expect.not.objectContaining({ standard: true })]);
  });

  test('a run picked from History that fails on the step is named there with Retry, with no notice above the step', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    const fail = vi.spyOn(kit.store.actions, 'fail');
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    await waitFor(() => {
      expect(screen.getByText(/Couldn’t add Without tenure/).textContent).toContain('disk full');
    });
    expect(rowNames()).toHaveLength(6);
    expect(fail).not.toHaveBeenCalled();
  });

  test('each run that couldn’t be added has one line, however often it was asked for, which goes once the run is added elsewhere', async () => {
    const threadId = await ready(kit);
    for (const regressors of [['educ', 'exper'], ['educ', 'tenure']]) await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors }));
    const main = (await kit.store.actions.estimate(threadId, draftOf(MAIN))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    await filled(threadId, 5);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    state.looking = promise;
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    await pickEarlier();
    await pickEarlier(/^Run 2/);
    resolve(undefined);
    await waitFor(() => { expect(refusals()).toEqual(['Without tenure', 'Without exper']); });
    expect(screen.getByText(/Couldn’t add Without exper/).closest('[aria-live="polite"]')).toBeTruthy();

    state.logs = () => undefined;
    const earlier = state.written?.runs[0]?.id ?? '';
    await act(() => kit.store.actions.promote(threadId, main, earlier));
    await rowsIn(6);
    expect(refusals()).toEqual(['Without exper']);
  });

  test('Retry of one run that couldn’t be added leaves the other’s line, and a run on other data is named so', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
    await kit.store.actions.changeClean(hash, () => [{ id: 'f1', enabled: true, kind: 'filter', params: { column: 'female', op: '==', value: 1 } }]);
    await kit.store.actions.estimate(threadId, draftOf(MAIN));
    await kit.store.actions.changeClean(hash, () => []);
    const main = (await kit.store.actions.estimate(threadId, draftOf(MAIN))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    await filled(threadId, 5);
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    await waitFor(() => { expect(refusals()).toHaveLength(1); });
    await pickEarlier(/^Run 2/);
    await waitFor(() => { expect(refusals()).toEqual(['Without tenure', 'Clean changed']); });
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Retry Without tenure' }).getAttribute('aria-disabled')).toBe('false'); });
    state.logs = () => undefined;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry Without tenure' }));
    await rowsIn(6);
    expect(refusals()).toEqual(['Clean changed']);
  });

  test('a standard row that couldn’t be logged loses its line once the user adds its run from History', async () => {
    const { threadId } = await locked();
    let fails = 1;
    state.logs = () => { if (fails-- > 0) throw new Error('disk full'); };
    await filled(threadId, 4);
    const [refusal] = refusals();
    expect(refusals()).toHaveLength(1);
    await pickEarlier(new RegExp(`^Run \\d+: ${refusal ?? ''}`));
    await rowsIn(5);
    expect(refusals()).toEqual([]);
  });

  test('back on the step while a picked run is still being added, it says so and then why it couldn’t be', async () => {
    const { threadId } = await locked();
    const step = await filled(threadId, 5);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    state.looking = promise;
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    step.unmount();
    showRobustness(threadId);
    await waitFor(() => { expect(adding()).toBeTruthy(); });
    resolve(undefined);
    await waitFor(() => { expect(refusals()).toEqual(['Without tenure']); });
    expect(adding()).toBeNull();
  });

  test('back on the step while its rows are still being filled in, it waits for them and asks for none twice (5.8)', async () => {
    const { threadId } = await locked();
    const asked = vi.spyOn(kit.store.actions, 'estimateAlternative');
    const { promise, resolve } = Promise.withResolvers<undefined>();
    // The first row lands, so the rows left are no longer those first asked for; the second waits for its look.
    state.logs = () => { state.looking = promise; };
    const step = showRobustness(threadId);
    await waitFor(() => { expect(asked).toHaveBeenCalledTimes(2); });
    step.unmount();
    showRobustness(threadId);
    // The last line says a row is being added.
    await waitFor(() => { expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', undefined]); });
    await settle();
    expect(adding()).toBeTruthy();
    resolve(undefined);
    await rowsIn(5);
    expect(asked.mock.calls.map(([, , spec]) => spec.excludeRows ?? spec.se)).toEqual(['classical', 'HC0', 'HC2', 'HC3', [7, 9]]);
  });

  test('back on the step while its rows are still being filled in, Retry waits for them before the influential points are found too (5.8)', async () => {
    const { threadId } = await locked();
    state.refuses = (spec) => spec.se === 'classical';
    const { promise, resolve } = Promise.withResolvers<undefined>();
    state.looking = promise;
    const step = showRobustness(threadId);
    const retry = () => screen.queryByRole('button', { name: 'Retry SE: classical' })?.getAttribute('aria-disabled') === 'true';
    await waitFor(() => { expect(retry()).toBe(true); });
    step.unmount();
    const found = Promise.withResolvers<undefined>();
    const request = kit.store.engine.request.bind(kit.store.engine);
    vi.spyOn(kit.store.engine, 'request').mockImplementation(async (type, payload) => {
      if (type === 'diagnose') await found.promise;
      return request(type, payload);
    });
    showRobustness(threadId);
    await waitFor(() => { expect(retry()).toBeDefined(); });
    await settle();
    expect(retry()).toBe(true);
    expect(adding()).toBeTruthy();
    resolve(undefined);
    await waitFor(() => { expect(retry()).toBe(false); });
    found.resolve(undefined);
    await rowsIn(4);
  });

  test('two right-to-left names keep their order in the name of the Retry beside a row that couldn’t be added (section 10)', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.changeClean(hash, () => [
      { id: 'r', enabled: true, kind: 'rename', params: { from: 'exper', to: 'خبرة' } },
      { id: 's', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'عمر' } },
    ]);
    await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ'] }));
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'خبرة', 'عمر'] }));
    await kit.store.actions.lock(threadId, run.id, []);
    await filled(threadId, 5);
    state.logs = () => { throw new Error('disk full'); };
    await pickEarlier();
    expect(await screen.findByRole('button', { name: 'Retry Without \u2068خبرة\u2069, \u2068عمر\u2069' })).toBeTruthy();
  });

  const unaddedLog = () => state.log.flatMap((e) => (e.type === 'rowRefused' ? [e] : []));

  test('a row the app couldn’t add is logged with the reason Robustness gives, once however often it is tried for the same one (5.8)', async () => {
    state.refuses = (spec) => spec.se === 'HC2';
    const { threadId, main } = await locked();
    await filled(threadId, 4);
    expect(unaddedLog()).toEqual([expect.objectContaining({ threadId, lockedRunId: main, spec: { ...MAIN, se: 'HC2' }, reason: 'The engine refuses this model.' })]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry SE: HC2' }));
    await waitFor(() => { expect(screen.queryByRole('button', { name: 'Retry SE: HC2' })).toBeTruthy(); });
    await rowsIn(4);
    expect(unaddedLog()).toHaveLength(1);
  });

  test('a row the log can’t take the refusal of keeps its line, the others are filled in, and a notice says the report won’t name it', async () => {
    state.refuses = (spec) => spec.se === 'classical';
    const { threadId } = await locked();
    const invoke = window.ceteris.invoke.bind(window.ceteris);
    window.ceteris.invoke = ((channel: string, input: { entries: { type: string }[] }) =>
      channel === 'project:appendLog' && input.entries.some((e) => e.type === 'rowRefused') ? Promise.reject(new Error('the disk is full')) : invoke(channel as 'project:appendLog', input as never)) as typeof invoke;
    const Failure = () => <p data-testid="notice">{kit.store.useFailure()}</p>;
    show(kit, `${threadId}/robustness`, <><Robustness threadId={threadId} /><Failure /></>);
    const notice = () => screen.getByTestId('notice').textContent || null;
    await rowsIn(4);
    expect(refusals()).toEqual(['SE']);
    expect(notice()).toEqual('Ceteris couldn’t write to this project’s log, so the report won’t name the row it couldn’t add. Try again: the disk is full');
    expect(unaddedLog()).toEqual([]);
    state.refuses = () => false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry SE: classical' }));
    await rowsIn(5);
    expect(notice()).toBeNull();
  });

  test('a refused row added from History as the same model with its terms in another order loses its line (5.8, 5.10)', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'HC2', regressors: [...MAIN.regressors].reverse() }));
    const main = (await kit.store.actions.estimate(threadId, draftOf(MAIN))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    state.logs = () => { throw new Error('disk full'); };
    showRobustness(threadId);
    const retry = () => screen.queryByRole('button', { name: 'Retry SE: HC2' });
    await waitFor(() => { expect(retry()).toBeTruthy(); });
    await settle();
    state.logs = () => undefined;
    await pickEarlier();
    await waitFor(() => { expect(rowNames()).toContain('SE: HC2'); });
    await settle();
    expect(retry()).toBeNull();
  });

  test('a row asked for while the others are being filled in is added after them', async () => {
    const { threadId } = await locked();
    const estimateAlternative = kit.store.actions.estimateAlternative.bind(kit.store.actions);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    const asked = vi.spyOn(kit.store.actions, 'estimateAlternative').mockImplementation(async (...args) => {
      if (args[2].se === 'HC0') await promise;
      return estimateAlternative(...args);
    });
    showRobustness(threadId);
    await waitFor(() => { expect(asked).toHaveBeenCalledTimes(2); });
    await act(() => kit.store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { debatable: [{ column: 'exper' }] } })));
    await settle();
    expect(asked).toHaveBeenCalledTimes(2);
    resolve(undefined);
    await rowsIn(6);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3', 'Without 2 influential points', 'Without exper']);
    expect(asked).toHaveBeenCalledTimes(6);
  });

  test('after a Rename the cluster-robust row clusters by the grouping column under its new name, and never by the column that has its old one (5.6)', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'female' } } }));
    await kit.store.actions.changeClean(hash, () => [
      { id: 'r', enabled: true, kind: 'rename', params: { from: 'female', to: 'region' } },
      { id: 's', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'female' } },
    ]);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'exper'] }));
    await kit.store.actions.lock(threadId, run.id, []);
    await filled(threadId, 6);
    expect(rowText(/^SE: clustered by region/)).toContain('Holds');
    expect(state.written?.runs.flatMap((r) => (r.spec.se === 'cluster' ? [r.spec.clusterBy] : []))).toEqual(['region']);

    // Renamed again since the lock: the row stays with the locked model's data, which calls it region.
    await act(() => kit.store.actions.changeClean(hash, () => [{ id: 'r', enabled: true, kind: 'rename', params: { from: 'female', to: 'area' } }]));
    await settle();
    expect(state.written?.runs.flatMap((r) => (r.spec.se === 'cluster' ? [r.spec.clusterBy] : []))).toEqual(['region']);
    expect(refusals()).toEqual([]);
  });

  test.each([
    [39, ['clustered by female only 39 units', 'clustered by numdep only 39 clusters', 'HC1']],
    [40, ['clustered by female', 'clustered by numdep', 'HC1']],
  ])('each clustered row over %i units or clusters says so under its SE type when that is under 40, one line under the table saying why (P2-6)', async (clusters, said) => {
    const threadId = await ready(kit);
    await kit.store.actions.setPanel(hash, { unit: 'female', time: null });
    state.clusters = clusters;
    const main = (await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'cluster', clusterBy: 'female' }))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'cluster', clusterBy: 'numdep' }), { parentId: main });
    await kit.store.actions.promote(threadId, main, run.id);
    showRobustness(threadId);
    await waitFor(() => { expect(rowText(/^SE: HC1/)).toContain('Holds'); });
    await settle();
    expect([/^Main result/, /^SE: clustered by numdep/, /^SE: HC1/].map((name) => cell(name, 'SE type'))).toEqual(said);
    expect(screen.queryAllByText('Clustered SEs tend to be too small with under 40 units or clusters.')).toHaveLength(clusters < 40 ? 1 : 0);
  });

  test('a grouping column saved under a bare name adds no row, and the step says so until it is chosen again (5.6)', async () => {
    const { threadId } = await locked();
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: 'female' } }));
    await filled(threadId, 5);
    const said = () => screen.queryByText(/^The grouping column was saved only as the name female, .* Robustness adds no row for it\./);
    expect(said()).toBeTruthy();
    expect(state.written?.runs.some((r) => r.spec.se === 'cluster')).toBe(false);
    await act(() => kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'female' } } })));
    await rowsIn(6);
    expect(said()).toBeNull();
    expect(rowText(/^SE: clustered by female/)).toContain('0.432');
  });

  test('a row that couldn’t be added loses its line once the choice that asked for it is gone, and only then (5.8)', async () => {
    state.refuses = (spec) => spec.se === 'cluster' || spec.se === 'HC2' || spec.excludeRows !== undefined || !spec.regressors.includes('exper');
    const { threadId } = await locked();
    const cards = async (groups: string | null, debatable: { column: string }[]) => {
      await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: groups && { column: groups } } }));
      await kit.store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { debatable } }));
    };
    await cards('female', [{ column: 'exper' }]);
    await filled(threadId, 3);
    await waitFor(() => { expect(refusals()).toEqual(['SE', 'SE', 'Without 2 influential points', 'Without exper']); });
    expect(screen.getByRole('button', { name: 'Retry SE: clustered by female' })).toBeTruthy();
    await act(() => cards(null, [{ column: 'exper' }]));
    expect(screen.queryByRole('button', { name: 'Retry SE: clustered by female' })).toBeNull();
    expect(refusals()).toEqual(['SE', 'Without 2 influential points', 'Without exper']);
    await act(() => cards(null, []));
    expect(refusals()).toEqual(['SE', 'Without 2 influential points']);
  });

  test('a refused HC3 row has its line, which goes once the small-sample rule prints HC3 in its own columns (5.8, rule 10)', async () => {
    state.refuses = (spec) => spec.se === 'HC3';
    const { threadId } = await locked();
    const step = await filled(threadId, 4);
    const retry = () => screen.queryByRole('button', { name: 'Retry SE: HC3' });
    expect(retry()).toBeTruthy();
    step.unmount();
    state.n = 187;
    await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['educ', 'tenure'] }));
    await filled(threadId, 4);
    expect(within(table()).getByRole('columnheader', { name: 'HC3 SE' })).toBeTruthy();
    expect(retry()).toBeNull();
  });

  test('a row refused before the project closed is tried again once it reopens', async () => {
    state.refuses = (spec) => spec.se === 'HC2';
    const { threadId } = await locked();
    const step = await filled(threadId, 4);
    expect(refusals()).toHaveLength(1);
    step.unmount();
    state.refuses = () => false;
    await reopen(kit.store.actions.closeProject());
    await filled(threadId, 5);
    expect(refusals()).toEqual([]);
  });

  test.each(['a row the app fills in', 'a run from History'])('Retry of %s keeps keyboard focus in the table’s card as its line goes (5.8)', async (which) => {
    const { threadId } = await locked();
    if (which === 'a run from History') await filled(threadId, 5);
    let fails = 1;
    state.logs = () => { if (fails-- > 0) throw new Error('disk full'); };
    if (which === 'a run from History') await pickEarlier();
    else await filled(threadId, 4);
    const retry = await screen.findByRole<HTMLButtonElement>('button', { name: /^Retry / });
    await waitFor(() => { expect(retry.getAttribute('aria-disabled')).toBe('false'); });
    act(() => { retry.focus(); });
    await userEvent.setup().keyboard('{Enter}');
    await rowsIn(which === 'a run from History' ? 6 : 5);
    expect(document.activeElement).toBe(table().closest('section'));
  });

  test('rows still being filled in when the project closes are dropped, and none reads as refused once it reopens', async () => {
    const { threadId } = await locked();
    const release = Promise.withResolvers<undefined>();
    state.looking = release.promise;
    showRobustness(threadId);
    await waitFor(() => { expect(state.asked.some((a) => a.type === 'estimate' && (a.payload.spec as { se: string }).se === 'classical')).toBe(true); });
    const closing = kit.store.actions.closeProject();
    release.resolve(undefined);
    await reopen(closing);
    await filled(threadId, 5);
    expect(screen.queryByText(/Couldn’t/)).toBeNull();
  });

  test.each(['fit', 'reading'])('a row whose %s fails in the engine as the project reopens says why; every other row keeps its numbers and its place in the count, and Retry asks for it again (5.8)', async (what) => {
    state.helps = (request) => (request.kind === 'quadratic' ? quadratic(12.56, effect(0.0912, 0.0011)) : undefined);
    const threadId = await lockedWith([educsq]);
    await filled(threadId, 5);
    const error = await failure('internal');
    const { helps } = state;
    if (what === 'fit') state.refuses = (spec) => { if (spec.se === 'HC2') throw error; return false; };
    else state.helps = (request, spec) => { if (spec.se === 'HC2') throw error; return helps(request, spec); };
    await reopen(kit.store.actions.closeProject());
    const fail = vi.spyOn(kit.store.actions, 'fail');
    await filled(threadId, 5);
    expect(rowNames()).toHaveLength(6);
    for (const name of [/^Main result/, /^SE: classical/, /^SE: HC0/, /^SE: HC3/, /^Without 2/]) expect(cell(name, 'Estimate')).toBe('0.091');
    expect([cell(/^SE: HC2/, 'Estimate'), cell(/^SE: HC2/, 'Holds')]).toEqual(['can’t be given', 'can’t be tested']);
    expect(cell(/^SE: HC2/, 'n')).toBe(what === 'fit' ? '' : '526');
    expect(screen.getByText('SE: HC2: No answer came.')).toBeTruthy();
    expect(screen.getByText('Holds in 4 of 5 alternatives:').parentElement?.textContent).toContain('; 1 can’t be tested');
    expect(fail).not.toHaveBeenCalled();

    // A row added since takes neither the reason away nor another try at it.
    const tries = () => state.asked.filter((a) => (a.payload.spec as { se?: string } | undefined)?.se === 'HC2').length;
    const before = tries();
    await addEarlier();
    await rowsIn(6);
    expect(cell(/, the same at every value/, 'Estimate')).toBe('0.432');
    expect(tries()).toBe(before);

    state.refuses = () => false;
    state.helps = helps;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry the rows that got no answer' }));
    await waitFor(() => { expect(cell(/^SE: HC2/, 'Estimate')).toBe('0.091'); });
    expect(screen.queryByText(/No answer came/)).toBeNull();
    expect(screen.queryByRole('button', { name: /^Retry/ })).toBeNull();
    expect(screen.getByText('Holds in 6 of 6 alternatives:')).toBeTruthy();
    expect(document.activeElement).toBe(table().closest('section'));
  });

  test('a main result that fails in the engine as the project reopens says why, with no count, and the rows keep their numbers (5.8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    const error = await failure('internal');
    state.refuses = (spec) => { if (spec.se === 'HC1' && !spec.excludeRows) throw error; return false; };
    await reopen(kit.store.actions.closeProject());
    await filled(threadId, 5);
    expect(cell(/^Main result/, 'Estimate')).toBe('can’t be given');
    expect(cell(/^SE: HC0/, 'Estimate')).toBe('0.432');
    expect(screen.getByText('The main result can’t be tested,')).toBeTruthy();
    expect(screen.getByText('Main result (locked): No answer came.')).toBeTruthy();
  });

  /** Runs' views as the engine gives them, one after another; one under se ends the engine, and with it all that waits. */
  function ending(se: string, error: Error) {
    const { runView } = kit.store.actions;
    const waiting = new Set<(reason: Error) => void>();
    const asked: string[] = [];
    vi.spyOn(kit.store.actions, 'runView').mockImplementation((id) => new Promise((resolve, reject) => {
      const spec = state.written?.runs.find((r) => r.id === id)?.spec;
      asked.push(spec?.excludeRows ? 'influential' : (spec?.se ?? ''));
      waiting.add(reject);
      setTimeout(() => {
        if (!waiting.delete(reject)) return;
        if (spec?.se !== se) { resolve(runView(id)); return; }
        for (const end of [reject, ...waiting]) end(error);
        waiting.clear();
      }, 0);
    }));
    return asked;
  }

  test('each row shows as it is answered, however long the next one takes; the rest waits for the last (5.8)', async () => {
    state.refuses = (spec) => spec.se === 'classical';
    const { threadId } = await locked();
    await filled(threadId, 4);
    await reopen(kit.store.actions.closeProject());
    state.refuses = () => false;
    const { runView } = kit.store.actions;
    const error = await failure('internal');
    const slow = Promise.withResolvers<undefined>();
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      const se = state.written?.runs.find((r) => r.id === id)?.spec.se;
      if (se === 'HC0') throw error;
      if (se === 'HC3') await slow.promise;
      return runView(id);
    });
    const filledIn = vi.spyOn(kit.store.actions, 'estimateAlternative');
    showRobustness(threadId);
    await waitFor(() => { expect(cell(/^SE: HC2/, 'Estimate')).toBe('0.432'); });
    await settle();
    expect([cell(/^Main result/, 'Estimate'), cell(/^SE: HC0/, 'Estimate'), cell(/^SE: HC3/, 'Estimate')]).toEqual(['0.432', 'can’t be given', '']);
    expect(screen.queryByText(/^Holds in/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Retry the rows that got no answer' })).toBeNull();
    expect(filledIn).not.toHaveBeenCalled();
    slow.resolve(undefined);
    await rowsIn(5);
    expect(filledIn).toHaveBeenCalledOnce();
    expect(screen.getByRole('button', { name: 'Retry the rows that got no answer' })).toBeTruthy();
  });

  test('back on the step while a row is added, a row there whose reading stops the engine is asked for once, until Retry (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const { estimateAlternative, runView } = kit.store.actions;
    const row = Promise.withResolvers<undefined>();
    const adding = vi.spyOn(kit.store.actions, 'estimateAlternative').mockImplementation(async (...args) => {
      if (args[2].se === 'HC2') await row.promise;
      return estimateAlternative(...args);
    });
    const step = showRobustness(threadId);
    await waitFor(() => { expect(adding).toHaveBeenCalledTimes(3); });
    step.unmount();
    const error = await failure('stopped');
    let reads = 0;
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      if (state.written?.runs.find((r) => r.id === id)?.spec.se === 'HC0' && ++reads) throw error;
      return runView(id);
    });
    showRobustness(threadId);
    await settle();
    row.resolve(undefined);
    await rowsIn(5);
    expect(screen.getByText('SE: HC0: No answer came.')).toBeTruthy();
    expect(cell(/^SE: classical/, 'Estimate')).toBe('0.432');
    expect(reads).toBe(1);
  });

  test('a step the user has left asks for none of its rows still in line, so another estimand’s don’t wait for them (5.8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    const { runView } = kit.store.actions;
    const reading = Promise.withResolvers<undefined>();
    const reads = vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      await reading.promise;
      return runView(id);
    });
    const step = showRobustness(threadId);
    await settle();
    step.unmount();
    reading.resolve(undefined);
    await settle();
    expect(reads).toHaveBeenCalledOnce();
  });

  test('a row that stops the engine takes no other row with it (5.8, section 8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    ending('HC0', await failure('stopped'));
    showRobustness(threadId);
    await waitFor(() => { expect(screen.getByText('Holds in 3 of 5 alternatives:')).toBeTruthy(); });
    expect(screen.getByText('SE: HC0: No answer came.')).toBeTruthy();
    for (const name of [/^Main result/, /^SE: classical/, /^SE: HC2/, /^SE: HC3/]) expect(cell(name, 'Estimate')).toBe('0.432');
    expect(cell(/^Without 2/, 'Estimate')).toBe('0.222');
  });

  test('after the user’s Stop no other row is asked for until Retry (5.8, section 8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    const asked = ending('HC0', await failure('cancelled'));
    showRobustness(threadId);
    await waitFor(() => { expect(screen.getByText('SE: HC0, SE: HC2, SE: HC3 and Without 2 influential points: No answer came.')).toBeTruthy(); });
    expect(cell(/^SE: classical/, 'Estimate')).toBe('0.432');
    await settle();
    expect(asked).toEqual(['HC1', 'classical', 'HC0']);
    vi.restoreAllMocks();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry the rows that got no answer' }));
    await waitFor(() => { expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy(); });
  });

  const estimatedRows = () => state.asked.flatMap(({ type, payload }) => {
    const { se, excludeRows } = (payload.spec ?? {}) as { se?: string; excludeRows?: number[] };
    return type === 'estimate' ? [excludeRows ? 'influential' : se] : [];
  });
  /** What the engine is asked for the influential points, in place of its answer. */
  function diagnosing(answer: () => Promise<unknown>) {
    const request = kit.store.engine.request.bind(kit.store.engine);
    return vi.spyOn(kit.store.engine, 'request').mockImplementation(async (type, payload) => {
      if (type === 'diagnose') await answer();
      return request(type, payload);
    });
  }

  test('the user’s Stop while rows are being filled in adds none of the rest; each is named, logged and has its own Retry (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const error = await failure('cancelled');
    state.refuses = (spec) => { if (spec.se === 'HC0') throw error; return false; };
    state.asked = [];
    await filled(threadId, 1);
    expect(estimatedRows()).toEqual(['classical', 'HC0']);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical']);
    const left = ['SE: HC0', 'SE: HC2', 'SE: HC3', 'Without 2 influential points'];
    expect(unadded()).toEqual(left.map((label) => `Couldn’t add ${label}: No answer came. Retry`));
    expect(unaddedLog().map((e) => e.reason)).toEqual(left.map(() => 'No answer came.'));

    state.refuses = () => false;
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry SE: HC2' }));
    await rowsIn(2);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC2']);
    expect(refusals()).toHaveLength(3);
  });

  test('the user’s Stop while the influential points are looked for adds no row either, until Retry (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const error = await failure('cancelled');
    diagnosing(() => Promise.reject(error));
    state.asked = [];
    showRobustness(threadId);
    await waitFor(() => { expect(unadded()).toHaveLength(4); });
    expect(estimatedRows()).toEqual([]);
    expect(screen.getByRole('alert').textContent).toContain('Couldn’t find the influential points');
    expect(unadded()).toEqual(['SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3'].map((label) => `Couldn’t add ${label}: No answer came. Retry`));
    vi.restoreAllMocks();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Retry SE: HC2' }));
    await rowsIn(1);
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await rowsIn(2);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: HC2', 'Without 2 influential points']);
  });

  test('the user’s Stop while the rows there are being read again asks for no influential points either (5.8, section 8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    ending('HC1', await failure('cancelled'));
    const asked = diagnosing(() => Promise.resolve());
    showRobustness(threadId);
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Couldn’t find the influential points'); });
    expect(asked).not.toHaveBeenCalled();
  });

  test('after a Stop on the influential points their own Retry looks for them again, its focus on the card', async () => {
    const { threadId } = await locked();
    const error = await failure('cancelled');
    diagnosing(() => Promise.reject(error));
    showRobustness(threadId);
    await waitFor(() => { expect(unadded()).toHaveLength(4); });
    vi.restoreAllMocks();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await rowsIn(1);
    expect(rowNames()).toEqual(['Main result (locked)', 'Without 2 influential points']);
    expect(document.activeElement).toBe(table().closest('section'));
  });

  test('a Stop ends what was asked for before it alone: a run picked since is added and read, and so is the step on coming back (5.8)', async () => {
    const { threadId } = await locked();
    const error = await failure('cancelled');
    diagnosing(() => Promise.reject(error));
    const step = showRobustness(threadId);
    await waitFor(() => { expect(unadded()).toHaveLength(4); });
    await pickEarlier();
    await rowsIn(1);
    expect(cell(/^Without tenure/, 'Estimate')).not.toMatch(/^$|can’t be given/);
    step.unmount();
    vi.restoreAllMocks();
    showRobustness(threadId);
    await rowsIn(2);
    expect(cell(/^Main result/, 'Estimate')).toBe('0.432');
    expect(rowNames()).toContain('Without 2 influential points');
  });

  test('a run picked from History and the rows the app adds are fitted one at a time (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const [looking, picked] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const asked = diagnosing(() => looking.promise);
    const { promote } = kit.store.actions;
    vi.spyOn(kit.store.actions, 'promote').mockImplementationOnce(async (...args) => {
      await picked.promise;
      return promote(...args);
    });
    const alternatives = vi.spyOn(kit.store.actions, 'estimateAlternative');
    showRobustness(threadId);
    await waitFor(() => { expect(asked.mock.calls.some(([type]) => type === 'diagnose')).toBe(true); });
    await pickEarlier();
    looking.resolve(undefined);
    await settle();
    expect(alternatives).not.toHaveBeenCalled();
    picked.resolve(undefined);
    await rowsIn(6);
    expect(asked.mock.calls.filter(([type]) => type === 'diagnose')).toHaveLength(1);
  });

  test('adds no row beside a main result that got no answer, and all of them once it has one (5.8, rule 5)', async () => {
    const { threadId } = await locked();
    const alternatives = vi.spyOn(kit.store.actions, 'estimateAlternative');
    vi.spyOn(kit.store.actions, 'runView').mockRejectedValueOnce(await failure('internal'));
    showRobustness(threadId);
    await screen.findByText(/No answer came/);
    for (let turn = 0; turn < 5; turn++) await settle();
    expect(alternatives).not.toHaveBeenCalled();
    await userEvent.setup().click(screen.getByRole('button', { name: /^Retry/ }));
    await rowsIn(5);
  });

  test('a run picked while the rows there are being read again waits for the one being read (5.8, section 8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    const reading = Promise.withResolvers<undefined>();
    const { runView } = kit.store.actions;
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      if (state.written?.runs.find((r) => r.id === id)?.spec.se === 'HC0') await reading.promise;
      return runView(id);
    });
    const promote = vi.spyOn(kit.store.actions, 'promote');
    showRobustness(threadId);
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Add row' }).getAttribute('aria-disabled')).toBe('false'); });
    await pickEarlier();
    await settle();
    expect(promote).not.toHaveBeenCalled();
    reading.resolve(undefined);
    await rowsIn(6);
  });

  test('the reading of a row just added that stops the engine takes no row being added with it (5.8, section 8)', async () => {
    state.helps = (request) => (request.kind === 'quadratic' ? quadratic(12.56, effect(0.0912, 0.0011)) : undefined);
    const threadId = await lockedWith([educsq]);
    const error = await failure('stopped');
    const { estimateAlternative, runHelper } = kit.store.actions;
    let adding: ((reason: Error) => void) | undefined;
    vi.spyOn(kit.store.actions, 'estimateAlternative').mockImplementation((...args) => new Promise((resolve, reject) => {
      adding = reject;
      setTimeout(() => {
        adding = undefined;
        resolve(estimateAlternative(...args));
      }, 5);
    }));
    vi.spyOn(kit.store.actions, 'runHelper').mockImplementation(async (id, helper) => {
      if (state.written?.runs.find((r) => r.id === id)?.spec.se !== 'HC0') return runHelper(id, helper);
      adding?.(error);
      throw error;
    });
    await filled(threadId, 5);
    expect(unadded()).toEqual([]);
    expect(cell(/^SE: HC0/, 'Estimate')).toBe('can’t be given');
  });

  test('an engine that stops on the influential points takes no row being read with it (5.8, section 8)', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    await reopen(kit.store.actions.closeProject());
    const error = await failure('stopped');
    const { runView } = kit.store.actions;
    const waiting = new Set<(reason: Error) => void>();
    vi.spyOn(kit.store.actions, 'runView').mockImplementation((id) => new Promise((resolve, reject) => {
      waiting.add(reject);
      setTimeout(() => { if (waiting.delete(reject)) resolve(runView(id)); }, 0);
    }));
    diagnosing(() => {
      for (const end of waiting) end(error);
      waiting.clear();
      return Promise.reject(error);
    });
    await filled(threadId, 5);
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Couldn’t find the influential points'); });
    expect(screen.getByText('Holds in 4 of 5 alternatives:')).toBeTruthy();
    expect(screen.queryByText(/No answer came/, { selector: '.rob-refusals *, .rob-scroll *' })).toBeNull();
  });

  test('an engine that stops on the influential points, looked for as the user comes back, takes no row being added with it (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const error = await failure('stopped');
    const estimateAlternative = kit.store.actions.estimateAlternative.bind(kit.store.actions);
    const row = Promise.withResolvers<undefined>();
    const rows = vi.spyOn(kit.store.actions, 'estimateAlternative').mockImplementation(async (...args) => {
      if (args[2].se === 'HC2') await row.promise;
      return estimateAlternative(...args);
    });
    const step = showRobustness(threadId);
    await waitFor(() => { expect(rows).toHaveBeenCalledTimes(3); });
    step.unmount();
    diagnosing(() => {
      row.reject(error);
      return Promise.reject(error);
    });
    showRobustness(threadId);
    await settle();
    row.resolve(undefined);
    await rowsIn(5);
    await waitFor(() => { expect(screen.getByRole('alert').textContent).toContain('Couldn’t find the influential points'); });
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: HC0', 'SE: HC2', 'SE: HC3', 'Without 2 influential points']);
    expect(refusals()).toEqual([]);
  });

  test('back on the step, the influential points wait for every row being added, though the rows there have their answers (5.8)', async () => {
    const { threadId } = await locked();
    const error = await failure('internal');
    const rows: Record<string, PromiseWithResolvers<undefined>> = { HC2: Promise.withResolvers(), HC3: Promise.withResolvers() };
    const { estimateAlternative } = kit.store.actions;
    const adding = vi.spyOn(kit.store.actions, 'estimateAlternative').mockImplementation(async (...args) => {
      await rows[args[2].se]?.promise;
      return estimateAlternative(...args);
    });
    const step = showRobustness(threadId);
    await waitFor(() => { expect(adding).toHaveBeenCalledTimes(3); });
    step.unmount();
    const asked = diagnosing(() => Promise.resolve());
    const looks = () => asked.mock.calls.filter(([type]) => type === 'diagnose').length;
    showRobustness(threadId);
    await settle();
    rows.HC2?.reject(error);
    await waitFor(() => { expect(cell(/^SE: HC0/, 'Estimate')).toBe('0.432'); });
    await settle();
    rows.HC3?.resolve(undefined);
    await rowsIn(4);
    expect(looks()).toBe(1);
  });

  test('an engine that stops on the influential points takes no run being added from History with it (5.8, section 8)', async () => {
    const { threadId } = await locked();
    const error = await failure('stopped');
    const { promote } = kit.store.actions;
    const looking = Promise.withResolvers<undefined>();
    const fitted = Promise.withResolvers<undefined>();
    let adding: ((reason: Error) => void) | undefined;
    vi.spyOn(kit.store.actions, 'promote').mockImplementation((...args) => new Promise((resolve, reject) => {
      adding = reject;
      void fitted.promise.then(() => { resolve(promote(...args)); });
    }));
    diagnosing(async () => {
      await looking.promise;
      adding?.(error);
      throw error;
    });
    showRobustness(threadId);
    await waitFor(() => { expect(screen.getByRole('button', { name: 'Add row' }).getAttribute('aria-disabled')).toBe('false'); });
    await pickEarlier();
    looking.resolve(undefined);
    await settle();
    fitted.resolve(undefined);
    await rowsIn(5);
    expect(rowNames()).toContain('Without tenure');
    expect(refusals()).toEqual([]);
  });

  test('a run picked while the influential points are looked for is not added once its project has closed, though it is open again (5.8)', async () => {
    const { threadId } = await locked();
    const looking = Promise.withResolvers<undefined>();
    const asked = diagnosing(() => looking.promise);
    const promote = vi.spyOn(kit.store.actions, 'promote');
    showRobustness(threadId);
    await waitFor(() => { expect(asked.mock.calls.some(([type]) => type === 'diagnose')).toBe(true); });
    await pickEarlier();
    await reopen(kit.store.actions.closeProject());
    looking.resolve(undefined);
    await settle();
    expect(promote).not.toHaveBeenCalled();
  });

  test('a row refused as its project closes is logged nowhere, with no notice over the next one', async () => {
    state.refuses = (spec) => spec.se === 'classical';
    const { threadId } = await locked();
    const fail = vi.spyOn(kit.store.actions, 'fail');
    const invoke = window.ceteris.invoke.bind(window.ceteris);
    const { promise, resolve } = Promise.withResolvers<undefined>();
    window.ceteris.invoke = (async (channel: string, input: unknown) => {
      if (channel === 'project:close') await promise;
      return invoke(channel as 'project:close', input as never);
    }) as typeof invoke;
    const refusing = vi.spyOn(kit.store.actions, 'refuseRow');
    const closing = kit.store.actions.closeProject();
    showRobustness(threadId);
    await waitFor(() => { expect(refusing).toHaveBeenCalledOnce(); });
    const reopening = reopen(closing);
    resolve(undefined);
    await reopening;
    await settle();
    await expect(refusing.mock.results[0]?.value).rejects.toThrow('The project was closed before this finished');
    expect(fail).not.toHaveBeenCalled();
    expect(unaddedLog()).toEqual([]);
  });

  test('a project reopened while the engine still holds a row asked for before it closed fills its rows in without waiting on that one', async () => {
    const { threadId } = await locked();
    const { promise, resolve } = Promise.withResolvers<null>();
    const asked = vi.spyOn(kit.store.actions, 'estimateAlternative').mockReturnValueOnce(promise);
    showRobustness(threadId);
    await waitFor(() => { expect(asked).toHaveBeenCalledOnce(); });
    await reopen(kit.store.actions.closeProject());
    await filled(threadId, 5);
    // Answered at last, the old filling goes no further: the five rows of the reopened project were asked for once.
    resolve(null);
    await settle();
    expect(asked).toHaveBeenCalledTimes(6);
  });

  test('a picked run still being added when the project closes neither reads as refused nor keeps the reopened step waiting', async () => {
    const { threadId } = await locked();
    await filled(threadId, 5);
    const { promise, reject } = Promise.withResolvers<never>();
    vi.spyOn(kit.store.actions, 'promote').mockReturnValueOnce(promise);
    await pickEarlier();
    await reopen(kit.store.actions.closeProject());
    const step = await filled(threadId, 5);
    reject(new Error('The project was closed.'));
    await settle();
    step.unmount();
    await filled(threadId, 5);
    expect(refusals()).toEqual([]);
  });

  test('a row the data can’t test doesn’t hold and is counted in the line; it has no interval, and its reason is under the table (section 8)', async () => {
    const why = 'The outcome doesn’t vary in the rows that decide it.';
    state.noSe = (spec) => (spec.se === 'classical' ? { own: why } : {});
    await filled((await locked()).threadId, 5);
    expect(screen.getByText('Holds in 3 of 5 alternatives:')).toBeTruthy();
    expect(screen.getByText('same sign, significant at 5%; 1 can’t be tested')).toBeTruthy();
    const row = /^SE: classical/;
    expect([cell(row, 'Estimate'), cell(row, 'SE'), cell(row, 'p'), ...cells(row, '[95% conf. interval]'), cell(row, 'Holds')]).toEqual([
      '0.432',
      'can’t be given',
      '',
      '',
      '',
      'can’t be tested',
    ]);
    expect(within(table()).getByRole('row', { name: row }).querySelector('svg.rob-interval')).toBeNull();
    // The axis spans the intervals there are: the classical row's 0.317 to 0.547 is out of it.
    expect([...table().querySelectorAll('.rob-ticks > span')].map((tick) => tick.textContent)).toEqual(['0.301', '0.546']);
    expect(screen.getAllByText(`SE: classical: ${why}`)).toHaveLength(1);
    const marked = [...within(table()).getByRole('row', { name: row }).querySelectorAll('[aria-describedby]')];
    expect(marked.map((c) => [c.textContent, document.getElementById(c.getAttribute('aria-describedby') ?? '')?.textContent])).toEqual([['can’t be given', `SE: classical: ${why}`]]);
    expect(page()).not.toMatch(/undefined|NaN|Infinity/);
  });

  test('a row without an HC3 p keeps its mark from its own, and says under the table why HC3 has none (5.8, section 8)', async () => {
    const why = 'One row decides this coefficient alone, so there is no HC3 SE.';
    state.n = 187;
    state.noSe = (spec) => (spec.se === 'classical' ? { hc3: why } : {});
    await filled((await locked()).threadId, 4);
    const row = /^SE: classical/;
    expect([cell(row, 'p'), cell(row, 'HC3 SE'), cell(row, 'HC3 p'), cell(row, 'Holds')]).toEqual(['0.029', 'can’t be given', '', 'Holds']);
    expect(screen.getAllByText(`SE: classical: ${why}`)).toHaveLength(1);
    // A screen reader hears the reason with the marked cell, in the card and expanded, each with its own copy.
    const heard = (within_: HTMLElement) => {
      const marked = [...within_.querySelectorAll('[aria-describedby]')].filter((cell) => cell.textContent === 'can’t be given');
      return marked.map((cell) => [...within_.querySelectorAll('.no-se > p')].find((p) => p.id === cell.getAttribute('aria-describedby'))?.textContent);
    };
    expect(heard(document.body)).toEqual([`SE: classical: ${why}`]);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Expand Estimate on educ, other choices' }));
    expect(heard(await screen.findByRole('dialog'))).toEqual([`SE: classical: ${why}`]);
  });

  test('the axis reaches the main estimate’s line when its own interval can’t be given and no row’s reaches it (section 8)', async () => {
    state.noSe = (spec) => (spec.se === 'HC1' ? { own: 'There is no HC1 SE.' } : {});
    const { threadId, earlier } = await locked();
    await kit.store.actions.lock(threadId, earlier, [], 'Tenure is a bad control.');
    await filled(threadId, 5);
    expect(cell(/^Main result/, 'Estimate')).toBe('−0.123');
    expect([...table().querySelectorAll('.rob-ticks > span')].map((tick) => tick.textContent)).toEqual(['−0.123', '0.547']);
    expect([...document.querySelectorAll('.no-se > p')].map((p) => p.textContent)).toEqual([expect.stringMatching(/^Main result.*There is no HC1 SE\.$/)]);
  });

  test('with the main result’s own SE not given there is no count and no row is marked (section 8)', async () => {
    const why = 'The outcome doesn’t vary in the rows that decide it.';
    state.noSe = () => ({ own: why });
    await filled((await locked()).threadId, 5);
    expect(document.querySelector('.rob-summary')?.textContent).toBe('The main result can’t be tested, so there is no count of the alternatives it holds in');
    expect(table().textContent).not.toMatch(/Holds.*Holds|Doesn’t hold|can’t be tested/);
    expect(table().querySelectorAll('.rob-ticks, svg.rob-interval')).toHaveLength(0);
    expect(screen.getAllByText(new RegExp(why))).toHaveLength(1);
    expect(page()).not.toMatch(/undefined|NaN|Infinity/);
  });
});

describe('on a declared panel (P2.2, P2-10)', () => {
  /** wage1 declared a panel of nr over year, and the main equation locked under the estimator, with these terms and regressors too. */
  async function lockedOn(kind: 'ols' | 'fe' | 're', se: 'classical' | 'cluster' = 'cluster', terms: TermRecipe[] = [], beside: string[] = []) {
    const threadId = await ready(kit);
    if (terms.length > 0) await kit.store.actions.changeTerms(hash, () => terms);
    await kit.store.actions.setPanel(hash, { unit: 'nr', time: 'year' });
    const spec = { ...MAIN, regressors: [...MAIN.regressors, ...beside], estimator: kind === 'ols' ? { kind } : { kind, unit: 'nr' }, ...(se === 'cluster' ? { se, clusterBy: 'nr' } : { se }) } as ModelSpec;
    const main = (await kit.store.actions.estimate(threadId, draftOf(spec))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    return { threadId, main };
  }

  test('a locked random effects model has its classical SEs, fixed effects naming the control it leaves out, and pooled OLS; the locked result stays as it was', async () => {
    state.unheld = { neverChange: ['tenure'], collinear: [] };
    const { threadId, main } = await lockedOn('re');
    const before = structuredClone(state.written?.runs.find((r) => r.id === main));
    const view = await filled(threadId, 3);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'Estimator: fixed effects; Without tenure', 'Estimator: pooled OLS']);
    expect(promotions().map((e) => e.standard)).toEqual([true, true, true]);
    const rows = state.written?.runs.filter((r) => r.id !== main);
    expect(rows?.map((r) => [r.spec.estimator, r.spec.se])).toEqual([
      [{ kind: 're', unit: 'nr' }, 'classical'],
      [{ kind: 'fe', unit: 'nr' }, 'cluster'],
      [{ kind: 'ols' }, 'cluster'],
    ]);
    expect(state.written?.runs.find((r) => r.id === main)).toEqual(before);
    expect(state.written?.threads[0]?.lockedRunId).toBe(main);
    expect(looks().filter((e) => e.runId === main)).toHaveLength(1);
    expect(document.querySelector('.rob-refused')).toBeNull();
    // Reopened, it fills in nothing again.
    const logged = state.log.length;
    view.unmount();
    await filled(threadId, 3);
    expect(state.log.length).toBe(logged);
  });

  test.each([['re', 'fe', /^Estimator: fixed effects/], ['fe', 're', /^Estimator: random effects/], ['ols', 're', /^Estimator: random effects/]] as const)(
    'under %s, the %s row the engine gives no answer for costs only that row, and Retry asks for it again (5.8)',
    async (kind, failing, name) => {
      state.unheld = { neverChange: [], collinear: [] };
      const { threadId } = await lockedOn(kind);
      const rows = kind === 'ols' ? 8 : 3;
      await filled(threadId, rows);
      await costsOnlyItself(threadId, rows, (spec) => spec.estimator.kind === failing, name);
    },
  );

  test('beside a square each estimator’s row is judged by its own effect at the mean, never by its coefficient or the main result’s effect (P2.2)', async () => {
    state.unheld = { neverChange: [], collinear: [] };
    // Pooled OLS keeps the significance, fixed effects lose it and 0.432, their coefficient, would have kept it.
    state.helps = (request, spec) => (request.kind === 'quadratic' ? quadratic(12.56, spec.estimator.kind === 'fe' ? effect(0.0312, 0.2912) : effect(0.0912, 0.0011)) : undefined);
    const { threadId } = await lockedOn('re', 'cluster', [educsq], ['educsq']);
    await filled(threadId, 3);
    expect([cell(/^Estimator: fixed effects/, 'Estimate'), cell(/^Estimator: fixed effects/, 'p')]).toEqual(['0.031', '0.291']);
    expect(rowText(/^Estimator: fixed effects/)).toContain('Doesn’t hold');
    expect(rowText(/^Estimator: pooled OLS/)).not.toContain('Doesn’t hold');
    expect(screen.getByText('Holds in 2 of 3 alternatives:')).toBeTruthy();
  });

  test('fixed effects without the 0/1 variable of an interaction are read at its share, against the main result at 0 and at 1 (P2.2)', async () => {
    state.unheld = { neverChange: ['female'], collinear: [] };
    state.averages = { female: 0.479 };
    state.helps = (request) =>
      request.kind === 'interaction' ? { kind: 'interaction', form: 'level', effects: [{ at: 0, ...effect(0.0912, 0.0011) }, { at: 1, ...effect(0.0512, 0.0812) }] }
        : request.kind === 'average' ? { kind: 'average', form: 'level', at: state.averages, effect: effect(0.0712, 0.0021) }
        : undefined;
    const { threadId } = await lockedOn('re', 'cluster', [byFemale], ['female', 'educ_female']);
    await filled(threadId, 6);
    expect(rowNames()).toEqual([
      'Main result (locked)at female = 0', 'at female = 1', 'SE: classicalat female = 0', 'at female = 1',
      'Estimator: fixed effects; Without femaleat the share of female (0.479)', 'Estimator: pooled OLSat female = 0', 'at female = 1',
    ]);
    expect(rowText(/^Estimator: fixed effects/)).toContain('Doesn’t hold');
    expect(within(table()).getByRole('row', { name: /^Estimator: fixed effects/ }).querySelectorAll('.rob-ref')).toHaveLength(2);
    expect(screen.getByText('Holds in 2 of 3 alternatives:')).toBeTruthy();
  });

  test('a row that can’t exist is named under the table with why, and never tried', async () => {
    state.unheld = { neverChange: ['educ'], collinear: [] };
    const { threadId } = await lockedOn('re');
    await filled(threadId, 2);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'Estimator: pooled OLS']);
    expect([...document.querySelectorAll('.rob-refused')].map((p) => p.textContent)).toEqual(['No fixed effects row: educ never changes within nr, so fixed effects can’t estimate it.']);
    expect(state.asked.filter((a) => a.type === 'estimate').some((a) => (a.payload.spec as ModelSpec).estimator.kind === 'fe')).toBe(false);
  });

  test('no row is tried before the panel’s answer is in, since fixed effects would be asked for terms it can’t hold', async () => {
    state.unheld = { neverChange: ['tenure'], collinear: [] };
    const held = Promise.withResolvers<undefined>();
    state.weighing = held.promise;
    const { threadId } = await lockedOn('re');
    showRobustness(threadId);
    await settle();
    await settle();
    expect(rowNames()).toEqual(['Main result (locked)', undefined]);
    expect(promotions()).toEqual([]);
    held.resolve(undefined);
    await rowsIn(3);
    expect(rowNames()).toContain('Estimator: fixed effects; Without tenure');
    expect(document.querySelector('.rob-refused')).toBeNull();
  });

  test('without the panel’s answer the other rows are filled in, it says so, and Retry adds the rest', async () => {
    state.unheld = null;
    const { threadId } = await lockedOn('re');
    await filled(threadId, 2);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'Estimator: pooled OLS']);
    expect(page()).toContain('Couldn’t read what the panel allows, so the rows under other panel estimators are missing. The engine stopped.');
    state.unheld = { neverChange: ['tenure'], collinear: [] };
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await rowsIn(3);
    expect(rowNames()).toContain('Estimator: fixed effects; Without tenure');
    expect(page()).not.toContain('Couldn’t read what the panel allows');
  });

  test.each([
    ['ols', (spec: ModelSpec) => spec.estimator.kind === 'fe', 6, ['Estimator: fixed effects', 'Estimator: random effects']],
    ['fe', (spec: ModelSpec) => spec.estimator.kind === 're', 1, ['Estimator: random effects', 'Estimator: pooled OLS']],
    ['re', (spec: ModelSpec) => spec.se === 'classical', 0, ['SE: classical', 'Estimator: fixed effects', 'Estimator: pooled OLS']],
  ] as const)('the user’s Stop under a locked %s model adds none of the rows left, each named with its own Retry (5.8, section 8)', async (kind, stops, before, left) => {
    const { threadId } = await lockedOn(kind);
    const error = await failure('cancelled');
    state.refuses = (spec) => { if (stops(spec)) throw error; return false; };
    showRobustness(threadId);
    await waitFor(() => { expect(unadded()).toEqual(left.map((label) => `Couldn’t add ${label}: No answer came. Retry`)); });
    expect(state.log.flatMap((e) => (e.type === 'rowRefused' ? [e.reason] : []))).toEqual(left.map(() => 'No answer came.'));
    const fits = () => state.asked.filter((a) => a.type === 'estimate').length;
    const asked = fits();
    await settle();
    expect(fits()).toBe(asked);

    state.refuses = () => false;
    const last = left.at(-1) ?? '';
    await userEvent.setup().click(screen.getByRole('button', { name: `Retry ${last}` }));
    await rowsIn(before + 1);
    expect(rowNames()).toContain(last);
    expect(unadded()).toHaveLength(left.length - 1);
  });

  test('the user’s Stop while the step reads what the panel allows looks for no influential points and adds no row, until Retry (5.8, section 8)', async () => {
    const { threadId } = await lockedOn('ols');
    const error = await failure('cancelled');
    const request = kit.store.engine.request.bind(kit.store.engine);
    const asked: string[] = [];
    vi.spyOn(kit.store.engine, 'request').mockImplementation((type, payload) => {
      asked.push(type);
      return type === 'panelShape' ? Promise.reject(error) : request(type, payload);
    });
    showRobustness(threadId);
    await waitFor(() => { expect(unadded()).toHaveLength(5); });
    expect(asked).toEqual(['panelShape']);
    expect(screen.getAllByRole('alert').map((note) => note.textContent)).toEqual([expect.stringContaining('Couldn’t find the influential points'), expect.stringContaining('Couldn’t read what the panel allows')]);
    vi.restoreAllMocks();
    const [, panelRetry] = screen.getAllByRole('button', { name: 'Retry' });
    if (!panelRetry) throw new Error('no Retry for the panel');
    await userEvent.setup().click(panelRetry);
    await rowsIn(2);
    expect(rowNames()).toEqual(['Main result (locked)', 'Estimator: fixed effects', 'Estimator: random effects']);
    expect(document.activeElement).toBe(table().closest('section'));
  });

  test('what the panel allows is read after the rows there and beside nothing else, the influential points after it (5.8, section 8)', async () => {
    const { threadId } = await lockedOn('ols');
    await filled(threadId, 8);
    await reopen(kit.store.actions.closeProject());
    const [reading, answering] = [Promise.withResolvers<undefined>(), Promise.withResolvers<undefined>()];
    const { runView } = kit.store.actions;
    vi.spyOn(kit.store.actions, 'runView').mockImplementation(async (id) => {
      await reading.promise;
      return runView(id);
    });
    const request = kit.store.engine.request.bind(kit.store.engine);
    const asked: string[] = [];
    vi.spyOn(kit.store.engine, 'request').mockImplementation(async (type, payload) => {
      asked.push(type);
      if (type === 'panelShape') await answering.promise;
      return request(type, payload);
    });
    showRobustness(threadId);
    await settle();
    expect(asked).toEqual([]);
    reading.resolve(undefined);
    await waitFor(() => { expect(asked).toEqual(['panelShape']); });
    await settle();
    expect(asked).toEqual(['panelShape']);
    answering.resolve(undefined);
    await waitFor(() => { expect(asked).toEqual(['panelShape', 'fixedEffectsTerms', 'diagnose']); });
  });

  test('a pooled OLS model under classical SEs has the row clustered by nr without the panel’s answer too, never one by a column a card named before (P2.2)', async () => {
    state.unheld = null;
    const { threadId } = await lockedOn('ols', 'classical');
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr2', status: 'reasoned', answers: { groups: { column: 'female' } } }));
    state.influential = [];
    await filled(threadId, 5);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: HC0', 'SE: HC1', 'SE: HC2', 'SE: HC3', 'SE: clustered by nr']);
  });
});

describe('a locked 2SLS model (P2.3, P2-21)', () => {
  async function lockedIv(panel: Panel | null = null) {
    const threadId = await ready(kit);
    if (panel) await kit.store.actions.setPanel(hash, panel);
    const main = (await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, estimator: { kind: '2sls', endogenous: 'educ', instruments: ['female'] } }))).run.id;
    await kit.store.actions.lock(threadId, main, []);
    state.influential = [];
    return threadId;
  }

  test('its other SE type and OLS on the same equation, named OLS', async () => {
    const threadId = await lockedIv();
    await filled(threadId, 2);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'Estimator: OLS']);
    // Its Check has no Bad controls card to send anyone to.
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add row' }));
    const debatable = await screen.findByRole('menuitem', { name: /^With and without a debatable control/ });
    expect(debatable.getAttribute('aria-disabled')).toBe('true');
    expect(debatable.textContent).toContain('mark one on Check while the model is OLS');
    expect(state.asked.map((a) => a.type)).not.toContain('fixedEffectsTerms');
  });

  test('a control marked while the model was OLS is named, and the menu still says why its line is off (section 10)', async () => {
    const threadId = await lockedIv();
    await kit.store.actions.setCard(threadId, () => ({ card: 'mlr4-bad', status: 'reasoned', answers: { debatable: [{ column: 'exper' }] } }));
    await filled(threadId, 3);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Add row' }));
    const debatable = await screen.findByRole('menuitem', { name: /^With and without a debatable control/ });
    expect([debatable.getAttribute('aria-disabled'), debatable.textContent]).toEqual([
      'true',
      'With and without a debatable controlMarked in the Bad controls card: exper. 2SLS has no Bad controls card: mark one on Check while the model is OLS',
    ]);
  });

  test('a row whose own first-stage F is under 10 says its instruments are weak, and one line says what that means (P2.3)', async () => {
    const threadId = await lockedIv();
    // The rows are fitted after the main result, whose own F is 49.53.
    state.firstF = 6.32;
    await filled(threadId, 2);
    expect([...document.querySelectorAll('.rob-table tbody tr')].map((tr) => tr.textContent.includes('weak instruments'))).toEqual([false, true, false]);
    expect(screen.getAllByText(/its standard error can’t be trusted/)).toHaveLength(1);
  });

  test('on a declared panel it also has the row clustered by nr, and no fixed or random effects row (P2.3)', async () => {
    await filled(await lockedIv({ unit: 'nr', time: 'year' }), 3);
    expect(rowNames()).toEqual(['Main result (locked)', 'SE: classical', 'SE: clustered by nr', 'Estimator: pooled OLS']);
    expect(document.querySelector('.rob-refused')).toBeNull();
    expect(state.asked.map((a) => a.type)).not.toContain('fixedEffectsTerms');
  });

  test.each([null, { unit: 'nr', time: 'year' }])('the user’s Stop on its first row adds none of the rest and says nothing of a panel, which no 2SLS row asks about (5.8, section 8)', async (panel) => {
    const threadId = await lockedIv(panel);
    const error = await failure('cancelled');
    state.refuses = (spec) => { if (spec.se === 'classical') throw error; return false; };
    showRobustness(threadId);
    const ols = panel ? 'Estimator: pooled OLS' : 'Estimator: OLS';
    const left = ['SE: classical', ...(panel ? ['SE: clustered by nr'] : []), ols];
    await waitFor(() => { expect(unadded()).toEqual(left.map((label) => `Couldn’t add ${label}: No answer came. Retry`)); });
    expect(screen.queryByRole('alert')).toBeNull();
    state.refuses = () => false;
    await userEvent.setup().click(screen.getByRole('button', { name: `Retry ${ols}` }));
    await rowsIn(1);
    expect(rowNames()).toEqual(['Main result (locked)', ols]);
  });

  test('its row the engine gives no answer for costs only that row, and Retry asks for it again (5.8)', async () => {
    const threadId = await lockedIv();
    await filled(threadId, 2);
    await costsOnlyItself(threadId, 2, (spec) => spec.estimator.kind === '2sls' && spec.se === 'classical', /^SE: classical/);
  });
});
