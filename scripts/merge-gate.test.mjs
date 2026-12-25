import { describe, expect, it } from 'vitest';
import { jobNames, problems } from './merge-gate.mjs';

const reviewed = `## What

A change.

## Review
- deslop: removed two narrating comments
- no-comments: nothing to remove
- ponytail-review: no findings
`;

const pr = (overrides = {}) => ({
  state: 'OPEN',
  isDraft: false,
  body: reviewed,
  headRefOid: 'abc123',
  statusCheckRollup: [{ name: 'check', conclusion: 'SUCCESS' }],
  ...overrides,
});

const jobs = ['check'];

describe('merge gate', () => {
  it('lets an open, reviewed PR with green checks merge', () => {
    expect(problems(pr(), jobs)).toEqual([]);
  });

  it('accepts commit statuses, which report state and context', () => {
    expect(problems(pr({ statusCheckRollup: [...pr().statusCheckRollup, { context: 'ci/legacy', state: 'SUCCESS' }] }), jobs)).toEqual([]);
  });

  it('refuses a review line left empty', () => {
    const body = reviewed.replace('- no-comments: nothing to remove', '- no-comments:');
    expect(problems(pr({ body }), jobs)).toEqual(['"## Review" has no filled "- no-comments:" line']);
  });

  it('refuses a review line that says the step is pending', () => {
    const body = reviewed.replace('no findings', 'Pending independent review');
    expect(problems(pr({ body }), jobs)).toEqual(['"## Review" says "- ponytail-review:" is pending']);
  });

  it('refuses review lines outside the Review section', () => {
    const body = `## What\n- deslop: x\n- no-comments: x\n- ponytail-review: x\n\n## Review\n`;
    expect(problems(pr({ body }), jobs)).toHaveLength(3);
  });

  it('refuses a PR with no body', () => {
    expect(problems(pr({ body: null }), jobs)).toHaveLength(3);
  });

  it('refuses failing, pending and missing checks', () => {
    expect(problems(pr({ statusCheckRollup: [{ name: 'check', conclusion: 'FAILURE' }] }), jobs)).toEqual([
      'CI "check" is failure',
    ]);
    expect(problems(pr({ statusCheckRollup: [{ name: 'check', conclusion: null, state: 'PENDING' }] }), jobs)).toEqual([
      'CI "check" is pending',
    ]);
    expect(problems(pr({ statusCheckRollup: [{ name: 'check', conclusion: '', status: 'IN_PROGRESS' }] }), jobs)).toEqual([
      'CI "check" is in_progress',
    ]);
    expect(problems(pr({ statusCheckRollup: [] }), jobs)).toEqual([
      'no CI check ran on the head commit',
      'CI "check" did not run on the head commit',
    ]);
  });

  it('refuses a head where a job of the workflow never reported, though every check there is green', () => {
    expect(problems(pr(), ['check', 'engine'])).toEqual(['CI "engine" did not run on the head commit']);
  });

  it('refuses drafts and closed PRs', () => {
    expect(problems(pr({ isDraft: true }), jobs)).toEqual(['the PR is a draft']);
    expect(problems(pr({ state: 'MERGED' }), jobs)).toEqual(['the PR is merged']);
  });
});

describe('the jobs a workflow defines', () => {
  const workflow = (/** @type {string} */ jobs) => `on:\n  push:\n\njobs:\n${jobs}`;

  it('are its jobs by name, or by id without one, and one for each value of a matrix', () => {
    const text = workflow(`  # Why.
  lint:
    runs-on: ubuntu-latest
  types: # a note
    name: Type checks
  verify:
    strategy:
      matrix:
        parts:
          - build e2e:1/2

          # A note between two values.
          - build e2e:2/2
    name: \${{ matrix.parts }}
`);
    expect(jobNames(text)).toEqual(['lint', 'Type checks', 'build e2e:1/2', 'build e2e:2/2']);
  });

  it('are an error, never a shorter list, when they can’t be read', () => {
    const matrix = (/** @type {string} */ rest) =>
      workflow(`  verify:\n    strategy:\n      matrix:\n${rest}    name: \${{ matrix.parts }}\n`);
    expect(() => jobNames('on:\n  push:\n')).toThrow('no jobs');
    expect(() => jobNames(matrix('        parts: [a, b]\n'))).toThrow('verify');
    expect(() => jobNames(matrix('        parts:\n          - a\n        include:\n          - parts: b\n'))).toThrow('verify');
    expect(() => jobNames(workflow('  verify:\n    strategy:\n      matrix:\n        os:\n          - a\n'))).toThrow('verify');
  });
});
