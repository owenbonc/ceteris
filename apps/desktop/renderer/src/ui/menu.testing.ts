import { screen, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/**
 * The open menu with this name, once it has focus: base-ui focuses a menu a frame after it appears, and a key pressed
 * before that goes to what had focus (an open tooltip there takes Escape for itself).
 */
export async function focusedMenu(name: string): Promise<HTMLElement> {
  const menu = await screen.findByRole('menu', { name });
  await waitFor(() => { expect(menu.contains(document.activeElement)).toBe(true); });
  return menu;
}
