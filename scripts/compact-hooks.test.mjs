import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'vitest';
import { fileURLToPath } from 'node:url';
import { CAP, run } from './compact-hooks.mjs';

const script = fileURLToPath(new URL('./compact-hooks.mjs', import.meta.url));

/** @param {string} [noteText] */
function project(noteText) {
  const dir = mkdtempSync(path.join(tmpdir(), 'compact-hooks-'));
  const note = path.join(dir, 'notes', 'RESUME.md');
  mkdirSync(path.dirname(note));
  mkdirSync(path.join(dir, '.claude'));
  writeFileSync(path.join(dir, '.claude', 'resume-note'), `${note}\n`);
  if (noteText !== undefined) writeFileSync(note, noteText);
  return { dir, note };
}

const NOTE = `# App phase 2: resume point

## Standing rules
- Priority: middle ground.

## In flight
| Work | Agent id | Worktree |
|---|---|---|
| auth | a-123 | .claude/worktrees/auth |

## Step in progress
- A bug: repro in test/login.test.ts, suspect the token refresh.

## Agent log
| Agent | Task |
|---|---|
| builder-1 | AGENT-LOG-ONLY |

## Next, in order
1. Merge auth.
`;

/** @param {string} session */
const compact = (session, extra = {}) => ({ hook_event_name: 'SessionStart', source: 'compact', session_id: session, ...extra });

test('does nothing without a resume-note pointer', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'compact-hooks-'));
  assert.equal(run({ hook_event_name: 'PreCompact' }, dir), '');
  assert.equal(run(compact('s1'), dir), '');
});

test('does nothing inside a subagent, so a builder never gets the orchestrator note', () => {
  const { dir } = project(NOTE);
  assert.equal(run({ hook_event_name: 'PreCompact', agent_id: 'b1' }, dir), '');
  assert.equal(run(compact('s1', { agent_id: 'b1' }), dir), '');
});

test('PreCompact names the note and what the summary must keep', () => {
  const { dir, note } = project(NOTE);
  const out = run({ hook_event_name: 'PreCompact', trigger: 'auto' }, dir);
  assert.match(out, new RegExp(note.replaceAll('\\', '\\\\')));
  assert.match(out, /In flight row \(agent id/);
  assert.match(out, /Step in progress/);
});

test('SessionStart on compact puts back the live sections, not the agent log', () => {
  const { dir } = project(NOTE);
  const out = run(compact('s1'), dir);
  assert.match(out, /compacted 1 time \(/);
  assert.match(out, /suspect the token refresh/);
  assert.match(out, /a-123/);
  assert.match(out, /Merge auth/);
  assert.doesNotMatch(out, /AGENT-LOG-ONLY/);
  assert.doesNotMatch(out, /at its cap: hand over at the next milestone/);
  assert.ok(out.indexOf('## Step in progress') < out.indexOf('## In flight'));
});

test('counts compactions per session and asks for a hand-over from the second', () => {
  const { dir, note } = project(NOTE);
  run(compact('s1'), dir);
  const second = run(compact('s1'), dir);
  assert.match(second, /compacted 2 times/);
  assert.match(second, /at its cap: hand over at the next milestone/);
  assert.match(run(compact('s2'), dir), /compacted 1 time \(/);
  assert.deepEqual(JSON.parse(readFileSync(`${note}.compactions.json`, 'utf8')), { s1: 2, s2: 1 });
});

test('reads the cap from the note, so the retro can lower or raise it', () => {
  const low = project(NOTE.replace('- Priority: middle ground.', '- Priority: middle ground.\n- Hand over after 1 compaction (pausing.md).'));
  assert.match(run(compact('s1'), low.dir), /at its cap/);
  const high = project(NOTE.replace('- Priority: middle ground.', '- Hand over after 3 compactions.'));
  run(compact('s1'), high.dir);
  assert.doesNotMatch(run(compact('s1'), high.dir), /at its cap/);
  assert.match(run(compact('s1'), high.dir), /at its cap/);
});

test('ignores other SessionStart sources', () => {
  const { dir } = project(NOTE);
  assert.equal(run({ hook_event_name: 'SessionStart', source: 'startup', session_id: 's1' }, dir), '');
});

test('a missing note says to rebuild from git instead of failing', () => {
  const { dir } = project();
  assert.match(run(compact('s1'), dir), /missing: rebuild the state from git/);
});

test('stays under the cap with a long note, dropping the least urgent sections first', () => {
  const long = NOTE.replace('## Standing rules\n', `## Standing rules\n${'- rule\n'.repeat(3000)}`);
  const { dir } = project(long);
  const out = run(compact('s1'), dir);
  assert.ok(out.length <= CAP, `${out.length} > ${CAP}`);
  assert.match(out, /suspect the token refresh/);
  assert.doesNotMatch(out, /## Standing rules/);
});

test('as a hook process it exits 0 and prints only on its events, even on bad input', () => {
  const { dir } = project(NOTE);
  const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
  /** @param {string} stdin */
  const call = (stdin) => execFileSync('node', [script], { input: stdin, env, encoding: 'utf8' });
  assert.match(call(JSON.stringify({ hook_event_name: 'PreCompact' })), /resume note/);
  assert.equal(call('not json'), '');
});
