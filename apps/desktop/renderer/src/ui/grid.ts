// A table of controls as one Tab stop (section 10): the arrow keys move between its rows' controls, and Tab leaves it.
const CONTROLS = ':is(button, input, textarea):not(:disabled, [aria-hidden])';
const STEPS: Partial<Record<string, readonly [row: number, along: number]>> = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };

const controlsIn = (part: Element | null | undefined) => [...(part?.querySelectorAll<HTMLElement>(CONTROLS) ?? [])];
const isText = (control: unknown): control is HTMLInputElement | HTMLTextAreaElement => control instanceof HTMLInputElement || control instanceof HTMLTextAreaElement;

/** The control in the same place of the nearest row that has any, or the next one along the row. */
function neighbour(body: HTMLTableSectionElement, from: HTMLElement, [down, along]: readonly [number, number]): HTMLElement | undefined {
  const [cell, row] = [from.closest('td'), from.closest('tr')];
  if (!cell || !row) return undefined;
  if (along) {
    const all = controlsIn(row);
    return all[all.indexOf(from) + along];
  }
  for (let r = row.sectionRowIndex + down; body.rows[r]; r += down) {
    const place = controlsIn(body.rows[r]?.cells[cell.cellIndex]);
    const found = place[Math.min(controlsIn(cell).indexOf(from), place.length - 1)] ?? controlsIn(body.rows[r])[0];
    if (found) return found;
  }
  return undefined;
}

/** The ref of the tbody of a table with role="grid". */
export function oneTabStop(body: HTMLTableSectionElement) {
  let current: HTMLElement | undefined;
  let row: HTMLTableRowElement | null = null;
  const sync = () => {
    if (current && !current.isConnected) {
      current = row?.isConnected ? controlsIn(row)[0] : undefined;
      // A press took away the control that had the focus, which stays in its row.
      if (document.activeElement === document.body) current?.focus();
    }
    const all = controlsIn(body);
    const stop = current && all.includes(current) ? current : all[0];
    for (const control of all) control.tabIndex = control === stop ? 0 : -1;
  };
  const focused = ({ target }: FocusEvent) => {
    if (!(target instanceof HTMLElement) || !target.matches(CONTROLS)) return;
    current = target;
    row = target.closest('tr');
    sync();
  };
  const pressed = (event: KeyboardEvent) => {
    const step = STEPS[event.key];
    const from = event.target;
    if (!step || !(from instanceof HTMLElement) || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return;
    const back = step[0] + step[1] < 0;
    if (isText(from) && (from.selectionStart !== from.selectionEnd || from.selectionStart !== (back ? 0 : from.value.length))) return;
    // The key is spent here, so it doesn't also open the picker it was pressed on.
    event.preventDefault();
    event.stopPropagation();
    const to = neighbour(body, from, step);
    to?.focus();
    // The cursor goes to the end the same key leaves by, up and down, and where the text is met, along the row.
    if (isText(to)) {
      const end = event.key === 'ArrowDown' || event.key === 'ArrowLeft' ? to.value.length : 0;
      to.setSelectionRange(end, end);
    }
  };
  const changed = new MutationObserver(sync);
  changed.observe(body, { childList: true, subtree: true });
  body.addEventListener('focusin', focused);
  body.addEventListener('keydown', pressed);
  sync();
  return () => {
    changed.disconnect();
    body.removeEventListener('focusin', focused);
    body.removeEventListener('keydown', pressed);
  };
}
