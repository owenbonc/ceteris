#!/usr/bin/env node
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * The fields `gh pr view --json state,isDraft,body,headRefOid,statusCheckRollup,changedFiles` returns, plus `files` from pulls/{n}/files.
 * A check run reports conclusion and status (conclusion is "" while it runs); a commit status reports state and context.
 * @typedef {{ name?: string, workflowName?: string, startedAt?: string, context?: string, conclusion?: string | null, status?: string, state?: string }} Check
 * @typedef {{ state: string, isDraft: boolean, body: string | null, headRefOid: string, statusCheckRollup: Check[] | null, changedFiles?: number, files?: string[] | null }} PullRequest
 */

const REVIEW_STEPS = ['deslop', 'no-comments', 'ponytail-review'];
const PLACEHOLDERS = ['', 'todo', 'tbd', 'tbc', 'tba', 'wip', 'fixme', 'na'];
const REMOVED_JOBS = '## Removed CI jobs';
const DOCS_ONLY_JOB = 'secrets';
const EXCLUDED_DOCS = new Set(['spec.md', 'agents.md', 'claude.md', 'gemini.md', 'skill.md']);

/**
 * Paths touched by a PR, including previous paths on renames.
 * Returns null if GitHub truncated the file list past its REST pagination cap, so the gate fails closed.
 * @param {{ filename: string, previous_filename?: string | null }[]} apiFiles
 * @param {number | undefined} changedFiles
 */
export function extractPrFiles(apiFiles, changedFiles) {
  if (!Array.isArray(apiFiles) || apiFiles.length !== changedFiles) return null;
  return apiFiles.flatMap((file) => (file.previous_filename ? [file.filename, file.previous_filename] : [file.filename]));
}

/**
 * True when every changed path is a named root or docs/ Markdown file, excluding spec and agent-instruction files.
 * Empty or missing lists return false so a failed lookup never weakens the gate.
 * @param {string[] | null | undefined} files
 */
export function isDocsOnly(files) {
  if (!Array.isArray(files) || files.length === 0) return false;
  return files.every((file) => {
    if (typeof file !== 'string' || file.length === 0 || file.includes('\0')) return false;
    const normalized = path.posix.normalize(file.replaceAll('\\', '/'));
    if (normalized === '.' || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('/')) return false;
    if (normalized.includes('/') && !normalized.startsWith('docs/')) return false;
    const base = path.posix.basename(normalized);
    if (base.length <= 3 || EXCLUDED_DOCS.has(base.toLowerCase())) return false;
    return normalized.endsWith('.md');
  });
}

/**
 * @param {string | null} body
 * @param {string} heading
 */
const section = (body, heading) =>
  new RegExp(`^${heading}\\s*$([\\s\\S]*?)(?=^## |(?![\\s\\S]))`, 'm').exec((body ?? '').replace(/<!--[\s\S]*?-->/g, ''))?.[1] ?? '';

/**
 * The name of each check a workflow file's jobs report. Throws on a job it can't read, so none goes unrequired.
 * @param {string} workflow
 */
