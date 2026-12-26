// The report as one self-contained HTML file that prints to PDF (5.10): drawn twice, in the screen's formats and with
// every digit each value carries, with a Full precision switch at its top that needs no script (section 10). It is drawn from the same
// masked views as the screen, so it holds hidden numbers only for runs already looked at (rule 5).
import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TipProvider } from '../../ui/buttons';
import type { Precision } from '../../workflows/regression/shared';
import css from './export.css?raw';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/**
 * Every digit makes a row of more than three numbers wider than the page, so such a table's rows are laid out as grids
 * whose cells wrap, each under its own heading (export.css). The roles are written out: a grid drops a table's own.
 */
function stackWide(table: HTMLTableElement): void {
  const [head, ...rows] = table.rows;
  if (!head) return;
  const headings = [...head.cells].flatMap((cell) => {
    const [heading, num] = [cell.textContent, cell.classList.contains('num')];
    return cell.colSpan === 1 ? [{ heading, num, whole: heading }] : ['lower', 'upper'].map((end) => ({ heading: `${heading}, ${end}`, num, whole: heading }));
  });
  if (headings.filter(({ num }) => num).length <= 3) return;
  table.classList.add('stacked');
  table.setAttribute('role', 'table');
  for (const part of table.querySelectorAll('thead, tbody')) part.setAttribute('role', 'rowgroup');
  for (const row of table.rows) row.setAttribute('role', 'row');
  for (const cell of head.cells) cell.setAttribute('role', 'columnheader');
  for (const row of rows) {
    let at = 0;
    for (const cell of row.cells) {
      const under = headings[at];
      at += cell.colSpan;
      cell.setAttribute('role', cell.tagName === 'TH' ? 'rowheader' : 'cell');
      if (cell.tagName === 'TD') cell.dataset.label = (cell.colSpan === 1 ? under?.heading : under?.whole) ?? '';
    }
  }
}

function drawn(draw: (precision: Precision) => ReactElement, precision: Precision): string {
  const host = document.createElement('div');
  const root = createRoot(host, { identifierPrefix: `${precision}-` });
  flushSync(() => {
    root.render(<TipProvider>{draw(precision)}</TipProvider>);
  });
  for (const control of host.querySelectorAll('button, [hidden]')) control.remove();
  if (precision === 'exact') for (const table of host.querySelectorAll('table')) stackWide(table);
  const html = host.innerHTML;
  root.unmount();
  return html;
}

export function reportFile(title: string, version: string, draw: (precision: Precision) => ReactElement): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="generator" content="Ceteris ${escape(version)}">
<title>${escape(title)}</title>
<style>${css}</style>
</head>
<body>
<header class="bar"><h1>${escape(title)}</h1><span class="muted">Report · Ceteris ${escape(version)}</span><label class="switch"><input type="checkbox" id="full" role="switch"> Full precision</label></header>
<main class="display">${drawn(draw, 'display')}</main>
<main class="full">${drawn(draw, 'exact')}</main>
</body>
</html>
`;
}

export const fileName = (title: string, ext: string) => `${title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 80) || 'Report'}.${ext}`;
