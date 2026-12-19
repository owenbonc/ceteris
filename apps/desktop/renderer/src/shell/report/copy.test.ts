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

test('a heading over two columns, as the interval’s, pastes as two cells, so the limits stay under it', () => {
  document.body.innerHTML = `<table><thead><tr><th>Term</th><th>Estimate</th><th colspan="2">[95% conf. interval]</th></tr></thead>
    <tbody><tr><th>educ</th><td>0.079</td><td>0.065</td><td>0.093</td></tr></tbody></table>`;
  const { html, text } = tableForms(document.querySelector('table') as HTMLTableElement);
  expect(text).toBe('Term\tEstimate\t[95% conf. interval]\t\neduc\t0.079\t0.065\t0.093');
  expect(html).toContain('colspan="2"');
});

test('a copy carries every digit of each value shown, from the view it is copied from, and nothing of a cell left empty', () => {
  document.body.innerHTML = `<table><thead><tr><th>Term</th><th>Run 1</th><th>Run 2</th></tr></thead>
    <tbody><tr><th>educ</th><td><span><span data-exact="0.07312702196335592">0.073</span></span><span>(<span data-exact="0.0089231">0.009</span>)</span></td>
    <td><span>(<span data-exact="0.0074">0.007</span>)</span></td></tr></tbody></table>`;
  const { html, text } = tableForms(document.querySelector('table') as HTMLTableElement);
  expect(text).toBe('Term\tRun 1\tRun 2\neduc\t0.07312702196335592 (0.0089231)\t(0.0074)');
  expect(html).toContain('<td>0.07312702196335592<br>(0.0089231)</td>');
  expect(html).not.toContain('data-exact');
});
