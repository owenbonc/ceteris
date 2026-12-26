/** Moves keyboard focus from a control that goes as it is pressed to the part of the step it was in, not to the top of the window. */
export function focusPart(control: HTMLElement): void {
  const part = control.closest<HTMLElement>('[role="region"], section, [role="dialog"], .step-body');
  if (part && !part.hasAttribute('tabindex')) part.tabIndex = -1;
  part?.focus({ preventScroll: true });
}
