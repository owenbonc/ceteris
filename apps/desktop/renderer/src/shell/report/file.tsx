// The report as one self-contained HTML file that prints to PDF (5.10): drawn twice, in the screen's formats and with
// every digit each value carries, with a Full precision switch at its top that needs no script (section 10). It is drawn from the same
// masked views as the screen, so it holds hidden numbers only for runs already looked at (rule 5).
import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TipProvider } from '../../ui/buttons';
import type { Precision } from '../../workflows/regression/shared';
import css from './export.css?raw';
import { headed, manyNumbers } from './stack';
import stack from './stack.css?raw';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** A printed A4 page less its margins, in px. */
const PAGE = 718;
/** A tabular digit in macOS's system font at the file's size. */
const LETTER = 8.2;
/** A cell's padding, and the least room for the row's name. */
const [PADDING, NAME] = [16, 140];

/** The letters a block's heading asks for: past them it breaks (export.css). */
const HEADING = 10;

/** Whether the table's numbers, each on one line, and its words leave its names no room on the page. */
function tooLong(table: HTMLTableElement): boolean {
  const longest: number[] = [];
  for (const row of table.rows) {
    let at = 0;
    for (const cell of row.cells) {
      const breaks = cell.closest('.rep-block thead') !== null;
      const unbroken = cell.classList.contains('num') && !breaks ? [cell.textContent] : cell.textContent.split(/\s/);
      if (at > 0 && cell.colSpan === 1) longest[at] = Math.max(longest[at] ?? 0, ...unbroken.map((text) => (breaks ? Math.min(text.length, HEADING) : text.length)));
      at += cell.colSpan;
    }
  }
  return longest.reduce((width, letters) => width + letters * LETTER + PADDING, NAME) > PAGE;
}

function drawn(draw: (precision: Precision) => ReactElement, precision: Precision): string {
  const host = document.createElement('div');
  const root = createRoot(host, { identifierPrefix: `${precision}-` });
  flushSync(() => {
    root.render(<TipProvider>{draw(precision)}</TipProvider>);
  });
  for (const control of host.querySelectorAll('button, [hidden]')) control.remove();
  for (const table of host.querySelectorAll('table')) {
    headed(table);
    table.classList.add(manyNumbers(table) && (precision === 'exact' || tooLong(table)) ? 'stacked' : 'narrow');
  }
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
<style>${css}${stack}@media screen and (max-width: 799px) {
${stack.replaceAll('.stacked', '.narrow')}}
</style>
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
