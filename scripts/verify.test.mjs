import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';
import { jobNames } from './merge-gate.mjs';

const root = path.join(import.meta.dirname, '..');
const read = (/** @type {string} */ file) => readFileSync(path.join(root, file), 'utf8');

it('CI’s jobs together run every part of verify.sh, and every shard of the end-to-end suite', () => {
  const all = /^all='(.+)'$/m.exec(read('scripts/verify.sh'))?.[1]?.split(' ') ?? [];
  const run = jobNames(read('.github/workflows/ci.yml')).flatMap((name) => name.split(' '));
  const total = Number(run.find((part) => part.startsWith('e2e:'))?.split('/')[1]);
  const shards = Array.from({ length: total }, (_, i) => `e2e:${i + 1}/${total}`);
  expect(all).toContain('e2e');
  expect(total).toBeGreaterThan(0);
  expect([...new Set(run)].sort()).toEqual([...all.filter((part) => part !== 'e2e'), ...shards].sort());
});

it('a part verify.sh doesn’t have is an error, never a pass', () => {
  expect(spawnSync('scripts/verify.sh', ['lnit'], { cwd: root }).status).toBe(64);
});

it('Ctrl-C stops both halves of the engine tests, and the parts after them', async () => {
  const bin = mkdtempSync(path.join(tmpdir(), 'verify-'));
  const pidFiles = ['fit', 'rest'].map((half) => path.join(bin, half));
  // Stands in for uv: each half of the tests notes its pid and runs until it is stopped.
  const uv = `#!/bin/sh
case "$*" in
  *--ignore=*) half=rest ;;
  *pytest*) half=fit ;;
  *) exit 0 ;;
esac
echo $$ >"${bin}/$half.tmp" && mv "${bin}/$half.tmp" "${bin}/$half"
exec sleep 60
`;
  writeFileSync(path.join(bin, 'uv'), uv, { mode: 0o755 });
  // Its own process group, which is what Ctrl-C signals.
  const verify = spawn('scripts/verify.sh', ['engine', 'lnit'], {
    cwd: root,
    detached: true,
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}` },
  });
  const group = -Number(verify.pid);
  let output = '';
  verify.stdout.on('data', (chunk) => (output += chunk));
  verify.stderr.on('data', (chunk) => (output += chunk));
  const closed = once(verify, 'close');
  try {
    await vi.waitFor(() => expect(pidFiles.every((file) => existsSync(file))).toBe(true), 5000);
    process.kill(group, 'SIGINT');
    await once(verify, 'exit');
    for (const file of pidFiles) {
      await vi.waitFor(() => expect(() => process.kill(Number(readFileSync(file, 'utf8')), 0), file).toThrow('ESRCH'));
    }
    await closed;
    expect(output).not.toContain('no part lnit');
  } finally {
    try {
      process.kill(group, 'SIGKILL');
    } catch {
      // Nothing of the group is left, as it should be.
    }
    rmSync(bin, { recursive: true });
  }
}, 15_000);
