// Tables whose rows of numbers are wider than their place, laid out a cell under its heading (stack.css), in the exported
// file and in the report's expanded view (section 10).

type Heading = { heading: string; num: boolean; whole: string };

function headingsOf(table: HTMLTableElement): Heading[] {
  return [...(table.rows[0]?.cells ?? [])].flatMap((cell) => {
    const [heading, num] = [cell.textContent, cell.classList.contains('num')];
    return cell.colSpan === 1 ? [{ heading, num, whole: heading }] : ['lower', 'upper'].map((end) => ({ heading: `${heading}, ${end}`, num, whole: heading }));
  });
}

export const manyNumbers = (table: HTMLTableElement): boolean => headingsOf(table).filter(({ num }) => num).length > 3;

/** Each cell given its heading, and every part its role, written out because a grid drops a table's own. */
export function headed(table: HTMLTableElement): void {
  const headings = headingsOf(table);
  const [head, ...rows] = table.rows;
  if (!head) return;
  table.setAttribute('role', 'table');
  for (const part of table.querySelectorAll('thead, tbody')) part.setAttribute('role', 'rowgroup');
  for (const row of table.rows) row.setAttribute('role', 'row');
  for (const cell of head.cells) cell.setAttribute('role', 'columnheader');
  for (const row of rows) {
    let at = 0;
    for (const cell of row.cells) {
      const under = headings[at];
      at += cell.colSpan;
      const across = cell.colSpan > 1 && headings[at - 1]?.whole !== under?.whole;
      cell.setAttribute('role', cell.tagName === 'TH' ? 'rowheader' : 'cell');
      if (cell.tagName === 'TD') cell.dataset.label ??= across ? '' : ((cell.colSpan === 1 ? under?.heading : under?.whole) ?? '');
    }
  }
}

/** A ref for the report's expanded view: its wide tables are stacked, and those a control in it draws later. */
export function stackedTables(node: HTMLElement | null) {
  if (!node) return;
  const stack = () => {
    for (const table of node.querySelectorAll('table')) {
      if (!manyNumbers(table)) continue;
      headed(table);
      // In place of the app's own table classes, whose widths and paddings are for columns.
      table.className = 'stacked';
    }
  };
  stack();
  const drawn = new MutationObserver(stack);
  drawn.observe(node, { childList: true, subtree: true });
  return () => { drawn.disconnect(); };
}