export function jobNames(workflow) {
  const jobs = (workflow.split(/^jobs:.*\n/m)[1] ?? '').split(/^ {2}(?=[^\s#])/m).slice(1);
  if (jobs.length === 0) throw new Error('the workflow has no jobs');
  const names = jobs.flatMap((job) => {
    const id = job.slice(0, job.indexOf(':'));
    const name = /^ {4}name: (.+)$/m.exec(job)?.[1] ?? id;
    if (!name.includes('${{') && !/^ {4}strategy:/m.test(job)) return [name];
    const key = /^\$\{\{ matrix\.([\w-]+) \}\}$/.exec(name)?.[1];
    const block = new RegExp(`^ {6}matrix:\\n {8}${key}:\\n((?: {10}.*\\n|\\s*\\n)+)(?!\\s* {8})`, 'm').exec(job)?.[1];
    const list = block?.replace(/^\s*(#.*)?\n/gm, '');
    if (!key || !list || !/^( {10}- .+\n)+$/.test(list)) throw new Error(`cannot read the names of the workflow's job ${id}`);
    return list.trimEnd().split('\n').map((line) => line.slice(12));
  });
  if (new Set(names).size < names.length) throw new Error('two jobs of the workflow share a name');
  return names;
}

/**
 * What stops this PR from merging; empty when it may merge.
 * @param {PullRequest} pr
 * @param {{ main: string[], merged: string[] }} jobs the jobs of main's workflow, and of the PR's merged into its base
 */
export function problems(pr, jobs) {
  const found = [];
  if (pr.state !== 'OPEN') found.push(`the PR is ${pr.state.toLowerCase()}`);
  if (pr.isDraft) found.push('the PR is a draft');
  const review = section(pr.body, '## Review');
  for (const step of REVIEW_STEPS) {
    const line = new RegExp(`^- ${step}:(.*)$`, 'm').exec(review);
    const words = (line?.[1] ?? '').replace(/[^\p{L}\p{N}]/gu, '').toLowerCase();
    if (!line || PLACEHOLDERS.includes(words)) found.push(`"## Review" has no filled "- ${step}:" line`);
    else if (/(?<!\p{L})pending(?!\p{L})/iu.test(line[0])) found.push(`"## Review" says "- ${step}:" is pending`);
  }
  const checks = pr.statusCheckRollup ?? [];
  if (checks.length === 0) found.push('no CI check ran on the head commit');
  const fastPath = isDocsOnly(pr.files) && jobs.main.includes(DOCS_ONLY_JOB) && jobs.merged.includes(DOCS_ONLY_JOB);
  const removed = section(pr.body, REMOVED_JOBS).split(/\r?\n/);
  const required = fastPath ? [DOCS_ONLY_JOB] : [...new Set([...jobs.main, ...jobs.merged])];
  for (const job of required) {
    if (checks.some((check) => check.name === job)) continue;
    if (jobs.merged.includes(job)) found.push(`CI "${job}" did not run on the head commit`);
    else if (!removed.includes(`- ${job}`)) {
      found.push(
        `CI "${job}" is in main's workflow but not in this PR's: merge main in, or if the PR removes the job, add the line "- ${job}" under "${REMOVED_JOBS}"`,
      );
    }
  }
  /** @param {Check} check */
  const started = (check) => Date.parse(check.startedAt ?? '');
  /** @param {Check} check */
  const superseded = (check) =>
    check.status === 'COMPLETED' &&
    // gh gives a run with no start time the year 1.
    started(check) > 0 &&
    checks.some(
      (c) => c.name === check.name && c.workflowName === check.workflowName && c.conclusion !== 'SKIPPED' && started(c) > started(check),
    );
  for (const check of checks) {
    // GitHub can start CI twice on one head and cancel the first run, which stays in the list.
    if (superseded(check)) continue;
    const result = check.conclusion || check.status || check.state;
    const allowedSkip =
      fastPath &&
      result === 'SKIPPED' &&
      typeof check.name === 'string' &&
      check.name !== DOCS_ONLY_JOB &&
      jobs.merged.includes(check.name) &&
      check.workflowName === 'CI';
    if (result !== 'SUCCESS' && !allowedSkip) found.push(`CI "${check.name ?? check.context}" is ${String(result).toLowerCase()}`);
  }
  return found;
}

if (import.meta.main) {
  const [number, repo] = process.argv.slice(2);
  if (!number || !repo) {
    process.stderr.write('usage: node scripts/merge-gate.mjs <pr> <owner/repo>\n');
    process.exit(64);
  }
  /** @param {string[]} args */
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
  /** @param {string} ref */
  const jobsAt = (ref) =>
    jobNames(gh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/.github/workflows/ci.yml?ref=${ref}`]));
  /** @type {PullRequest} */
  const pr = JSON.parse(gh(['pr', 'view', number, '--json', 'state,isDraft,body,headRefOid,statusCheckRollup,changedFiles', '--repo', repo]));
  if (pr.state === 'OPEN') {
    const rawFiles = gh([
      'api',
      '--paginate',
      `repos/${repo}/pulls/${number}/files?per_page=100`,
      '--jq',
      '.[] | {filename, previous_filename} | tojson',
    ]).trim();
    /** @type {{ filename: string, previous_filename?: string | null }[]} */
    const apiFiles = rawFiles ? rawFiles.split('\n').map((line) => JSON.parse(line)) : [];
    pr.files = extractPrFiles(apiFiles, pr.changedFiles);
  }
  // CI runs the workflow of the PR merged into its base, a ref GitHub keeps only while the PR is open.
  const jobs = pr.state === 'OPEN' ? { main: jobsAt('main'), merged: jobsAt(`refs/pull/${number}/merge`) } : { main: [], merged: [] };
  const found = problems(pr, jobs);
  if (found.length > 0) {
    process.stderr.write(`Not merging #${number}:\n${found.map((p) => `- ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  gh(['pr', 'merge', number, '--merge', '--match-head-commit', pr.headRefOid, '--repo', repo]);
  process.stdout.write(`Merged #${number} at ${pr.headRefOid}\n`);
}
