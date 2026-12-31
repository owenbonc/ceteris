import { describe, expect, it } from 'vitest';
import { extractPrFiles, isDocsOnly, jobNames, problems } from './merge-gate.mjs';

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

const jobs = { main: ['check'], merged: ['check'] };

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

  it.each(['TODO', 'todo.', 'tbd', '_TBC_', 'WIP', 'TBA', 'FIXME', '<!-- what was removed -->', 'n/a', 'N.A.', '-', '…', '...', '?'])('refuses a review line that is only "%s"', (placeholder) => {
    const body = reviewed.replace('nothing to remove', placeholder);
    expect(problems(pr({ body }), jobs)).toEqual(['"## Review" has no filled "- no-comments:" line']);
  });

  it.each(['none', 'removed a TODO', 'n/a: no comments in the diff', '無'])('accepts a review line that says "%s"', (text) => {
    expect(problems(pr({ body: reviewed.replace('nothing to remove', text) }), jobs)).toEqual([]);
  });

  it.each(['Pending independent review', '_pending_ review', '__Pending__'])('refuses a review line that says "%s"', (text) => {
    const body = reviewed.replace('no findings', text);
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

  it('refuses a Review section under a smaller heading, or in a comment', () => {
    expect(problems(pr({ body: reviewed.replace('## Review', '### Review') }), jobs)).toHaveLength(3);
    expect(problems(pr({ body: `<!--\n${reviewed}-->` }), jobs)).toHaveLength(3);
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
    const both = ['check', 'engine'];
    const engine = ['CI "engine" did not run on the head commit'];
    expect(problems(pr(), { main: both, merged: both })).toEqual(engine);
    expect(problems(pr(), { main: ['check'], merged: both })).toEqual(engine);
  });

  describe('a job that ran twice on the head', () => {
    const run = (/** @type {string} */ conclusion, /** @type {string} */ time, overrides = {}) => ({
      name: 'check',
      workflowName: 'CI',
      status: 'COMPLETED',
      conclusion,
      startedAt: `2026-12-25T${time}Z`,
      ...overrides,
    });
    const judge = (/** @type {ReturnType<typeof run>[]} */ ...runs) => [
      problems(pr({ statusCheckRollup: runs }), jobs),
      problems(pr({ statusCheckRollup: runs.toReversed() }), jobs),
    ];
    const refused = (/** @type {string} */ result) => Array(2).fill([`CI "check" is ${result}`]);

    it('passes on a success that started after a cancelled run', () => {
      expect(judge(run('CANCELLED', '07:47:41'), run('SUCCESS', '07:47:48'))).toEqual([[], []]);
    });

    it.each(['CANCELLED', 'FAILURE'])('is refused when the later run ended %s', (conclusion) => {
      expect(judge(run('SUCCESS', '07:47:41'), run(conclusion, '07:47:48'))).toEqual(refused(conclusion.toLowerCase()));
    });

    it('is refused while a run is going, or queued with no start time yet', () => {
      const success = run('SUCCESS', '07:47:41');
      expect(judge(success, run('', '07:47:48', { status: 'IN_PROGRESS' }))).toEqual(refused('in_progress'));
      expect(judge(success, run('', '07:47:40', { status: 'IN_PROGRESS' }))).toEqual(refused('in_progress'));
      expect(judge(success, run('', '', { status: 'QUEUED', startedAt: '0001-01-01T00:00:00Z' }))).toEqual(refused('queued'));
    });

    it('is refused when neither run is known to be the later one', () => {
      for (const startedAt of [undefined, '0001-01-01T00:00:00Z']) {
        expect(judge(run('SUCCESS', '07:47:41'), run('CANCELLED', '', { startedAt }))).toEqual(refused('cancelled'));
      }
      expect(judge(run('CANCELLED', '07:47:41'), run('SUCCESS', '07:47:41'))).toEqual(refused('cancelled'));
      expect(judge(run('CANCELLED', '07:47:41'), run('SUCCESS', '', { startedAt: undefined }))).toEqual(refused('cancelled'));
    });

    it('is not passed by a later run of another job, or of another workflow', () => {
      expect(judge(run('CANCELLED', '07:47:41'), run('SUCCESS', '07:47:48', { name: 'lint' }))).toEqual(refused('cancelled'));
      expect(judge(run('CANCELLED', '07:47:41'), run('SUCCESS', '07:47:48', { workflowName: 'Release' }))).toEqual(refused('cancelled'));
    });
  });

  describe("a job of main's that the PR's workflow lacks", () => {
    const lacking = { main: ['check', 'e2e:1/2'], merged: ['check'] };
    const declared = `${reviewed}\n## Removed CI jobs\n- e2e:1/2\n`;
    const undeclared = [
      'CI "e2e:1/2" is in main\'s workflow but not in this PR\'s: merge main in, or if the PR removes the job, add the line "- e2e:1/2" under "## Removed CI jobs"',
    ];

    it('is refused until the PR lists it as removed, by its exact name', () => {
      expect(problems(pr(), lacking)).toEqual(undeclared);
      expect(problems(pr({ body: declared.replace('1/2', '1/20') }), lacking)).toEqual(undeclared);
      expect(problems(pr({ body: declared.replace('## Removed CI jobs', '## Notes') }), lacking)).toEqual(undeclared);
      expect(problems(pr({ body: declared.replace('- e2e:1/2', '<!--\n- e2e:1/2\n-->') }), lacking)).toEqual(undeclared);
      expect(problems(pr({ body: declared }), lacking)).toEqual([]);
      expect(problems(pr({ body: declared.replaceAll('\n', '\r\n') }), lacking)).toEqual([]);
    });

    it('is still refused, though listed, when the workflow has it and it did not run', () => {
      expect(problems(pr({ body: declared }), { main: lacking.main, merged: lacking.main })).toEqual([
        'CI "e2e:1/2" did not run on the head commit',
      ]);
    });
  });

  it('refuses drafts and closed PRs', () => {
    expect(problems(pr({ isDraft: true }), jobs)).toEqual(['the PR is a draft']);
    expect(problems(pr({ state: 'MERGED' }), jobs)).toEqual(['the PR is merged']);
  });

  describe('docs-only fast path', () => {
    const fullJobs = { main: ['secrets', 'typecheck lint build test', 'engine'], merged: ['secrets', 'typecheck lint build test', 'engine'] };
    const secretsGreen = [{ name: 'secrets', workflowName: 'CI', conclusion: 'SUCCESS' }];

    it('lets a docs-only PR merge when secrets passed and full verify jobs were skipped or omitted', () => {
      expect(problems(pr({ files: ['SECURITY.md', 'docs/DEVELOPING.md'], statusCheckRollup: secretsGreen }), fullJobs)).toEqual([]);
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [
              ...secretsGreen,
              { name: 'typecheck lint build test', workflowName: 'CI', conclusion: 'SKIPPED' },
              { name: 'engine', workflowName: 'CI', conclusion: 'SKIPPED' },
            ],
          }),
          fullJobs,
        ),
      ).toEqual([]);
    });

    it('refuses a docs-only PR when secrets did not run or did not succeed', () => {
      expect(problems(pr({ files: ['README.md'], statusCheckRollup: [] }), fullJobs)).toEqual([
        'no CI check ran on the head commit',
        'CI "secrets" did not run on the head commit',
      ]);
      expect(
        problems(pr({ files: ['README.md'], statusCheckRollup: [{ name: 'secrets', workflowName: 'CI', conclusion: 'FAILURE' }] }), fullJobs),
      ).toEqual(['CI "secrets" is failure']);
      expect(
        problems(pr({ files: ['README.md'], statusCheckRollup: [{ name: 'secrets', workflowName: 'CI', conclusion: 'SKIPPED' }] }), fullJobs),
      ).toEqual(['CI "secrets" is skipped']);
    });

    it('refuses a docs-only PR when a verify job ran and failed, or an unrelated or non-CI check was skipped', () => {
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [...secretsGreen, { name: 'engine', workflowName: 'CI', conclusion: 'FAILURE' }],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "engine" is failure']);
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [
              ...secretsGreen,
              { name: 'engine', workflowName: 'CI', status: 'COMPLETED', conclusion: 'FAILURE', startedAt: '2026-12-31T10:00:00Z' },
              { name: 'engine', workflowName: 'CI', status: 'COMPLETED', conclusion: 'SKIPPED', startedAt: '2026-12-31T10:01:00Z' },
            ],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "engine" is failure']);
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [...secretsGreen, { name: 'other', workflowName: 'CI', conclusion: 'SKIPPED' }],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "other" is skipped']);
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [...secretsGreen, { name: 'engine', workflowName: 'Release', conclusion: 'SKIPPED' }],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "engine" is skipped']);
      expect(
        problems(
          pr({
            files: ['README.md'],
            statusCheckRollup: [...secretsGreen, { name: 'engine', conclusion: 'SKIPPED' }],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "engine" is skipped']);
    });

    it('requires every CI job when the PR touches code, SPEC.md, .github/, or has an unknown file list', () => {
      for (const files of [['README.md', 'scripts/merge-gate.mjs'], ['SPEC.md'], ['.github/pull_request_template.md'], [], null, undefined]) {
        expect(problems(pr({ files, statusCheckRollup: secretsGreen }), fullJobs)).toEqual([
          'CI "typecheck lint build test" did not run on the head commit',
          'CI "engine" did not run on the head commit',
        ]);
      }
      expect(
        problems(
          pr({
            files: ['SPEC.md'],
            statusCheckRollup: [
              ...secretsGreen,
              { name: 'typecheck lint build test', workflowName: 'CI', conclusion: 'SKIPPED' },
              { name: 'engine', workflowName: 'CI', conclusion: 'SKIPPED' },
            ],
          }),
          fullJobs,
        ),
      ).toEqual(['CI "typecheck lint build test" is skipped', 'CI "engine" is skipped']);
    });

    it('falls back to full CI if main or merged workflow lacks a standalone secrets job', () => {
      const legacyMain = { main: ['typecheck lint build test secrets', 'engine'], merged: ['secrets', 'typecheck lint build test', 'engine'] };
      expect(problems(pr({ files: ['README.md'], statusCheckRollup: secretsGreen }), legacyMain)).toContain(
        'CI "engine" did not run on the head commit',
      );
      const legacyMerged = { main: ['secrets', 'typecheck lint build test', 'engine'], merged: ['typecheck lint build test', 'engine'] };
      expect(problems(pr({ files: ['README.md'], statusCheckRollup: secretsGreen }), legacyMerged)).toContain(
        'CI "engine" did not run on the head commit',
      );
    });
  });
});

