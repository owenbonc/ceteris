#!/usr/bin/env node
import { execFileSync } from 'node:child_process';

/**
 * The fields `gh pr view --json state,isDraft,body,headRefOid,statusCheckRollup` returns.
 * A check run reports conclusion and status (conclusion is "" while it runs); a commit status reports state and context.
 * @typedef {{ name?: string, context?: string, conclusion?: string | null, status?: string, state?: string }} Check
 * @typedef {{ state: string, isDraft: boolean, body: string | null, headRefOid: string, statusCheckRollup: Check[] | null }} PullRequest
 */

const REVIEW_STEPS = ['deslop', 'no-comments', 'ponytail-review'];

/**
 * The name of each check a workflow file's jobs report. Throws on a job it can't read, so none goes unrequired.
 * @param {string} workflow
 */
export function jobNames(workflow) {
  const jobs = (workflow.split(/^jobs:.*\n/m)[1] ?? '').split(/^ {2}(?=[^\s#])/m).slice(1);
  if (jobs.length === 0) throw new Error('the workflow has no jobs');
  return jobs.flatMap((job) => {
    const id = job.slice(0, job.indexOf(':'));
    const name = /^ {4}name: (.+)$/m.exec(job)?.[1] ?? id;
    if (!name.includes('${{') && !/^ {4}strategy:/m.test(job)) return [name];
    const key = /^\$\{\{ matrix\.([\w-]+) \}\}$/.exec(name)?.[1];
    const block = new RegExp(`^ {6}matrix:\\n {8}${key}:\\n((?: {10}.*\\n|\\s*\\n)+)(?!\\s* {8})`, 'm').exec(job)?.[1];
    const list = block?.replace(/^\s*(#.*)?\n/gm, '');
    if (!key || !list || !/^( {10}- .+\n)+$/.test(list)) throw new Error(`cannot read the names of the workflow's job ${id}`);
    return list.trimEnd().split('\n').map((line) => line.slice(12));
  });
}

/**
 * What stops this PR from merging; empty when it may merge.
 * @param {PullRequest} pr
 * @param {string[]} jobs the checks that must be on its head
 */
export function problems(pr, jobs) {
  const found = [];
  if (pr.state !== 'OPEN') found.push(`the PR is ${pr.state.toLowerCase()}`);
  if (pr.isDraft) found.push('the PR is a draft');
  const review = /^## Review\s*$([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(pr.body ?? '')?.[1] ?? '';
  for (const step of REVIEW_STEPS) {
    const line = new RegExp(`^- ${step}:[ \\t]*(\\S.*)$`, 'm').exec(review);
    if (!line) found.push(`"## Review" has no filled "- ${step}:" line`);
    else if (/\bpending\b/i.test(line[0])) found.push(`"## Review" says "- ${step}:" is pending`);
  }
  const checks = pr.statusCheckRollup ?? [];
  if (checks.length === 0) found.push('no CI check ran on the head commit');
  for (const job of new Set(jobs)) {
    if (!checks.some((check) => check.name === job)) found.push(`CI "${job}" did not run on the head commit`);
  }
  for (const check of checks) {
    const result = check.conclusion || check.status || check.state;
    if (result !== 'SUCCESS') found.push(`CI "${check.name ?? check.context}" is ${String(result).toLowerCase()}`);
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
  const gh = (args) => execFileSync('gh', args, { encoding: 'utf8' });
  /** @param {string} ref */
  const jobsAt = (ref) =>
    jobNames(gh(['api', '-H', 'Accept: application/vnd.github.raw+json', `repos/${repo}/contents/.github/workflows/ci.yml?ref=${ref}`]));
  /** @type {PullRequest} */
  const pr = JSON.parse(gh(['pr', 'view', number, '--json', 'state,isDraft,body,headRefOid,statusCheckRollup', '--repo', repo]));
  // CI runs the workflow of the PR merged into its base, a ref GitHub keeps only while the PR is open.
  const jobs = pr.state === 'OPEN' ? [...jobsAt('main'), ...jobsAt(`refs/pull/${number}/merge`)] : [];
  const found = problems(pr, jobs);
  if (found.length > 0) {
    process.stderr.write(`Not merging #${number}:\n${found.map((p) => `- ${p}`).join('\n')}\n`);
    process.exit(1);
  }
  gh(['pr', 'merge', number, '--merge', '--match-head-commit', pr.headRefOid, '--repo', repo]);
  process.stdout.write(`Merged #${number} at ${pr.headRefOid}\n`);
}
