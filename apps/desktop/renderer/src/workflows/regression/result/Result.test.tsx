// @vitest-environment jsdom
// Result over the real store and bridge, the engine faked: rule 5 on the page (criterion 7), the expected sign beside
// the result (criterion 5), the reading under rule 10, and hypothesis tests limited to the estimand.
import { draftOf } from '@ceteris/project';
import { act, cleanup, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { MAIN, REDUCED, fakeBridge, hash, page, ready, secrets, setUp, show, state, type Kit } from './fake.test-util';

vi.mock('@ceteris/engine-bridge', (original) => fakeBridge(original as never));

let kit: Kit;
let Result: typeof import('./Result').Result;

beforeEach(async () => {
  kit = await setUp();
  ({ Result } = await import('./Result'));
});

afterEach(() => {
  cleanup();
});

const showResult = (threadId: string) => show(kit, `${threadId}/result`, <Result threadId={threadId} />);
const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 0)));

async function locked(): Promise<{ threadId: string; runId: string }> {
  const threadId = await ready(kit);
  const { run } = await kit.store.actions.estimate(threadId, draftOf(MAIN));
  await kit.store.actions.lock(threadId, run.id, []);
  return { threadId, runId: run.id };
}

describe('Result', () => {
  test('criterion 7: with no locked run the page holds no hidden number; after the lock they show', async () => {
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf(MAIN));
    const before = showResult(threadId);
    await settle();
    expect(screen.getByText('No locked model')).toBeTruthy();
    for (const secret of secrets) expect(page()).not.toContain(secret);

    // Lock and see result is on Check, which opens Result once the look is logged.
    await act(() => kit.store.actions.lock(threadId, run.id, []));
    before.unmount();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('54.05');
    });
    expect(secrets.filter((s) => !page().includes(s))).toEqual([]);
  });

  test('mounted while a lock is in flight, nothing is locked until its look is logged, then the result shows without reopening', async () => {
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf(MAIN));
    const { promise, resolve: logged } = Promise.withResolvers();
    state.looking = promise;
    showResult(threadId);
    const locking = kit.store.actions.lock(threadId, run.id, []);
    await settle();
    expect(screen.getByText('No locked model')).toBeTruthy();
    expect(page()).not.toContain('0.432');
    logged(undefined);
    await act(() => locking);
    await waitFor(() => {
      expect(page()).toContain('+54.05% wage per one more educ · p = 0.032');
    });
    expect(state.log.filter((e) => e.type === 'look')).toEqual([expect.objectContaining({ runId: run.id })]);
  });

  test('criterion 7: unlocked after a change, it shows nothing of the old or the new model; while locked it shows only the locked run', async () => {
    const { threadId, runId } = await locked();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('0.432');
    });
    // A new model estimated while the first stays locked: Result keeps the locked run, and the new one's numbers never show.
    const { run } = await act(() =>
      kit.store.actions.estimate(threadId, draftOf({
        ...MAIN,
        regressors: ['educ', 'exper'],
      })),
    );
    await settle();
    expect(page()).toContain('0.432');
    expect(page()).not.toContain('0.123');
    expect(run.id).not.toBe(runId);

    await act(() => kit.store.actions.unlock(threadId));
    await settle();
    expect(screen.getByText('No locked model')).toBeTruthy();
    for (const secret of [...secrets, '0.123', '0.004']) expect(page()).not.toContain(secret);
  });

  test('5.7: data changed since the lock says so in Check’s words and points to Model, still showing the locked run; a Rename of a column it doesn’t read says nothing', async () => {
    const { threadId } = await locked();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('0.432');
    });
    await act(() => kit.store.actions.changeClean(hash, () => [{ id: 'r1', enabled: true, kind: 'rename', params: { from: 'female', to: 'woman' } }]));
    expect(screen.queryByText(/changed since Run/)).toBeNull();
    await act(() => kit.store.actions.changeClean(hash, (clean) => [...clean, { id: 'r2', enabled: true, kind: 'rename', params: { from: 'tenure', to: 'tenure_years' } }]));
    expect(screen.getByText('Data changed since Run 1. Showing Run 1.')).toBeTruthy();
    await act(() => kit.store.actions.changeClean(hash, (clean) => [...clean.filter((b) => b.id !== 'r2'), { id: 'f1', enabled: true, kind: 'filter', params: { column: 'woman', op: '==', value: 1 } }]));
    expect(screen.getByText('Data changed since Run 1. Showing Run 1.')).toBeTruthy();
    expect(page()).toContain('0.432');
    const navigate = vi.spyOn(kit.store.actions, 'navigate');
    await userEvent.setup().click(screen.getByRole('button', { name: 'Estimate on Model' }));
    expect(navigate).toHaveBeenCalledWith({ screen: 'estimand', threadId, step: 'model' });
  });

  test('P2.2: on a declared panel the line that names the model has its estimator’s chip, before the SE type’s; a cross-section has none', async () => {
    const { threadId } = await locked();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('54.05');
    });
    const chips = () => [...document.querySelectorAll('.result-spec .chip')].map((c) => c.textContent);
    expect(chips()).not.toContain('Pooled OLS');
    const before = chips();
    await act(() => kit.store.actions.setPanel(hash, { unit: 'female', time: null }));
    expect(chips()).toEqual(['Pooled OLS', ...before]);
  });

  test('a locked fixed effects model keeps its chip once the panel is no longer declared', async () => {
    const threadId = await ready(kit);
    await kit.store.actions.setPanel(hash, { unit: 'female', time: null });
    const { run } = await kit.store.actions.estimate(threadId, { ...draftOf(MAIN), estimator: 'fe', se: { se: 'classical' } });
    await kit.store.actions.lock(threadId, run.id, []);
    await kit.store.actions.setPanel(hash, null);
    showResult(threadId);
    await waitFor(() => {
      expect(document.querySelector('.result-spec .chip')?.textContent).toBe('Fixed effects');
    });
  });

  test('criterion 5: the reading leads with the size, and the expected sign shows beside the found one', async () => {
    const { threadId } = await locked();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('+54.05% wage per one more educ · p = 0.032');
    });
    expect(screen.getByText(/Expected \+, found \+/)).toBeTruthy();
    expect(page()).not.toContain('borderline');
  });

  test('P2.1: a percentage too large for a number reads in log points, and names the rescale that fixes it', async () => {
    state.percentTooLarge = true;
    const { threadId } = await locked();
    showResult(threadId);
    // The log-point reading alone also shows while the helpers load; the hint is theirs.
    await waitFor(() => {
      expect(page()).toContain('+0.432 lwage per one more educ · p = 0.032. Rescale educ (for example per 100) to read this as a percentage.');
    });
  });

  test('5.7: a 0/1 variable of interest reads as its two groups compared, other things equal; before the lock none of it shows', async () => {
    state.focus = 'female';
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['female', 'educ', 'exper', 'tenure'] }));
    const before = showResult(threadId);
    await settle();
    for (const secret of secrets) expect(page()).not.toContain(secret);
    expect(page()).not.toContain('female = 1 against female = 0');
    await act(() => kit.store.actions.lock(threadId, run.id, []));
    before.unmount();
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('+54.05% wage for female = 1 against female = 0, other things equal · p = 0.032');
    });
    expect(page()).not.toContain('one more female');
  });

  test('5.7: in Detailed a test of a 0/1 variable of interest against a value says its null as the gap between its two groups', async () => {
    state.focus = 'female';
    state.explanations = 'detailed';
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['female', 'educ', 'exper', 'tenure'] }));
    await act(() => kit.store.actions.lock(threadId, run.id, []));
    await kit.store.actions.runTest(run.id, { kind: 'linear', combination: [{ term: 'female', weight: 1 }], value: 0 });
    showResult(threadId);
    expect(await screen.findByText('The difference between female = 1 and female = 0 is exactly 0, other things equal.')).toBeTruthy();
    expect(page()).not.toContain('one more unit of female');
  });

  test('5.7: a column typed binary but coded 1 and 2 reads per one more of it, as the engine finds its values', async () => {
    state.focus = 'female';
    state.zeroOne = [];
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, regressors: ['female', 'educ', 'exper', 'tenure'] }));
    await act(() => kit.store.actions.lock(threadId, run.id, []));
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('+54.05% wage per one more female · p = 0.032');
    });
    expect(page()).not.toContain('against female = 0');
  });

  test('rule 10: under the small-sample rule the reading follows HC3, and says borderline when HC1 and HC3 disagree at 5 percent', async () => {
    state.n = 187;
    state.mainP = 0.01;
    state.mainHc3P = 0.03;
    state.mainRejects = [true, true];
    const first = await locked();
    showResult(first.threadId);
    await waitFor(() => {
      expect(page()).toContain('· p = 0.030 (HC3)');
    });
    expect(page()).not.toContain('Borderline');
    cleanup();

    kit = await setUp();
    ({ Result } = await import('./Result'));
    Object.assign(state, { n: 187, mainP: 0.04243, mainHc3P: 0.0585, mainRejects: [true, false] });
    const second = await locked();
    showResult(second.threadId);
    await waitFor(() => {
      expect(page()).toContain('+54.05% wage per one more educ · borderline');
    });
    expect(screen.getByText(/Borderline: HC1 and HC3 disagree/)).toBeTruthy();
  });

  test.each([
    ['classical', 'When classical and HC3 disagree at 5 percent, the result is borderline.'],
    ['HC0', 'When HC0 and HC3 disagree at 5 percent, the result is borderline.'],
  ] as const)('rule 10: the HC3 note names the %s model’s own SE type beside HC3, never an HC1 it doesn’t have', async (se, sentence) => {
    Object.assign(state, { n: 187, explanations: 'detailed' });
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se }));
    await kit.store.actions.lock(threadId, run.id, []);
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('HC3 decides');
    });
    expect(page()).toContain(sentence);
    expect(page()).not.toContain('HC1 and HC3');
  });

  test('rule 10: on an HC3 model the HC3 note says nothing of two SE types disagreeing', async () => {
    Object.assign(state, { n: 187, explanations: 'detailed' });
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, draftOf({ ...MAIN, se: 'HC3' }));
    await kit.store.actions.lock(threadId, run.id, []);
    showResult(threadId);
    await waitFor(() => {
      expect(page()).toContain('HC3 decides');
    });
    expect(page()).not.toContain('disagree');
  });

  test('lists only the locked model’s tests about the variable of interest', async () => {
    const { threadId, runId } = await locked();
    await kit.store.actions.runTest(runId, { kind: 'joint', terms: ['exper', 'tenure'] });
    await kit.store.actions.runTest(runId, { kind: 'joint', terms: ['educ', 'exper'] });
    showResult(threadId);
    await waitFor(() => {
      expect(screen.getAllByText('The data reject educ = 0.1 at the 5 percent level.')).toHaveLength(1);
    });
    await settle();
    expect(screen.getAllByText('The data reject educ = 0.1 at the 5 percent level.')).toHaveLength(1);
  });

  test('5.7: a hypothesis test the data can’t give is listed with its reason in place of its numbers', async () => {
    const { threadId, runId } = await locked();
    state.noTest = 'These terms vary too little to test them together.';
    await kit.store.actions.runTest(runId, { kind: 'joint', terms: ['educ', 'exper'] });
    showResult(threadId);
    const item = (await screen.findByText(state.noTest)).closest('li');
    expect(item?.querySelector('b')?.textContent).toBe('Do educ and exper matter together?');
    expect(item?.querySelector('table')).toBeNull();
  });

  test('with no tests yet the card says so, the questions under it; its one add control is the + named New test', async () => {
    const { threadId } = await locked();
    showResult(threadId);
    expect(await screen.findByText('No tests about educ yet.')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Test' })).toBeNull();
    await userEvent.setup().click(screen.getByRole('button', { name: 'New test' }));
    expect(screen.getByRole('dialog', { name: 'New test' })).toBeTruthy();
  });

  test('hypothesis tests include the variable of interest: one without it is refused, one with it runs and is listed', async () => {
    const { threadId, runId } = await locked();
    showResult(threadId);
    const user = userEvent.setup();
    await user.click(
      await screen.findByRole('button', {
        name: /Does several terms matter together|Do several terms matter together/,
      }),
    );
    const builder = screen.getByRole('dialog', { name: 'New test' });
    await user.click(within(builder).getByRole('button', { name: 'exper' }));
    await user.click(within(builder).getByRole('button', { name: 'Run test' }));
    expect(await within(builder).findByText(/A test here includes educ/)).toBeTruthy();
    expect(state.asked.some((a) => a.type === 'runTest')).toBe(false);

    await user.click(within(builder).getByRole('button', { name: 'educ' }));
    await user.click(within(builder).getByRole('button', { name: 'Run test' }));
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: 'New test' })).toBeNull();
    });
    expect(screen.getByText('The data reject educ = 0.1 at the 5 percent level.')).toBeTruthy();
    expect(state.written?.runs.find((r) => r.id === runId)?.tests).toEqual([{ kind: 'joint', terms: ['educ', 'exper'] }]);
  });

  describe('with an SE the data can’t give (section 8, rule 10)', () => {
    const why = 'The outcome doesn’t vary in the rows that decide it.';
    const card = () => document.querySelector('.result-reading') as HTMLElement;
    const cells = () =>
      within(within(card()).getByRole('row', { name: /^educ/ }))
        .getAllByRole('cell')
        .map((c) => c.textContent);

    test.each(['concise', 'detailed'] as const)('the reading leads with the size, then says the data can’t test it and why, never a verdict (%s)', async (explanations) => {
      state.explanations = explanations;
      state.noSe = () => ({ own: why });
      const { threadId } = await locked();
      showResult(threadId);
      await waitFor(() => {
        expect(card().querySelector('.result-headline')?.textContent).toBe('+54.05% wage per one more educ · the data can’t test it');
      });
      expect(within(card()).getAllByText(why)).toHaveLength(1);
      expect(within(card()).getByText(/Expected \+, found \+/)).toBeTruthy();
      expect(cells()).toEqual(['0.432', 'can’t be given', '', '', '', '']);
      expect(card().textContent).not.toMatch(/significant|borderline|reject|p =|p </i);
      expect(card().textContent.includes('nothing here says whether it differs from zero')).toBe(explanations === 'detailed');
      // The full table gives the reason once, naming the term.
      const table = document.querySelector('.result-table') as HTMLElement;
      expect(within(table).getAllByText(`educ: ${why}`)).toHaveLength(1);
      expect(page()).not.toMatch(/undefined|NaN/);
    });

    test('a percentage too large for a number still names its rescale beside a result the data can’t test', async () => {
      state.percentTooLarge = true;
      state.noSe = () => ({ own: why });
      const { threadId } = await locked();
      showResult(threadId);
      await waitFor(() => {
        expect(card().querySelector('.result-headline')?.textContent).toBe(
          '+0.432 lwage per one more educ · the data can’t test it. Rescale educ (for example per 100) to read this as a percentage.',
        );
      });
    });

    test('HC3’s alone not given leaves HC1’s p in the table and still draws no conclusion from it', async () => {
      state.n = 187;
      state.noSe = () => ({ hc3: why });
      const { threadId } = await locked();
      showResult(threadId);
      await waitFor(() => {
        expect(card().querySelector('.result-headline')?.textContent).toBe('+54.05% wage per one more educ · the data can’t test it');
      });
      expect(cells()).toEqual(['0.432', '0.007', 'can’t be given', '0.032', '', '', '']);
      expect(card().textContent).not.toMatch(/significant|borderline|reject/i);
    });

    test('the classical SE alone not given changes nothing in the reading', async () => {
      state.noSe = () => ({ classical: why });
      const { threadId } = await locked();
      showResult(threadId);
      await waitFor(() => {
        expect(page()).toContain('+54.05% wage per one more educ · p = 0.032');
      });
      expect(page()).not.toContain(why);
      await userEvent.setup().click(screen.getByRole('button', { name: 'Show classical SEs for comparison' }));
      expect(screen.getAllByText(`educ: ${why}`)).toHaveLength(1);
    });
  });
});

