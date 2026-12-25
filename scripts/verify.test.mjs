import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';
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
