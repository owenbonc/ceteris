import { act, fireEvent, waitFor } from '@testing-library/react';
import { expect } from 'vitest';

/** The buttons under root that show an icon or a switch and no words; a bare hit area over a row's visible name is not one. */
const iconOnly = (root: ParentNode) =>
  [...root.querySelectorAll<HTMLElement>('button, [role="switch"]')].filter((b) => !b.textContent.trim() && (b.querySelector('svg') !== null || b.getAttribute('role') === 'switch'));

/**
 * Every icon-only button under root has an accessible name, and focusing it shows a tooltip that starts with that name
 * (section 10). Returns the names checked, so a test can say which controls it reached.
 */
export async function expectIconButtonsTipped(root: ParentNode): Promise<string[]> {
  const names: string[] = [];
  for (const button of iconOnly(root)) {
    const name = button.getAttribute('aria-label') ?? '';
    expect(name, button.outerHTML).not.toBe('');
    act(() => { button.focus(); });
    await waitFor(() => { expect([...document.querySelectorAll('.tip')].map((t) => t.textContent).some((t) => t.startsWith(name)), `${name} has no tooltip`).toBe(true); });
    act(() => { button.blur(); });
    names.push(name);
  }
  return names;
}

/** The control is off, by why (section 10): it takes focus, keeps it through a press that does nothing, and gives why in its tooltip and to a screen reader. */
export async function expectOff(control: HTMLElement, why: string) {
  expect([control.getAttribute('aria-disabled'), control.matches(':disabled'), control.getAttribute('aria-description')]).toEqual(['true', false, why]);
  act(() => { control.focus(); });
  await waitFor(() => { expect([...document.querySelectorAll('.tip')].map((t) => t.textContent)).toContain(why); });
  fireEvent.click(control);
  expect(document.activeElement).toBe(control);
  // Nothing else answers the press, so the reason stays.
  expect([...document.querySelectorAll('.tip')].map((t) => t.textContent)).toContain(why);
  act(() => { control.blur(); });
}
