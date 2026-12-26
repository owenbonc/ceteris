// @vitest-environment jsdom
// The exported file's two drawings (5.10): at Full precision a wide table's cells each carry their own heading.
import { afterEach, expect, test, vi } from 'vitest';
import { Table, Td, Th } from '../../ui/table';
import { reportFile } from './file';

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
const narrow = (
  <Table className="narrow">
    <thead><tr><Th scope="col">SE</Th><Th scope="col" num>F</Th><Th scope="col" num>df</Th><Th scope="col" num>p</Th></tr></thead>
    <tbody><tr><th scope="row">HC1</th><Td num>1</Td><Td num>2</Td><Td num>3</Td></tr></tbody>
  </Table>
);

test('a table with more than three columns of numbers carries each heading in its cells at Full precision, and only there', () => {
  document.body.innerHTML = reportFile('Report', '1.0.0', () => <>{wide}{narrow}</>);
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
  for (const plain of ['.display .wide', '.display .narrow', '.full .narrow']) {
    expect(labels(plain).filter(Boolean)).toEqual([]);
    expect(document.querySelector(`${plain}.stacked`)).toBeNull();
  }
});
