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
