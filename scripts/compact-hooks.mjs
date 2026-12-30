#!/usr/bin/env node
// PreCompact and SessionStart (compact) hooks: an orchestrator session compacts within a stage instead of
// handing over (pausing.md), so the summary is told what to keep and the resume note's live sections are put
// back after it. The orchestrator writes the note's absolute path into .resume-note; without that file,
// and inside subagents, both do nothing. Wired as the boncstack skill's apps/ files show.
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

// Past about 10,000 characters (Claude Code) or 2,500 tokens (Codex) a session sees only a preview.
export const CAP = 9000;
// The note's sections a session needs to act, most urgent first; the agent log stays in the file.
export const LIVE = ['Step in progress', 'In flight', 'Next, in order', 'Owner decisions since the spec was agreed', 'Standing rules', 'State', 'Where things are'];

/** @param {string} projectDir */
export function notePath(projectDir) {
  const pointer = path.join(projectDir, '.resume-note');
  if (!existsSync(pointer)) return null;
  return readFileSync(pointer, 'utf8').trim() || null;
}

/**
 * @typedef {{ agent_id?: string, cwd?: string, hook_event_name?: string, source?: string, session_id?: string, trigger?: string }} Input
 */

/**
 * Claude Code names the project; Codex gives only the session's directory, which may be a subfolder.
 * @param {Input} input
 */
function projectOf(input) {
  if (process.env.CLAUDE_PROJECT_DIR) return process.env.CLAUDE_PROJECT_DIR;
  const cwd = input.cwd ?? process.cwd();
  return execFileSync('git', ['rev-parse', '--show-toplevel'], { cwd, encoding: 'utf8' }).trim();
}

/** @param {string} note */
export function summaryInstructions(note) {
  return [
    `This session follows the boncstack skill; its resume note is ${note}.`,
    'Keep word for word: the Priority, the stage, every In flight row (agent id, worktree, branch, report file), the Step in progress, owner decisions not yet in SPEC, approvals with what they cover, and the next step.',
    'Drop file contents that can be read again.',
  ].join('\n');
}

/**
 * @param {string} note
 * @param {string} sessionId
 */
export function countCompaction(note, sessionId) {
  const file = `${note}.compactions.json`;
  /** @type {Record<string, number>} */
  let counts = {};
  try {
    counts = { ...JSON.parse(readFileSync(file, 'utf8')) };
  } catch {
    // No count yet, or one nobody can read: start again.
  }
  counts[sessionId] = (counts[sessionId] ?? 0) + 1;
  try {
    writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
  } catch {
    // The note matters more than its count, and a sandbox may keep the notes folder read-only.
  }
  return counts[sessionId];
}

/**
 * @param {string} text
 * @param {number} room
 */
export function liveSections(text, room) {
  const sections = new Map();
  for (const part of text.split(/^(?=## )/m)) {
    const title = part.match(/^## (.+)$/m)?.[1]?.trim();
    if (title) sections.set(title, part.trimEnd());
  }
  const kept = [];
  let used = 0;
  for (const title of LIVE) {
    const part = sections.get(title);
    if (!part || used + part.length + 2 > room) continue;
    kept.push(part);
    used += part.length + 2;
  }
  return kept.join('\n\n');
}

/**
 * @param {string} note
 * @param {number} count
 */
export function afterCompaction(note, count) {
  const lines = [`This session has compacted ${count} time${count === 1 ? '' : 's'} (pausing.md, After a compaction).`];
  lines.push('If the boncstack rules are no longer in your context, invoke the skill again. Check the summary against git before building on it.');
  if (!existsSync(note)) {
    lines.push(`The resume note ${note} is missing: rebuild the state from git and GitHub (pausing.md, Pick up), then write the note again.`);
    return lines.join('\n');
  }
  lines.push(`The resume note's live sections follow; the whole note, agent log included, is ${note}. Its decisions are settled; its "done" claims are claims until checked.`);
  const head = `${lines.join('\n')}\n\n`;
  return head + liveSections(readFileSync(note, 'utf8'), CAP - head.length);
}

/**
 * @param {Input} input
 * @param {string} projectDir
 */
export function run(input, projectDir) {
  if (input.agent_id) return '';
  const note = notePath(projectDir);
  if (!note) return '';
  if (input.hook_event_name === 'PreCompact') return summaryInstructions(note);
  if (input.hook_event_name === 'SessionStart' && input.source === 'compact') {
    return afterCompaction(note, countCompaction(note, input.session_id ?? 'unknown'));
  }
  return '';
}

// Real path, because an app may load the skill through a linked folder.
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  // Always exit 0: exit 2 on PreCompact would block a compaction the session needs.
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const out = run(input, projectOf(input));
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`compact-hooks: ${error instanceof Error ? error.message : error}\n`);
  }
  process.exit(0);
}
