// @vitest-environment jsdom
import { expect, test } from 'vitest';
import { tableForms } from './copy';

test('a table copies as HTML and tab-separated text, its controls left out and each cell line kept apart', () => {
  document.body.innerHTML = `<table><thead><tr><th>Term</th><th>Run 1<span>HC1</span><button>Copy</button></th></tr></thead>
    <tbody><tr><th>educ</th><td><span>0.07891</span><span>(0.007400)</span></td></tr><tr><th>a &lt; b</th><td>1</td></tr></tbody></table>`;
  const { html, text } = tableForms(document.querySelector('table') as HTMLTableElement);
  expect(text).toBe('Term\tRun 1 HC1\neduc\t0.07891 (0.007400)\na < b\t1');
  expect(html).toContain('<td>0.07891<br>(0.007400)</td>');
  expect(html).toContain('a &lt; b');
  expect(html).not.toContain('button');
});
