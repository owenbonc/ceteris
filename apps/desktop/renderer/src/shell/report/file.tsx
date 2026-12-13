// The report as one self-contained HTML file that prints to PDF (5.10): drawn twice, at 4 significant figures and at
// full precision, with a Full precision switch at its top that needs no script (section 10). It is drawn from the same
// masked views as the screen, so it holds hidden numbers only for runs already looked at (rule 5).
import type { ReactElement } from 'react';
import { flushSync } from 'react-dom';
import { createRoot } from 'react-dom/client';
import { TipProvider } from '../../ui/buttons';
import type { Precision } from '../../workflows/regression/shared';
import css from './export.css?raw';

const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The report drawn off screen, without the app's controls (info links, expand and copy buttons). */
function drawn(draw: (precision: Precision) => ReactElement, precision: Precision): string {
  const host = document.createElement('div');
  const root = createRoot(host, { identifierPrefix: `${precision}-` });
  flushSync(() => {
    root.render(<TipProvider>{draw(precision)}</TipProvider>);
  });
  for (const control of host.querySelectorAll('button, [hidden]')) control.remove();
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
<main class="full">${drawn(draw, 'full')}</main>
</body>
</html>
`;
}

/** A file name from the report's title, safe on every system. */
export const fileName = (title: string, ext: string) => `${title.replace(/[^\p{L}\p{N} _-]+/gu, '').trim().slice(0, 80) || 'Report'}.${ext}`;
