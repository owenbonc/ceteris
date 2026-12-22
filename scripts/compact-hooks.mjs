#!/usr/bin/env node
// PreCompact and SessionStart (compact) hooks: an orchestrator session compacts within a stage instead of
// handing over (pausing.md), so the summary is told what to keep and the resume note's live sections are put
// back after it. The orchestrator writes the note's absolute path into .claude/resume-note; without that file,
// and inside subagents, both do nothing. Wire it in .claude/settings.json:
//   { "hooks": {
//       "PreCompact": [ { "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/scripts/compact-hooks.mjs" } ] } ],
//       "SessionStart": [ { "matcher": "compact", "hooks": [ { "type": "command", "command": "node \"$CLAUDE_PROJECT_DIR\"/scripts/compact-hooks.mjs" } ] } ] } }
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export const DEFAULT_CAP = 2;
// Claude Code saves SessionStart output past 10,000 characters to a file and shows only a preview.
export const CAP = 9000;
// The note's sections a session needs to act, most urgent first; the agent log stays in the file.
export const LIVE = ['Step in progress', 'In flight', 'Next, in order', 'Owner decisions since the spec was agreed', 'Standing rules', 'State', 'Where things are'];

/** @param {string} projectDir */
export function notePath(projectDir) {
  const pointer = path.join(projectDir, '.claude', 'resume-note');
  if (!existsSync(pointer)) return null;
  return readFileSync(pointer, 'utf8').trim() || null;
}

/** @param {string} note */
export function summaryInstructions(note) {
  return [
    `This session follows the orchestrated-build skill; its resume note is ${note}.`,
    'Keep word for word: the Priority, the stage, every In flight row (agent id, worktree, branch, report file), the Step in progress, owner decisions not yet in SPEC, and the next step.',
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
  if (existsSync(file)) counts = JSON.parse(readFileSync(file, 'utf8'));
  counts[sessionId] = (counts[sessionId] ?? 0) + 1;
  writeFileSync(file, `${JSON.stringify(counts, null, 2)}\n`);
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

/** @param {string} text */
export function cap(text) {
  const set = text.match(/^- Hand over after (\d+) compactions?\b/m);
  return set ? Number(set[1]) : DEFAULT_CAP;
}

/**
 * @param {string} note
 * @param {number} count
 */
export function afterCompaction(note, count) {
  const lines = [`This session has compacted ${count} time${count === 1 ? '' : 's'} (pausing.md, After a compaction).`];
  const text = existsSync(note) ? readFileSync(note, 'utf8') : '';
  if (count >= cap(text)) {
    lines.push('This session is at its cap: hand over at the next milestone, and at once if context reaches the compaction line first.');
  }
  lines.push('If the orchestrated-build rules are no longer in your context, invoke the skill again. Check the summary against git before building on it.');
  if (!existsSync(note)) {
    lines.push(`The resume note ${note} is missing: rebuild the state from git and GitHub (pausing.md, Pick up), then write the note again.`);
    return lines.join('\n');
  }
  lines.push(`The resume note's live sections follow; the whole note, agent log included, is ${note}. Its decisions are settled; its "done" claims are claims until checked.`);
  const head = `${lines.join('\n')}\n\n`;
  return head + liveSections(text, CAP - head.length);
}

/**
 * @param {{ agent_id?: string, hook_event_name?: string, source?: string, session_id?: string, trigger?: string }} input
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  // Always exit 0: exit 2 on PreCompact would block a compaction the session needs.
  try {
    const input = JSON.parse(readFileSync(0, 'utf8'));
    const out = run(input, process.env.CLAUDE_PROJECT_DIR ?? input.cwd ?? process.cwd());
    if (out) process.stdout.write(`${out}\n`);
  } catch (error) {
    process.stderr.write(`compact-hooks: ${error instanceof Error ? error.message : error}\n`);
  }
  process.exit(0);
}
