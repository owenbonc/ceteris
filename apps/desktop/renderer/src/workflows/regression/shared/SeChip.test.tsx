// @vitest-environment jsdom
// The SE chip while a change is estimated or its type is off: no key or click opens its menu.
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
    render(<SeChip value={{ se: 'HC1' }} columns={{ grouping: [], other: [] }} {...props} onChange={() => undefined} />);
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
    render(<SeChip value={{ se: 'HC1' }} columns={{ grouping: [], other: [] }} off="Off: why." onChange={() => undefined} />);
    await userEvent.setup().hover(screen.getByRole('button', { name: 'Standard error type: HC1' }));
    expect(await screen.findByText('Off: why.', undefined, { timeout: 2000 })).toBeTruthy();
  });
});
