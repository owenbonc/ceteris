// @vitest-environment jsdom
import { cleanup, render } from '@testing-library/react';
import { afterEach, expect, test } from 'vitest';
import { Scatter } from './plots';

afterEach(cleanup);

const ticks = (container: HTMLElement) => [...container.querySelectorAll('.plot-ticks text')].map((t) => t.textContent);

test('a scatter with ticks labels each axis at its ends, and 0 on the y axis when it lies clear between them', () => {
  const { container } = render(<Scatter label="q" x={[-2, 0.5, 2]} y={[-1.5, 0.2, 3]} xLabel="x" yLabel="y" ticks />);
  expect(ticks(container)).toEqual(['−1.500', '3.000', '0.000', '−2.000', '2.000']);
});

test('a 0 that would print over an end is left out, and a scatter without ticks has none', () => {
  const near = render(<Scatter label="q" x={[0, 1]} y={[-0.01, 3]} xLabel="x" yLabel="y" ticks />);
  expect(ticks(near.container)).toEqual(['−0.010', '3.000', '0.000', '1.000']); // the y axis has no 0, the x axis starts at it
  const { container } = render(<Scatter label="r" x={[0, 1]} y={[-1, 1]} xLabel="x" yLabel="y" />);
  expect(container.querySelector('.plot-ticks')).toBeNull();
});

test('a y tick label, however wide (tiny, huge, negative), stays inside the plot: the axis moves right to make room', () => {
  // 0.6 em of the plot's 11-unit tick text per character bounds its glyphs; the y-axis title takes the first 22 units.
  const room = (label: string) => 22 + label.length * 6.6;
  for (const y of [[1.9e-7, 0.02], [-3.2e-12, 4.5e-9], [-1.5e25, 2e25], [-123456789012.5, 9], [0.1, 0.9]]) {
    const { container } = render(<Scatter label="q" x={[0, 1]} y={y} xLabel="x" yLabel="y" ticks />);
    const labels = [...container.querySelectorAll('.plot-ticks-y text')];
    expect(labels.length).toBeGreaterThan(0);
    for (const text of labels) expect(Number(text.getAttribute('x'))).toBeGreaterThanOrEqual(room(text.textContent));
    cleanup();
  }
});
