// @vitest-environment jsdom
// The exported file's two drawings (5.10): at Full precision a wide table's cells each carry their own heading.
import { render, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { Table, Td, Th } from '../../ui/table';
import { reportFile } from './file';
import { stackedTables } from './stack';

vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
afterEach(() => { document.body.innerHTML = ''; });

const wide = (
  <Table className="wide">
    <thead>
      <tr><Th scope="col">Term</Th><Th scope="col">SE</Th><Th scope="col" num>Estimate</Th><Th scope="col" num>p</Th><Th scope="col" colSpan={2} num>[95% conf. interval]</Th><Th scope="col">Holds</Th></tr>
      <tr><th scope="row">educ</th><Td>HC1</Td><Td num>1</Td><Td num>2</Td><Td num>3</Td><Td num>4</Td><Td>Yes</Td></tr>
    </thead>
    <tbody><tr><th scope="row">exper</th><Td>HC1</Td><Td num /><Td num>6</Td><Td num colSpan={2}>can’t be given</Td><Td>No</Td></tr></tbody>
  </Table>
);
const short = (
  <Table className="short">
    <thead><tr><Th scope="col">SE</Th><Th scope="col" num>F</Th><Th scope="col" num>df</Th><Th scope="col" num>p</Th></tr></thead>
    <tbody><tr><th scope="row">HC1</th><Td num>1</Td><Td num>2</Td><Td num>3</Td></tr></tbody>
  </Table>
);

test('a table with more than three columns of numbers is stacked at Full precision, and only there', () => {
  document.body.innerHTML = reportFile('Report', '1.0.0', () => <>{wide}{short}</>);
  const labels = (table: string) => [...document.querySelectorAll<HTMLElement>(`${table} td`)].map((cell) => cell.dataset.label);
  expect(labels('.full .wide')).toEqual(['SE', 'Estimate', 'p', '[95% conf. interval], lower', '[95% conf. interval], upper', 'Holds', 'SE', 'Estimate', 'p', '[95% conf. interval]', 'Holds']);
  expect(document.querySelector('.full .wide')?.classList.contains('stacked')).toBe(true);
  // Laid out as a grid a table keeps its roles only where they are written.
  expect(document.querySelector('.full .wide')?.getAttribute('role')).toBe('table');
  expect([...document.querySelectorAll('.full .wide tbody tr > *')].map((cell) => cell.getAttribute('role'))).toEqual(['rowheader', 'cell', 'cell', 'cell', 'cell', 'cell']);
  expect(document.querySelectorAll('.full .wide [role=rowgroup] > [role=row]')).toHaveLength(3);
  expect(document.querySelectorAll('.full .wide [role=columnheader]')).toHaveLength(6);
  // A number withheld stays an empty cell (rule 5).
  expect(document.querySelector('.full .wide tbody td.num')?.innerHTML).toBe('');
  // The others are laid out so only in a narrow window.
  for (const plain of ['.display .wide', '.display .short', '.full .short']) {
    expect(document.querySelector(`${plain}.narrow`)).not.toBeNull();
    expect(document.querySelector(`${plain}.stacked`)).toBeNull();
  }
  expect(labels('.display .short')).toEqual(['F', 'df', 'p']);
});

test('words across several columns of numbers stand under none of their headings (P2.2)', () => {
  const absorbed = (
    <Table className="wide">
      <thead><tr><Th scope="col">Term</Th><Th scope="col" num>Estimate</Th><Th scope="col" num>p</Th><Th scope="col" colSpan={2} num>[95% conf. interval]</Th></tr></thead>
      <tbody><tr><th scope="row">unit effects (nr)</th><Td num colSpan={4}>545 absorbed, no constant</Td></tr></tbody>
    </Table>
  );
  document.body.innerHTML = reportFile('Report', '1.0.0', () => absorbed);
  expect(document.querySelector<HTMLElement>('.full .stacked tbody td')?.dataset.label).toBe('');
});

test.each([
  ['1,234,567.000', '', true],
  ['−123,456.000', '', false],
  // Words count by their longest, since they wrap at spaces.
  ['−1,234.567', 'Doesn’t hold', false],
  ['−1,234.567', 'clustered', false],
  ['−1,234.567', 'heteroskedasticity', true],
])('the normal view stacks a table of five numbers as long as %s beside “%s”: %s', (number, words, stacked) => {
  const five = [1, 2, 3, 4, 5];
  const table = (
    <Table className="five">
      <thead><tr><Th scope="col">Term</Th>{five.map((i) => <Th key={i} scope="col" num>t</Th>)}{words && <Th scope="col">Note</Th>}</tr></thead>
      <tbody><tr><th scope="row">educ</th>{five.map((i) => <Td key={i} num>{number}</Td>)}{words && <Td>{words}</Td>}</tr></tbody>
    </Table>
  );
  document.body.innerHTML = reportFile('Report', '1.0.0', () => table);
  expect(document.querySelector('.display .five')?.classList.contains('stacked')).toBe(stacked);
});

test('the expanded report stacks its wide tables, and one a control in it draws later', async () => {
  const { container, rerender } = render(<div ref={stackedTables}><section>{short}</section></div>);
  const classes = () => [...container.querySelectorAll('table')].map((table) => table.className);
  expect(classes()).toEqual(['tbl short']);
  rerender(<div ref={stackedTables}><section>{short}{wide}</section></div>);
  await waitFor(() => { expect(classes()).toEqual(['tbl short', 'stacked']); });
  expect(container.querySelector<HTMLElement>('.stacked tbody td.num:not(:empty)')?.dataset.label).toBe('p');
});