describe('a 2SLS model (P2.3)', () => {
  async function lockedOn(instruments: string[]) {
    const threadId = await ready(kit);
    const { run } = await kit.store.actions.estimate(threadId, { ...draftOf(MAIN), regressors: ['educ', 'exper'], estimator: { kind: '2sls', endogenous: 'educ', instruments } });
    const before = showResult(threadId);
    await settle();
    // Rule 5: nothing of the reduced form before the lock.
    expect(page()).not.toMatch(/0\.717|81\.81|Reduced form/);
    expect((await kit.store.actions.runView(run.id)).reducedForm).toBeUndefined();
    await act(() => kit.store.actions.lock(threadId, run.id, []));
    before.unmount();
    showResult(threadId);
    await screen.findByRole('region', { name: /^First stage/ });
  }
  const card = (name: RegExp) => screen.getByRole('region', { name });
  const terms = (name: RegExp) => within(within(card(name)).getAllByRole('table')[0] as HTMLElement).getAllByRole('rowheader').map((th) => th.textContent);

  test('the line that names the model names its instruments and 2SLS; the first stage and the reduced form follow the table, the instruments first', async () => {
    await lockedOn(['tenure', 'female']);
    expect(screen.getByTitle('lwage on educ, exper · instruments: tenure, female')).toBeTruthy();
    expect([...document.querySelectorAll('.result-spec .chip')].map((c) => c.textContent).slice(0, 2)).toEqual(['2SLS', 'HC1']);
    expect(screen.getAllByRole('region').map((r) => r.querySelector('h3')?.textContent).filter((t) => t?.includes(' · F'))).toEqual(['First stage · F = 49.53', `Reduced form · F(2, 522) = ${String(REDUCED.f)}`]);
    for (const name of [/^First stage/, /^Reduced form/]) {
      expect(terms(name)).toEqual(['tenure', 'female', 'exper', 'constant']);
      expect(within(card(name)).getAllByRole('columnheader').map((th) => th.textContent).slice(0, 6)).toEqual(['Term', 'Estimate', 'SE (HC1)', 't', 'p', '[95% conf. interval]']);
    }
    const first = card(/^First stage/).textContent;
    expect(first).toContain('Do the instruments move educ? tenure, female together');
    expect(first).toContain('HC1F(2, 522) = 49.53');
    expect(first).toContain('classicalF(2, 522) = 55.41');
    expect(first).toContain('Partial R-squared0.2076');
    expect(page()).not.toContain('With one instrument');
    expect(page()).not.toContain('Weak instruments');
  });

  test('with one instrument a line gives the division, in the numbers the cards show', async () => {
    await lockedOn(['tenure']);
    expect(page()).toContain('With one instrument, 2SLS is the reduced form divided by the first stage: 0.717 ÷ 0.268 = −0.123');
    expect(card(/^First stage/).textContent).toContain('Does the instrument move educ? tenure');
  });

  test('each card starts open and folds from its header by keyboard, its F still in it', async () => {
    await lockedOn(['tenure', 'female']);
    const fold = within(card(/^Reduced form/)).getByRole('button', { name: /^Hide Reduced form/ });
    expect(fold.getAttribute('aria-expanded')).toBe('true');
    fold.focus();
    await userEvent.keyboard('{Enter}');
    await waitFor(() => { expect(within(card(/^Reduced form/)).queryByRole('table')).toBeNull(); });
    expect(card(/^Reduced form/).textContent).toBe('Reduced form · F(2, 522) = 81.81');
    await userEvent.keyboard(' ');
    expect(within(card(/^Reduced form/)).getByRole('table')).toBeTruthy();
  });

  test('under an F of 10 the reading opens with the warning; an F the data can’t give has its reason, and no warning', async () => {
    state.firstF = 4.95;
    await lockedOn(['tenure']);
    expect(document.querySelector('.result-read')?.textContent).toMatch(/^Weak instruments by the rule of thumb of 10: the estimate leans toward OLS’s/);
    cleanup();
    state.firstF = 'The F can’t be given here.';
    await lockedOn(['tenure']);
    expect(document.querySelector('.result-read')?.textContent).not.toContain('Weak');
    expect(card(/^First stage/).querySelector('h3')?.textContent).toBe('First stage · F can’t be given');
    expect(within(card(/^First stage/)).getByText('The F can’t be given here.')).toBeTruthy();
  });

  test('rule 10: in a small-sample estimand the reading says the sample is small, with no HC3 to follow', async () => {
    await lockedOn(['tenure']);
    expect(page()).not.toContain('Small sample');
    cleanup();
    state.n = 150;
    await lockedOn(['tenure']);
    expect(document.querySelector('.result-read')?.textContent).toContain('Small sample: a model here has under 250 rows, so read this 2SLS model’s p value and interval with more care');
    expect(page()).not.toContain('HC3 · under 250 rows');
  });

  test('Detailed says whose effect it is', async () => {
    state.explanations = 'detailed';
    await lockedOn(['tenure']);
    expect(page()).toContain('With instruments, the effect is the one for the units whose educ the instruments move.');
  });
});
