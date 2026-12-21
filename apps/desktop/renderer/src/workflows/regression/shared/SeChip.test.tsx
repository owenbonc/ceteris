// @vitest-environment jsdom
// The SE chip while a change is estimated: it keeps its focus and no key or click opens its menu.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, test } from 'vitest';
import { SeChip } from './SeChip';

afterEach(cleanup);

describe('the SE chip', () => {
  test.each([
    ['busy', true],
    ['idle', false],
  ])('%s: Enter, Space, ArrowDown and a click open its menu only when not busy', async (_, busy) => {
    render(<SeChip value={{ se: 'HC1' }} columns={{ grouping: [], other: [] }} busy={busy} onChange={() => undefined} />);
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
      expect(chip.getAttribute('aria-expanded')).toBe(String(!busy));
      expect(screen.queryByRole('menu') !== null).toBe(!busy);
      if (!busy) await user.keyboard('{Escape}');
    }
  });
});
