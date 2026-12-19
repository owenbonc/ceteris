// A regression table as Word, Excel and Google Docs paste it (5.10): an HTML table, and tab-separated text beside it.
// Both come from the table as drawn, each shown number at every digit it carries (section 10), so a copy holds exactly
// the numbers its view carried (rule 5).
import { IconButton } from '../../ui/buttons';
import { attempt } from '../../ui/failure';

/** A cell's lines: each part a cell draws on its own line (a compared run's estimate, SE, t and p) stays its own. */
function lines(cell: Element): string[] {
  const parts = [...cell.childNodes].map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.length > 0 ? parts : [''];
}

/** The table without its controls, each number at every digit and each cell's lines kept apart, as HTML and as tab-separated text. */
export function tableForms(table: HTMLTableElement): { html: string; text: string } {
  const copy = table.cloneNode(true) as HTMLTableElement;
  for (const control of copy.querySelectorAll('button, [hidden]')) control.remove();
  for (const number of copy.querySelectorAll<HTMLElement>('[data-exact]')) number.textContent = number.dataset.exact ?? '';
  const rows = [...copy.rows].map((row) => [...row.cells].map((cell) => lines(cell)));
  for (const [r, row] of [...copy.rows].entries())
    for (const [c, cell] of [...row.cells].entries()) cell.innerHTML = (rows[r]?.[c] ?? []).map(escape).join('<br>');
  // A heading spanning columns, such as the interval's, pastes as that many cells, so the columns stay under it.
  const text = [...copy.rows].map((row, r) => [...row.cells].flatMap((cell, c) => [(rows[r]?.[c] ?? []).join(' '), ...Array<string>(cell.colSpan - 1).fill('')]).join('\t'));
  return { html: copy.outerHTML, text: text.join('\n') };
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Copies the table in the card (or the element marked data-copy) around a Copy table button. */
export function copyFrom(button: Element): Promise<void> {
  const table = button.closest('[data-copy], .card')?.querySelector('table');
  return table ? copyTable(table) : Promise.reject(new Error('There is no table here to copy.'));
}

/** Through main: the session grants the page no clipboard permission (main denies every permission request). */
export function copyTable(table: HTMLTableElement): Promise<void> {
  return window.ceteris.invoke('clipboard:table', tableForms(table));
}

export function CopyTableButton() {
  return (
    <IconButton
      icon="copy"
      label="Copy table"
      size="sm"
      onClick={(event) => {
        attempt(copyFrom(event.currentTarget));
      }}
    />
  );
}
