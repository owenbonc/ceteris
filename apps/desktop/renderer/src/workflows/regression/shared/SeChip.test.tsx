// @vitest-environment jsdom
// The SE chip: the SE types its menu offers under each estimator, and no key or click that opens it while a change is
// estimated or its type is off.
import { ESTIMATORS, type Estimator, type SeType } from '@ceteris/contracts';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test } from 'vitest';
import { SeChip } from './SeChip';

afterEach(cleanup);

describe('the SE chip', () => {
  test.each([
    ['busy', { busy: true }],
    ['off', { off: 'Off: why.' }],
    ['idle', {}],
  ])('%s: Enter, Space, ArrowDown and a click open its menu only when idle', async (state, props) => {
    const idle = state === 'idle';
    render(<SeChip value={{ se: 'HC1' }} estimator={{ kind: 'ols' }} columns={{ grouping: [], other: [] }} {...props} onChange={() => undefined} />);
    const chip = screen.getByRole('button', { name: /^Standard error type/ });
    const user = userEvent.setup();
    const key = async (k: string) => {
      act(() => {
        chip.focus();
      });
      await user.keyboard(k);
    };
    // A plain click event: in jsdom, user-event's pointer sequence opens and closes Base UI's menu in one press.
    const click = () => {
      fireEvent.click(chip);
      return Promise.resolve();
    };
    for (const press of [() => key('{Enter}'), () => key(' '), () => key('{ArrowDown}'), click]) {
      await press();
      expect(chip.getAttribute('aria-expanded') === 'true').toBe(idle);
      expect(screen.queryByRole('menu') !== null).toBe(idle);
      if (idle) await user.keyboard('{Escape}');
    }
    expect(chip.getAttribute('aria-label')).toBe(`Standard error type: HC1${state === 'off' ? '' : '. Change it'}`);
  });

  test('off: a tooltip says why, by pointer', async () => {
    render(<SeChip value={{ se: 'HC1' }} estimator={{ kind: 'ols' }} columns={{ grouping: [], other: [] }} off="Off: why." onChange={() => undefined} />);
    await userEvent.setup().hover(screen.getByRole('button', { name: 'Standard error type: HC1' }));
    expect(await screen.findByText('Off: why.', undefined, { timeout: 2000 })).toBeTruthy();
  });

  test.each<[Estimator, SeType[]]>([
    [{ kind: 'ols' }, ['HC1', 'HC0', 'HC2', 'HC3', 'classical', 'cluster']],
    [{ kind: '2sls', endogenous: 'educ', instruments: ['motheduc'] }, ['HC1', 'classical', 'cluster']],
    [{ kind: 'fe', unit: 'nr' }, ['cluster', 'classical', 'cluster']],
    [{ kind: 're', unit: 'nr' }, ['cluster', 'classical', 'cluster']],
  ])('offers $kind its own SE types and no other, clustered by a column too (rule 10)', async (estimator, ses) => {
    const asked: SeType[] = [];
    const chip = () => screen.getByRole('button', { name: /^Standard error type/ });
    render(<SeChip value={{ se: 'cluster', clusterBy: 'other' }} columns={{ grouping: ['region'], other: [] }} estimator={estimator} onChange={({ se }) => asked.push(se)} />);
    fireEvent.click(chip());
    const offered = (await screen.findAllByRole('menuitemradio')).length;
    for (let i = 0; i < offered; i += 1) {
      if (i > 0) fireEvent.click(chip());
      fireEvent.click((await screen.findAllByRole('menuitemradio'))[i] as HTMLElement);
    }
    fireEvent.click(chip());
    await userEvent.setup().click(await screen.findByRole('menuitem', { name: 'Cluster by' }));
    fireEvent.click(await screen.findByRole('menuitem', { name: 'region' }));
    expect(asked).toEqual(ses);
    expect(new Set(asked)).toEqual(new Set(ESTIMATORS[estimator.kind].se));
  });
});
