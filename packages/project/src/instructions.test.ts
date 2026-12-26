import { askJob } from '@ceteris/contracts';
import { describe, expect, it } from 'vitest';
import { instructionsFor } from './index';

describe('instructionsFor', () => {
  it.each(askJob.options)('%s has instructions of its own, with nothing left to fill in, the same on every call', (job) => {
    const text = instructionsFor(job);
    expect(text.trim()).not.toBe('');
    expect(askJob.options.filter((other) => instructionsFor(other) === text)).toEqual([job]);
    expect(text).not.toMatch(/undefined|\[object|\bTODO\b|\bTBD\b|[{}<>[\]]/);
    expect(instructionsFor(job)).toBe(text);
  });

  // P3.0's table gives a count to these jobs only.
  it.each([
    ['questions', 'up to five questions'],
    ['points', 'up to five points'],
    ['review', 'up to eight concerns'],
  ] as const)('%s asks for %s', (job, count) => {
    expect(instructionsFor(job)).toContain(count);
  });
});
