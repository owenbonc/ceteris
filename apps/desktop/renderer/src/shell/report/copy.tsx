// A regression table as Word, Excel and Google Docs paste it (5.10): an HTML table, and tab-separated text beside it.
// Both come from the table as drawn, so a copy holds exactly the numbers its view carried (rule 5).
import { IconButton } from '../../ui/buttons';
import { attempt } from '../../ui/failure';

/** A cell's lines: each part a cell draws on its own line (a compared run's estimate, SE, t and p) stays its own. */
function lines(cell: Element): string[] {
  const parts = [...cell.childNodes].map((node) => (node.textContent ?? '').replace(/\s+/g, ' ').trim()).filter(Boolean);
  return parts.length > 0 ? parts : [''];
}

/** The table without its controls, each cell's lines kept apart, as HTML and as tab-separated text. */
export function tableForms(table: HTMLTableElement): { html: string; text: string } {
  const copy = table.cloneNode(true) as HTMLTableElement;
  for (const control of copy.querySelectorAll('button, [hidden]')) control.remove();
  const rows = [...copy.rows].map((row) => [...row.cells].map((cell) => lines(cell)));
  for (const [r, row] of [...copy.rows].entries())
    for (const [c, cell] of [...row.cells].entries()) cell.innerHTML = (rows[r]?.[c] ?? []).map(escape).join('<br>');
  return { html: copy.outerHTML, text: rows.map((row) => row.map((cell) => cell.join(' ')).join('\t')).join('\n') };
}

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Copies the table in the card (or the element marked data-copy) around a Copy table button. */
export function copyFrom(button: Element): Promise<void> {
  const table = button.closest('[data-copy], .card')?.querySelector('table');
  return table ? copyTable(table) : Promise.reject(new Error('There is no table here to copy.'));
}

/**
 * The copy command's own event carries both forms: the session grants no clipboard permission (main denies every
 * permission request), and a copy the user clicked needs none.
 */
export function copyTable(table: HTMLTableElement): Promise<void> {
  const { html, text } = tableForms(table);
  const fill = (event: ClipboardEvent) => {
    event.clipboardData?.setData('text/html', html);
    event.clipboardData?.setData('text/plain', text);
    event.preventDefault();
  };
  document.addEventListener('copy', fill, { once: true });
  const copied = document.execCommand('copy');
  document.removeEventListener('copy', fill);
  return copied ? Promise.resolve() : Promise.reject(new Error('The table couldn’t be copied.'));
}

/** Copies the table of the card or report section it sits in. */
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
