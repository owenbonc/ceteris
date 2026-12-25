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

  it('refuses review lines under a later heading, or inside other text', () => {
    const lines = reviewed.split('## Review\n')[1];
    expect(problems(pr({ body: `## Review\n\n## Notes\n${lines}` }), jobs)).toHaveLength(3);
    const body = reviewed.replace('- deslop:', 'Not done: - deslop:');
    expect(problems(pr({ body }), jobs)).toEqual(['"## Review" has no filled "- deslop:" line']);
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

  it.each(['SKIPPED', 'NEUTRAL', 'CANCELLED', 'TIMED_OUT'])('refuses a check that ended %s', (conclusion) => {
    expect(problems(pr({ statusCheckRollup: [{ name: 'check', conclusion }] }), jobs)).toEqual([
      `CI "check" is ${conclusion.toLowerCase()}`,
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

  it('are its jobs by name, or by id without one', () => {
    const text = workflow(`  # Why.
  lint:
    runs-on: ubuntu-latest
    steps:
      - run: pnpm lint
        name: A step
  types: # a note
    name: Type checks
`);
    expect(jobNames(text)).toEqual(['lint', 'Type checks']);
  });

  const matrix = (/** @type {string} */ keys, name = '${{ matrix.parts }}') =>
    workflow(`  verify:\n    strategy:\n      matrix:\n${keys}    name: ${name}\n`);
  const parts = '        parts:\n          - a\n';
  const include = '        include:\n          - parts: b\n';

  it('are one for each value of a matrix', () => {
    expect(jobNames(matrix(`${parts}\n          # A note between two values.\n          - b e2e:1/2\n`))).toEqual(['a', 'b e2e:1/2']);
  });

  it.each([
    ['no jobs', 'on:\n  push:\n'],
    ['a list on one line', matrix('        parts: [a, b]\n')],
    ['another key after the list', matrix(parts + include)],
    ['another key after a blank line', matrix(`${parts}\n${include}`)],
    ['another key before the list', matrix(include + parts)],
    ['values indented further', matrix('        parts:\n            - a\n')],
    ['a value over two lines', matrix(`${parts}            b\n`)],
    ['a list of comments', matrix('        parts:\n          # a\n')],
    ['a name with text before the matrix value', matrix(parts, 'test ${{ matrix.parts }}')],
    ['a name with text after the matrix value', matrix(parts, '${{ matrix.parts }} test')],
    ['a matrix with no name', workflow(`  verify:\n    strategy:\n      matrix:\n${parts}`)],
  ])('are an error, never a shorter list, for %s', (_, text) => {
    expect(() => jobNames(text)).toThrow(/^(the workflow has no jobs|cannot read the names of the workflow's job verify)$/);
  });
});
