import { ASK_COUNTS, askJob } from '@ceteris/contracts';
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

  it.each([
    ['estimand', ASK_COUNTS.builtFromFocus, 'other columns'],
    ['questions', ASK_COUNTS.questions, 'questions'],
    ['terms', ASK_COUNTS.terms, 'controls'],
    ['omitted', ASK_COUNTS.candidates, 'candidates'],
    ['points', ASK_COUNTS.points, 'points'],
    ['review', ASK_COUNTS.concerns, 'concerns'],
  ] as const)('%s asks for up to %i %s', (job, count, what) => {
    expect(instructionsFor(job)).toContain(`up to ${String(count)} ${what}`);
  });
});