describe('isDocsOnly', () => {
  it.each([
    [['SECURITY.md']],
    [['README.md', 'docs/DEVELOPING.md', 'CONTRIBUTING.md']],
    [['./docs/notes.md']],
    [['docs/sub/guide.md']],
  ])('accepts pure root or docs/ Markdown lists: %j', (files) => {
    expect(isDocsOnly(files)).toBe(true);
  });

  it.each([
    [[]],
    [null],
    [undefined],
    [['']],
    [['.md']],
    [['docs/.md']],
    [['README\0.md']],
    [['SPEC.md']],
    [['spec.md']],
    [['docs/SPEC.md']],
    [['docs/../SPEC.md']],
    [['AGENTS.md']],
    [['CLAUDE.md']],
    [['GEMINI.md']],
    [['SKILL.md']],
    [['docs/AGENTS.md']],
    [['engine/ceteris_engine/samples/LICENSE.md']],
    [['apps/desktop/README.md']],
    [['.github/pull_request_template.md']],
    [['.GITHUB/README.md']],
    [['docs/../.github/README.md']],
    [['../README.md']],
    [['/README.md']],
    [['\\README.md']],
    [['README.md', 'docs/readme/hero.png']],
    [['README.md', 'scripts/merge-gate.mjs']],
    [['README.mdx']],
    [['README.MD']],
  ])('refuses %j', (files) => {
    expect(isDocsOnly(files)).toBe(false);
  });
});

describe('extractPrFiles', () => {
  it('keeps both paths on a rename so renaming code to Markdown cannot take the fast path', () => {
    const files = extractPrFiles([{ filename: 'docs/moved.md', previous_filename: 'scripts/merge-gate.mjs' }], 1);
    expect(files).toEqual(['docs/moved.md', 'scripts/merge-gate.mjs']);
    expect(isDocsOnly(files)).toBe(false);
  });

  it('returns null when the paginated file count does not match changedFiles', () => {
    expect(extractPrFiles([{ filename: 'README.md' }], 2)).toBeNull();
    expect(extractPrFiles([{ filename: 'README.md' }], undefined)).toBeNull();
  });

  it('returns all filenames when counts match', () => {
    const files = extractPrFiles([{ filename: 'SECURITY.md' }, { filename: 'docs/DEVELOPING.md' }], 2);
    expect(files).toEqual(['SECURITY.md', 'docs/DEVELOPING.md']);
    expect(isDocsOnly(files)).toBe(true);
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

  it('are an error when two share a name, since one could pass for the other', () => {
    expect(() => jobNames(workflow('  a:\n    name: check\n  b:\n    name: check\n'))).toThrow('two jobs of the workflow share a name');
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
